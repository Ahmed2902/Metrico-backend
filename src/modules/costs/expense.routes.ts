import { Router, type RequestHandler } from 'express';
import { z } from 'zod';

import { requireCapability } from '../../middleware/store.middleware.js';
import { expenseGroupsService } from './expense-groups.service.js';
import {
  departmentCreateSchema,
  expenseChangeSchema,
  expenseCreateSchema,
  expenseEndSchema,
  expenseListQuerySchema,
  expensePaidSchema,
  expenseParamsSchema,
  expensePatchSchema,
  expensePaymentParamsSchema,
  expensePreviewSchema,
  groupCreateSchema,
  labelPatchSchema,
  monthQuerySchema,
  paymentChangeSchema,
  paymentDaySchema,
  paymentListQuerySchema,
} from './expense.schema.js';
import { expenseService } from './expense.service.js';
import { insuranceQuerySchema, salaryChangeSchema, salaryCreateSchema, salaryEndSchema, salaryPreviewSchema } from './salary.js';
import { salaryService } from './salary.service.js';
import { costKeyParamsSchema } from './operating-cost.schema.js';

const write = requireCapability('editCosts');
const switchedOn: RequestHandler = async (req, _res, next) => {
  await expenseService.requireEnabled(req.context.storeId!);
  next();
};

// Inside the cost router: signed in, member of the store, active plan and allowed to see money. Writes need `editCosts`.
export const expenseRouter = Router({ mergeParams: true });
expenseRouter.use(['/expenses', '/expense-groups', '/expense-departments', '/fixed/:costKey/payment-day', '/salaries'], switchedOn);

expenseRouter.get('/expenses', async (req, res) => {
  res.json(await expenseService.list(req.context.storeId!, expenseListQuerySchema.parse(req.query)));
});
// Saves nothing, so whoever may see money may call it, also on demo data.
expenseRouter.post('/expenses/preview', async (req, res) => {
  res.json(await expenseService.preview(req.context.storeId!, expensePreviewSchema.parse(req.body)));
});
expenseRouter.get('/expenses/payments', async (req, res) => {
  res.json(await expenseService.payments(req.context.storeId!, paymentListQuerySchema.parse(req.query)));
});
expenseRouter.get('/expenses/month', async (req, res) => {
  res.json(await expenseService.month(req.context.storeId!, monthQuerySchema.parse(req.query).month));
});
expenseRouter.post('/expenses', write, async (req, res) => {
  const { created, expense } = await expenseService.create(req.context.storeId!, req.context.userId ?? null, expenseCreateSchema.parse(req.body));
  res.status(created ? 201 : 200).json(expense);
});
expenseRouter.get('/expenses/:id', async (req, res) => {
  res.json(await expenseService.read(req.context.storeId!, expenseParamsSchema.parse(req.params).id));
});
expenseRouter.patch('/expenses/:id', write, async (req, res) => {
  res.json(await expenseService.patch(req.context.storeId!, req.context.userId ?? null, expenseParamsSchema.parse(req.params).id, expensePatchSchema.parse(req.body)));
});
expenseRouter.delete('/expenses/:id', write, async (req, res) => {
  res.json(await expenseService.remove(req.context.storeId!, req.context.userId ?? null, expenseParamsSchema.parse(req.params).id));
});
expenseRouter.post('/expenses/:id/changes', write, async (req, res) => {
  res.json(await expenseService.changePlan(req.context.storeId!, req.context.userId ?? null, expenseParamsSchema.parse(req.params).id, expenseChangeSchema.parse(req.body)));
});
expenseRouter.get('/expenses/:id/end', async (req, res) => {
  res.json(await expenseService.endCheck(req.context.storeId!, expenseParamsSchema.parse(req.params).id, expenseEndSchema.parse({ endDate: req.query.endDate }).endDate));
});
expenseRouter.post('/expenses/:id/end', write, async (req, res) => {
  res.json(await expenseService.end(req.context.storeId!, req.context.userId ?? null, expenseParamsSchema.parse(req.params).id, expenseEndSchema.parse(req.body).endDate));
});
expenseRouter.get('/expenses/:id/removal', async (req, res) => {
  res.json(await expenseService.removal(req.context.storeId!, expenseParamsSchema.parse(req.params).id));
});
expenseRouter.put('/expenses/:id/payments/:periodStart', write, async (req, res) => {
  const { id, periodStart } = expensePaymentParamsSchema.parse(req.params);
  res.json(await expenseService.changePayment(req.context.storeId!, req.context.userId ?? null, id, periodStart, paymentChangeSchema.parse(req.body)));
});
expenseRouter.post('/expenses/:id/payments/:periodStart/paid', write, async (req, res) => {
  const { id, periodStart } = expensePaymentParamsSchema.parse(req.params);
  res.json(await expenseService.markPaid(req.context.storeId!, req.context.userId ?? null, id, periodStart, expensePaidSchema.parse(req.body)));
});

