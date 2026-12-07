import { z } from 'zod';

import type { StoreRoleClaim } from '../../types/auth.js';
import { can } from '../stores/index.js';

/**
 * Saved views (AHM-216). A view is a screen's URL query under a name. Pure rules live here.
 *
 *  - Personal views are visible to their owner only; team views to every member of the store.
 *  - Anyone in the store may save a personal view; sharing one with the team needs the shareViews capability. A team view is edited or deleted by its creator or an owner/admin.
 *    A personal view is edited or deleted by its creator only (an admin cannot even see it).
 *  - Only the creator may change who can see a view.
 */
export const SAVED_VIEW_AREAS = ['BUSINESS_PERFORMANCE', 'MONEY', 'ADS', 'CREATIVES', 'PRODUCTS', 'INVENTORY', 'ORDERS', 'CUSTOMERS', 'DELIVERY', 'REPORTS', 'DATA_QUALITY', 'ADVISOR', 'TRACKING'] as const;
export type SavedViewArea = (typeof SAVED_VIEW_AREAS)[number];
export const MAX_VIEWS_PER_SCOPE = 100;
const MAX_PARAMS_BYTES = 4096;

const scalar = z.union([z.string().max(200), z.number().finite(), z.boolean()]);
/** The screen's query: flat keys with a scalar or a short list of scalars. No nesting, nothing executable. */
export const paramsSchema = z
  .record(z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,40}$/, 'Use plain parameter names'), z.union([scalar, z.array(scalar).max(25)]))
  .refine((p) => Object.keys(p).length <= 40, 'Too many parameters')
  .refine((p) => Buffer.byteLength(JSON.stringify(p)) <= MAX_PARAMS_BYTES, 'The view is too large');

export const nameSchema = z.string().trim().min(1, 'Give the view a name').max(80);
export const areaSchema = z.enum(SAVED_VIEW_AREAS);
export const visibilitySchema = z.enum(['PERSONAL', 'TEAM']);

export interface ViewActor {
  userId: string;
  role: StoreRoleClaim;
}
export interface ViewRow {
  ownerUserId: string;
  visibility: 'PERSONAL' | 'TEAM';
}

export const isAdmin = (actor: ViewActor) => can(actor.role, 'manageSharedViews');
export function canSee(actor: ViewActor, view: ViewRow): boolean {
  return view.visibility === 'TEAM' || view.ownerUserId === actor.userId;
}
export function canEdit(actor: ViewActor, view: ViewRow): boolean {
  if (view.ownerUserId === actor.userId) return true;
  return view.visibility === 'TEAM' && isAdmin(actor);
}
export function canChangeVisibility(actor: ViewActor, view: ViewRow): boolean {
  return view.ownerUserId === actor.userId;
}

/** The query string a screen opens with: arrays repeat the key, booleans and numbers are written as text. */
export function toQueryString(params: Record<string, string | number | boolean | Array<string | number | boolean>>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) search.append(key, String(item));
  }
  return search.toString();
}
