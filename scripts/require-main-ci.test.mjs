import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireMainCi, releaseStillCurrent } from './require-main-ci.mjs';

const sha = 'a'.repeat(40);
const mainSha = 'b'.repeat(40);
const maintenancePath = '.github/workflows/safe-merged-branch-cleanup.yml';
const comparison = {
  status: 'ahead', merge_base_commit: { sha },
  files: [{ filename: maintenancePath, status: 'modified' }],
};
function current(patch = {}) {
  return releaseStillCurrent({ sha, mainSha, compare: async (base, head) => {
    assert.equal(base, sha);
    assert.equal(head, mainSha);
    return { ...comparison, ...patch };
  } });
}
test('an exact main release needs no file comparison', async () => {
  assert.equal(await releaseStillCurrent({ sha, mainSha: sha, compare: () => { throw Error('unexpected comparison'); } }), true);
});
test('branch housekeeping after successful CI does not strand the tested application release', async () => {
  assert.equal(await current(), true);
  assert.equal(await current({ files: [] }), true);
});
for (const filename of ['src/modules/inventory/components/InventoryScreen.tsx', 'Dockerfile', 'package-lock.json', 'scripts/deploy-azure.mjs', '.github/workflows/ci.yml', '.github/workflows/container-images.yml']) {
  test(`a changed deployable input supersedes the old release: ${filename}`, async () => {
    assert.equal(await current({ files: [...comparison.files, { filename }] }), false);
  });
}
test('a rename cannot disguise a changed deployable file as maintenance', async () => {
  assert.equal(await current({ files: [{ filename: maintenancePath, previous_filename: 'Dockerfile', status: 'renamed' }] }), false);
});
test('behind, divergent, unrelated, missing and truncated comparisons never permit an older release', async () => {
  for (const patch of [{ status: 'behind' }, { status: 'diverged' }, { merge_base_commit: { sha: mainSha } }, { files: undefined }, { files: Array.from({ length: 300 }, () => comparison.files[0]) }]) {
    assert.equal(await current(patch), false);
  }
});
test('invalid main identity or an unreadable comparison stops release verification', async () => {
  await assert.rejects(releaseStillCurrent({ sha, mainSha: 'main' }), /invalid commit/);
  await assert.rejects(releaseStillCurrent({ sha, mainSha, compare: async () => { throw Error('GitHub unavailable'); } }), /GitHub unavailable/);
});

const repository = { owner: 'Ahmed2902', repo: 'MetricoFixture' };
const good = {
  id: 10,
  head_sha: sha,
  head_branch: 'main',
  event: 'push',
  head_repository: { full_name: 'Ahmed2902/MetricoFixture' },
  status: 'completed',
  conclusion: 'success',
};
function input(runs, overrides = {}) {
  return {
    repository,
    sha,
    ref: 'refs/heads/main',
    ...overrides,
    github: {
      rest: {
        actions: {
          listWorkflowRuns: async (query) => {
            assert.deepEqual(query, {
              ...repository,
              workflow_id: 'ci.yml',
              head_sha: sha,
              branch: 'main',
              event: 'push',
              per_page: 100,
            });
            return { data: { workflow_runs: runs } };
          },
        },
      },
    },
  };
}

test('accepts successful main CI for the checked-out release', async () => {
  assert.equal(await requireMainCi(input([good])), 10);
});
test('rejects a missing main-push run', async () => {
  await assert.rejects(requireMainCi(input([])), /has not passed/);
});
for (const patch of [
  { head_sha: 'b'.repeat(40) },
  { head_branch: 'feature' },
  { event: 'pull_request' },
  { head_repository: { full_name: 'SomeoneElse/MetricoFixture' } },
]) {
  test(`rejects unrelated CI: ${JSON.stringify(patch)}`, async () => {
    await assert.rejects(requireMainCi(input([{ ...good, ...patch }])), /has not passed/);
  });
}
for (const [status, conclusion] of [
  ['in_progress', null],
  ['queued', null],
  ['completed', 'failure'],
  ['completed', 'cancelled'],
  ['completed', 'skipped'],
]) {
  test(`a newer ${status}/${conclusion} run blocks an older success`, async () => {
    await assert.rejects(
      requireMainCi(input([good, { ...good, id: 11, status, conclusion }])),
      /has not passed/,
    );
  });
}
test('rejects non-main dispatches before requesting CI', async () => {
  await assert.rejects(requireMainCi(input([good], { ref: 'refs/heads/feature' })), /requires/);
});
test('rejects missing or malformed release SHAs', async () => {
  await assert.rejects(requireMainCi(input([good], { sha: 'main' })), /requires/);
});
