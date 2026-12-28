/**
 * "Right now" board of open shipments, whatever their ship date (AHM-312). Pure: shipments and a clock go in, groups come out.
 *
 * Groups come from Metrico's normalised statuses only. Bosta's finer states ("on hold", "back at the warehouse") are not
 * separable until a real Bosta account confirms them (AHM-204), so they are not guessed:
 *   WAITING_ON_YOU   EXCEPTION            the courier needs a decision
 *   OUT_FOR_DELIVERY OUT_FOR_DELIVERY
 *   IN_TRANSIT       IN_TRANSIT
 *   NOT_PICKED_UP    CREATED
 *   COMING_BACK      RETURN_IN_PROGRESS
 * Delivered, returned, cancelled and failed shipments never appear. Cash collections carry no goods and are left out. Cash at
 * stake is the cash on delivery of the shipments in a group; a shipment with no amount is counted, not added as 0. A parcel coming back
 * brings no cash, a known 0.
 */
export const RIGHT_NOW_GROUPS = ['WAITING_ON_YOU', 'OUT_FOR_DELIVERY', 'IN_TRANSIT', 'NOT_PICKED_UP', 'COMING_BACK'] as const;
export type RightNowGroup = (typeof RIGHT_NOW_GROUPS)[number];

const STATUS_GROUP: Record<string, RightNowGroup> = {
  EXCEPTION: 'WAITING_ON_YOU',
  OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY',
  IN_TRANSIT: 'IN_TRANSIT',
  CREATED: 'NOT_PICKED_UP',
  RETURN_IN_PROGRESS: 'COMING_BACK',
};

/** A group is flagged when its oldest shipment has been in the state longer than this many days. */
export const OLD_AFTER_DAYS: Record<RightNowGroup, number> = { WAITING_ON_YOU: 1, OUT_FOR_DELIVERY: 2, IN_TRANSIT: 7, NOT_PICKED_UP: 3, COMING_BACK: 10 };

export const GROUP_TEXT: Record<RightNowGroup, { label: string; hint: string }> = {
  WAITING_ON_YOU: { label: 'Waiting on you', hint: 'The courier needs a decision, such as reschedule or return. Decide it in the courier dashboard; Metrico does not act in Bosta.' },
  OUT_FOR_DELIVERY: { label: 'Out for delivery', hint: 'With a driver today.' },
  IN_TRANSIT: { label: 'In transit', hint: 'On the way between hubs.' },
  NOT_PICKED_UP: { label: 'Not picked up yet', hint: 'Created, waiting for the courier to collect it.' },
  COMING_BACK: { label: 'Coming back', hint: 'On the way back to you.' },
};

export interface RightNowShipment {
  status: string;
  kind: string;
  statusSince: Date;
  codAmount: number | null;
  currencyCode: string | null;
}

const DAY = 86_400_000;
const round = (value: number) => Math.round(value * 100) / 100;

export function rightNowBoard(shipments: readonly RightNowShipment[], now: Date) {
  const groups = RIGHT_NOW_GROUPS.map((group) => {
    const members = shipments.filter((s) => s.kind !== 'CASH_COLLECTION' && STATUS_GROUP[s.status] === group).map((s) => (group === 'COMING_BACK' ? { ...s, codAmount: 0, currencyCode: null } : s));
    const ages = members.map((s) => Math.max(0, Math.floor((now.getTime() - s.statusSince.getTime()) / DAY)));
    const withCash = members.filter((s) => s.codAmount !== null);
    const limit = OLD_AFTER_DAYS[group];
    return {
      group,
      ...GROUP_TEXT[group],
      count: members.length,
      oldestDays: ages.length > 0 ? Math.max(...ages) : null,
      olderThanLimit: ages.filter((age) => age > limit).length,
      olderThanDays: limit,
      cashToCollect: { amount: round(withCash.reduce((s, m) => s + (m.codAmount ?? 0), 0)), shipmentsWithAmount: withCash.length, shipmentsWithoutAmount: members.length - withCash.length, currency: withCash.find((m) => m.currencyCode)?.currencyCode ?? null },
    };
  });
  return { groups, open: groups.reduce((s, g) => s + g.count, 0) };
}
