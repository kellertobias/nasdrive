use super::*;
use std::sync::{Arc, Mutex as StdMutex};

type Key = (String, String);

#[derive(Default, Clone, serde::Serialize)]
pub struct Progress {
    running: bool,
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
    worker: Arc<Mutex<()>>,
}

struct Job {
    key: Key,
    scans: Scans,
}

impl Scans {
    fn status(&self, key: &Key) -> Progress {
        self.entries
            .lock()
            .unwrap()
            .get(key)
            .cloned()
            .unwrap_or_default()
    }

    fn claim(&self, key: Key) -> Result<Job, Progress> {
        let mut entries = self.entries.lock().unwrap();
        let entry = entries.entry(key.clone()).or_default();
        if entry.running {
            return Err(entry.clone());
        }
        *entry = Progress {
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
        let mut progress = Progress {
            running: true,
            ..Default::default()
        };
        let result = scan(state, id, root, mode, &mut progress, |current| {
            self.scans
                .entries
                .lock()
                .unwrap()
                .insert(self.key.clone(), current.clone());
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
        Err(existing) => existing,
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
