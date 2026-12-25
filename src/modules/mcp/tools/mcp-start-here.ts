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
 * are never offered as if they could be answered without a courier; the one courier tool says what connecting adds. A tool for a part
 * of Metrico the store has not switched on is not offered.
 */
export function nextSteps(courierMode: StartHereCourierMode, on: { expenses?: boolean; cashForecast?: boolean } = {}): NextStep[] {
  const steps: NextStep[] = [
    { tool: 'metrico_get_daily_brief', question: 'The one-page start of the day: headline numbers, what needs attention, top recommendations, month pace, health and decisions due.', when: 'First, for “how are we doing?” or “what should I do today?”.' },
    { tool: 'metrico_get_action_queue', question: 'One ranked to-do list: recommendations, operational problems, restocks and decisions due for a result check.', when: 'For “what should I do next?”.' },
    { tool: 'metrico_get_changes', question: 'What moved against the previous period, with the drivers ranked.', when: 'For “what changed and why?”.' },
    { tool: 'metrico_get_verdicts', question: 'Scale, keep or cut for each ad campaign (Meta, TikTok, Google Ads) and a plain verdict for each product.', when: 'For “which campaigns should I scale or cut?” and “which products need attention?”.' },
    { tool: 'metrico_get_forecast', question: 'Where the month is heading and which products will run out of stock.', when: 'For pacing, targets and restock timing.' },
    { tool: 'metrico_get_benchmarks', question: 'How this period compares with the store’s own history and goals, and the best and worst campaigns.', when: 'For “is this good?”, judged only against the store’s own numbers.' },
    { tool: 'metrico_memory_list', question: 'What Metrico remembers: facts, preferences, decisions and their outcomes.', when: 'At the start of a conversation and before recommending anything; save new decisions with metrico_memory_save.' },
    step('metrico_get_snapshot', 'First, for any broad question such as “how are we doing?” or “what needs attention?”.'),
    step('metrico_get_data_quality', 'Before trusting a number that is Partial, Estimated or Unknown, or when the merchant asks why something looks off.'),
    step('metrico_get_recommendations', 'For “what should I do?” and “why did Metrico flag this?”.'),
    step('metrico_get_commerce', 'For revenue, products, collections, customers and inventory (Shopify is the source of truth).'),
    step('metrico_get_price_changes', 'For “did my price change work?”. Report what happened after the change, never that the price caused it.'),
    step('metrico_get_paid_media', 'For Meta, TikTok or Google Ads results. Only providers the plan and the store have connected answer.'),
    step('metrico_get_storefront', 'For visitor behaviour and the funnel from the first-party pixel.'),
    step('metrico_get_attribution', 'For where tracked visits and orders came from; keep it separate from provider-reported conversions.'),
    step('metrico_get_product_ads', 'For how a product performs against the ads that promote it.'),
    ...(on.cashForecast ? [step('metrico_get_cash_forecast', 'For “will I run out of cash?” and “can I afford to restock and still run my ads?”, week by week.')] : []),
    ...(on.expenses ? [step('metrico_get_expenses', 'For “what do we pay for salaries and rent?” and “what is still to pay this month?”. Totals per group and department only.')] : []),
    step('metrico_get_buying_plan', 'For “what should I order, from whom, by when and what will it cost?” and what is owed to suppliers soon.'),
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
