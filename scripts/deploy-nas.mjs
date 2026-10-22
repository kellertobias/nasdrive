import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export function deploymentConfig(env) {
  const required = ['REGISTRY_HOST', 'IMAGE_PREFIX', 'GITHUB_SHA', 'NAS_CONTROL_PULL_IMAGE_URL', 'NASDRIVE_HEALTH_URL'];
  for (const name of required) {
    if (!env[name]?.trim()) throw new Error(`Missing ${name}; deployment has not started`);
  }
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(env.GITHUB_SHA)) {
    throw new Error('Expected a full build commit in GITHUB_SHA');
  }
  for (const name of ['NAS_CONTROL_PULL_IMAGE_URL', 'NASDRIVE_HEALTH_URL']) {
    const url = new URL(env[name]);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error(`Invalid ${name}`);
    }
  }
  return {
    image: `${env.REGISTRY_HOST}/${env.IMAGE_PREFIX}:latest`,
    commit: env.GITHUB_SHA,
    pullUrl: env.NAS_CONTROL_PULL_IMAGE_URL,
    healthUrl: env.NASDRIVE_HEALTH_URL,
  };
}

export async function deploy(config, {
  request = fetch, pause = sleep, now = Date.now, log = console.log,
  timeoutMs = 600_000, intervalMs = 5_000,
} = {}) {
  log(`Pulling and redeploying NASDrive for ${config.commit}`);
  const response = await request(config.pullUrl, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90_000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: config.image, redeploy: true }),
  });
  if (!response.ok) throw new Error(`NAS image/redeploy request failed: HTTP ${response.status}`);
  const result = await response.json();
  if (result.ok !== true || result.image !== config.image || result.redeploy !== true ||
      !Array.isArray(result.results) || result.results.length !== 1 ||
      result.results[0].app !== 'nasfiles' || result.results[0].ok !== true ||
      result.results[0].redeploy !== true) {
    throw new Error('NAS-control did not confirm a targeted NASDrive redeploy; refusing to report success');
  }

  // NAS-control can return an accepted middleware job before the restart ends.
  // A fresh response from the actual application is the completion criterion.
  const deadline = now() + timeoutMs;
  let observed = 'no health response';
  while (now() < deadline) {
    try {
      const health = await request(config.healthUrl, {
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
        headers: { 'Cache-Control': 'no-cache' },
      });
      const commit = health.headers.get('x-nasdrive-build-commit');
      if (health.status === 200 && commit === config.commit && (await health.text()).trim() === 'ok') {
        log(`Verified running NASDrive build ${commit}: HTTP 200 ok`);
        return { commit, image: config.image };
      }
      observed = `HTTP ${health.status}, build ${commit || 'missing'}`;
    } catch {
      observed = 'health request failed (server restarting or unavailable)';
    }
    await pause(Math.min(intervalMs, Math.max(0, deadline - now())));
  }
  throw new Error(`NASDrive did not become healthy on expected build ${config.commit}; last observed: ${observed}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await deploy(deploymentConfig(process.env));
  } catch (error) {
    console.error(`Deployment failed: ${error.message}`);
    process.exitCode = 1;
  }
}
