import { AsyncLocalStorage } from 'node:async_hooks';
import type { PrismaClient } from '../generated/prisma/client.js';

/** Request-local only. Workers, authentication, and billing never enter this context. */
export const demoContext = new AsyncLocalStorage<{ client: PrismaClient }>();
export const isDemoData = () => demoContext.getStore() !== undefined;
