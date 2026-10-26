import assert from 'node:assert/strict';
import { test } from 'node:test';
import { azureCommand, deployAzure, deploymentConfig } from './deploy-azure.mjs';
import { releaseStillCurrent } from './require-main-ci.mjs';

const sha = 'a'.repeat(40);
test('empty Azure query output means the revision has not been created yet', () => {
  assert.equal(
    azureCommand(['containerapp', 'revision', 'list'], false, () => ''),
    null,
  );
});
test('Azure command failures do not print secret-bearing output', () => {
  assert.throws(
    () =>
      azureCommand(['containerapp', 'update'], true, () => {
        throw new Error('private-fixture-setting');
      }),
    (error) => !error.message.includes('private-fixture-setting'),
  );
});
function environment(service = 'backend') {
  return {
    DEPLOY_SERVICE: service,
    GITHUB_REPOSITORY:
      service === 'backend' ? 'Ahmed2902/Metrico-backend' : 'Ahmed2902/metrico-frontend',
    GITHUB_REF: 'refs/heads/main',
    RELEASE_SHA: sha,
    RELEASE_IMAGE: `ghcr.io/ahmed2902/metrico-${service}:${service === 'backend' ? 'azure-' : ''}release-${sha}-123456-1`,
    AZURE_RESOURCE_GROUP: 'metrico-production',
    AZURE_CONTAINER_APP: `metrico-${service}`,
    GITHUB_RUN_ID: '123456',
    GITHUB_RUN_ATTEMPT: '1',
  };
}
function app(config) {
  return {
    mode: 'Single',
    external: true,
    port: config.port,
    fqdn: 'metrico.fixture.northeurope.azurecontainerapps.io',
    registries: [{ server: 'ghcr.io', passwordSecretRef: 'registry-token' }],
    scale: { minReplicas: 1, maxReplicas: 1 },
    latest: 'old',
    ready: 'old',
    containers: [
      {
        name: config.service,
        command: [],
        args: [],
        probes: [
          { type: 'Readiness', httpGet: { path: config.path, port: config.port } },
          {
            type: 'Startup',
            httpGet: {
              path: config.service === 'backend' ? '/health/live' : '/api/health',
              port: config.port,
            },
            failureThreshold: 60,
            periodSeconds: 10,
          },
        ],
      },
    ],
  };
}
function harness(config = deploymentConfig(environment()), options = {}) {
  const initial = app(config);
  options.configure?.(initial);
  const mutations = [];
  const httpCalls = [];
  let updated = false;
  let reads = 0;
  let mainReads = 0;
  const dependencies = {
    azure: async (args, mutation = false) => {
      if (mutation) {
        mutations.push(args);
        updated = true;
        if (!options.ignoreScaleUpdate && args.includes('--min-replicas')) {
          initial.scale = { minReplicas: Number(args[args.indexOf('--min-replicas') + 1]),
            maxReplicas: Number(args[args.indexOf('--max-replicas') + 1]) };
        }
        return null;
      }
      if (args[1] === 'show') {
        if (!updated) return initial;
        reads++;
        if (options.oldReady) return initial;
        return { ...initial, latest: config.revision, ready: config.revision };
      }
      assert.equal(args[1], 'revision');
      if (options.noRevision || (options.delay && reads === 1)) return null;
      return {
        active: true,
        health: 'Healthy',
        provisioning: 'Provisioned',
        running: 'Running',
        containers: [{ name: config.service, image: config.image }],
        ...options.revision,
      };
    },
    latestMain: async () => {
      mainReads++;
      return options.main?.(mainReads) ?? sha;
    },
    healthyHttp: async (url, status) => {
      httpCalls.push([url, status]);
      return options.http ?? true;
    },
    sleep: async () => {},
    attempts: 2,
    log: () => {},
  };
  return { config, dependencies, mutations, httpCalls };
}

