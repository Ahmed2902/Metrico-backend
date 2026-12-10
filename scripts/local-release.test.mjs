import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTAINER_PATHS, deployGate, imageRef, parseArgs, releaseTag, requireSettings, verifySteps } from './local-release.mjs';

const sha = 'a'.repeat(40);

test('reads the command and options, and refuses unknown ones', () => {
  assert.deepEqual(parseArgs(['verify', '--pr', '333', '--report']), { command: 'verify', pr: 333, report: true, yes: false, skipInstall: false, skipAudit: false, skipContainer: false, allowDirty: false });
  assert.throws(() => parseArgs(['verify', '--nope']), /Unknown option/);
  assert.throws(() => parseArgs(['merge']), /verify, deploy or release/);
  assert.throws(() => parseArgs(['verify', '--pr', 'abc']), /pull request number/);
  assert.throws(() => parseArgs(['deploy', '--pr', '5']), /only for verify/);
});

test('a release tag carries the commit and the time, and is never reused', () => {
  const tag = releaseTag(sha, new Date('2026-12-10T06:30:15.000Z'));
  assert.equal(tag, 'azure-local-aaaaaaaaaaaa-20261210063015');
  assert.notEqual(tag, releaseTag(sha, new Date('2026-12-10T06:30:16.000Z')));
  assert.equal(imageRef(tag), `ghcr.io/ahmed2902/metrico-backend:${tag}`);
  assert.throws(() => releaseTag('abc'), /full commit SHA/);
});

test('deploy is allowed only for the latest main, checked on this machine, with nothing uncommitted', () => {
  const ok = { headSha: sha, originMainSha: sha, dirty: false, verified: { sha } };
  assert.equal(deployGate(ok), true);
  assert.throws(() => deployGate({ ...ok, dirty: true }), /uncommitted/);
  assert.throws(() => deployGate({ ...ok, originMainSha: 'b'.repeat(40) }), /latest origin\/main/);
  assert.throws(() => deployGate({ ...ok, verified: null }), /not passed/);
  assert.throws(() => deployGate({ ...ok, verified: { sha: 'c'.repeat(40) } }), /not passed/);
});

test('a missing or malformed setting is named, not guessed', () => {
  assert.throws(() => requireSettings({}, ['GHCR_USER', 'GHCR_TOKEN']), /GHCR_USER, GHCR_TOKEN/);
  assert.throws(() => requireSettings({ AZURE_CONTAINER_APP: 'Bad_Name' }, []), /valid Container App name/);
  assert.doesNotThrow(() => requireSettings({ AZURE_CONTAINER_APP: 'metrico-backend', X: '1' }, ['X']));
});

test('the steps mirror CI: build, migrate, access check, dependencies, drift, then the full suite', () => {
  const names = verifySteps({ skipInstall: false, skipAudit: false, container: false }).map((step) => step.name);
  const at = (needle) => names.findIndex((name) => name.includes(needle));
  assert.ok(at('Production build') < at('Apply database migrations'));
  assert.ok(at('Apply database migrations') < at('backend-only table access'));
  assert.ok(at('Migration drift') < at('Full check'));
  assert.ok(!names.some((name) => name.includes('container')));
  const withContainer = verifySteps({ skipInstall: true, skipAudit: true, container: true }).map((step) => step.name);
  assert.ok(withContainer.some((name) => name.includes('Container start-up')));
  assert.ok(!withContainer.some((name) => name.includes('Install')) && !withContainer.some((name) => name.includes('Audit')));
});

test('only container-related changes ask for the container test on a pull request', () => {
  for (const file of ['Dockerfile', 'prisma/schema.prisma', 'package.json', 'src/server.ts', 'scripts/deploy-azure.mjs', 'deploy/compose.prod.yaml']) assert.ok(CONTAINER_PATHS.test(file), file);
  for (const file of ['src/modules/billing/billing.service.ts', 'tests/a.test.ts', 'docs/X.md']) assert.ok(!CONTAINER_PATHS.test(file), file);
});
