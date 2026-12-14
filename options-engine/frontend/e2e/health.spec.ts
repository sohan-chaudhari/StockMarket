import { test, expect } from '@playwright/test';

test('health endpoint returns 200', async ({ request }) => {
    const response = await request.get('http://localhost:5001/api/health');
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body).toHaveProperty('status');
    expect(body.status).toBe('ok');
});

test('frontend SPA loads without JS errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.waitForSelector('#root', { timeout: 10000 });

    // Verify React mounted (root is not empty)
    const content = await page.textContent('#root');
    expect(content).toBeTruthy();
    expect(errors).toHaveLength(0);
});

test('api proxy forwards to backend through vite', async ({ page }) => {
    const response = await page.request.get('/api/health');
    expect(response.status()).toBe(200);
});
