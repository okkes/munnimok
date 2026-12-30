import { test, expect } from '@playwright/test';
import { VARIANTS, createPage, base } from '../helpers/base.js';

// a look, run by hand against the production build (never in CI): a payment opened by editing the address holds a step
// back while its note cannot be stored. The rules behind it are unit-tested (app/entryNumbers.test.ts, TxDetailScreen.test.tsx)

const PAYMENT = 'dm100';
const SIZES = [
  { name: 'phone', vp: { width: 393, height: 852 } },
  { name: 'desktop', vp: { width: 1440, height: 900 } },
];
const NOTE = '[data-testid="tx-detail-notes"]';
const FAILED = '[data-testid="tx-detail-notes-failed"]';
const TYPED = 'typed on the way out';

/** from here on the browser's own database refuses each row that carries the typed note, as a full device does */
const refuseTheNote = (page) =>
  page.evaluate((typed) => {
    for (const method of ['put', 'add']) {
      const real = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (value, ...rest) {
        if (JSON.stringify(value)?.includes(typed)) throw new DOMException('the device is full', 'QuotaExceededError');
        return real.call(this, value, ...rest);
      };
    }
  }, TYPED);

const entryNumber = (page) => page.evaluate(() => window.history.state?.__TSR_index);

for (const V of VARIANTS) {
  for (const size of SIZES) {
    for (const by of ['the arrow', 'the browser']) {
      test(`shots-hand-address a step back by ${by} is held [${V.id}, ${size.name}]`, async ({ browser }) => {
        const { page, ctx } = await createPage(browser, V);
        await base(page, V, { demo: true });
        await page.click('[data-testid="tab-transactions"]');
        await page.waitForSelector('[data-testid="tx-list"]');
        // the helper comes in by the phone's tab bar: the window takes its size once the list is open
        await page.setViewportSize(size.vp);
        const before = await page.evaluate(() => ({ url: window.location.href, length: window.history.length, number: window.history.state.__TSR_index }));

        await page.evaluate((id) => {
          window.location.href = `${window.location.pathname}#/transactions/${id}`;
        }, PAYMENT);
        await page.waitForSelector(NOTE);
        expect(await entryNumber(page)).toBe(before.number + 1);

        await refuseTheNote(page);
        await page.fill(NOTE, TYPED);
        // on a desktop the arrow is the pane's close button: it leaves without a step back
        if (by === 'the arrow') await page.click('[data-testid="tx-detail-back"]');
        // the step is held, so the navigation goBack waits for never ends
        else await page.goBack({ timeout: 3_000 }).catch(() => null);

        await expect(page.locator(FAILED)).toBeVisible();
        await expect(page.locator(NOTE)).toHaveValue(TYPED);
        await expect(page).toHaveURL(new RegExp(`#/transactions/${PAYMENT}$`));
        await expect.poll(() => page.evaluate(() => window.history.length)).toBe(before.length + 1);

        await page.click('[data-testid="tx-detail-notes-failed-discard"]');
        await expect(page.locator(NOTE)).toHaveCount(0);
        await expect(page).toHaveURL(before.url);
        expect(await page.evaluate(() => window.history.length)).toBe(before.length + 1);
        await ctx.close();
      });
    }
  }
}
