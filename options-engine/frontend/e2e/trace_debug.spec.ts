import { test, expect } from '@playwright/test';

test.describe('End-to-End Price and Render Pipeline Trace', () => {

    test('verifies fake price generation and render isolation (Step 9)', async ({ page }) => {
        test.setTimeout(60000);
        const consoleLogs: string[] = [];
        
        page.on('console', msg => {
            const text = msg.text();
            consoleLogs.push(text);
            if (text.includes('[TEST]') || text.includes('RENDER')) {
                console.log(`[FAKE TEST CONSOLE] ${text}`);
            }
        });

        console.log("1. Navigating to login page...");
        await page.goto('http://localhost:5173/login');
        await expect(page.locator('h2:has-text("Sign In")')).toBeVisible({ timeout: 15000 });

        console.log("2. Performing login...");
        await page.fill('input[type="email"], input[name="email"]', 'e2e-trace-test@example.com');
        await page.fill('input[type="password"], input[name="password"]', 'E2eTestPass123!');
        await page.click('button[type="submit"]');

        console.log("3. Waiting for redirect to dashboard...");
        await page.waitForURL('http://localhost:5173/', { timeout: 25000 });
        await expect(page).toHaveURL('http://localhost:5173/');
        await expect(page.locator('text=streaming').first()).toBeVisible({ timeout: 15000 });
        console.log("Logged in successfully.");

        // Navigating to fake generator URL directly
        console.log("4. Loading dashboard with ?test_render=true...");
        await page.goto('http://localhost:5173/?test_render=true');
        await page.waitForTimeout(8000); // Wait 8 seconds to capture ticks

        const hasFakeTicks = consoleLogs.some(log => log.includes('Fake price generated'));
        const hasFakeRenders = consoleLogs.some(log => log.includes('[OptionsChart] RENDER'));
        
        console.log(`Fake Ticks Captured: ${hasFakeTicks}`);
        console.log(`React Chart Renders Captured: ${hasFakeRenders}`);
        expect(hasFakeTicks).toBe(true);
        expect(hasFakeRenders).toBe(true);
    });

    test('verifies real SSE price flow and rendering (Step 1)', async ({ page }) => {
        test.setTimeout(60000);
        const consoleLogs: string[] = [];
        
        page.on('console', msg => {
            const text = msg.text();
            consoleLogs.push(text);
            if (
                text.includes('FRONT_RECV') ||
                text.includes('RENDER') ||
                text.includes('SSC_RECV') ||
                text.includes('mergeIndexOhlc')
            ) {
                console.log(`[REAL SSE CONSOLE] ${text}`);
            }
        });

        console.log("1. Navigating to login page...");
        await page.goto('http://localhost:5173/login');
        await expect(page.locator('h2:has-text("Sign In")')).toBeVisible({ timeout: 15000 });

        console.log("2. Performing login...");
        await page.fill('input[type="email"], input[name="email"]', 'e2e-trace-test@example.com');
        await page.fill('input[type="password"], input[name="password"]', 'E2eTestPass123!');
        await page.click('button[type="submit"]');

        console.log("3. Waiting for redirect to dashboard...");
        await page.waitForURL('http://localhost:5173/', { timeout: 25000 });
        await expect(page).toHaveURL('http://localhost:5173/');
        await expect(page.locator('text=streaming').first()).toBeVisible({ timeout: 15000 });
        console.log("Logged in successfully. Listening for real-time SSE ticks (15 seconds)...");

        await page.waitForTimeout(15000); // Wait 15 seconds to capture ticks

        const sscRecvLogs = consoleLogs.filter(log => log.includes('SSC_RECV'));
        const frontRecvLogs = consoleLogs.filter(log => log.includes('FRONT_RECV'));
        const chartRenderLogs = consoleLogs.filter(log => log.includes('[OptionsChart] RENDER'));

        console.log(`\nReal SSE Ticks (SSC_RECV) Count: ${sscRecvLogs.length}`);
        console.log(`Front-End Recv (FRONT_RECV) Count: ${frontRecvLogs.length}`);
        console.log(`Chart Component Renders Count: ${chartRenderLogs.length}`);

        expect(sscRecvLogs.length).toBeGreaterThan(0);
        expect(chartRenderLogs.length).toBeGreaterThan(0);
        
        console.log("\nTrace IDs captured in browser console:");
        sscRecvLogs.slice(0, 5).forEach(log => console.log(`  ${log}`));
    });

});
