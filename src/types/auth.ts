/** The four roles a person can hold on a store (AHM-225, 11.1). */
export const STORE_ROLES = ['OWNER', 'ADMIN', 'ANALYST', 'VIEWER'] as const;
export type StoreRoleClaim = (typeof STORE_ROLES)[number];

export interface StoreAccessClaim {
  storeId: string;
  role: StoreRoleClaim;
}
