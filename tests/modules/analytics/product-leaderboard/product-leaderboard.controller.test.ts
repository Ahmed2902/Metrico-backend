import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

const read = vi.fn().mockResolvedValue({ items: [] });
vi.mock('../../../../src/modules/analytics/product-leaderboard/product-leaderboard.service.js', () => ({
  PRODUCT_LEADERBOARD_SORTS: ['REVENUE', 'CONTRIBUTION', 'MARGIN_LOW', 'MARGIN_HIGH'],
  productLeaderboardService: { read },
}));

const { productLeaderboardController } = await import('../../../../src/modules/analytics/product-leaderboard/product-leaderboard.controller.js');
const { errorHandler } = await import('../../../../src/middleware/error-handler.js');

const appFor = (role: string) => {
  const app = express();
  app.use((req, _res, next) => {
    (req as never as { context: unknown }).context = { storeId: 's', role };
    next();
  });
  app.get('/leaderboard', (req, res, next) => {
    Promise.resolve(productLeaderboardController.read(req, res)).catch(next);
  });
  app.use(errorHandler);
  return app;
};

describe('product leaderboard sort access (AHM-267)', () => {
  it('lets a Viewer sort by revenue only', async () => {
    expect((await request(appFor('VIEWER')).get('/leaderboard')).status).toBe(200);
    expect((await request(appFor('VIEWER')).get('/leaderboard?sort=MARGIN_LOW')).status).toBe(403);
    expect((await request(appFor('VIEWER')).get('/leaderboard?sort=CONTRIBUTION')).status).toBe(403);
  });

  it('lets a role that may see money sort by margin and passes the sort on', async () => {
    const response = await request(appFor('OWNER')).get('/leaderboard?sort=MARGIN_LOW');
    expect(response.status).toBe(200);
    expect(read).toHaveBeenLastCalledWith('s', expect.objectContaining({ sort: 'MARGIN_LOW' }));
  });
});
