//! Single-use handoff from an ephemeral system browser to the native client.
use crate::{auth::middleware::CurrentUser, state::AppState};
use axum::{Json, extract::State, http::StatusCode};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tower_sessions::Session;

type Fields = Vec<(&'static str, Value)>;
struct Grant {
    created: Instant,
    challenge: String,
    fields: Fields,
}

#[derive(Default, Clone)]
pub struct Grants(Arc<Mutex<HashMap<String, Grant>>>);

impl Grants {
    fn issue(&self, challenge: String, fields: Fields) -> Result<String, StatusCode> {
        if challenge.len() != 64 || !challenge.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(StatusCode::BAD_REQUEST);
        }
        let mut grants = self.0.lock().unwrap();
        grants.retain(|_, g| g.created.elapsed() < Duration::from_secs(90));
        if grants.len() >= 256 {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        let code = hex::encode(rand::random::<[u8; 32]>());
        grants.insert(
            code.clone(),
            Grant {
                created: Instant::now(),
                challenge,
                fields,
            },
        );
        Ok(code)
    }
    fn redeem(&self, code: &str, verifier: &str) -> Result<Fields, StatusCode> {
        let grant = self
            .0
            .lock()
            .unwrap()
            .remove(code)
            .ok_or(StatusCode::UNAUTHORIZED)?;
        if grant.created.elapsed() >= Duration::from_secs(90)
            || grant.challenge != hex::encode(Sha256::digest(verifier.as_bytes()))
        {
            return Err(StatusCode::UNAUTHORIZED);
        }
        Ok(grant.fields)
    }
}

/// Frequent Files refreshes need capabilities, without capacity probes on other mounts.
pub async fn roots(State(state): State<AppState>, CurrentUser(user): CurrentUser) -> Json<Value> {
    let roots = crate::fs::roots::visible_roots(&state.config, &user);
    Json(serde_json::json!({"user_id":user.user_id,"roots":roots}))
}

#[derive(Deserialize)]
pub struct Approval {
    challenge: String,
}
#[derive(Deserialize)]
pub struct Exchange {
    code: String,
    verifier: String,
}

pub async fn approve(
    State(state): State<AppState>,
    CurrentUser(user): CurrentUser,
    session: Session,
    Json(body): Json<Approval>,
) -> Result<Json<Value>, StatusCode> {
    let mut fields = vec![("user", serde_json::json!(user))];
    for key in [
        "local_auth_at",
        "oidc_app_access_verified",
        "oidc_access_token",
        "oidc_refresh_token",
        "oidc_groups_refreshed_at",
    ] {
        if let Some(value) = session
            .get::<Value>(key)
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        {
            fields.push((key, value));
        }
    }
    let code = state.device_grants.issue(body.challenge, fields)?;
    // Never leave two sessions competing for the same rotating refresh token.
    session
        .flush()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(serde_json::json!({"code":code})))
}

pub async fn exchange(
    State(state): State<AppState>,
    session: Session,
    Json(body): Json<Exchange>,
) -> Result<StatusCode, StatusCode> {
    if session.id().is_some() || body.verifier.len() > 128 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let fields = state.device_grants.redeem(&body.code, &body.verifier)?;
    for (key, value) in fields {
        session
            .insert(key, value)
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    }
    Ok(StatusCode::NO_CONTENT)
}

#[test]
fn bound_single_use_grants() {
    let grants = Grants::default();
    let issue = || {
        grants
            .issue(
                hex::encode(Sha256::digest(b"proof")),
                vec![("user", Value::Null)],
            )
            .unwrap()
    };
    assert!(grants.issue("bad".into(), vec![]).is_err());
    assert!(grants.redeem(&issue(), "wrong").is_err());
    let code = issue();
    assert_eq!(grants.redeem(&code, "proof").unwrap().len(), 1);
    assert!(grants.redeem(&code, "proof").is_err());
    let code = issue();
    grants.0.lock().unwrap().get_mut(&code).unwrap().created -= Duration::from_secs(91);
    assert!(grants.redeem(&code, "proof").is_err());
}
