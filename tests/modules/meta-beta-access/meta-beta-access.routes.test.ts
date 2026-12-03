import type { Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../../src/config/env.js';
import { requirePlatformOperator } from '../../../src/modules/meta-beta-access/meta-beta-access.routes.js';

function run(userId: string | undefined) {
  const next = vi.fn();
  const req = { context: { userId, role: 'OWNER' } } as unknown as Request;
  try {
    requirePlatformOperator(req, {} as Response, next);
  } catch (error) {
    return { error: error as { statusCode: number; code: string }, next };
  }
  return { error: null, next };
}

describe('platform operator guard (AHM-141)', () => {
  const original = env.PLATFORM_OPERATOR_USER_IDS;
  afterEach(() => {
    (env as { PLATFORM_OPERATOR_USER_IDS: string }).PLATFORM_OPERATOR_USER_IDS = original;
  });

  it('denies everyone when no operator is configured, even a store Owner', () => {
    (env as { PLATFORM_OPERATOR_USER_IDS: string }).PLATFORM_OPERATOR_USER_IDS = '';
    const { error, next } = run('owner-1');
    expect(error?.statusCode).toBe(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('allows only listed users and hides the endpoint from others', () => {
    (env as { PLATFORM_OPERATOR_USER_IDS: string }).PLATFORM_OPERATOR_USER_IDS = 'op-1';
    expect(run('op-1').next).toHaveBeenCalledOnce();
    expect(run('owner-1').error?.statusCode).toBe(404);
    expect(run(undefined).error?.statusCode).toBe(404);
  });
});
