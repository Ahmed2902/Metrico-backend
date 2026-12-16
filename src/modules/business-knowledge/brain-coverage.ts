/**
 * Business Brain coverage and "questions only you can answer" (AHM-291). Pure: fixed rules over the Brain and product-cost
 * coverage. No AI generation. Answering a question removes it and raises the score.
 *
 * Score = topics filled / topics, each topic equal. The cost topic counts as the share of stock units whose cost is known,
 * so it fills gradually. Questions are ranked by `weight`, a fixed estimate of how much advice the answer unlocks; the cost
 * question's weight grows with the units still missing a cost.
 */
export interface BrainSectionValues {
  BRAND_VOICE?: { voice?: string; tone?: string };
  GOALS?: { targetMarginPercent?: number | null; targetRoas?: number | null; monthlyRevenueTarget?: number | null };
  RULES?: { items?: unknown[] };
  SEASONALITY?: { items?: unknown[] };
  COMPETITORS?: { items?: unknown[] };
  AD_POLICY?: { approvedClaims?: unknown[] };
  PERSONAS?: { items?: unknown[] };
  PRODUCT_FACTS?: { items?: unknown[] };
}

export interface CostCoverageInput {
  /** Share of stock units whose cost is known, 0..1. Null when there is no stock to judge. */
  unitCoverage: number | null;
  unitsUnknownCost: number;
}

export type BrainTopic = 'BRAND_VOICE' | 'TARGET_MARGIN' | 'TARGET_ROAS' | 'MONTHLY_TARGET' | 'RULES' | 'SEASONALITY' | 'COMPETITORS' | 'APPROVED_CLAIMS' | 'PERSONAS' | 'PRODUCT_FACTS' | 'PRODUCT_COSTS';

export interface BrainQuestion {
  topic: BrainTopic;
  question: string;
  /** What answering it unlocks, in the merchant's terms. */
  unlocks: string;
  /** Brain section to open (or `COSTS` for product costs). */
  where: string;
  weight: number;
}

export interface BrainCoverage {
  /** 0..100, whole percent. */
  score: number;
  topics: number;
  filled: number;
  /** Each topic with how complete it is, 0..1. Product costs may be partial. */
  items: Array<{ topic: BrainTopic; filled: number }>;
  questions: BrainQuestion[];
  /** One line for Home. */
  summary: string;
  /** Cost coverage could not be judged (no stock yet); the cost topic is left out of the score. */
  costsNotJudged: boolean;
}

const has = (items: unknown[] | undefined) => (items?.length ?? 0) > 0;
const text = (value: string | undefined) => (value?.trim().length ?? 0) > 0;
const set = (value: number | null | undefined) => value !== null && value !== undefined;
const COST_OK = 0.9;

export function brainCoverage(sections: BrainSectionValues, costs: CostCoverageInput | null): BrainCoverage {
  const items: Array<{ topic: BrainTopic; filled: number }> = [
    { topic: 'BRAND_VOICE', filled: text(sections.BRAND_VOICE?.voice) || text(sections.BRAND_VOICE?.tone) ? 1 : 0 },
    { topic: 'TARGET_MARGIN', filled: set(sections.GOALS?.targetMarginPercent) ? 1 : 0 },
    { topic: 'TARGET_ROAS', filled: set(sections.GOALS?.targetRoas) ? 1 : 0 },
    { topic: 'MONTHLY_TARGET', filled: set(sections.GOALS?.monthlyRevenueTarget) ? 1 : 0 },
    { topic: 'RULES', filled: has(sections.RULES?.items) ? 1 : 0 },
    { topic: 'SEASONALITY', filled: has(sections.SEASONALITY?.items) ? 1 : 0 },
    { topic: 'COMPETITORS', filled: has(sections.COMPETITORS?.items) ? 1 : 0 },
    { topic: 'APPROVED_CLAIMS', filled: has(sections.AD_POLICY?.approvedClaims) ? 1 : 0 },
    { topic: 'PERSONAS', filled: has(sections.PERSONAS?.items) ? 1 : 0 },
    { topic: 'PRODUCT_FACTS', filled: has(sections.PRODUCT_FACTS?.items) ? 1 : 0 },
  ];
  const costsNotJudged = !costs || costs.unitCoverage === null;
  if (!costsNotJudged) items.push({ topic: 'PRODUCT_COSTS', filled: Math.min(1, costs!.unitCoverage!) });

  const open = (topic: BrainTopic) => (items.find((i) => i.topic === topic)?.filled ?? 1) < 1;
  const questions: BrainQuestion[] = [];
  const ask = (q: BrainQuestion) => open(q.topic) && questions.push(q);
  if (!costsNotJudged && costs!.unitCoverage! < COST_OK) {
    const n = costs!.unitsUnknownCost;
    questions.push({
      topic: 'PRODUCT_COSTS',
      question: `Add product cost for the ${n} unit${n === 1 ? '' : 's'} in stock that have none.`,
      unlocks: 'Break-even ROAS per campaign, profit per product and an accurate stock value.',
      where: 'COSTS',
      weight: 80 + Math.min(15, Math.floor(n / 50)),
    });
  }
  ask({ topic: 'TARGET_MARGIN', question: 'Set a target margin.', unlocks: 'The Advisor can rank findings by how far each is from your goal.', where: 'GOALS', weight: 60 });
  ask({ topic: 'TARGET_ROAS', question: 'Set a target ROAS.', unlocks: 'Campaigns below your target are flagged, and Scale or Stop advice uses your number.', where: 'GOALS', weight: 55 });
  ask({ topic: 'MONTHLY_TARGET', question: 'Set a monthly revenue target.', unlocks: 'Home shows whether this month is on pace for your target.', where: 'GOALS', weight: 40 });
  ask({ topic: 'SEASONALITY', question: 'Add your busy and slow seasons.', unlocks: 'Stock and ad advice stops treating a seasonal spike or dip as a trend.', where: 'SEASONALITY', weight: 35 });
  ask({ topic: 'APPROVED_CLAIMS', question: 'Add the claims your ads may make.', unlocks: 'Ad copy checks can tell an approved claim from a risky one.', where: 'AD_POLICY', weight: 30 });
  ask({ topic: 'PRODUCT_FACTS', question: 'Add facts for your hero products.', unlocks: 'The connected AI can describe your products without guessing.', where: 'PRODUCT_FACTS', weight: 25 });
  ask({ topic: 'RULES', question: 'Write down the rules you always follow.', unlocks: 'Advice respects your rules, such as never discounting a hero product.', where: 'RULES', weight: 22 });
  ask({ topic: 'COMPETITORS', question: 'Add the competitors you watch.', unlocks: 'Pricing and positioning advice can compare against them.', where: 'COMPETITORS', weight: 15 });
  ask({ topic: 'PERSONAS', question: 'Describe your typical customers.', unlocks: 'Creative and audience advice fits who actually buys.', where: 'PERSONAS', weight: 12 });
  ask({ topic: 'BRAND_VOICE', question: 'Describe your brand voice.', unlocks: 'Drafted ad copy sounds like you.', where: 'BRAND_VOICE', weight: 10 });
  questions.sort((a, b) => b.weight - a.weight);

  const total = items.reduce((sum, i) => sum + i.filled, 0);
  const score = Math.round((total / items.length) * 100);
  const q = questions.length;
  return {
    score,
    topics: items.length,
    filled: items.filter((i) => i.filled >= 1).length,
    items,
    questions,
    summary: `Brain ${score}% complete${q > 0 ? `, ${q} question${q === 1 ? '' : 's'}` : ''}`,
    costsNotJudged,
  };
}
