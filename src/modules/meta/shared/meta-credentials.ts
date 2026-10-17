import { z } from 'zod';
import { decryptSecret, encryptSecret } from '../../integrations/integration.utils.js';

const PREFIX = 'metrico:meta-manual:v1:';
const credentialsSchema = z.object({
  accessToken: z.string().min(1),
  appId: z.string().regex(/^\d+$/),
  appSecret: z.string().min(1),
});

/** Keep the originating app credentials together inside the existing encrypted secret. */
export function encryptManualMetaCredentials(input: z.infer<typeof credentialsSchema>): string {
  return encryptSecret(PREFIX + JSON.stringify(credentialsSchema.parse(input)));
}

export function decryptMetaCredentials(ciphertext: string): {
  accessToken: string;
  appId?: string;
  appSecret?: string;
} {
  const plaintext = decryptSecret(ciphertext);
  // OAuth connections retain the original raw-token format.
  if (!plaintext.startsWith(PREFIX)) return { accessToken: plaintext };
  return credentialsSchema.parse(JSON.parse(plaintext.slice(PREFIX.length)));
}
