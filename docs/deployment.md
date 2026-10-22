# Verified NAS deployment

The Forgejo `Deploy and verify NASDrive` job runs after the required checks and
image publication, for trusted pushes to `main` or `live`. Deployments share a
concurrency group and do not cancel another deployment in progress.

Configure the repository Actions variable `NASDRIVE_HEALTH_URL` with the final
public HTTPS `/health` URL. The runner supplies `NAS_CONTROL_PULL_IMAGE_URL`,
`REGISTRY_HOST`, and `IMAGE_PREFIX`. No NAS credentials enter the application
repository or CI job; the existing internal control proxy supplies authentication.

The job runs `node scripts/deploy-nas.mjs`, which:

1. Validates configuration before requesting any change.
2. Calls the existing image-pull endpoint with `redeploy: true`.
3. Requires the response to confirm a redeploy of the running `nasfiles` app.
   An app that was stopped is left stopped and the job fails verification.
4. Polls the public health endpoint for up to ten minutes. It requires HTTP 200,
   body `ok`, and `X-NASDrive-Build-Commit` equal to the pipeline's full commit.
   Redirects, stale builds, missing identity, and unhealthy servers cannot pass.

`/health` keeps its existing `ok` body and adds the binary's embedded build
revision and `Cache-Control: no-store`. Deployment checks also bypass caches.
The control request may return an accepted middleware job before restarting
finishes; only the health check of the expected build completes deployment.

The deployment job exits nonzero on a rejected redeploy or verification timeout.
Inspect that job and the NAS app logs before retrying. It does not automatically
roll back migrations or restart other applications. Concurrent image publication
can change `latest`; if the wrong commit runs, verification fails explicitly.

Run deployment regressions with `node --test scripts/tests/deploy-nas.test.mjs`.
