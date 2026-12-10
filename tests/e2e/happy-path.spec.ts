import { expect, test } from '@playwright/test';

test('happy path: load sample scenario, add hazard, plan, approve, deliver', async ({ page }) => {
  await page.goto('/');

  // Reset first so test is idempotent even if DB already existed
  await page.getByRole('button', { name: /Reset/i }).click();

  // 1. Load sample scenario
  await page.getByRole('button', { name: /Load sample scenario/i }).click();
  await expect(page.getByText('SAMPLE DATA ACTIVE')).toBeVisible();
  await expect(page.getByTestId('kpi-requests')).toHaveText('0 / 3');

  // 2. Add a hazard via map click
  await page.getByRole('button', { name: '+ Hazard' }).click();
  const mapEl = page.locator('.leaflet-container');
  const box = await mapEl.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box!.x + box!.width * 0.62, box!.y + box!.height * 0.42);

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Name').fill('E2E Flash Flood');
  await dialog.getByLabel(/Hazard Radius/i).fill('2');
  await dialog.getByRole('button', { name: /Confirm & Save/i }).click();
  await expect(dialog).toBeHidden();

  // 3. Plan dispatch
  await page.getByRole('tab', { name: /Dispatch/i }).click();
  await page.getByRole('button', { name: /Plan Dispatch/i }).click();

  // Wait for at least one Approve button to appear
  const approveBtn = page.getByRole('button', { name: 'Approve' }).first();
  await expect(approveBtn).toBeVisible({ timeout: 15_000 });

  // 4. Approve -> En route -> Mark delivered
  await approveBtn.click();
  const enRouteBtn = page.getByRole('button', { name: 'En route' }).first();
  await expect(enRouteBtn).toBeVisible();
  await enRouteBtn.click();

  const deliverBtn = page.getByRole('button', { name: 'Mark delivered' }).first();
  await expect(deliverBtn).toBeVisible();
  await deliverBtn.click();

  // 5. Assert request becomes delivered and KPI updates
  await expect(page.getByTestId('kpi-requests')).toHaveText('1 / 3');
  await expect(page.locator('[data-testid^="request-card-"]', { hasText: 'delivered' })).toHaveCount(
    1,
  );
});
