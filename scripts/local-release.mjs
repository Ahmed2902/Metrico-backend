#!/usr/bin/env node
/**
 * Local release: the CI checks and the Azure deploy, run from your own computer.
 *
 *   node scripts/local-release.mjs verify [--pr 333] [--report]
 *   node scripts/local-release.mjs deploy [--yes]
 *   node scripts/local-release.mjs release [--yes]      (fetch main, verify it, then deploy it)
 *
 * It exists for when GitHub Actions cannot run (no minutes, failed payment). It never merges a pull request.
 * Settings come from `.env.release` (gitignored); copy `deploy/local-release.env.example` to start.
 * See docs/LOCAL_RELEASE.md.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const REPOSITORY = 'Ahmed2902/Metrico-backend';
export const IMAGE_REPOSITORY = 'ghcr.io/ahmed2902/metrico-backend';
const DB_CONTAINER = 'metrico-local-verify-db';
const DB_URL = 'postgresql://postgres:postgres@localhost:5432/shopify_intelligence_test';
/** A pull request that touches any of these also gets the container start-up test, like CI does. */
export const CONTAINER_PATHS = /^(Dockerfile|\.dockerignore|deploy\/|scripts\/|prisma\/|package(-lock)?\.json|tsconfig[^/]*\.json|src\/(server|app|worker|workers|config)[./]|\.github\/workflows\/)/;
const VERIFIED_FILE = '.local-release/verified.json';

// ---------- pure helpers (unit tested) ----------

export function parseArgs(argv) {
  const out = { command: argv[0], pr: null, report: false, yes: false, skipInstall: false, skipAudit: false, skipContainer: false, allowDirty: false };
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--pr') {
      const value = argv[++i];
      if (!/^[1-9]\d{0,6}$/.test(value ?? '')) throw new Error('--pr needs a pull request number.');
      out.pr = Number(value);
    } else if (arg === '--report') out.report = true;
    else if (arg === '--yes') out.yes = true;
    else if (arg === '--skip-install') out.skipInstall = true;
    else if (arg === '--skip-audit') out.skipAudit = true;
    else if (arg === '--skip-container') out.skipContainer = true;
    else if (arg === '--allow-dirty') out.allowDirty = true;
    else throw new Error(`Unknown option ${arg}.`);
  }
  if (!['verify', 'deploy', 'release'].includes(out.command ?? '')) throw new Error('Use: verify, deploy or release.');
  if (out.pr && out.command !== 'verify') throw new Error('--pr is only for verify. Deploying is always the current main.');
  return out;
}

/** A unique, sortable tag per local release: the commit and the time, never reused. */
export function releaseTag(sha, now = new Date()) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('A release needs the full commit SHA.');
  const stamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return `azure-local-${sha.slice(0, 12)}-${stamp}`;
}

export const imageRef = (tag) => `${IMAGE_REPOSITORY}:${tag}`;

export function requireSettings(env, names) {
  const missing = names.filter((name) => !env[name]);
  if (missing.length) throw new Error(`Missing in .env.release: ${missing.join(', ')}`);
  const app = env.AZURE_CONTAINER_APP;
  if (app !== undefined && !/^(?!.*--)[a-z][a-z0-9-]{0,30}[a-z0-9]$/.test(app)) throw new Error('AZURE_CONTAINER_APP is not a valid Container App name.');
}

/**
 * Whether this checkout may be deployed. Only the current main, fully checked, with nothing uncommitted.
 * `verified` is what a successful `verify` recorded for this machine.
 */
export function deployGate({ headSha, originMainSha, dirty, verified }) {
  if (dirty) throw new Error('The working tree has uncommitted changes. Deploy from a clean checkout of main.');
  if (headSha !== originMainSha) throw new Error('This checkout is not the latest origin/main. Run: git checkout main && git pull, then try again.');
  if (!verified || verified.sha !== headSha) throw new Error('This commit has not passed `verify` on this machine. Run `release` (or `verify`) first.');
  return true;
}

