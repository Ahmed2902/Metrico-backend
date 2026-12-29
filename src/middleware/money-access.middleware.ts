import type { RequestHandler } from 'express';

import { canViewMoney, scrubMoney } from '../modules/stores/money-access.js';

/** The sections of a report that are about money: they have no field names a scrub can rely on. The last six are its sheets (`SHEET_SECTIONS` in modules/reports). */
const REPORT_MONEY_SECTIONS: ReadonlySet<string> = new Set(['money', 'commerce', 'profitAndLoss', 'adsReport', 'stockReport', 'productReport', 'customerReport', 'monthCosts', 'owedMoney']);

/**
 * Removes money from every JSON answer under a store for a role without `viewMoney` (a Viewer). It decides when the answer is
 * sent, after store membership has set the role, so a route that forgets to ask for the capability still cannot leak.
 */
export const restrictMoneyResponse: RequestHandler = (req, res, next) => {
  const json = res.json.bind(res);
  res.json = ((body: unknown) => {
    const role = req.context.role;
    if (!role || canViewMoney(role)) return json(body);
    res.setHeader('X-Metrico-Money-Restricted', '1');
    return json(scrubMoney(body, { dropKeys: /\/reports(\/|$)/.test(req.originalUrl.split('?')[0] ?? '') ? REPORT_MONEY_SECTIONS : undefined }));
  }) as typeof res.json;
  next();
};
