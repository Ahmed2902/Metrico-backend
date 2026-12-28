import { Router } from 'express';

import { demoDataMiddleware } from '../demo/index.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { analyticsRangeQuerySchema } from '../analytics-core/index.js';
import { requireActiveSubscription } from '../billing/index.js';
import { businessPerformanceService } from './business-performance.service.js';
import { requireCashForecast } from './cash-forecast-switch.js';
import { cashForecastService } from './cash-forecast.service.js';
import { cashBalanceSchema, cashForecastQuerySchema, cashSettingsSchema } from './cash-settings.schema.js';
import { cashSettingsService } from './cash-settings.service.js';
import { costsAndExpensesQuerySchema, costsAndExpensesService } from './costs-and-expenses.service.js';
import { costPerDeliveredOrderService, costPerOrderQuerySchema } from './cost-per-delivered-order.service.js';
import { monthPaceService } from './month-pace.service.js';
import { healthScoreService } from './health-score.service.js';
import { explainQuerySchema, metricExplainService } from './metric-explain.service.js';
import { guardrailsQuerySchema, guardrailsService } from './guardrails.service.js';
import { closeMonthSchema, monthClosingQuerySchema, monthClosingService, reopenMonthSchema } from './month-closing.service.js';
import { moneyQuerySchema, moneyService } from './money.service.js';
import { businessOverviewService, overviewQuerySchema } from './overview.service.js';
import { profitAndLossKeySchema, profitAndLossMonthsQuerySchema, profitAndLossOrdersQuerySchema, profitAndLossQuerySchema, profitAndLossService } from './profit-and-loss.service.js';
import { priceChangesQuerySchema, priceChangesService } from './price-changes.service.js';
import { adVatSchema, productCostVatSchema, vatBackSchema, vatInvoiceParamsSchema, vatInvoiceSchema, vatMonthsQuerySchema, vatQuerySchema, vatService } from './vat.service.js';
import { owedOrdersQuerySchema, paidUpToSchema, whoOwesWhatService } from './who-owes-what.service.js';
import { whatIfQuerySchema, whatIfScenariosSchema, whatIfService } from './what-if.service.js';

export const businessPerformanceRouter = Router({ mergeParams: true });
businessPerformanceRouter.use(requireAuth, requireStoreMembership, requireCapability('viewMoney'), requireActiveSubscription, demoDataMiddleware);

businessPerformanceRouter.get('/', async (req, res) => {
  const range = analyticsRangeQuerySchema.parse(req.query);
  res.json(await businessPerformanceService.read(req.context.storeId!, range));
});

// Money in & out (04.6): gross sales to net profit, grouped by day, week or month, with a comparison period.
businessPerformanceRouter.get('/money', async (req, res) => {
  res.json(await moneyService.read(req.context.storeId!, moneyQuerySchema.parse(req.query)));
});

// Everything the store pays for in one month, in one list: stock, salaries, bills, ads, fees.
businessPerformanceRouter.get('/costs-and-expenses', async (req, res) => {
  res.json(await costsAndExpensesService.read(req.context.storeId!, costsAndExpensesQuerySchema.parse(req.query)));
});

// One month from gross sales to net profit (AHM-325). Behind the store flag `profit-and-loss`.
businessPerformanceRouter.get('/profit-and-loss', async (req, res) => {
  res.json(await profitAndLossService.read(req.context.storeId!, profitAndLossQuerySchema.parse(req.query)));
});

businessPerformanceRouter.get('/profit-and-loss/lines/:key', async (req, res) => {
  const { key } = profitAndLossKeySchema.parse(req.params);
  res.json(await profitAndLossService.detail(req.context.storeId!, key, profitAndLossQuerySchema.parse(req.query)));
});

businessPerformanceRouter.get('/profit-and-loss/months', async (req, res) => {
  res.json(await profitAndLossService.months(req.context.storeId!, profitAndLossMonthsQuerySchema.parse(req.query)));
});

businessPerformanceRouter.get('/profit-and-loss/orders', async (req, res) => {
  res.json(await profitAndLossService.orders(req.context.storeId!, profitAndLossOrdersQuerySchema.parse(req.query)));
});

// Closing a finished month keeps its statement as it was (AHM-330). Behind the store flag `month-closing`.
businessPerformanceRouter.get('/profit-and-loss/closing', async (req, res) => {
  res.json(await monthClosingService.read(req.context.storeId!, monthClosingQuerySchema.parse(req.query)));
});
businessPerformanceRouter.post('/profit-and-loss/closing', requireCapability('editCosts'), async (req, res) => {
  res.status(201).json(await monthClosingService.close(req.context.storeId!, req.context.userId ?? null, closeMonthSchema.parse(req.body)));
});
businessPerformanceRouter.post('/profit-and-loss/closing/reopen', requireCapability('editCosts'), async (req, res) => {
  res.json(await monthClosingService.reopen(req.context.storeId!, req.context.userId ?? null, reopenMonthSchema.parse(req.body)));
});

// Who owes the business money and what the business owes, today (AHM-330). Behind the store flag `who-owes-what`.
businessPerformanceRouter.get('/who-owes-what', async (req, res) => {
  res.json(await whoOwesWhatService.read(req.context.storeId!));
});
businessPerformanceRouter.get('/who-owes-what/orders', async (req, res) => {
  res.json(await whoOwesWhatService.ordersOf(req.context.storeId!, owedOrdersQuerySchema.parse(req.query)));
});
businessPerformanceRouter.put('/who-owes-what/paid-up-to', requireCapability('editCosts'), async (req, res) => {
  res.json(await whoOwesWhatService.markPaidUpTo(req.context.storeId!, req.context.userId ?? null, paidUpToSchema.parse(req.body)));
});

