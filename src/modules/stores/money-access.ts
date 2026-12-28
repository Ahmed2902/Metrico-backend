/**
 * Who may see money (the product rule, 2026-12-07): a Viewer sees nothing money-related. Revenue, profit, costs, margins, fees,
 * ad spend, return on ad spend, valuation, refunds and discounts are for roles with the `viewMoney` capability.
 *
 * Two layers, because a rule that depends on every new field being remembered will fail:
 *  1. Routes and AI tools that are money by nature refuse a Viewer outright (`requireCapability('viewMoney')`).
 *  2. Everything else is scrubbed on the way out: any field whose name says money becomes `null`, never 0 and never an error.
 *     A reader without the capability gets a missing figure, which the product already shows as "not available".
 * The scrub errs toward hiding. Advisor findings about money are left out for a Viewer, since their whole point is a figure. Any other
 * sentence keeps its words and loses its amounts (`500 EGP` and `EGP 500` read `[hidden]`).
 */
import type { StoreRoleClaim } from '../../types/auth.js';
import { can } from './capabilities.js';

export const canViewMoney = (role: StoreRoleClaim | null | undefined) => can(role, 'viewMoney');

const MONEY_WORD =
  /^(revenues?|sales?|profit(s|ability|able)?|margins?|costs?|cogs|spend(s|ing)?|spent|roas|mer|cpa|cpc|cpm|cpo|cpv|roi|fees?|prices?|priced|amounts?|aov|ltv|refunds?|refunded|discount(s|ed)?|tax(es)?|vat|valuations?|payouts?|budgets?|contribution|shipping|cod|impact|income|earnings?|worth|gmv|turnover|minor|subtotal|loss|losses|money|expenses?|charges?|charged|overcharged?|balances?)$/;
/** A cash section holds counts of shipments too: it keeps its shape and loses its figures. A bare cash number is hidden. */
const CASH_WORD = /^cash$/;
/** Money only when it is the whole name: `netUnits` counts. */
const MONEY_NAME = /^(net|gross)$/;
/** `orderValue` is money and `knownValue` is not, so the word before `value` decides. An unknown word hides it. */
const PLAIN_VALUE_WORD = /^(known|previous|current|new|old|raw|header|cookie|empty|measured|default|option|attribute|property|label|source|state|type|min|max|unit|key|text|id)$/;
const MONEY_TOTAL = /\b(original|net|order|orders|line|item|items|known|charged|pending|recognised|other|grand) total\b/;

function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_\-./]+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/** Does this field name say it holds money? `costCoverage` and `refundedUnits` count: hiding too much is the safe error. */
export function isMoneyKey(key: string): boolean {
  const parts = words(key);
  // `currentSubtotalLineItemsQuantity` counts items.
  if (parts[parts.length - 1] === 'quantity') return false;
  if (parts.some((word) => MONEY_WORD.test(word) || CASH_WORD.test(word))) return true;
  const name = parts.join(' ');
  if (MONEY_NAME.test(name) || MONEY_TOTAL.test(name) || /\bbreak even\b/.test(name)) return true;
  const others = parts.filter((word) => !/^values?$/.test(word));
  return others.length > 0 && others.length < parts.length && !others.every((word) => PLAIN_VALUE_WORD.test(word));
}

const CURRENCIES = Intl.supportedValuesOf('currency').join('|');
/** Currency codes that are also words: `TOP 10 Tee` is a name, so before a number these count only with two decimals. */
const WORD_CODES = 'ALL|CUP|GEL|MOP|PEN|SOS|TOP|TRY';
const MINUS = '[-\u2212]?';
/** `500 EGP`, and `EGP 1,512.80` or `-EGP 3.00` as the app writes it. A code glued to a number (`TOP10`) is a name or a SKU. */
const AMOUNT = new RegExp(
  [
    `${MINUS}\\d[\\d,.]*\\s?(?:${CURRENCIES})\\b`,
    `${MINUS}\\b(?:${WORD_CODES})\\s${MINUS}\\d[\\d,]*\\.\\d{2}(?![\\d\\p{L}])`,
    `${MINUS}\\b(?!(?:${WORD_CODES})\\b)(?:${CURRENCIES})\\s${MINUS}\\d(?:[\\d,.]*\\d)?(?![\\d\\p{L}])`,
  ].join('|'),
  'gu',
);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const CURRENCY_UNIT = /^([A-Z]{3}|currency|money|minor)$/i;
/** Fields that carry the figure when an object names the metric in a sibling field ({ key: 'roas', value: 2.1 }). */
const FIGURE_FIELDS = ['value', 'values', 'knownValue', 'previousValue', 'previousValues', 'measuredValues', 'rawValue', 'current', 'previous', 'comparison', 'delta', 'change', 'total', 'amount', 'min', 'max', 'avg', 'average', 'sum', 'data', 'points'];
const NAMING_FIELDS = ['key', 'metric', 'label', 'series', 'measure', 'name'];

