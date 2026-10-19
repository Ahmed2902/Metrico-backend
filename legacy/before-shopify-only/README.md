# Preserved implementation before the Shopify-only pivot

The original advertising modules remain at their existing source paths, with their active routes, workers and merchant screens disconnected. This directory also preserves exact original versions of every tracked file rewritten during the pivot, including route wiring, pixel/browser behavior, MCP tools, billing, public pages and deployment configuration where applicable.

Every archived file has a `.disabled` suffix so TypeScript, Next.js, Prisma, test discovery and extension bundling do not compile, execute, serve or mount it. No live source imports this directory. `manifest.json` records original paths, exact SHA-256 hashes and the original source commit. Existing provider modules, tables and historical migrations outside this directory are retained.

## Future restoration

1. Use the manifest to inspect an original file and compare it with the current source. Remove `.disabled` only when deliberately copying selected behavior back into its original location on a separate branch.
2. Reconcile it with the current commerce, billing, authorization and privacy behavior; do not overwrite the new product wholesale or apply an old migration set to a live database.
3. Explicitly restore the selected provider configuration, consent, credentials and connection authorization before enabling any route or worker. The Shopify-only cutover clears app-held advertising credentials and disables conversion destinations; this source archive does not preserve secrets or undo that data migration.
4. Run current tests and provider-specific checks before releasing reactivated functionality. Preserve the current Shopify-only default until that restoration is separately authorized.

This is an inactive source archive, not a fallback runtime or an automatic feature toggle.
