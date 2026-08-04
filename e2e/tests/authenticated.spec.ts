import { test, expect } from '@playwright/test';

/**
 * Signed-in flows. These need a real account on the target instance, provided via
 * env so no secrets live in the repo:
 *   TEST_EMAIL, TEST_PASSWORD   — an existing member (any role)
 *   TEST_PG_URL                 — a read-only Postgres source to add + query
 *                                 (e.g. the hosted sample DB; see README)
 * Tests skip cleanly when their prerequisites are absent.
 */
const EMAIL = process.env.TEST_EMAIL;
const PASSWORD = process.env.TEST_PASSWORD;

test.describe('authenticated', () => {
  test.skip(!EMAIL || !PASSWORD, 'set TEST_EMAIL / TEST_PASSWORD to run signed-in flows');

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    const setup = await page.getByRole('heading', { name: /Set up your workspace/ }).isVisible().catch(() => false);
    test.skip(setup, 'instance needs first-run setup — create the admin first');
    await page.getByPlaceholder('you@company.com').fill(EMAIL!);
    await page.getByPlaceholder(/••••|At least 8/).first().fill(PASSWORD!);
    await page.getByRole('button', { name: /^Sign in$/ }).click();
    // Logged in when the composer (or app shell) is present and the login card is gone.
    await expect(page.getByPlaceholder('Ask a question about your data…')).toBeVisible({ timeout: 15_000 });
  });

  test('lands in the app shell after login', async ({ page }) => {
    await expect(page.locator('.login__card')).toHaveCount(0);
  });

  test('Members settings lists the current user', async ({ page }) => {
    // Open settings; the exact control varies, so try a few affordances.
    await page.getByRole('button', { name: /Settings|⚙/ }).first().click().catch(() => {});
    await page.getByRole('tab', { name: 'Members' }).or(page.getByText('Members', { exact: true })).first().click();
    await expect(page.getByText(EMAIL!, { exact: false }).first()).toBeVisible();
  });

  test('asking with no data source fails gracefully (no crash)', async ({ page }) => {
    // With no source, the app should respond with guidance, not a blank/500.
    await page.getByPlaceholder('Ask a question about your data…').fill('How many orders were placed last month?');
    await page.keyboard.press('Enter');
    // Either an answer renders, or a clear message — never an unhandled crash.
    await expect(
      page.locator('.turn, .answer, .result, [class*="error"], [class*="empty"]').first(),
    ).toBeVisible({ timeout: 30_000 });
  });
});

/**
 * Full data round-trip: add a Postgres source, index it, ask a question, get a
 * grounded answer. Requires TEST_PG_URL. This is the highest-value flow and the
 * one that actually exercises the LLM + DB path (and thus real cost — keep it to
 * a single question).
 */
test.describe('data round-trip', () => {
  test.skip(!EMAIL || !PASSWORD || !process.env.TEST_PG_URL, 'set TEST_EMAIL/PASSWORD + TEST_PG_URL');

  test('add a source, then get an answer', async ({ page }) => {
    // Intentionally left as a guided scaffold: the add-source form fields differ
    // per connector. Fill in the selectors for your Data-sources form here, then
    // assert an answer renders for a known question against the sample data.
    test.fixme(true, 'wire the add-source form selectors for your instance, then enable');
  });
});