const FINDING_MONEY_RULE = /value|refund|discount|margin|cost|fee|loss|roas|spend|ltv|efficiency|revenue|profit|price|exposure|winner|cash_runs/i;

/** Commerce findings have a category in place of a rule. These three are about sales, refunds and discounts. */
const COMMERCE_MONEY_CATEGORY = /^(SALES|REFUNDS|DISCOUNTS)$/;

/** A Finding about money: a Viewer does not get it, since its title and reasons say the figures in words. */
export function isMoneyFinding(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value.category === 'string' && COMMERCE_MONEY_CATEGORY.test(value.category) && isRecord(value.evidence)) return true;
  if (typeof value.ruleId !== 'string') return false;
  return value.area === 'MONEY' || value.area === 'ADS' || FINDING_MONEY_RULE.test(value.ruleId) || (typeof value.category === 'string' && FINDING_MONEY_RULE.test(value.category));
}

export interface ScrubOptions {
  /** Whole sections to remove wherever they appear, for payloads whose money has no telling name (a report's `commerce`). */
  dropKeys?: ReadonlySet<string>;
}

/** The value as a Viewer may see it. Pure: nothing is changed in place. */
export function scrubMoney(value: unknown, options: ScrubOptions = {}): unknown {
  return scrub(value, options, false);
}

function isCashSection(key: string, item: unknown): boolean {
  const parts = words(key);
  return isRecord(item) && typeof item.toJSON !== 'function' && parts.some((word) => CASH_WORD.test(word)) && !parts.some((word) => MONEY_WORD.test(word));
}

function scrub(value: unknown, options: ScrubOptions, inCash: boolean): unknown {
  if (typeof value === 'string') return value.replace(AMOUNT, '[hidden]');
  if (Array.isArray(value)) return value.filter((item) => !isMoneyFinding(item)).map((item) => scrub(item, options, inCash));
  if (!isRecord(value)) return value;
  // A Date has no fields of its own and a Decimal only internal ones: take what they are sent as, then check that for money too.
  if (typeof value.toJSON === 'function') return scrub(value.toJSON(), options, inCash);

  const namesMoney = NAMING_FIELDS.some((field) => typeof value[field] === 'string' && isMoneyKey(value[field] as string));
  const unit = value.unit ?? value.currency ?? value.currencyCode;
  // A `total` beside a currency is a sum of money, unless the object is a page of rows and it counts them.
  const sum = 'total' in value && !('page' in value || 'items' in value || 'rows' in value);
  // A change in sales split into its causes: `change` and `quantityEffect` are amounts, and only this field says so.
  const salesChange = 'quantityEffect' in value;
  const inMoney = inCash || namesMoney || (typeof unit === 'string' && CURRENCY_UNIT.test(unit) && (sum || 'value' in value || 'amount' in value || 'current' in value));

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (options.dropKeys?.has(key)) out[key] = null;
    else if (isCashSection(key, item)) out[key] = scrub(item, options, true);
    else if (isMoneyKey(key)) out[key] = null;
    else if (salesChange && !isRecord(item) && (key === 'quantityEffect' || FIGURE_FIELDS.includes(key))) out[key] = null;
    else if (inMoney && FIGURE_FIELDS.includes(key)) out[key] = null;
    else out[key] = scrub(item, options, inCash);
  }
  return out;
}
