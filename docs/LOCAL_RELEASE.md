# Check and deploy from your own computer

Use this when GitHub Actions cannot run (no minutes, a failed payment). It runs the same checks as `.github/workflows/ci.yml`, then builds, pushes and deploys the Azure image. **It never merges a pull request.** You merge on GitHub, as before.

> Status: the pure logic (options, tags, the deploy gate, the step order) is unit tested. The full `verify` and `deploy` runs need Docker and Azure and have not been run end to end yet. Do the first run when you can watch it.

## One-time setup

1. Install Docker Desktop, Node 22, the GitHub CLI (`gh auth login`) and the Azure CLI (`az login`, then `az extension add --name containerapp`).
2. Copy `deploy/local-release.env.example` to `.env.release` in the repository root and fill it in. It is gitignored. It holds a GitHub username, a personal access token with `write:packages`, and the Azure resource group and Container App names. These are the same values the GitHub workflow uses.
3. Port 5432 must be free. The test database runs in a temporary container on it, and the container start-up test needs it.

## Check a pull request

```bash
node scripts/local-release.mjs verify --pr 333 --report
```

It fetches the pull request, starts a throwaway Postgres 17, and runs: dependency install, the release-script tests, the dependency audit, the production build, the start-up guard tests, migrations, the browser-role access check, module dependencies, migration drift, then `npm run ci` (validate, lint, types, the whole test suite, the smoke scripts). If the pull request changes the container, deploy files, scripts, Prisma or package files, it also builds the Azure container and runs the migration-first start-up test, like CI does. Unlike CI on a pull request, it runs the **whole** suite, not only changed tests.

`--report` posts a `local-verify` status on the commit. That is a record for the pull request. It is **not** the GitHub `verify` check, so a branch rule that requires `verify` will still not be satisfied.

Useful options: `--skip-install`, `--skip-audit`, `--skip-container`, `--allow-dirty` (checks uncommitted changes and records nothing).

## Deploy

After you have merged on GitHub:

```bash
node scripts/local-release.mjs release
```

This fast-forwards `main`, runs `verify` on it, shows the new and current image and revision, and asks you to type the short commit id before touching anything. Then it builds the `azure` image with a unique tag (`azure-local-<commit>-<time>`), pushes it to GHCR, updates the Container App, and waits until a **new** revision is ready and `/health/ready` answers. Migrations run when the app starts, as in the normal pipeline.

`deploy` alone does only the second half. It refuses unless the checkout is the latest `origin/main`, is clean, and the same commit passed `verify` on this machine.

If the new revision is not ready in 10 minutes, or you want to go back, the script prints the exact command: `az containerapp update -g <group> -n <app> --image <previous image>`. A migration that already ran is not undone.

## What it does not do

- It does not merge, approve or edit pull requests.
- It does not replace the GitHub pipeline once Actions works again. The pipeline has extra checks on the deployed revision (probes, exact tag).
- It does not deploy the frontend yet. The frontend needs its own script with its public build variables.
