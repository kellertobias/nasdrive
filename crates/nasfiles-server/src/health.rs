use axum::response::IntoResponse;

/// Preserve the lightweight health body while exposing the running binary's
/// embedded revision for deployment checks. Proxies must not cache this result.
pub async fn check() -> impl IntoResponse {
    (
        [
            ("cache-control", "no-store"),
            ("x-nasdrive-build-commit", env!("NASFILES_BUILD_COMMIT")),
        ],
        "ok",
    )
}

#[cfg(test)]
mod tests {
    use axum::{
        Router,
        body::{Body, to_bytes},
        http::{Request, StatusCode},
        routing::get,
    };
    use tower::ServiceExt;

    #[tokio::test]
    async fn health_is_public_uncached_and_identifies_the_running_binary() {
        let response = Router::new()
            .route("/health", get(super::check))
            .oneshot(
                Request::builder()
                    .uri("/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert_eq!(
            response.headers()["x-nasdrive-build-commit"],
            env!("NASFILES_BUILD_COMMIT")
        );
        assert_eq!(to_bytes(response.into_body(), 16).await.unwrap(), "ok");
    }
}
