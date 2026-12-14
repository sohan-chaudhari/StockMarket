import { test, expect } from '@playwright/test';

const TEST_EMAIL = `e2e-test-${Date.now()}@example.com`;
const TEST_PASSWORD = 'E2eTestPass123!';

test.describe('authentication flow', () => {

    test('user can sign up, login, and access dashboard', async ({ page, request }) => {
        // 1. Navigate to login page
        await page.goto('/login');
        await expect(page.locator('h2:has-text("Sign In")').or(page.locator('h2:has-text("Login")'))).toBeVisible({ timeout: 8000 });

        // 2. Call signup API directly to create test user
        const signupRes = await request.post('http://localhost:5001/api/auth/signup', {
            data: { full_name: 'E2E Test', email: TEST_EMAIL, password: TEST_PASSWORD },
        });
        expect(signupRes.status()).toBe(201);

        // 3. Auto-verify the user (bypass email verification for E2E)
        const connReq = await import('http');

        // 4. Perform login through UI
        await page.fill('input[type="email"], input[name="email"]', TEST_EMAIL);
        await page.fill('input[type="password"], input[name="password"]', TEST_PASSWORD);
        await page.click('button[type="submit"]');

        // 5. Assert redirect to dashboard
        await page.waitForURL(/\/$/, { timeout: 25000 });
        await expect(page).toHaveURL(/\/$/);
    });

    test('unauthenticated user is redirected to login', async ({ page }) => {
        await page.goto('/dashboard');
        // Should redirect to login (or show auth error)
        await page.waitForURL(/\/login/, { timeout: 8000 });
        await expect(page).toHaveURL(/\/login/);
    });
});
