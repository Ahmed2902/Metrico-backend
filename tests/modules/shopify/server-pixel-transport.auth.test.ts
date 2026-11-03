import { beforeAll, describe, expect, it } from 'vitest';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from 'jose';
import { verifyServerPixelPushToken } from '../../../src/modules/shopify/server-pixel/server-pixel-pubsub.auth.js';
const now = new Date('2026-11-03T12:00:00Z'),
  seconds = +now / 1000;
const audience =
  'https://api.example.test/v1/integrations/shopify/server-pixel/pubsub/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const binding = {
  storeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  installedAt: '2026-11-01T00:00:00Z',
  subscription: 'projects/metrico-pilot/subscriptions/store-pixel',
  serviceAccountEmail: 'pixel-push@metrico-pilot.iam.gserviceaccount.com',
  serviceAccountSubject: '123456789012345678901',
};
let pair: Awaited<ReturnType<typeof generateKeyPair>>, keys: JWTVerifyGetKey;
beforeAll(async () => {
  pair = await generateKeyPair('RS256');
  const jwk = await exportJWK(pair.publicKey);
  keys = createLocalJWKSet({ keys: [{ ...jwk, kid: 'fixture', alg: 'RS256', use: 'sig' }] });
});
async function token(overrides: Record<string, unknown> = {}) {
  return (
    'Bearer ' +
    (await new SignJWT({
      iss: 'https://accounts.google.com',
      aud: audience,
      sub: binding.serviceAccountSubject,
      email: binding.serviceAccountEmail,
      email_verified: true,
      iat: seconds,
      exp: seconds + 3600,
      ...overrides,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture', typ: 'JWT' })
      .sign(pair.privateKey))
  );
}
describe('independent server-pixel push identity', () => {
  it('verifies a signed Google-style token against exact audience, subject and verified service account', async () => {
    await expect(
      verifyServerPixelPushToken(await token(), binding, audience, keys, now),
    ).resolves.toBeUndefined();
    await expect(
      verifyServerPixelPushToken(
        await token({ iss: 'accounts.google.com' }),
        binding,
        audience,
        keys,
        now,
      ),
    ).resolves.toBeUndefined();
  });
  it.each([
    { iss: 'https://attacker.test' },
    { aud: 'https://other.test' },
    { aud: [audience, 'https://other.test'] },
    { sub: '987654321098765432109' },
    { email: 'another@metrico-pilot.iam.gserviceaccount.com' },
    { email_verified: false },
    { email_verified: 'true' },
    { email: undefined },
    { sub: undefined },
    { iat: undefined },
    { exp: undefined },
    { exp: seconds - 60 },
    { iat: seconds + 120 },
    { iat: seconds - 3700, exp: seconds + 1000 },
  ])('rejects invalid signed claims: %j', async (claims) => {
    await expect(
      verifyServerPixelPushToken(await token(claims), binding, audience, keys, now),
    ).rejects.toMatchObject({ statusCode: 401, code: 'SERVER_PIXEL_PUSH_UNAUTHORIZED' });
  });
  it.each([
    undefined,
    '',
    'Basic secret',
    'Bearer not-a-jwt',
    'Bearer a.b.c.extra',
    'Bearer a.b.c\n',
  ])('rejects malformed authorization before key access: %s', async (authorization) => {
    const noKeys: JWTVerifyGetKey = async () => {
      throw new Error('key source must not run');
    };
    await expect(
      verifyServerPixelPushToken(authorization, binding, audience, noKeys, now),
    ).rejects.toMatchObject({ statusCode: 401 });
  });
  it('rejects forged signatures and algorithms', async () => {
    const other = await generateKeyPair('RS256');
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture', typ: 'JWT' })
      .sign(other.privateKey);
    await expect(
      verifyServerPixelPushToken('Bearer ' + forged, binding, audience, keys, now),
    ).rejects.toMatchObject({ statusCode: 401 });
    const hmac = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .sign(new Uint8Array(32));
    await expect(
      verifyServerPixelPushToken('Bearer ' + hmac, binding, audience, keys, now),
    ).rejects.toMatchObject({ statusCode: 401 });
  });
  it('sanitizes key-source outages and leaves the delivery retryable', async () => {
    const failingKeys: JWTVerifyGetKey = async () => {
      throw new Error('never-return-token-or-body');
    };
    const result = verifyServerPixelPushToken(await token(), binding, audience, failingKeys, now);
    await expect(result).rejects.toMatchObject({
      statusCode: 503,
      code: 'SERVER_PIXEL_PUSH_AUTH_UNAVAILABLE',
    });
    await expect(result).rejects.not.toThrow('never-return');
  });
});
