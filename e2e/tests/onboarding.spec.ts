import { test, expect } from '@playwright/test';

/**
 * The unauthenticated entry screen. Works whether the instance needs first-run
 * setup ("Set up your workspace") or is live ("Sign in").
 */
test.describe('onboarding', () => {
  test('shows a sign-in / setup card with email + password', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByPlaceholder('you@company.com')).toBeVisible();
    await expect(page.getByRole('heading', { name: /Sign in|Set up your workspace|Create your workspace/ })).toBeVisible();
  });

  test('rejects bad credentials with an error (no crash)', async ({ page }) => {
    await page.goto('/');
    // Only meaningful on a live instance (not first-run setup).
    const setup = await page.getByRole('heading', { name: /Set up your workspace/ }).isVisible().catch(() => false);
    test.skip(setup, 'instance is in first-run setup — no login to test');

    await page.getByPlaceholder('you@company.com').fill('nobody@example.com');
    await page.getByPlaceholder(/••••|At least 8/).first().fill('definitely-wrong');
    await page.getByRole('button', { name: /^Sign in$/ }).click();
    await expect(page.locator('.login__error')).toBeVisible();
  });

  test('SSO option is offered on the sign-in screen', async ({ page }) => {
    await page.goto('/');
    const setup = await page.getByRole('heading', { name: /Set up your workspace/ }).isVisible().catch(() => false);
    test.skip(setup, 'first-run setup screen has no SSO button');
    await expect(page.getByRole('button', { name: /Sign in with SSO/ })).toBeVisible();
  });
});
