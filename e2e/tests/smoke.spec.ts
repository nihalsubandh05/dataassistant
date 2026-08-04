import { test, expect } from '@playwright/test';

test.describe('smoke', () => {
  test('app loads with branding', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Data Assistant/);
    await expect(page.getByText('Data Assistant').first()).toBeVisible();
  });

  test('health endpoint is up', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.status).toBe('ok');
  });

  test('the page never scrolls horizontally', async ({ page }) => {
    await page.goto('/');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
    );
    expect(overflow, 'body should not overflow horizontally').toBeFalsy();
  });
});
