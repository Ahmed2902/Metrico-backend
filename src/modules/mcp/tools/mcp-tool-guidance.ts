/**
 * What every MCP tool says about itself beyond what it reads (AHM-222, 10.1): which value states a figure can come back in,
 * and what the tool does with and without a courier. The text is appended to the description so an AI client sees it in
 * `tools/list`, and a test checks that no tool is missing it.
 */
export interface ToolGuidance {
  /** Value states this tool can return. */
  states: string;
  /** Courier mode behaviour: with Bosta, and without a courier. */
  courier: string;
  /** The tool's one-line answer, used in the catalogue and in `metrico_start_here`. */
  answers: string;
}

const GENERAL_STATES =
  'A missing figure is null with a reason (Unknown, Partial, Estimated, Unavailable, DATA_NOT_SYNCED); null never means zero.';
const NO_COURIER_USE =
  'Does not read the courier. Works the same with or without a courier connected.';
const SHIPPING_COST =
  'With a courier (Bosta) shipping cost comes from the courier’s reported fees; without one it follows the store’s shipping setting, and an order with no cost source is Unknown, never zero.';

export const TOOL_GUIDANCE: Readonly<Record<string, ToolGuidance>> = {
  metrico_start_here: {
    answers: 'Which tools to call next for this store.',
    states:
      'Courier mode is none or bosta; each next step says whether its data is ready, partial or not connected. Nothing is guessed.',
    courier:
      'Reports courierMode (none or bosta). Without a courier the next steps leave out courier-only questions and say a courier is needed.',
  },
  metrico_get_context: {
    answers: 'Who the store is: identity, currency, timezone, domains, integrations and freshness.',
    states: GENERAL_STATES,
    courier: 'Courier status is not part of this tool; metrico_start_here and metrico_get_delivery report it.',
  },
  metrico_get_snapshot: {
    answers: 'How the whole business is doing across commerce, ads, storefront and recommendations.',
    states: GENERAL_STATES,
    courier: SHIPPING_COST,
  },
  metrico_search: {
    answers: 'Which product, campaign, page or recommendation matches a name or id.',
    states: 'Returns matches only; an entity type the plan cannot read is listed as blocked, not as empty.',
    courier: NO_COURIER_USE,
  },
  metrico_get_commerce: {
    answers: 'Revenue, products, collections, customers and inventory from Shopify.',
    states: GENERAL_STATES,
    courier: SHIPPING_COST,
  },
  metrico_get_paid_media: {
    answers: 'What Meta, TikTok or Google Ads report for campaigns, groups, ads and creatives.',
    states: `${GENERAL_STATES} Provider-reported conversions are not Shopify purchases.`,
    courier: NO_COURIER_USE,
  },
  metrico_get_storefront: {
    answers: 'What visitors did on the storefront (funnel, products, collections, landing pages).',
    states: GENERAL_STATES,
    courier: NO_COURIER_USE,
  },
  metrico_get_attribution: {
    answers: 'Where first-party tracked visits and orders came from.',
    states: GENERAL_STATES,
    courier: NO_COURIER_USE,
  },
  metrico_get_product_ads: {
    answers: 'How each product performs against the ads that promote it.',
    states: `${GENERAL_STATES} Shared or unmapped spend is labelled, never divided across products.`,
    courier: NO_COURIER_USE,
  },
  metrico_get_delivery: {
    answers: 'How orders were fulfilled and delivered: delivery, return and cash-on-delivery outcomes.',
    states:
      'Every courier figure is AVAILABLE (with the sample size), NEEDS_COURIER, COURIER_DATA_PENDING, DATA_NOT_SYNCED or a small-sample label; never zero when unknown.',
    courier:
      'Without a courier, only Shopify fulfilment counts are returned and every courier figure says NEEDS_COURIER. With Bosta, delivery rate, return-to-origin rate, delivery days, regions, products and cash with the courier are filled in.',
  },
  metrico_get_data_quality: {
    answers: 'What makes the store’s numbers less trustworthy right now, and where to fix it.',
    states:
      'Each area has a 0 to 100 trust score or is Unavailable with its reason; money affected is null (Unknown) where it cannot be known.',
    courier:
      'With Bosta, courier drift checks run (unmatched shipments, stuck shipments, missing fees, cash mismatches). Without a courier those checks are not run and are not reported as clean.',
  },
  metrico_get_recommendations: {
    answers: 'What Metrico advises doing next, and the measured rule behind each item.',
    states: `${GENERAL_STATES} No probability or confidence grade is implied.`,
    courier: NO_COURIER_USE,
  },
  metrico_get_decision_settings: {
    answers: 'Which merchant settings shape Metrico’s rules (thresholds, lead times).',
    states: 'Settings are returned as stored; an unset value is null, not a default guess.',
    courier: NO_COURIER_USE,
  },
  metrico_get_report: {
    answers: 'How this period compares with the one before (a retrospective report).',
    states: GENERAL_STATES,
    courier: SHIPPING_COST,
  },
  metrico_get_commerce_knowledge: {
    answers: 'Which automatic Shopify analyses exist and what each cannot show.',
    states: 'A catalogue; it returns no store figures.',
    courier: NO_COURIER_USE,
  },
  metrico_get_commerce_snapshot: {
    answers: 'How Shopify sales are doing against the previous period, without any ad data.',
    states: `${GENERAL_STATES} Readiness says whether each section has enough data.`,
    courier: 'Sales and refunds are Shopify’s. Shipping is excluded from product sales, so no courier is needed.',
  },
  metrico_get_commerce_findings: {
    answers: 'Why Metrico flagged a Shopify finding (measured values and the threshold crossed).',
    states: GENERAL_STATES,
    courier: NO_COURIER_USE,
  },
  metrico_get_sales_changes: {
    answers: 'Which products moved sales up or down, split into units and price or mix.',
    states: GENERAL_STATES,
    courier: NO_COURIER_USE,
  },
  metrico_get_inventory: {
    answers: 'Which variants will run out, and how fast stock moves.',
    states: `${GENERAL_STATES} Supplier lead times and warehouse accuracy are Unknown.`,
    courier: NO_COURIER_USE,
  },
  metrico_get_refunds: {
    answers: 'Which products are refunded most, comparing equally aged sales.',
    states: GENERAL_STATES,
    courier: 'Refunds come from Shopify. A refund is not necessarily a physical return; courier returns are in metrico_get_delivery.',
  },
  metrico_get_discounts: {
    answers: 'How much each product depends on discounts.',
    states: GENERAL_STATES,
    courier: NO_COURIER_USE,
  },
  metrico_get_baskets: {
    answers: 'Which products are bought together.',
    states: `${GENERAL_STATES} Sparse samples are withheld, not shown as zero.`,
    courier: NO_COURIER_USE,
  },
  metrico_get_briefs: {
    answers: 'What the saved weekly business briefs said.',
    states: GENERAL_STATES,
    courier: NO_COURIER_USE,
  },
};

export function describeWithGuidance(name: string, description: string): string {
  const guidance = TOOL_GUIDANCE[name];
  if (!guidance) return description;
  return `${description} Value states: ${guidance.states} Courier: ${guidance.courier}`;
}
