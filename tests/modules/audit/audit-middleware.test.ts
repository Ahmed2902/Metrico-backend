import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('../../../src/modules/audit/audit.service.js', () => ({ auditService: { record: mocks.record } }));

import { recordAudit } from '../../../src/modules/audit/audit.middleware.js';

const run = (path: string) => {
  const res = Object.assign(new EventEmitter(), { statusCode: 200 });
  const req = { method: 'POST', path, body: {}, header: () => undefined, context: { storeId: 's1', userId: 'u1' } };
  recordAudit(req as unknown as Request, res as unknown as Response, vi.fn());
  res.emit('finish');
};

describe('audit target of a payment fee rule', () => {
  beforeEach(() => void mocks.record.mockResolvedValue(undefined));

  it('stores an Arabic gateway key readable, not percent-encoded', () => {
    run(`/costs/payment-fees/rules/${encodeURIComponent('الدفع_عند_الاستلام')}/end`);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'الدفع_عند_الاستلام' }));
  });

  it('keeps the raw text when it is not valid encoding', () => {
    run('/costs/payment-fees/rules/%E0%A4%A/end');
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ targetId: '%E0%A4%A' }));
  });

  it('leaves a plain key alone', () => {
    run('/costs/payment-fees/rules/paymob/end');
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ targetId: 'paymob' }));
  });
});
