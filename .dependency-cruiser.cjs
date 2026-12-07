/**
 * Module dependency rules (AHM-239). Run with `npm run deps:check`.
 * Every rule is an error; CI runs this check (AHM-239).
 *
 * Layers, lowest first. A layer never imports a higher one.
 */
const layers = [
  { name: 'platform', modules: ['auth', 'billing', 'stores', 'feature-flags', 'usage-budget', 'sync-health', 'integrations', 'ad-connections', 'meta-beta-access', 'tracking-core', 'advertising-store', 'demo', 'regions'] },
  { name: 'providers', modules: ['shopify', 'meta', 'tiktok', 'google-ads', 'bosta'] },
  { name: 'domain', modules: ['commerce', 'analytics-core', 'advertising', 'intelligence', 'pixel', 'conversion-delivery', 'reconciliation', 'fx', 'geo', 'costs'] },
  { name: 'interfaces', modules: ['mcp', 'analytics', 'business-performance', 'business-knowledge', 'customers', 'creatives', 'ads', 'delivery-health', 'storefront'] },
  { name: 'interfaces', modules: ['mcp', 'analytics', 'business-performance', 'business-knowledge', 'customers', 'creatives', 'ads', 'delivery-health'] },
  { name: 'interfaces', modules: ['mcp', 'analytics', 'business-performance', 'business-knowledge', 'customers', 'creatives', 'ads'] },
  { name: 'interfaces', modules: ['mcp', 'analytics', 'business-performance', 'business-knowledge', 'customers', 'creatives'] },
  { name: 'interfaces', modules: ['mcp', 'analytics', 'business-performance', 'business-knowledge', 'customers'] },
  { name: 'domain', modules: ['commerce', 'analytics-core', 'advertising', 'intelligence', 'pixel', 'conversion-delivery', 'reconciliation', 'fx', 'geo', 'delivery', 'shipments', 'costs'] },
  { name: 'interfaces', modules: ['mcp', 'analytics', 'business-performance', 'business-knowledge'] },
];

const forbiddenLayerRules = layers.slice(0, -1).map((layer, index) => {
  const higher = layers.slice(index + 1).flatMap((l) => l.modules);
  return {
    name: `layer-${layer.name}-imports-no-higher-layer`,
    comment: `${layer.name} modules must not import ${layers.slice(index + 1).map((l) => l.name).join(', ')} modules.`,
    severity: 'error',
    from: { path: `^src/modules/(${layer.modules.join('|')})/` },
    to: { path: `^src/modules/(${higher.join('|')})/` },
  };
});

module.exports = {
  forbidden: [
    {
      name: 'no-circular-modules',
      comment: 'Modules (collapsed to their top folder) must not depend on each other in a cycle.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-deep-cross-module-imports',
      comment: 'Other modules import only from modules/<name>/index.ts, never from deep files.',
      severity: 'error',
      from: { path: '^src/modules/([^/]+)/' },
      to: {
        path: '^src/modules/[^/]+/',
        pathNot: ['^src/modules/$1/', '^src/modules/[^/]+/index\\.ts$'],
      },
    },
    {
      name: 'lib-imports-no-module',
      comment: 'Shared helpers in src/lib must not import a domain module.',
      severity: 'error',
      from: { path: '^src/lib/' },
      to: { path: '^src/modules/' },
    },
    ...forbiddenLayerRules,
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    doNotFollow: { path: 'node_modules|src/generated' },
    exclude: { path: 'src/generated' },
    tsPreCompilationDeps: false,
    enhancedResolveOptions: { extensions: ['.ts', '.js'], mainFields: ['main'], conditionNames: ['import', 'require', 'node', 'default'] },
  },
};
