import { TOOL_GUIDANCE } from './mcp-tool-guidance.js';

export type StartHereCourierMode = 'none' | 'bosta';

export interface NextStep {
  tool: string;
  question: string;
  when: string;
}

const step = (tool: string, when: string): NextStep => ({ tool, question: TOOL_GUIDANCE[tool]?.answers ?? '', when });

/**
 * Which tools to call next (AHM-222, 10.1). Pure: the courier mode goes in, an ordered list comes out. Courier-only questions
 * are never offered as if they could be answered without a courier; the one courier tool says what connecting adds.
 */
export function nextSteps(courierMode: StartHereCourierMode): NextStep[] {
  const steps: NextStep[] = [
    step('metrico_get_snapshot', 'First, for any broad question such as “how are we doing?” or “what needs attention?”.'),
    step('metrico_get_data_quality', 'Before trusting a number that is Partial, Estimated or Unknown, or when the merchant asks why something looks off.'),
    step('metrico_get_recommendations', 'For “what should I do?” and “why did Metrico flag this?”.'),
    step('metrico_get_commerce', 'For revenue, products, collections, customers and inventory (Shopify is the source of truth).'),
    step('metrico_get_paid_media', 'For Meta, TikTok or Google Ads results. Only providers the plan and the store have connected answer.'),
    step('metrico_get_storefront', 'For visitor behaviour and the funnel from the first-party pixel.'),
    step('metrico_get_attribution', 'For where tracked visits and orders came from; keep it separate from provider-reported conversions.'),
    step('metrico_get_product_ads', 'For how a product performs against the ads that promote it.'),
    step('metrico_get_report', 'For a retrospective comparison with the previous period.'),
    step('metrico_search', 'To turn a name into an id before a detail call.'),
  ];
  steps.splice(
    2,
    0,
    courierMode === 'bosta'
      ? step('metrico_get_delivery', 'For delivery rate, returns, delivery days by region and product, and cash on delivery still with the courier.')
      : {
          tool: 'metrico_get_delivery',
          question: TOOL_GUIDANCE.metrico_get_delivery?.answers ?? '',
          when: 'Only Shopify fulfilment counts are available. Every courier figure says a courier is needed; tell the merchant to connect one rather than estimating.',
        },
  );
  return steps;
}

export const START_HERE_RULES = [
  'Shopify is commerce truth. Provider-reported conversions and first-party pixel evidence are different things; never merge them.',
  'A value that is null has a reason (Unknown, Partial, Estimated, Unavailable, needs a courier). Say the reason; never treat null as zero.',
  'Results are small by design. Use days, page and limit to narrow; a result that was shortened says so.',
  'Metrico is read-only advice. Never claim an action was taken.',
];
