use super::*;
use sqlx::AnyPool;

pub(super) async fn configured(pool: &AnyPool) -> Result<Option<String>, Status> {
    sqlx::query_scalar("SELECT root_key FROM picture_policy WHERE singleton=1")
        .fetch_optional(pool)
        .await
        .map_err(internal)
}

// Catalogue identity is independent from the principal authorizing filesystem
// access. A personal library never reuses a previous home-root catalogue.
pub(super) async fn catalogue(pool: &AnyPool, id: &str, root: &str) -> Result<String, Status> {
    match configured(pool).await? {
        None => Ok(id.to_owned()),
        Some(key) if key.is_empty() || key != root => Err(Status::FORBIDDEN),
        Some(_) if root == "~" => Ok(format!("personal:{id}")),
        Some(_) => sqlx::query_scalar("SELECT owner_id FROM picture_catalogues WHERE root_key=$1")
            .bind(root)
            .fetch_optional(pool)
            .await
            .map_err(internal)?
            .ok_or(Status::FORBIDDEN),
    }
}

pub(super) fn mode(key: Option<&str>) -> &'static str {
    match key {
        None => "legacy",
        Some("") => "off",
        Some("~") => "personal",
        _ => "shared",
    }
}

pub async fn settings(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
) -> Result<Json<Value>, Status> {
    let policy = configured(&state.pool).await?;
    let mode = mode(policy.as_deref());
    let selected = match &policy {
        Some(key) => Some(key.clone()),
        None => {
            sqlx::query_scalar::<_, String>("SELECT root_key FROM photo_settings WHERE owner_id=$1")
                .bind(&user.user_id)
                .fetch_optional(&state.pool)
                .await
                .map_err(internal)?
        }
    };
    let roots = crate::fs::roots::visible_roots(&state.config, &user);
    let allowed = |key: &str| roots.iter().any(|r| r.key == key && r.caps.read);
    let root = selected.filter(|key| !key.is_empty() && allowed(key));
    let mut sources = vec![];
    if let Some(key) = &root
        && user.can_write(key)
    {
        for (src,path) in sqlx::query_as::<_,(String,String)>("SELECT source_root,source_path FROM picture_sources WHERE owner_id=$1 AND root_key=$2 ORDER BY source_root,source_path")
        .bind(&user.user_id).bind(key).fetch_all(&state.pool).await.map_err(internal)?{
            if allowed(&src) && (&src==key || user.can_share(&src)) {sources.push(json!({"root":src,"path":path}));}
        }
    }
    let hidden =
        sqlx::query_scalar::<_, String>("SELECT hidden_picture_kinds FROM users WHERE id=$1")
            .bind(&user.user_id)
            .fetch_optional(&state.pool)
            .await
            .map_err(internal)?
            .and_then(|json| serde_json::from_str::<Vec<String>>(&json).ok())
            .unwrap_or_default();
    Ok(Json(json!({
        "mode":mode, "root":root, "sources":sources, "admin":user.is_admin,
        "configured":if user.is_admin{policy}else{None}, "hiddenKinds":hidden, "imageTypes":image_types(&state.pool).await?
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PictureFilter {
    hidden_kinds: Vec<String>,
}

pub async fn save_filter(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(root): Path<String>,
    Json(filter): Json<PictureFilter>,
) -> Result<Status, Status> {
    catalogue(&state.pool, &user.user_id, &root).await?;
    if !crate::fs::roots::visible_roots(&state.config, &user)
        .iter()
        .any(|r| r.key == root && r.caps.read)
    {
        return Err(Status::FORBIDDEN);
    }
    // Store exclusions so new media types remain visible after upgrades.
    let types = image_types(&state.pool).await?;
    let mut kinds = vec!["video"];
    kinds.extend(types.iter().map(|t| t.id.as_str()));
    let hidden = filter.hidden_kinds;
    if hidden.len() >= kinds.len()
        || hidden
            .iter()
            .enumerate()
            .any(|(i, k)| !kinds.contains(&k.as_str()) || hidden[..i].contains(k))
    {
        return Err(Status::BAD_REQUEST);
    }
    let result = sqlx::query("UPDATE users SET hidden_picture_kinds=$1 WHERE id=$2")
        .bind(serde_json::to_string(&hidden).map_err(internal)?)
        .bind(&user.user_id)
        .execute(&state.pool)
        .await
        .map_err(internal)?;
    if result.rows_affected() == 0 {
        return Err(Status::NOT_FOUND);
    }
    Ok(Status::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct Selection {
    root: String,
    mode: Option<String>,
}
pub async fn select(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Json(choice): Json<Selection>,
) -> Result<Status, Status> {
    let root = choice.root;
    if let Some(mode) = choice.mode {
        if !user.is_admin {
            return Err(Status::FORBIDDEN);
        }
        match mode.as_str() {
            "off" if root.is_empty() => (),
            "personal" if root == "~" && state.config.home_folder_root.is_some() => {
                if user.has_home {
                    inbox::ensure(&state, &user, &root, &mode).await?;
                }
            }
            "shared" if !root.is_empty() && root != "~" => {
                inbox::ensure(&state, &user, &root, &mode).await?;
            }
            _ => return Err(Status::BAD_REQUEST),
        }
        let mut tx = state.pool.begin().await.map_err(internal)?;
        if mode == "shared" {
            // First selection explicitly adopts this administrator's existing
            // catalogue. Subsequent switches preserve it, including album links.
            sqlx::query("INSERT INTO picture_catalogues(root_key,owner_id) VALUES($1,$2) ON CONFLICT(root_key) DO NOTHING")
                .bind(&root).bind(&user.user_id).execute(&mut *tx).await.map_err(internal)?;
        }
        sqlx::query("INSERT INTO picture_policy(singleton,root_key) VALUES(1,$1) ON CONFLICT(singleton) DO UPDATE SET root_key=excluded.root_key")
            .bind(root).execute(&mut *tx).await.map_err(internal)?;
        tx.commit().await.map_err(internal)?;
    } else {
        if configured(&state.pool).await?.is_some() {
            return Err(Status::FORBIDDEN);
        }
        if root.is_empty() {
            sqlx::query("DELETE FROM photo_settings WHERE owner_id=$1")
                .bind(&user.user_id)
                .execute(&state.pool)
                .await
                .map_err(internal)?;
        } else {
            inbox::ensure(&state, &user, &root, "legacy").await?;
            sqlx::query("INSERT INTO photo_settings(owner_id,root_key) VALUES($1,$2) ON CONFLICT(owner_id) DO UPDATE SET root_key=excluded.root_key")
            .bind(&user.user_id).bind(root).execute(&state.pool).await.map_err(internal)?;
        }
    }
    inbox::policy_changed();
    Ok(Status::NO_CONTENT)
}

pub(super) fn source_base(
    state: &AppState,
    user: &AuthUser,
    root: &str,
    src: &str,
) -> Result<PathBuf, Status> {
    if src != root && !user.can_share(src) {
        return Err(Status::FORBIDDEN);
    }
    resolve_root(&state.config, user, src, RequiredCap::Read)
        .map_err(|_| Status::FORBIDDEN)?
        .canonicalize()
        .map_err(internal)
}

#[derive(Deserialize)]
pub struct Source {
    root: String,
    path: String,
    remove: bool,
}
pub async fn source(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(root): Path<String>,
    Json(src): Json<Source>,
) -> Result<Status, Status> {
    catalogue(&state.pool, &user.user_id, &root).await?;
    writable(&state, &user, &root)?;
    if src.remove {
        sqlx::query("DELETE FROM picture_sources WHERE owner_id=$1 AND root_key=$2 AND source_root=$3 AND source_path=$4")
        .bind(&user.user_id).bind(root).bind(src.root).bind(src.path).execute(&state.pool).await.map_err(internal)?;
    } else {
        let base = source_base(&state, &user, &root, &src.root)?;
        let dir =
            nasfiles_core::safe_path::resolve(&base, &src.path).map_err(|_| Status::NOT_FOUND)?;
        if dir != base.join(&src.path)
            || !dir.is_dir()
            || (src.root == root
                && (src.path.is_empty() || (root == "~" && src.path == "Pictures")))
        {
            return Err(Status::BAD_REQUEST);
        }
        sqlx::query("INSERT INTO picture_sources(owner_id,root_key,source_root,source_path) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING")
          .bind(&user.user_id).bind(root).bind(src.root).bind(src.path).execute(&state.pool).await.map_err(internal)?;
    }
    Ok(Status::NO_CONTENT)
}

#[derive(Deserialize, serde::Serialize)]
pub struct ImageType {
    pub id: String,
    label: String,
    icon: String,
    pub enabled: bool,
}

const BUILTINS: [(&str, &str, &str); 6] = [
    ("camera", "Camera photos", "image"),
    ("screenshot", "Screenshots", "screen"),
    ("generated", "Generated & exported", "star"),
    ("raw", "RAW", "file"),
    ("drawing", "Technical drawing", "drawing"),
    ("other", "Other", "fileType"),
];

pub(super) async fn image_types(pool: &AnyPool) -> Result<Vec<ImageType>, Status> {
    let saved = sqlx::query_scalar::<_, String>(
        "SELECT configuration FROM picture_types WHERE singleton=1",
    )
    .fetch_optional(pool)
    .await
    .map_err(internal)?;
    if let Some(value) = saved {
        return serde_json::from_str(&value).map_err(internal);
    }
    Ok(BUILTINS
        .iter()
        .map(|(id, label, icon)| ImageType {
            id: id.to_string(),
            label: label.to_string(),
            icon: icon.to_string(),
            enabled: true,
        })
        .collect())
}

pub async fn save_types(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Json(mut types): Json<Vec<ImageType>>,
) -> Result<Status, Status> {
    if !user.is_admin {
        return Err(Status::FORBIDDEN);
    }
    let previous = image_types(&state.pool).await?;
    if types.len() > 32
        || !types.iter().any(|t| t.enabled)
        || previous
            .iter()
            .any(|old| !types.iter().any(|t| t.id == old.id))
    {
        return Err(Status::BAD_REQUEST);
    }
    for t in &mut types {
        t.label = t.label.trim().to_owned();
    }
    for (index, t) in types.iter().enumerate() {
        let custom =
            t.id.strip_prefix("custom-")
                .is_some_and(|id| id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()));
        if !(custom || BUILTINS.iter().any(|(id, _, _)| *id == t.id))
            || t.label.is_empty()
            || t.label.chars().count() > 48
            || t.label.chars().any(char::is_control)
            || !matches!(
                t.icon.as_str(),
                "image"
                    | "screen"
                    | "star"
                    | "file"
                    | "drawing"
                    | "fileType"
                    | "fileText"
                    | "fileCode"
                    | "filePresentation"
                    | "calendar"
            )
            || types[..index]
                .iter()
                .any(|old| old.id == t.id || old.label.to_lowercase() == t.label.to_lowercase())
        {
            return Err(Status::BAD_REQUEST);
        }
    }
    sqlx::query("INSERT INTO picture_types(singleton,configuration) VALUES(1,$1) ON CONFLICT(singleton) DO UPDATE SET configuration=excluded.configuration")
        .bind(serde_json::to_string(&types).map_err(internal)?).execute(&state.pool).await.map_err(internal)?;
    Ok(Status::NO_CONTENT)
}
