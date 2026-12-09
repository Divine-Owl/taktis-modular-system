import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCsrf, secureCookie } from '@/core/auth/csrf';
import { clientIp, consume, resetRateLimits } from '@/core/http/ratelimit';
import { encryptJson } from '@/core/integrations/credentials';
import { verifyWebhookToken } from '@/core/webhooks/whatsapp';

test('the sliding window refuses after the limit and recovers when the window passes', () => {
  resetRateLimits();
  const now = 1_000_000;
  assert.equal(consume('k', 2, 60_000, now), true);
  assert.equal(consume('k', 2, 60_000, now + 1), true);
  assert.equal(consume('k', 2, 60_000, now + 2), false);
  assert.equal(consume('k', 2, 60_000, now + 60_001), true);
  assert.equal(consume('other', 2, 60_000, now + 2), true);
  resetRateLimits();
});

test('the client ip prefers the first forwarded address and falls back to local', () => {
  const forwarded = new Request('http://localhost/', { headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' } });
  assert.equal(clientIp(forwarded), '203.0.113.9');
  const real = new Request('http://localhost/', { headers: { 'x-real-ip': '198.51.100.7' } });
  assert.equal(clientIp(real), '198.51.100.7');
  assert.equal(clientIp(new Request('http://localhost/')), 'local');
});

test('same-origin writes pass and cross-origin writes are refused', () => {
  const same = new Request('http://localhost/api/auth/logout', {
    method: 'POST',
    headers: { origin: 'http://localhost' },
  });
  assert.equal(checkCsrf(same), null);

  const cross = new Request('http://localhost/api/auth/logout', {
    method: 'POST',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(checkCsrf(cross)?.status, 403);

  const nullOrigin = new Request('http://localhost/api/auth/logout', {
    method: 'POST',
    headers: { origin: 'null' },
  });
  assert.equal(checkCsrf(nullOrigin)?.status, 403);

  const badReferer = new Request('http://localhost/api/auth/logout', {
    method: 'POST',
    headers: { referer: 'https://evil.example/page' },
  });
  assert.equal(checkCsrf(badReferer)?.status, 403);

  const noHeaders = new Request('http://localhost/api/auth/logout', { method: 'POST' });
  assert.equal(checkCsrf(noHeaders), null);

  const safe = new Request('http://localhost/api/health', {
    method: 'GET',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(checkCsrf(safe), null);
});

test('behind a TLS proxy the cookie is marked secure', () => {
  assert.equal(secureCookie(new Request('http://localhost/')), false);
  assert.equal(secureCookie(new Request('https://localhost/')), true);
  assert.equal(
    secureCookie(new Request('http://localhost/', { headers: { 'x-forwarded-proto': 'https' } })),
    true,
  );
  assert.equal(
    secureCookie(new Request('http://localhost/', { headers: { 'x-forwarded-proto': 'http' } })),
    false,
  );
});

test('the webhook verify token compares in constant time and refuses an empty secret', () => {
  assert.equal(verifyWebhookToken('subscribe', 'abc', 'abc'), true);
  assert.equal(verifyWebhookToken('subscribe', 'abd', 'abc'), false);
  assert.equal(verifyWebhookToken('subscribe', 'abc', ''), false);
  assert.equal(verifyWebhookToken('subscribe', null, 'abc'), false);
  assert.equal(verifyWebhookToken('other', 'abc', 'abc'), false);
});

test('the login route refuses after twenty attempts from one address', async () => {
  resetRateLimits();
  const { POST } = await import('@/app/api/auth/login/route');
  const attempt = (): Promise<Response> =>
    POST(
      new Request('http://localhost/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    );
  for (let index = 0; index < 20; index += 1) {
    assert.equal((await attempt()).status, 400);
  }
  assert.equal((await attempt()).status, 429);
  resetRateLimits();
});

test('credential encryption refuses a default or short secret in production', () => {
  const env = process.env as Record<string, string | undefined>;
  const previousNodeEnv = env.NODE_ENV;
  const previousSecret = env.SESSION_SECRET;
  try {
    env.NODE_ENV = 'production';
    delete env.SESSION_SECRET;
    assert.throws(() => encryptJson({ apiKey: 'x' }), /SESSION_SECRET/);

    env.SESSION_SECRET = 'short';
    assert.throws(() => encryptJson({ apiKey: 'x' }), /SESSION_SECRET/);

    env.SESSION_SECRET = 'a'.repeat(48);
    assert.match(encryptJson({ apiKey: 'x' }), /^v1:/);
  } finally {
    if (previousNodeEnv === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = previousNodeEnv;
    if (previousSecret === undefined) delete env.SESSION_SECRET;
    else env.SESSION_SECRET = previousSecret;
  }
});
