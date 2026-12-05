import { Router } from 'express';
import { mcpRateLimit } from '../../middleware/rate-limit.middleware.js';
import {
  requireActiveSubscription,
  requireBillingEntitlement,
} from '../billing/billing.middleware.js';
import { requireMcpAuth } from './middleware/mcp-auth.middleware.js';
import { mcpController } from './protocol/mcp.controller.js';
import { requireMcpToolEntitlement } from './middleware/mcp-entitlement.middleware.js';

export const mcpRouter = Router();

mcpRouter.post(
  '/mcp',
  mcpRateLimit,
  requireMcpAuth,
  requireActiveSubscription,
  requireBillingEntitlement('READ_ONLY_MCP'),
  requireMcpToolEntitlement,
  mcpController.post,
);
mcpRouter.get(
  '/mcp',
  mcpRateLimit,
  requireMcpAuth,
  requireActiveSubscription,
  requireBillingEntitlement('READ_ONLY_MCP'),
  mcpController.methodNotAllowed,
);
mcpRouter.delete(
  '/mcp',
  mcpRateLimit,
  requireMcpAuth,
  requireActiveSubscription,
  requireBillingEntitlement('READ_ONLY_MCP'),
  mcpController.methodNotAllowed,
);
