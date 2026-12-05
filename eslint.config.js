import eslint from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'src/generated/**'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // AHM-239: data access belongs in repositories. These service files still import the Prisma
    // client directly; the list only shrinks. Do not add to it.
    files: ['src/modules/**/*.service.ts'],
    ignores: [
      'src/modules/advertising-store/read/canonical-paid-media.read.service.ts',
      'src/modules/advertising-store/scope/advertising-account-scope.service.ts',
      'src/modules/analytics-core/creative-retention/canonical-creative-video-retention.service.ts',
      'src/modules/analytics-core/creative-retention/creative-video-retention.service.ts',
      'src/modules/analytics/advertising-analytics/advertising-daily.read.service.ts',
      'src/modules/analytics/collections/collection-analytics.read.service.ts',
      'src/modules/analytics/collections/collection-detail.read.service.ts',
      'src/modules/analytics/commerce/product-detail-support.service.ts',
      'src/modules/auth/dev/dev-session.service.ts',
      'src/modules/billing/billing-reconciliation.service.ts',
      'src/modules/billing/billing.service.ts',
      'src/modules/commerce/commerce.service.ts',
      'src/modules/conversion-delivery/delivery/conversion-delivery.service.ts',
      'src/modules/conversion-delivery/setup/purchase-test.service.ts',
      'src/modules/conversion-delivery/setup/tracking-test.service.ts',
      'src/modules/conversion-delivery/signals/signal-enrichment.service.ts',
      'src/modules/demo/demo.service.ts',
      'src/modules/geo/geo.service.ts',
      'src/modules/google-ads/google-ads.service.ts',
      'src/modules/google-ads/mapping/google-ads-mapping.service.ts',
      'src/modules/integrations/provider-disconnect.service.ts',
      'src/modules/intelligence/inventory-planning/inventory-planning.service.ts',
      'src/modules/intelligence/recommendations/recommendation-lifecycle.service.ts',
      'src/modules/pixel/behavior/pixel-entity-detail.service.ts',
      'src/modules/shopify/collection/shopify-collection.service.ts',
      'src/modules/shopify/connection/shopify-disconnect.service.ts',
      'src/modules/tiktok/insights/tiktok-insights.service.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/lib/prisma.js'],
              message: 'Services call repositories; Prisma access belongs in a *.repository.ts file.',
            },
          ],
        },
      ],
    },
  },
);