for (const service of ['backend', 'frontend']) {
  test(`deploys the published ${service} publication tag and checks the new revision`, async () => {
    const h = harness(deploymentConfig(environment(service)), { delay: true });
    const result = await deployAzure(h.config, h.dependencies);
    assert.equal(result.revision, h.config.revision);
    assert.equal(result.previousRevision, 'old');
    assert.equal(h.mutations.length, 1);
    const args = h.mutations[0];
    assert.equal(args[args.indexOf('--image') + 1], h.config.image);
    assert.equal(args[args.indexOf('--container-name') + 1], service);
    assert.ok(args.includes(`SENTRY_RELEASE=${service}-${sha}`));
    assert.equal(args.includes('PIXEL_COLLECTOR_PROXY_MODE=azure-container-apps'), service === 'backend');
    assert.equal(args.includes('--min-replicas'), service === 'backend');
    assert.equal(args.includes('--max-replicas'), service === 'backend');
    assert.ok(
      !args.some((value) => /replace-env|remove-env|secret|registry-password|command/.test(value)),
    );
    assert.deepEqual(h.httpCalls, [
      [`https://${app(h.config).fqdn}${h.config.path}`, h.config.status],
    ]);
  });
}
test('a deployment-only retry reuses the published image and creates its own revision', async () => {
  const original = deploymentConfig(environment());
  const retry = deploymentConfig({
    ...environment(),
    GITHUB_RUN_ATTEMPT: '2',
    PUBLICATION_RUN_ATTEMPT: '1',
  });
  assert.equal(retry.image, original.image);
  assert.notEqual(retry.revision, original.revision);
  const h = harness(retry);
  await deployAzure(h.config, h.dependencies);
  assert.equal(h.mutations.length, 1);
  assert.equal(h.mutations[0][h.mutations[0].indexOf('--image') + 1], original.image);
  assert.equal(h.mutations[0][h.mutations[0].indexOf('--revision-suffix') + 1], retry.suffix);
});
for (const main of [() => 'c'.repeat(40), (count) => (count === 1 ? sha : 'c'.repeat(40))]) {
  test('does not mutate Azure when main advances before deployment', async () => {
    const h = harness(undefined, { main });
    assert.equal((await deployAzure(h.config, h.dependencies)).skipped, true);
    assert.equal(h.mutations.length, 0);
  });
}
for (const service of ['backend', 'frontend']) {
  for (const type of ['Readiness', 'Startup', 'Liveness']) {
    test(`rejects HTTPS ${type} on ${service} before changing Azure`, async () => {
      const h = harness(deploymentConfig(environment(service)), {
        configure(value) {
          value.containers[0].probes.push({
            type,
            httpGet: { scheme: 'HTTPS', path: '/health/live', port: value.port },
          });
        },
      });
      await assert.rejects(deployAzure(h.config, h.dependencies), /HTTP transport/);
      assert.equal(h.mutations.length, 0);
    });
  }
  test(`rejects an HTTP probe on the wrong port for ${service}`, async () => {
    const h = harness(deploymentConfig(environment(service)), {
      configure(value) {
        value.containers[0].probes[0].httpGet.port = 443;
      },
    });
    await assert.rejects(deployAzure(h.config, h.dependencies), /HTTP transport/);
    assert.equal(h.mutations.length, 0);
  });
  test(`accepts explicit HTTP probes on ${service}`, async () => {
    const h = harness(deploymentConfig(environment(service)), {
      configure(value) {
        value.containers[0].probes.forEach((probe) => {
          probe.httpGet.scheme = 'HTTP';
          probe.httpGet.port = value.port;
        });
      },
    });
    assert.equal((await deployAzure(h.config, h.dependencies)).revision, h.config.revision);
  });
}
test('cannot verify main: deployment stops without changing Azure', async () => {
  const h = harness();
  h.dependencies.latestMain = async () => {
    throw new Error('GitHub unavailable');
  };
  await assert.rejects(deployAzure(h.config, h.dependencies), /GitHub unavailable/);
  assert.equal(h.mutations.length, 0);
});
for (const [label, configure] of [
  [
    'multiple revisions',
    (value) => {
      value.mode = 'Multiple';
    },
  ],
  [
    'command override',
    (value) => {
      value.containers[0].command = ['node', 'dist/server.js'];
    },
  ],
  [
    'missing readiness',
    (value) => {
      value.containers[0].probes = [];
    },
  ],
  [
    'short startup window',
    (value) => {
      value.containers[0].probes[1].failureThreshold = 3;
    },
  ],
  [
    'missing private registry',
    (value) => {
      value.registries = [];
    },
  ],
]) {
  test(`rejects ${label} without changing the deployment`, async () => {
    const h = harness(undefined, { configure });
    await assert.rejects(deployAzure(h.config, h.dependencies));
    assert.equal(h.mutations.length, 0);
  });
}
test('enforces one backend replica in the same mutation as the image rollout', async () => {
  const h = harness(undefined, { configure(value) { value.scale = { minReplicas: 0, maxReplicas: 10 }; } });
  await deployAzure(h.config, h.dependencies);
  assert.equal(h.mutations.length, 1);
  const args = h.mutations[0];
  assert.equal(args[args.indexOf('--min-replicas') + 1], '1');
  assert.equal(args[args.indexOf('--max-replicas') + 1], '1');
});
test('does not declare success if Azure did not apply the required replica count', async () => {
  const h = harness(undefined, { ignoreScaleUpdate: true,
    configure(value) { value.scale = { minReplicas: 0, maxReplicas: 10 }; } });
  await assert.rejects(deployAzure(h.config, h.dependencies), /minimum and maximum replicas of one/);
  assert.equal(h.httpCalls.length, 0);
});
for (const options of [
  { oldReady: true },
  { noRevision: true },
  { http: false },
  { revision: { health: 'Unhealthy' } },
  { revision: { containers: [{ name: 'backend', image: 'wrong-image' }] } },
]) {
  test(`does not report rollout success for ${JSON.stringify(options)}`, async () => {
    const h = harness(undefined, options);
    await assert.rejects(deployAzure(h.config, h.dependencies), /did not become ready/);
  });
}
test('a failed migration/revision fails deployment even if the old revision serves HTTP', async () => {
  const h = harness(undefined, { oldReady: true, revision: { provisioning: 'Failed' } });
  await assert.rejects(deployAzure(h.config, h.dependencies), /failed/);
  assert.equal(h.httpCalls.length, 0);
});
for (const overrides of [
  { GITHUB_REF: 'refs/heads/feature' },
  { GITHUB_REPOSITORY: 'someone/fork' },
  { GITHUB_REPOSITORY: 'Ahmed2902/ShopifyBackend' },
  { RELEASE_SHA: 'main' },
  { RELEASE_IMAGE: 'ghcr.io/ahmed2902/metrico-backend:latest' },
  { RELEASE_IMAGE: `ghcr.io/ahmed2902/metrico-frontend:release-${sha}-123456-1` },
  { RELEASE_IMAGE: `ghcr.io/ahmed2902/metrico-backend:azure-release-${sha}-999999-1` },
  { GITHUB_RUN_ATTEMPT: '2' },
  { PUBLICATION_RUN_ATTEMPT: '2' },
  { PUBLICATION_RUN_ATTEMPT: '' },
  { PUBLICATION_RUN_ATTEMPT: '0' },
  { PUBLICATION_RUN_ATTEMPT: 'not-an-attempt' },
  {
    GITHUB_RUN_ATTEMPT: '2',
    PUBLICATION_RUN_ATTEMPT: '1',
    RELEASE_IMAGE: `ghcr.io/ahmed2902/metrico-backend:azure-release-${sha}-999999-1`,
  },
  { AZURE_RESOURCE_GROUP: '' },
  { AZURE_CONTAINER_APP: '' },
  { GITHUB_RUN_ID: 'not-a-run' },
]) {
  test(`rejects an invalid deployment identity/input: ${Object.keys(overrides)}`, () => {
    assert.throws(() => deploymentConfig({ ...environment(), ...overrides }));
  });
}

