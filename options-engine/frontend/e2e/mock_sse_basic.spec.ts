import { test, expect } from '@playwright/test';

test.describe('mocked backend', () => {

  test('ping endpoint returns ok @mocked', async ({ request }) => {
    const resp = await request.get('http://localhost:5001/api/ping');
    expect(resp.ok()).toBeTruthy();
    const body = await resp.json();
    expect(body.ok).toBe(true);
    expect(typeof body.t).toBe('string');
  });

  test('health endpoint returns valid status @mocked', async ({ request }) => {
    const resp = await request.get('http://localhost:5001/api/health');
    expect(resp.ok()).toBeTruthy();
    const body = await resp.json();
    expect(['ok', 'degraded']).toContain(body.status);
    expect(body).toHaveProperty('components');
    expect(body).toHaveProperty('uptime_seconds');
  });

  test('SSE endpoint returns text/event-stream @mocked', async ({ request }) => {
    const loginRes = await request.post('http://localhost:5001/api/auth/login', {
      data: { email: 'e2e-trace-test@example.com', password: 'E2eTestPass123!' }
    });
    expect(loginRes.ok()).toBeTruthy();
    const { access_token } = await loginRes.json();

    const controller = new AbortController();
    const resp = await fetch('http://localhost:5001/api/price_stream', {
      headers: {
        'Authorization': `Bearer ${access_token}`
      },
      signal: controller.signal
    });
    expect(resp.status).toBe(200);
    const ctype = resp.headers.get('content-type') || '';
    expect(ctype).toContain('text/event-stream');
    controller.abort();
  });

});
