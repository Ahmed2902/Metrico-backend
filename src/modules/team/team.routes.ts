import { Router } from 'express';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { requireAuth } from '../../middleware/auth.middleware.js';
import { rateLimit } from '../../middleware/rate-limit.middleware.js';
import { requireCapability, requireStoreMembership } from '../../middleware/store.middleware.js';
import { teamRepository } from './team.repository.js';
import { teamService, type Actor } from './team.service.js';

const allowed = requireCapability('manageTeam');
const writeLimit = rateLimit({ name: 'team-write', max: 60, windowMs: 60 * 60_000, skip: () => env.NODE_ENV === 'test', key: (req) => `${req.context.storeId}:${req.context.userId}` });
const role = z.enum(['ADMIN', 'ANALYST', 'VIEWER']);
const email = z.string().trim().toLowerCase().email().max(254);
const invitationParam = z.object({ invitationId: z.string().uuid() });
const memberParam = z.object({ userId: z.string().uuid() });
const actorOf = (req: { context: { userId?: string; role?: Actor['role'] } }): Actor => ({ userId: req.context.userId!, role: req.context.role! });

// Mounted under /v1/stores/:storeId/members. Everyone on the store can see who is on it, with a name, an address and a role.
export const memberListRouter = Router({ mergeParams: true });
memberListRouter.use(requireAuth, requireStoreMembership);
memberListRouter.get('/', async (req, res) => {
  const overview = await teamRepository.members(req.context.storeId!);
  res.json({ members: overview.filter((m) => m.status === 'ACTIVE').map((m) => ({ userId: m.userId, name: m.name, email: m.email, role: m.role })) });
});

// Mounted under /v1/stores/:storeId/team. Owners and Admins invite, resend, cancel, change roles and remove people.
export const teamRouter = Router({ mergeParams: true });
teamRouter.use(requireAuth, requireStoreMembership, allowed);
teamRouter.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await teamService.overview(req.context.storeId!));
});
teamRouter.post('/invitations', writeLimit, async (req, res) => {
  const input = z.object({ email, role }).strict().parse(req.body);
  const storeId = req.context.storeId!;
  const context = await teamRepository.mailContext(storeId, req.context.userId!);
  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json(await teamService.invite(actorOf(req), storeId, input, context));
});
teamRouter.post('/invitations/:invitationId/resend', writeLimit, async (req, res) => {
  const storeId = req.context.storeId!;
  const context = await teamRepository.mailContext(storeId, req.context.userId!);
  res.json(await teamService.resend(actorOf(req), storeId, invitationParam.parse(req.params).invitationId, context));
});
teamRouter.delete('/invitations/:invitationId', writeLimit, async (req, res) => {
  res.json(await teamService.cancelInvitation(actorOf(req), req.context.storeId!, invitationParam.parse(req.params).invitationId));
});
teamRouter.patch('/members/:userId', writeLimit, async (req, res) => {
  const { role: next } = z.object({ role }).strict().parse(req.body);
  res.json(await teamService.changeRole(actorOf(req), req.context.storeId!, memberParam.parse(req.params).userId, next));
});
teamRouter.delete('/members/:userId', writeLimit, async (req, res) => {
  res.json(await teamService.remove(actorOf(req), req.context.storeId!, memberParam.parse(req.params).userId));
});
teamRouter.post('/members/:userId/restore', writeLimit, async (req, res) => {
  const { role: next } = z.object({ role: role.optional() }).strict().parse(req.body ?? {});
  res.json(await teamService.restore(actorOf(req), req.context.storeId!, memberParam.parse(req.params).userId, next));
});
teamRouter.post('/seats', writeLimit, async (req, res) => {
  const { keepUserIds } = z.object({ keepUserIds: z.array(z.string().uuid()).max(50) }).strict().parse(req.body);
  res.json(await teamService.applySeatSelection(actorOf(req), req.context.storeId!, keepUserIds));
});
