import assert from 'node:assert/strict';
import test from 'node:test';
import { deploy, deploymentConfig } from '../deploy-nas.mjs';

const commit = 'a'.repeat(40);
const env = {
  REGISTRY_HOST: 'registry.example.test', IMAGE_PREFIX: 'apps/nasfiles',
  GITHUB_SHA: commit, NAS_CONTROL_PULL_IMAGE_URL: 'http://control.test/ci/pull-image',
  NASDRIVE_HEALTH_URL: 'https://files.example.test/health',
};
const config = deploymentConfig(env);
const accepted = () => Response.json({
  ok: true, image: config.image, redeploy: true,
  results: [{ app: 'nasfiles', ok: true, state: 'RUNNING', redeploy: true }],
});
const health = (revision = commit, status = 200, body = 'ok') => new Response(body, {
  status, headers: revision ? { 'x-nasdrive-build-commit': revision } : {},
});

function harness(responses) {
  let time = 0;
  const calls = [];
  return {
    calls,
    options: {
      now: () => time, pause: async (ms) => { time += ms; },
      timeoutMs: 30, intervalMs: 10, log: () => {},
      request: async (url, options) => {
        calls.push({ url, options });
        const next = responses.shift();
        if (next instanceof Error) throw next;
        return next ?? health('b'.repeat(40));
      },
    },
  };
}

test('requires a configured health endpoint and full commit before deployment', () => {
  for (const key of Object.keys(env)) assert.throws(() => deploymentConfig({ ...env, [key]: '' }), /Missing/);
  assert.throws(() => deploymentConfig({ ...env, GITHUB_SHA: 'latest' }), /full build commit/);
  assert.throws(() => deploymentConfig({ ...env, NASDRIVE_HEALTH_URL: 'file:///tmp/health' }), /Invalid/);
  assert.throws(() => deploymentConfig({ ...env, NASDRIVE_HEALTH_URL: 'https://user:secret@files.test/health' }), /Invalid/);
});

test('requests redeploy then waits through an old build and server restart', async () => {
  const { calls, options } = harness([accepted(), health('b'.repeat(40)), new Error('connection reset'), health()]);
  assert.deepEqual(await deploy(config, options), { commit, image: config.image });
  assert.equal(calls.length, 4);
  assert.deepEqual(JSON.parse(calls[0].options.body), { image: config.image, redeploy: true });
  assert.ok(calls.slice(1).every(call => call.url === config.healthUrl && call.options.cache === 'no-store'));
});

test('HTTP or application-level pull failures fail the job', async () => {
  for (const response of [new Response('', { status: 500 }), Response.json({ ok: false })]) {
    const { calls, options } = harness([response]);
    await assert.rejects(deploy(config, options), /failed|did not confirm/);
    assert.equal(calls.length, 1);
  }
});

test('stopped apps, unexpected apps and ambiguous results are never called successful', async () => {
  for (const entries of [
    [{ app: 'nasfiles', ok: true, state: 'STOPPED', redeploy: false }],
    [{ app: 'another-app', ok: true, redeploy: true }],
    [{ app: 'nasfiles', ok: true, redeploy: true }, { app: 'another-app', ok: true, redeploy: true }],
    [],
  ]) {
    const response = Response.json({ ok: true, image: config.image, redeploy: true, results: entries });
    const { calls, options } = harness([response]);
    await assert.rejects(deploy(config, options), /did not confirm/);
    assert.equal(calls.length, 1);
  }
});

test('old or missing revision, unhealthy response and wrong body time out', async () => {
  for (const makeHealth of [
    () => health('b'.repeat(40)), () => health(null),
    () => health(commit, 500), () => health(commit, 200, '<html>login</html>'),
  ]) {
    const { options } = harness([accepted(), makeHealth(), makeHealth(), makeHealth()]);
    await assert.rejects(deploy(config, options), /did not become healthy on expected build/);
  }
});

test('persistent network failure fails within the verification deadline', async () => {
  const { options } = harness([accepted(), new Error('offline'), new Error('offline'), new Error('offline')]);
  await assert.rejects(deploy(config, options), /server restarting or unavailable/);
});
