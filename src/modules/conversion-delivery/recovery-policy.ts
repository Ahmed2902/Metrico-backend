import { env } from '../../config/env.js';

export function recoveryEnabled(storeId: string) {
  return (
    env.CONVERSION_RECOVERY_V2_ENABLED === true &&
    env.CONVERSION_RECOVERY_STORE_IDS?.includes(storeId) === true
  );
}

export function recoveryPreviewEnabled(storeId: string) {
  return (
    env.CONVERSION_RECOVERY_PREVIEW_ENABLED === true &&
    env.CONVERSION_RECOVERY_STORE_IDS?.includes(storeId) === true
  );
}
