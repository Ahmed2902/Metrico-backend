/**
 * What moved ROAS between two periods (AHM-306).
 *
 * ROAS = purchaseValue / spend = (1000 / CPM) × click rate × click-to-purchase rate × order value, where
 *   click rate = clicks / impressions, click-to-purchase = purchases / clicks, order value = purchaseValue / purchases.
 * Taking logs turns the product into a sum, so each factor's share of ln(ROAS now / ROAS before) adds up to 100%.
 * A factor the platform does not report, or a period with no spend, is never 0: the result says why there is no split.
 */
export type RoasDriverKey = 'cpm' | 'clickRate' | 'clickToPurchase' | 'orderValue';

export interface RoasDriver {
  key: RoasDriverKey;
  /** Factor value in each period (CPM is shown as money per 1000 impressions, the others as ratios). */
  current: number;
  previous: number;
  /** Signed contribution to the ROAS change, in ROAS points (adds up to roasChange). */
  contribution: number;
  /** Share of the total change, in percent. Adds up to 100 (within rounding). Negative when it worked against the move. */
  sharePercent: number;
}

export type RoasDriversResult =
  | { status: 'OK'; roas: { current: number; previous: number }; roasChange: number; drivers: RoasDriver[]; biggest: RoasDriverKey }
  | { status: 'NOTHING_TO_COMPARE'; reason: 'NO_PREVIOUS_SPEND' | 'NO_CURRENT_SPEND' | 'NO_CHANGE' }
  | { status: 'NOT_AVAILABLE'; reason: 'PURCHASES_NOT_REPORTED' | 'NO_CLICKS' | 'NO_PURCHASES' };

/** What a platform reports for one period. Fields it does not report are null, never 0. */
export interface RoasInputs {
  sourceRows: number;
  spend: number | null;
  impressions: number | null;
  clicks: number | null;
  purchases: number | null;
  purchaseValue: number | null;
}

interface Factors {
  cpm: number;
  clickRate: number;
  clickToPurchase: number;
  orderValue: number;
  roas: number;
}

function factors(m: RoasInputs): Factors | 'PURCHASES_NOT_REPORTED' | 'NO_CLICKS' | 'NO_PURCHASES' {
  if (m.purchases === null || m.purchaseValue === null) return 'PURCHASES_NOT_REPORTED';
  if (m.spend === null || m.clicks === null || m.impressions === null || m.clicks <= 0 || m.impressions <= 0) return 'NO_CLICKS';
  if (m.purchases <= 0 || m.purchaseValue <= 0) return 'NO_PURCHASES';
  return {
    cpm: (m.spend / m.impressions) * 1000,
    clickRate: m.clicks / m.impressions,
    clickToPurchase: m.purchases / m.clicks,
    orderValue: m.purchaseValue / m.purchases,
    roas: m.purchaseValue / m.spend,
  };
}

export function roasDrivers(current: RoasInputs, previous: RoasInputs): RoasDriversResult {
  if (previous.sourceRows === 0 || (previous.spend ?? 0) <= 0) return { status: 'NOTHING_TO_COMPARE', reason: 'NO_PREVIOUS_SPEND' };
  if (current.sourceRows === 0 || (current.spend ?? 0) <= 0) return { status: 'NOTHING_TO_COMPARE', reason: 'NO_CURRENT_SPEND' };
  const now = factors(current);
  if (typeof now === 'string') return { status: 'NOT_AVAILABLE', reason: now };
  const before = factors(previous);
  if (typeof before === 'string') return { status: 'NOT_AVAILABLE', reason: before };

  const totalLog = Math.log(now.roas / before.roas);
  if (Math.abs(totalLog) < 1e-9) return { status: 'NOTHING_TO_COMPARE', reason: 'NO_CHANGE' };
  const roasChange = now.roas - before.roas;

  // Cost per 1000 impressions works against ROAS, so its log change enters with the opposite sign.
  const logOf = (key: RoasDriverKey) =>
    (key === 'cpm' ? -1 : 1) * Math.log(now[key] / before[key]);
  const keys: RoasDriverKey[] = ['cpm', 'clickRate', 'clickToPurchase', 'orderValue'];
  const drivers: RoasDriver[] = keys.map((key) => {
    const share = logOf(key) / totalLog;
    return {
      key,
      current: now[key],
      previous: before[key],
      contribution: share * roasChange,
      sharePercent: share * 100,
    };
  });
  const biggest = [...drivers].sort((a, b) => Math.abs(b.sharePercent) - Math.abs(a.sharePercent))[0]!.key;
  return {
    status: 'OK',
    roas: { current: now.roas, previous: before.roas },
    roasChange,
    drivers,
    biggest,
  };
}
