import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { AppError } from '../../../errors/app-error.js';
import type { ServerPixelBinding } from './server-pixel.config.js';

// Fixed trusted key source: neither a JWT header nor request body can choose it.
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), {
  timeoutDuration: 3_000,
});

export async function verifyServerPixelPushToken(
  authorization: string | undefined,
  binding: ServerPixelBinding,
  audience: string,
  keys: JWTVerifyGetKey = googleKeys,
  now = new Date(),
) {
  const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i);
  if (!match || authorization!.length > 16_384)
    throw new AppError('Push authentication failed', 401, 'SERVER_PIXEL_PUSH_UNAUTHORIZED');
  try {
    const { payload } = await jwtVerify(match[1]!, keys, {
      algorithms: ['RS256'],
      typ: 'JWT',
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      audience,
      subject: binding.serviceAccountSubject,
      requiredClaims: ['exp', 'iat', 'sub', 'email', 'email_verified'],
      maxTokenAge: '1h',
      clockTolerance: 30,
      currentDate: now,
    });
    if (
      payload.aud !== audience ||
      payload.email !== binding.serviceAccountEmail ||
      payload.email_verified !== true
    )
      throw new AppError('Push authentication failed', 401, 'SERVER_PIXEL_PUSH_UNAUTHORIZED');
  } catch (error) {
    if (error instanceof AppError) throw error;
    // Never propagate JWTs, provider responses or detailed validation errors.
    const invalid =
      error instanceof errors.JWTClaimValidationFailed ||
      error instanceof errors.JWTExpired ||
      error instanceof errors.JWSInvalid ||
      error instanceof errors.JWTInvalid ||
      error instanceof errors.JWSSignatureVerificationFailed ||
      error instanceof errors.JOSEAlgNotAllowed;
    throw new AppError(
      invalid ? 'Push authentication failed' : 'Push authentication is temporarily unavailable',
      invalid ? 401 : 503,
      invalid ? 'SERVER_PIXEL_PUSH_UNAUTHORIZED' : 'SERVER_PIXEL_PUSH_AUTH_UNAVAILABLE',
    );
  }
}
