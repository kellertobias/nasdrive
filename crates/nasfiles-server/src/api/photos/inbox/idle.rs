//! Work on one existing catalogue entry at a time. Never wake sleeping pools.
use super::*;

async fn spare_capacity() -> bool {
    let Ok(stats) = fs::read_to_string("/proc/loadavg").await else {
        return !cfg!(target_os = "linux");
    };
    let cpus = std::thread::available_parallelism().map_or(1, usize::from);
    stats
        .split_whitespace()
        .next()
        .and_then(|v| v.parse::<f64>().ok())
        .is_some_and(|load| load < cpus as f64 * 0.7)
}

pub(super) async fn run(state: AppState) {
    let mut pause = 30;
    let mut cursor = 0;
    loop {
        sleep(Duration::from_secs(pause)).await;
        pause = 30;
        if !spare_capacity().await {
            continue;
        }
        let Ok(_slot) = state.picture_scans.worker.try_lock() else {
            continue;
        };
        let Ok(policy) = policy::configured(&state.pool).await else {
            continue;
        };
        let Ok(libraries) = targets(&state, policy.as_deref()).await else {
            continue;
        };
        for offset in 0..libraries.len() {
            let index = (cursor + offset) % libraries.len();
            let (id, root) = &libraries[index];
            if hdd(&state, root).is_some_and(|pool| !awake(&state).contains(pool)) {
                continue;
            }
            match next(&state, id, root).await {
                Ok(false) => continue,
                Ok(true) => pause = 2,
                Err(status) => {
                    pause = 3;
                    tracing::debug!(%status,"Deferred Pictures analysis");
                }
            }
            cursor = index + 1;
            break;
        }
    }
}

async fn next(state: &AppState, id: &str, root: &str) -> Result<bool, Status> {
    let owner = policy::catalogue(&state.pool, id, root).await?;
    let now = crate::state::now_ms();
    let candidate=sqlx::query_as::<_,(String,i64)>("SELECT path,face_scan FROM photo_library WHERE owner_id=$1 AND root_key=$2 AND deleted_at=0 AND next_analysis<=$3 AND (face_scan=0 OR content_labels='') ORDER BY next_analysis,face_scan,path DESC LIMIT 1")
      .bind(&owner).bind(root).bind(now).fetch_optional(&state.pool).await.map_err(internal)?;
    let Some((path, scan)) = candidate else {
        return Ok(false);
    };
    let user = load_user(&state.pool, &state.config, id)
        .await
        .map_err(|_| Status::FORBIDDEN)?;
    let base = writable(state, &user, root)?;
    // Back off individual broken files without blocking the rest of the library.
    sqlx::query(
        "UPDATE photo_library SET next_analysis=$1 WHERE owner_id=$2 AND root_key=$3 AND path=$4",
    )
    .bind(now + 3600000)
    .bind(&owner)
    .bind(root)
    .bind(&path)
    .execute(&state.pool)
    .await
    .map_err(internal)?;
    let base = fs::canonicalize(base).await.map_err(internal)?;
    let file = original(&base, &path).await?;
    analysis::background(state, &owner, root, &path, &file, scan == 0).await?;
    Ok(true)
}
