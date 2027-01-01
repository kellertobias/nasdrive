use super::*;
use std::sync::{Arc, Mutex as StdMutex};

type Key = (String, String);

#[derive(Default, Clone, serde::Serialize)]
pub struct Progress {
    id: String,
    root: String,
    running: bool,
    pub(super) phase: &'static str,
    #[serde(skip)]
    pub(super) check_until: Option<std::time::Instant>,
    check_seconds: u64,
    #[serde(skip)]
    pub(super) started: Option<(std::time::Instant, usize)>,
    remaining_seconds: Option<u64>,
    pub(super) total: usize,
    pub(super) imported: usize,
    pub(super) deferred: usize,
    pub(super) failed: usize,
    pub(super) retained: usize,
    error: Option<&'static str>,
}

#[derive(Default, Clone)]
pub struct Scans {
    entries: Arc<StdMutex<HashMap<Key, Progress>>>,
    // Avoid competing video transcodes and large staging copies.
    pub(super) worker: Arc<Mutex<()>>,
}

struct Job {
    key: Key,
    scans: Scans,
}

impl Scans {
    fn status(&self, key: &Key) -> Progress {
        let mut report = self
            .entries
            .lock()
            .unwrap()
            .get(key)
            .cloned()
            .unwrap_or_default();
        if let Some(deadline) = report.check_until {
            report.check_seconds = deadline
                .saturating_duration_since(std::time::Instant::now())
                .as_millis()
                .div_ceil(1000) as u64;
        }
        if report.running
            && let Some((start, skipped)) = report.started
        {
            let done = report.imported + report.failed + report.deferred + report.retained;
            let processed = done.saturating_sub(skipped);
            let elapsed = start.elapsed().as_secs_f64();
            if processed >= 3 && elapsed >= 5.0 {
                report.remaining_seconds = Some(
                    (elapsed * report.total.saturating_sub(done) as f64 / processed as f64).ceil()
                        as u64,
                );
            }
        }
        report
    }

    /// The transfer menu is global. Resolve the current catalogue without
    /// opening its filesystem, and never leak a different user's scan.
    pub async fn for_user(&self, state: &AppState, user: &AuthUser) -> Option<Progress> {
        if self.entries.lock().unwrap().is_empty() {
            return None;
        }
        let policy = policy::configured(&state.pool).await.ok()?;
        let root = match policy.as_deref() {
            Some("") => return None,
            Some(root) => root.to_owned(),
            None => sqlx::query_scalar::<_, String>(
                "SELECT root_key FROM photo_settings WHERE owner_id=$1",
            )
            .bind(&user.user_id)
            .fetch_optional(&state.pool)
            .await
            .ok()??,
        };
        if !user.can_read(&root) || !user.can_write(&root) {
            return None;
        }
        let scope = policy::catalogue(&state.pool, &user.user_id, &root)
            .await
            .ok()?;
        let progress = self.status(&(scope, root));
        (!progress.id.is_empty()).then_some(progress)
    }

    fn claim(&self, key: Key) -> Result<Job, ()> {
        let mut entries = self.entries.lock().unwrap();
        let entry = entries.entry(key.clone()).or_default();
        if entry.running {
            return Err(());
        }
        *entry = Progress {
            id: uuid::Uuid::new_v4().to_string(),
            root: key.1.clone(),
            phase: "queued",
            running: true,
            ..Default::default()
        };
        Ok(Job {
            key,
            scans: self.clone(),
        })
    }
}

impl Job {
    async fn run(self, state: &AppState, id: &str, root: &str, mode: &'static str) {
        let _worker = self.scans.worker.lock().await;
        let mut progress = self.scans.status(&self.key);
        progress.phase = "discovering";
        let entries = self.scans.entries.clone();
        let key = self.key.clone();
        let result = scan(state, id, root, mode, &mut progress, move |current| {
            entries.lock().unwrap().insert(key.clone(), current.clone());
        })
        .await;
        if let Err(status) = result {
            tracing::warn!(%status, "Could not scan Pictures inbox");
            progress.error = Some(match status {
                Status::SERVICE_UNAVAILABLE => {
                    "Cannot check for active writers. Check the server’s file lease support."
                }
                Status::LOCKED => "Storage is asleep. Try again when it is awake.",
                Status::FORBIDDEN => "The library or its permissions changed.",
                _ => "The scan stopped. Check server logs and try again.",
            });
        }
        progress.running = false;
        progress.phase = "finished";
        progress.check_until = None;
        self.scans
            .entries
            .lock()
            .unwrap()
            .insert(self.key.clone(), progress);
    }
}

async fn key(state: &AppState, user: &AuthUser, root: &str) -> Result<Key, Status> {
    writable(state, user, root)?;
    let policy = policy::configured(&state.pool).await?;
    if !selected(state, &user.user_id, root, policy.as_deref()).await? {
        return Err(Status::FORBIDDEN);
    }
    let scope = policy::catalogue(&state.pool, &user.user_id, root).await?;
    Ok((scope, root.to_owned()))
}

pub async fn scan_status(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(root): Path<String>,
) -> Result<Json<Progress>, Status> {
    let key = key(&state, &user, &root).await?;
    Ok(Json(state.picture_scans.status(&key)))
}

pub async fn start_scan(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    Path(root): Path<String>,
) -> Result<(Status, Json<Progress>), Status> {
    let key = key(&state, &user, &root).await?;
    let mode = policy::mode(policy::configured(&state.pool).await?.as_deref());
    let progress = match state.picture_scans.claim(key.clone()) {
        Err(_) => state.picture_scans.status(&key),
        Ok(job) => {
            let status = state.picture_scans.status(&key);
            tokio::spawn(async move { job.run(&state, &user.user_id, &root, mode).await });
            status
        }
    };
    Ok((Status::ACCEPTED, Json(progress)))
}

pub(super) async fn scheduled(
    state: &AppState,
    id: &str,
    root: &str,
    mode: &'static str,
) -> Result<(), Status> {
    let owner = policy::catalogue(&state.pool, id, root).await?;
    if let Ok(job) = state.picture_scans.claim((owner, root.to_owned())) {
        job.run(state, id, root, mode).await;
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn scans_are_deduplicated_per_library() {
    let scans = Scans::default();
    let key = ("owner".into(), "media".into());
    let first = scans.claim(key.clone()).ok().unwrap();
    assert!(scans.claim(key).is_err());
    assert!(scans.claim(("other".into(), "media".into())).is_ok());
    drop(first);
}

#[cfg(test)]
#[test]
fn estimate_excludes_previously_rejected_items_and_waiting() {
    let scans = Scans::default();
    let key = ("owner".into(), "media".into());
    let _job = scans.claim(key.clone()).unwrap();
    assert!(scans.status(&key).remaining_seconds.is_none());
    {
        let mut entries = scans.entries.lock().unwrap();
        let progress = entries.get_mut(&key).unwrap();
        progress.total = 50;
        progress.failed = 10;
        progress.imported = 20;
        progress.started = Some((
            std::time::Instant::now() - std::time::Duration::from_secs(10),
            10,
        ));
    }
    assert!(matches!(
        scans.status(&key).remaining_seconds,
        Some(10..=12)
    ));
}
