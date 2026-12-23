import { test, expect } from '@playwright/test';
import { VARIANTS, createPage, base, shot, teardown } from '../helpers/base.js';

for (const V of VARIANTS) {
  const k = (name) => `${name}--${V.id}`;

  test(`tx-a1 a manual transaction is created, opened and edited [${V.id}]`, async ({ browser }) => {
    const { page, ctx } = await createPage(browser, V);
    await base(page, V, { demo: true });
    await page.click('[data-testid="tab-transactions"]');
    await page.click('[data-testid="tx-add"]');
    await page.waitForSelector('[data-testid="txform-amount"]');
    await page.fill('[data-testid="txform-amount"]', '12,50');
    await page.fill('[data-testid="txform-merchant"]', 'Test Lunch');
    // the demo has several manual accounts: pick the main one
    await page.click('[data-testid="txform-account"]');
    await page.click('[data-testid="txform-account-demo_main"]');
    await page.click('[data-testid="txform-category"]');
    await page.click('[data-testid="part-cat-0"]');
    await page.waitForSelector('[data-testid="catpicker-search"]');
    await page.fill('[data-testid="catpicker-search"]', 'dining');
    await page.click('[data-testid="catpicker-restaurants"]');
    await page.click('[data-testid="part-cat-save"]');
    await shot(page, k('27-tx-create') + '--s1');
    await page.click('[data-testid="txform-save"]');
    await expect(page.locator('[data-testid="tx-detail-amount"]')).toContainText('12.50');
    await shot(page, k('09-tx-detail'));
    await page.goBack();
    await expect(page.locator('[data-testid="tx-list"]')).toContainText('Test Lunch');
    await expect(page.locator('[data-testid="tx-list"]')).toContainText('12.50');
    await shot(page, k('27-tx-create'));

    await page.locator('[data-testid^="tx-row-"]', { hasText: 'Test Lunch' }).first().click();
    await page.waitForSelector('[data-testid="screen-tx-detail"]');
    await page.click('[data-testid="tx-detail-edit"]');
    await page.waitForSelector('[data-testid="txform-amount"]');
    await page.fill('[data-testid="txform-amount"]', '99,99');
    await page.fill('[data-testid="txform-merchant"]', 'Lunch Corrected');
    await page.click('[data-testid="txform-save"]');
    await expect(page.locator('[data-testid="tx-detail-amount"]')).toContainText('99.99');
    await expect(page.locator('[data-testid="screen-tx-detail"]')).toContainText('Lunch Corrected');
    await shot(page, k('28-tx-edit'));
    await teardown(page, ctx, k('27-tx-create'));
  });

  // a save that writes a link is one storage transaction, and only a real engine ends one that is left waiting:
  // the unit tests' database cannot tell
  test(`tx-a2 a payment set aside to a pot and a payment paid back both save [${V.id}]`, async ({ browser }) => {
    const { page, ctx } = await createPage(browser, V);
    await base(page, V, { demo: true });
    await page.click('[data-testid="tab-transactions"]');
    await page.click('[data-testid="tx-add"]');
    await page.waitForSelector('[data-testid="txform-amount"]');
    await page.fill('[data-testid="txform-amount"]', '20,00');
    await page.fill('[data-testid="txform-merchant"]', 'Test Pot');
    await page.click('[data-testid="txform-account"]');
    await page.click('[data-testid="txform-account-demo_main"]');
    await page.click('[data-testid="txform-category"]');
    await page.click('[data-testid="part-cat-0"]');
    await page.fill('[data-testid="catpicker-search"]', 'dining');
    await page.click('[data-testid="catpicker-restaurants"]');
    await page.click('[data-testid="part-cat-save"]');
    await page.click('[data-testid="txform-save"]');
    await expect(page.locator('[data-testid="tx-detail-amount"]')).toContainText('20.00');

    // the payment becomes money set aside: its link to the pot and the pot's own row are one write
    await page.click('[data-testid="tx-detail-cats-edit"]');
    await page.click('[data-testid="part-cat-0"]');
    await page.fill('[data-testid="catpicker-search"]', 'set aside');
    await page.click('[data-testid="catpicker-savingDeposit"]');
    await page.click('[data-testid="counter-pick-demo_save"]');
    await page.click('[data-testid="counter-fork-create"]');
    await page.locator('[data-testid="part-cat-save"]').last().click();
    await expect(page.locator('[data-testid="tx-detail-category-row"]')).toContainText('Set aside');

    // money that came in pays a demo payment back: both payments change in one write
    await page.goto('/#/transactions/dm6');
    await page.click('[data-testid="reimb-add"]');
    await page.waitForSelector('[data-testid="reimb-link-list"]');
    await page.locator('[data-testid="reimb-link-list"] [data-testid$="-check"]').first().click();
    await page.click('[data-testid="reimb-save"]');
    await expect(page.locator('[data-testid="reimb-list"] [data-testid^="reimb-row-"]')).toHaveCount(1);
    await teardown(page, ctx, k('29-tx-links'));
  });
}