/** The ordered steps. Each is { name, run: [command, ...args], env?, when? }. Mirrors .github/workflows/ci.yml. */
export function verifySteps({ skipInstall, skipAudit, container }) {
  const testEnv = { NODE_ENV: 'test', DATABASE_URL: DB_URL, CORS_ORIGIN: 'http://localhost:3000', LOG_LEVEL: 'silent', RUN_DB_TESTS: 'true' };
  const steps = [];
  if (!skipInstall) steps.push({ name: 'Install dependencies', run: ['npm', 'ci', '--no-audit', '--no-fund'] });
  steps.push({
    name: 'Release script tests',
    run: ['node', '--test', 'scripts/require-main-ci.test.mjs', 'scripts/deploy-azure.test.mjs', 'scripts/release-preflight.test.mjs', 'scripts/public-release.test.mjs', 'scripts/monitor.test.mjs', 'scripts/local-release.test.mjs'],
  });
  if (!skipAudit) steps.push({ name: 'Audit production dependencies', run: ['npm', 'audit', '--omit=dev', '--audit-level=high'] });
  steps.push({ name: 'Production build', run: ['npm', 'run', 'build'], env: testEnv });
  steps.push({ name: 'Production start-up guard tests', run: ['node', '--test', 'scripts/production-env.test.mjs', 'scripts/start-production.test.mjs'] });
  steps.push({ name: 'Database: browser roles', db: true });
  steps.push({ name: 'Apply database migrations', run: ['npm', 'run', 'prisma:migrate:deploy'], env: testEnv });
  steps.push({ name: 'Database: backend-only table access', rls: true });
  steps.push({ name: 'Module dependencies', run: ['npm', 'run', 'deps:check'], env: testEnv });
  steps.push({ name: 'Migration drift', run: ['npm', 'run', 'prisma:migrate:check'], env: testEnv });
  steps.push({ name: 'Full check: validate, lint, types, all tests, smoke scripts', run: ['npm', 'run', 'ci'], env: testEnv });
  if (container) {
    steps.push({ name: 'Build the Azure container', run: ['docker', 'build', '--target', 'azure', '-t', 'metrico-backend-azure:ci', '.'] });
    steps.push({ name: 'Container start-up test', startup: true, env: testEnv });
    steps.push({ name: 'Production orchestration files', orchestration: true });
  }
  return steps;
}

export const RLS_SQL = `DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname <> '_prisma_migrations'
      AND (NOT c.relrowsecurity
        OR has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
  ) THEN
    RAISE EXCEPTION 'Application tables must enable RLS and revoke browser-role grants';
  END IF;
END $$;`;

// ---------- side effects ----------

const windows = process.platform === 'win32';
const say = (text) => process.stdout.write(`${text}\n`);