const salaryId = (params: unknown) => expenseParamsSchema.parse(params).id;
expenseRouter.get('/salaries', async (req, res) => {
  res.json(await salaryService.list(req.context.storeId!, z.enum(['ACTIVE', 'ENDED']).optional().parse(req.query.state)));
});
expenseRouter.get('/salaries/insurance', async (req, res) => {
  res.json(await salaryService.insurance(req.context.storeId!, insuranceQuerySchema.parse(req.query)));
});
expenseRouter.post('/salaries/preview', async (req, res) => {
  res.json(await salaryService.preview(req.context.storeId!, salaryPreviewSchema.parse(req.body)));
});
expenseRouter.post('/salaries', write, async (req, res) => {
  const { created, salary } = await salaryService.create(req.context.storeId!, req.context.userId ?? null, salaryCreateSchema.parse(req.body));
  res.status(created ? 201 : 200).json(salary);
});
expenseRouter.get('/salaries/:id', async (req, res) => {
  res.json(await salaryService.read(req.context.storeId!, salaryId(req.params)));
});
expenseRouter.post('/salaries/:id/changes', write, async (req, res) => {
  res.json(await salaryService.change(req.context.storeId!, req.context.userId ?? null, salaryId(req.params), salaryChangeSchema.parse(req.body)));
});
expenseRouter.post('/salaries/:id/end', write, async (req, res) => {
  res.json(await salaryService.end(req.context.storeId!, req.context.userId ?? null, salaryId(req.params), salaryEndSchema.parse(req.body).lastMonth));
});
expenseRouter.delete('/salaries/:id', write, async (req, res) => {
  res.json(await salaryService.remove(req.context.storeId!, req.context.userId ?? null, salaryId(req.params)));
});

expenseRouter.get('/expense-groups', async (req, res) => {
  res.json(await expenseGroupsService.groups(req.context.storeId!));
});
expenseRouter.post('/expense-groups', write, async (req, res) => {
  res.status(201).json(await expenseGroupsService.createGroup(req.context.storeId!, groupCreateSchema.parse(req.body)));
});
expenseRouter.patch('/expense-groups/:id', write, async (req, res) => {
  res.json(await expenseGroupsService.changeGroup(req.context.storeId!, expenseParamsSchema.parse(req.params).id, labelPatchSchema.parse(req.body)));
});
expenseRouter.get('/expense-departments', async (req, res) => {
  res.json(await expenseGroupsService.departments(req.context.storeId!));
});
expenseRouter.post('/expense-departments', write, async (req, res) => {
  res.status(201).json(await expenseGroupsService.createDepartment(req.context.storeId!, departmentCreateSchema.parse(req.body).name));
});
expenseRouter.patch('/expense-departments/:id', write, async (req, res) => {
  res.json(await expenseGroupsService.changeDepartment(req.context.storeId!, expenseParamsSchema.parse(req.params).id, labelPatchSchema.parse(req.body)));
});

expenseRouter.post('/fixed/:costKey/payment-day', write, async (req, res) => {
  const { costKey } = costKeyParamsSchema.parse(req.params);
  res.status(201).json(await expenseService.setPaymentDay(req.context.storeId!, req.context.userId ?? null, costKey, paymentDaySchema.parse(req.body)));
});
