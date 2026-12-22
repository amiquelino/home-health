import { test, expect } from '@playwright/test';

test.describe('Expired trial', () => {
  test.use({ storageState: 'e2e/.auth/expired.json' });

  // Regression for #41: /subscribe used to sit inside the layout that redirects there, so this
  // looped until the browser gave up (ERR_TOO_MANY_REDIRECTS) instead of showing the plans.
  test('app pages send the user to the plans, once', async ({ page }) => {
    await page.goto('/home');
    await expect(page).toHaveURL(/\/subscribe$/);
    await expect(page.getByRole('heading', { name: 'Escolha seu plano' })).toBeVisible();
  });

  test('subscribe page still offers a way out', async ({ page }) => {
    await page.goto('/subscribe');
    await expect(page.getByRole('button', { name: 'Sair' })).toBeVisible();
  });
});