function run(command, args, { env = {}, input, quiet = false, allowFailure = false } = {}) {
  const result = spawnSync(command, args, {
    stdio: quiet ? ['pipe', 'pipe', 'pipe'] : [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
    encoding: 'utf8',
    input,
    shell: windows,
    env: { ...process.env, ...env },
  });
  if (!allowFailure && result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed${quiet && result.stderr ? `:\n${result.stderr.trim()}` : ''}`);
  }
  return result;
}
const out = (command, args) => run(command, args, { quiet: true }).stdout.trim();

function loadSettings() {
  if (!existsSync('.env.release')) throw new Error('Create .env.release first (copy deploy/local-release.env.example).');
  process.loadEnvFile('.env.release');
  return process.env;
}

function startDatabase() {
  run('docker', ['rm', '-f', DB_CONTAINER], { quiet: true, allowFailure: true });
  const started = run('docker', ['run', '-d', '--name', DB_CONTAINER, '-e', 'POSTGRES_USER=postgres', '-e', 'POSTGRES_PASSWORD=postgres', '-e', 'POSTGRES_DB=shopify_intelligence_test', '-p', '5432:5432', 'postgres:17-alpine'], { quiet: true, allowFailure: true });
  if (started.status !== 0) throw new Error(`Could not start the test database. Is Docker running, and is port 5432 free?\n${started.stderr}`);
}
async function waitForDatabase() {
  for (let attempt = 0; attempt < 60; attempt++) {
    const ready = run('docker', ['exec', DB_CONTAINER, 'pg_isready', '-U', 'postgres', '-d', 'shopify_intelligence_test'], { quiet: true, allowFailure: true });
    if (ready.status === 0) return;
    await sleep(1000);
  }
  throw new Error('The test database did not become ready.');
}
const psql = (sql, database = 'shopify_intelligence_test') => run('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1'], { input: sql });
const stopDatabase = () => run('docker', ['rm', '-f', DB_CONTAINER], { quiet: true, allowFailure: true });

async function runStep(step) {
  if (step.db) return psql('CREATE ROLE anon NOLOGIN;\nCREATE ROLE authenticated NOLOGIN;\n');
  if (step.rls) return psql(RLS_SQL);
  if (step.startup) {
    psql("CREATE DATABASE shopify_intelligence_startup_test;\n", 'postgres');
    return run('node', ['scripts/check-azure-startup.mjs'], { env: step.env });
  }
  if (step.orchestration) return validateOrchestration();
  return run(step.run[0], step.run.slice(1), { env: step.env });
}

function validateOrchestration() {
  const created = [];
  for (const [from, to] of [['deploy/backend.env.example', 'deploy/backend.env'], ['deploy/backup.env.example', 'deploy/backup.env']]) {
    if (!existsSync(to)) { copyFileSync(from, to); created.push(to); }
  }
  try {
    run('docker', ['compose', '--env-file', 'deploy/release.env.example', '-f', 'deploy/compose.prod.yaml', '--profile', 'migration', '--profile', 'backup', 'config', '--quiet']);
    run('docker', ['compose', '--env-file', 'deploy/release.env.example', '-f', 'deploy/compose.public.yaml', 'config', '--quiet']);
  } finally {
    for (const file of created) rmSync(file, { force: true });
  }
}

function status(sha, state, description) {
  const result = run('gh', ['api', '-X', 'POST', `repos/${REPOSITORY}/statuses/${sha}`, '-f', `state=${state}`, '-f', 'context=local-verify', '-f', `description=${description}`], { quiet: true, allowFailure: true });
  if (result.status !== 0) say(`Could not post the result to GitHub (is \`gh auth login\` done?): ${result.stderr?.trim()}`);
  else say(`Posted "local-verify: ${state}" on ${sha.slice(0, 12)}. This is not the GitHub "verify" check.`);
}

const isDirty = () => out('git', ['status', '--porcelain']) !== '';

async function verify(options) {
  if (!options.allowDirty && isDirty()) throw new Error('The working tree has uncommitted changes. Commit or stash them, or use --allow-dirty to check them anyway (nothing is recorded as verified then).');
  if (options.pr) {
    run('git', ['fetch', 'origin', `pull/${options.pr}/head:local-pr-${options.pr}`, '--force']);
    run('git', ['checkout', `local-pr-${options.pr}`]);
  }
  const sha = out('git', ['rev-parse', 'HEAD']);
  run('git', ['fetch', 'origin', 'main'], { allowFailure: true, quiet: true });
  const base = out('git', ['merge-base', 'origin/main', 'HEAD']);
  const changed = out('git', ['diff', '--name-only', `${base}...HEAD`]).split('\n').filter(Boolean);
  const onMain = sha === out('git', ['rev-parse', 'origin/main']);
  // Like CI: main always gets the container test; a pull request only when it changes something the container uses.
  const container = !options.skipContainer && (onMain || changed.some((file) => CONTAINER_PATHS.test(file)));
  say(`\nChecking ${sha.slice(0, 12)}${options.pr ? ` (pull request #${options.pr})` : ''}${container ? ', including the container' : ''}.\n`);

  const steps = verifySteps({ skipInstall: options.skipInstall, skipAudit: options.skipAudit, container });
  const started = Date.now();
  startDatabase();
  try {
    await waitForDatabase();
    for (const [index, step] of steps.entries()) {
      say(`\n[${index + 1}/${steps.length}] ${step.name}`);
      const stepStart = Date.now();
      try {
        await runStep(step);
      } catch (error) {
        say(`\nFAILED: ${step.name}\n${error.message}`);
        if (options.report && !options.allowDirty) status(sha, 'failure', `Failed locally at: ${step.name}`.slice(0, 140));
        process.exitCode = 1;
        return;
      }
      say(`    ok (${Math.round((Date.now() - stepStart) / 1000)}s)`);
    }
  } finally {
    stopDatabase();
  }
  say(`\nAll ${steps.length} steps passed in ${Math.round((Date.now() - started) / 60000)} min for ${sha.slice(0, 12)}.`);
  if (options.allowDirty) return say('Not recorded: the working tree had changes.');
  mkdirSync('.local-release', { recursive: true });
  writeFileSync(VERIFIED_FILE, JSON.stringify({ sha, pr: options.pr, at: new Date().toISOString() }, null, 2));
  if (options.report) status(sha, 'success', 'All CI checks passed on the developer machine');
}

async function confirm(question, expected, yes) {
  if (yes) return;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${question}\nType "${expected}" to continue: `)).trim();
  rl.close();
  if (answer !== expected) throw new Error('Cancelled. Nothing was deployed.');
}

async function deploy(options) {
  const env = loadSettings();
  requireSettings(env, ['GHCR_USER', 'GHCR_TOKEN', 'AZURE_RESOURCE_GROUP', 'AZURE_CONTAINER_APP']);
  run('git', ['fetch', 'origin', 'main'], { quiet: true });
  const headSha = out('git', ['rev-parse', 'HEAD']);
  const verified = existsSync(VERIFIED_FILE) ? JSON.parse(readFileSync(VERIFIED_FILE, 'utf8')) : null;
  deployGate({ headSha, originMainSha: out('git', ['rev-parse', 'origin/main']), dirty: isDirty(), verified });

  const group = env.AZURE_RESOURCE_GROUP;
  const app = env.AZURE_CONTAINER_APP;
  if (run('az', ['account', 'show'], { quiet: true, allowFailure: true }).status !== 0) throw new Error('Not signed in to Azure. Run: az login');
  const show = (query) => out('az', ['containerapp', 'show', '-g', group, '-n', app, '--query', query, '-o', 'tsv']);
  const previousImage = show('properties.template.containers[0].image');
  const previousRevision = show('properties.latestReadyRevisionName');
  const host = show('properties.configuration.ingress.fqdn');
  const tag = releaseTag(headSha);
  const image = imageRef(tag);
  say(`\nDeploy ${headSha.slice(0, 12)} to ${app} (${group}).\n  new image:      ${image}\n  current image:  ${previousImage}\n  current revision: ${previousRevision}`);
  await confirm('This changes the live app.', headSha.slice(0, 12), options.yes);

  run('docker', ['build', '--platform', 'linux/amd64', '--target', 'azure', '-t', image, '.']);
  run('docker', ['login', 'ghcr.io', '-u', env.GHCR_USER, '--password-stdin'], { input: env.GHCR_TOKEN });
  run('docker', ['push', image]);
  run('az', ['containerapp', 'update', '-g', group, '-n', app, '--image', image, '--output', 'none']);

  const url = `https://${host}/health/ready`;
  say(`\nWaiting for the new revision (checking ${url}) ...`);
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(10_000);
    const latest = show('properties.latestReadyRevisionName');
    const running = show('properties.template.containers[0].image');
    let healthy = false;
    try {
      healthy = (await fetch(url, { signal: AbortSignal.timeout(8000) })).ok;
    } catch {
      healthy = false;
    }
    if (latest !== previousRevision && running === image && healthy) {
      say(`\nDeployed. Revision ${latest} is ready and healthy.`);
      say(`To go back: az containerapp update -g ${group} -n ${app} --image ${previousImage}`);
      return;
    }
  }
  say(`\nThe new revision did not become ready in 10 minutes. Check Azure → Revisions and logs.`);
  say(`To go back: az containerapp update -g ${group} -n ${app} --image ${previousImage}`);
  process.exitCode = 1;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.command === 'verify') return verify(options);
  if (options.command === 'deploy') return deploy(options);
  // release: the latest main, checked, then deployed.
  if (isDirty()) throw new Error('The working tree has uncommitted changes.');
  run('git', ['checkout', 'main']);
  run('git', ['pull', '--ff-only', 'origin', 'main']);
  await verify({ ...options, report: true });
  if (process.exitCode) return;
  return deploy(options);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    say(`\n${error.message}`);
    process.exitCode = 1;
  });
}