test('deploys the tested backend after branch housekeeping advanced main', async () => {
  const h = harness(deploymentConfig(environment('backend')));
  let checks = 0;
  h.dependencies.latestMain = async () => {
    checks++;
    return await releaseStillCurrent({
      sha, mainSha: 'b'.repeat(40),
      compare: async () => ({ status: 'ahead', merge_base_commit: { sha },
        files: [{ filename: '.github/workflows/safe-merged-branch-cleanup.yml' }] }),
    }) ? sha : null;
  };
  const result = await deployAzure(h.config, h.dependencies);
  assert.equal(result.revision, h.config.revision);
  assert.equal(h.mutations.length, 1);
  assert.equal(checks, 2);
});

test('a runtime change during preflight supersedes a maintenance-only advance', async () => {
  const h = harness(deploymentConfig(environment('backend')));
  let checks = 0;
  h.dependencies.latestMain = async () => {
    checks++;
    return await releaseStillCurrent({
      sha, mainSha: 'b'.repeat(40),
      compare: async () => ({ status: 'ahead', merge_base_commit: { sha },
        files: [{ filename: checks === 1 ? '.github/workflows/safe-merged-branch-cleanup.yml' : 'src/server.ts' }] }),
    }) ? sha : null;
  };
  assert.deepEqual(await deployAzure(h.config, h.dependencies), { skipped: true });
  assert.deepEqual(h.mutations, []);
});