// VAT collected, VAT paid and the difference (AHM-330). Behind the store flag `vat-report`.
businessPerformanceRouter.get('/vat', async (req, res) => {
  res.json(await vatService.read(req.context.storeId!, vatQuerySchema.parse(req.query)));
});
businessPerformanceRouter.get('/vat/months', async (req, res) => {
  res.json(await vatService.months(req.context.storeId!, vatMonthsQuerySchema.parse(req.query)));
});
businessPerformanceRouter.put('/vat/gets-vat-back', requireCapability('editCosts'), async (req, res) => {
  res.json(await vatService.setGetsVatBack(req.context.storeId!, vatBackSchema.parse(req.body)));
});
businessPerformanceRouter.put('/vat/product-costs', requireCapability('editCosts'), async (req, res) => {
  res.json(await vatService.setProductCostVat(req.context.storeId!, productCostVatSchema.parse(req.body)));
});
businessPerformanceRouter.put('/vat/ad-bills', requireCapability('editCosts'), async (req, res) => {
  res.json(await vatService.setAdVat(req.context.storeId!, adVatSchema.parse(req.body)));
});
businessPerformanceRouter.post('/vat/invoices', requireCapability('editCosts'), async (req, res) => {
  const { invoice, created } = await vatService.addInvoice(req.context.storeId!, req.context.userId ?? null, vatInvoiceSchema.parse(req.body));
  res.status(created ? 201 : 200).json(invoice);
});
businessPerformanceRouter.delete('/vat/invoices/:id', requireCapability('editCosts'), async (req, res) => {
  res.json(await vatService.removeInvoice(req.context.storeId!, req.context.userId ?? null, vatInvoiceParamsSchema.parse(req.params).id));
});

// Month-to-date pace: where the month is heading for sales, ad spend and profit (AHM-295).
businessPerformanceRouter.get('/month-pace', async (req, res) => {
  res.json(await monthPaceService.read(req.context.storeId!));
});

// Business health score: five parts, each explained, with a weekly trend (AHM-297).
businessPerformanceRouter.get('/health-score', async (req, res) => {
  res.json(await healthScoreService.read(req.context.storeId!));
});

// "How it adds up": the formula, inputs and what is missing behind one headline number (AHM-289).
businessPerformanceRouter.get('/explain/:metric', async (req, res) => {
  res.json(await metricExplainService.read(req.context.storeId!, explainQuerySchema.parse({ ...req.query, metric: req.params.metric })));
});

// Cost per delivered order (13.6): shipping, COD fees, packaging and return loss divided by delivered orders.
businessPerformanceRouter.get('/cost-per-order', async (req, res) => {
  res.json(await costPerDeliveredOrderService.read(req.context.storeId!, costPerOrderQuerySchema.parse(req.query)));
});

// Break-even "what if" (AHM-296): the store's real per-order numbers with the merchant's changes applied. Nothing is saved.
businessPerformanceRouter.get('/what-if', async (req, res) => {
  res.json(await whatIfService.read(req.context.storeId!, whatIfQuerySchema.parse(req.query)));
});

// Guardrails (AHM-292): the merchant's hard limits from the Brain, checked against real numbers. Advice only.
businessPerformanceRouter.get('/guardrails', async (req, res) => {
  res.json(await guardrailsService.read(req.context.storeId!, guardrailsQuerySchema.parse(req.query)));
});

// Price change results: sales and profit before and after each price change, with what else moved.
businessPerformanceRouter.get('/price-changes', async (req, res) => {
  res.json(await priceChangesService.read(req.context.storeId!, priceChangesQuerySchema.parse(req.query)));
});

// Several what-if scenarios against one baseline, for the ROAS scenarios table. Nothing is saved.
businessPerformanceRouter.post('/what-if/scenarios', async (req, res) => {
  res.json(await whatIfService.readScenarios(req.context.storeId!, analyticsRangeQuerySchema.parse(req.query), whatIfScenariosSchema.parse(req.body).scenarios));
});

// Business Overview extras: profit breakdown lines, margin warning, KPI series, RTO by city, month so far, what ad platforms claim.
businessPerformanceRouter.get('/overview', async (req, res) => {
  res.json(await businessOverviewService.read(req.context.storeId!, overviewQuerySchema.parse(req.query)));
});

// Cash forecast, hidden unless the store flag is on: money in and out per week, from the merchant's own balance and payout delays. The settings and balances are Metrico records.
businessPerformanceRouter.get('/cash-forecast', async (req, res) => {
  await requireCashForecast(req.context.storeId!);
  res.json(await cashForecastService.read(req.context.storeId!, cashForecastQuerySchema.parse(req.query)));
});
businessPerformanceRouter.get('/cash-settings', async (req, res) => {
  res.json(await cashSettingsService.settings(req.context.storeId!));
});
businessPerformanceRouter.put('/cash-settings', requireCapability('editCosts'), async (req, res) => {
  res.json(await cashSettingsService.saveSettings(req.context.storeId!, req.context.userId ?? null, cashSettingsSchema.parse(req.body)));
});
businessPerformanceRouter.get('/cash-balances', async (req, res) => {
  res.json(await cashSettingsService.balances(req.context.storeId!));
});
businessPerformanceRouter.post('/cash-balances', requireCapability('editCosts'), async (req, res) => {
  res.status(201).json(await cashSettingsService.addBalance(req.context.storeId!, req.context.userId ?? null, cashBalanceSchema.parse(req.body)));
});
