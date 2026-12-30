// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { DexieBackend } from '@/db/backend';
import { Repo } from '@/db/repo';
import { cashOutFields } from '@/domain/goals';
import { MunniDB } from '@/db/schema';
import { DEMO_SPACE_ID } from '@/db/seed';
import { PLAN_POOL_SET, planId } from '@/domain/planning';
import { tickField, tickedIn } from '@/domain/tickSet';
import { HlcClock } from '@/sync/hlc';
import { renderApp } from '@/test/harness';
import { fromAnotherDevice } from '@/test/lateData';
import { refuseWrites } from '@/test/refusedWrites';
import { pickedFields } from '@/test/ticks';
import { saveEvent } from '@/application/eventStore';
import { localToday } from '@/application/recurring';

/** a day of the current month, clamped so it exists in every month — inside the demo space's monthly period */
const thisMonth = (day: number): string => {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), Math.min(day, 28));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** rows the lean demo lacks, written once the boot chain has settled (the db.close trap) */
async function seedDemo(write: (repo: Repo) => Promise<void>) {
  const first = renderApp('/planning');
  await screen.findByTestId('screen-planning');
  await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
  const db = new MunniDB('munni_demo');
  await write(new Repo(new DexieBackend(db), new HlcClock('seed-plan'), { trackOutbox: false }));
  db.close();
  first.unmount();
}

const monthStart = (offset: number): string => {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};

async function seedPaidRecurring() {
  const first = renderApp('/planning');
  await screen.findByTestId('screen-planning');
  // the boot chain must settle before this handle's writes (db.close trap)
  await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
  const db = new MunniDB('munni_demo');
  const repo = new Repo(new DexieBackend(db), new HlcClock('seed-plan-rec'), { trackOutbox: false });
  await repo.upsert('recurring', DEMO_SPACE_ID, 'rec_plan', {
    name: 'Streamo',
    kind: 'subscription',
    amountCents: 1599,
    every: 'month',
    dueDay: 7,
    active: 1,
    logo: 'brands/netflix.svg',
  });
  await repo.upsert('transaction', DEMO_SPACE_ID, 'str_plan', {
    accountId: 'demo_main',
    date: thisMonth(new Date().getDate()),
    amountCents: -1599,
    currency: 'EUR',
    merchant: 'STREAMO',
    catId: 'subs',
    needsReview: 0,
    recurringId: 'rec_plan',
  });
  db.close();
  first.unmount();
}

// lean demo: checking €3,420.55 + the cash wallet make the pool; this month has consumption spending under €1,000
// and no housing spending
async function startEmptyPlan() {
  renderApp('/planning');
  await screen.findByTestId('screen-planning');
  fireEvent.click(await screen.findByTestId('plan-start-empty'));
  await screen.findByTestId('plan-header');
}

async function addHousingSubject(target: string) {
  fireEvent.click(screen.getByTestId('plan-segment-add-expenses'));
  await screen.findByTestId('plan-editor');
  fireEvent.change(screen.getByTestId('plan-editor-name'), { target: { value: 'Housing' } });
  fireEvent.click(screen.getByTestId('plan-editor-cat-housing'));
  fireEvent.change(screen.getByTestId('plan-editor-target'), { target: { value: target } });
  fireEvent.click(screen.getByTestId('plan-editor-save'));
  await waitFor(() => expect(screen.queryByTestId('plan-editor')).toBeNull());
}

describe('Planning (demo identity)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('starts an empty plan: the pool is left to give, a subject takes a target and fills from it', async () => {
    await startEmptyPlan();
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toMatch(/€[1-9]/));
    const before = screen.getByTestId('plan-toallocate').textContent;
    expect(screen.getByTestId('plan-ahead-count').textContent).toBe('0/3');

    await addHousingSubject('100');
    const row = await screen.findByText('Housing');
    expect(row).toBeTruthy();
    // no housing spending this month: the subject only needs its target
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Needs/));
    fireEvent.click(screen.getByTestId('plan-segment-fundall-expenses'));
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Funded/));
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).not.toBe(before));
  }, 20_000);

  it('#455: what a cashed-out goal bought sits under Goals as the goal itself — its category is not asked to answer for it', async () => {
    await seedDemo(async (repo) => {
      await repo.upsert('transaction', DEMO_SPACE_ID, 'bike_buy', {
        accountId: 'demo_main',
        date: thisMonth(new Date().getDate()),
        amountCents: -77_700,
        currency: 'EUR',
        merchant: 'Fietsenwinkel',
        catId: 'housingRent',
        needsReview: 0,
      });
      await repo.upsert('goal', DEMO_SPACE_ID, 'g_bike', {
        name: 'Bike',
        targetCents: 80_000,
        allocatedCents: 0,
        archived: 1,
        ...cashOutFields(thisMonth(1), [], ['bike_buy']),
      });
    });
    await startEmptyPlan();
    const row = await screen.findByTestId('plan-goal-bought-g_bike', {}, { timeout: 5000 });
    expect(row.textContent).toContain('Bike');
    expect(row.textContent).toMatch(/€777[.,]00/);
    expect(screen.getByTestId('plan-segment-goals').contains(row)).toBe(true);
    expect(screen.queryByTestId('plan-segment-empty-goals')).toBeNull();
    expect((await screen.findByTestId('plan-segment-unplanned')).textContent).not.toMatch(/777/);
  }, 20_000);

  it('a Needs chip funds its subject to the target with one tap; beyond the pool it asks once, then not again today', async () => {
    await startEmptyPlan();
    await addHousingSubject('500');
    const chip = (await screen.findAllByTestId(/^plan-subject-need-/))[0];
    fireEvent.click(chip);
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Funded/));
    expect(screen.queryByTestId('plan-overbudget-confirm')).toBeNull(); // the demo pool covers 500

    // a category without spending this month reads Needs (a subject with spending is born unfunded: Over by)
    fireEvent.click(screen.getByText('Housing'));
    await screen.findByTestId('plan-sheet');
    fireEvent.click(screen.getByTestId('plan-fund-edit'));
    await screen.findByTestId('plan-editor');
    fireEvent.change(screen.getByTestId('plan-editor-target'), { target: { value: '9999999' } });
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    await waitFor(() => expect(screen.queryByTestId('plan-editor')).toBeNull());
    fireEvent.click((await screen.findAllByTestId(/^plan-subject-need-/))[0]);
    await screen.findByTestId('plan-overbudget-confirm');
    fireEvent.click(screen.getByTestId('plan-overbudget-confirm'));
    await waitFor(() => expect(screen.queryByTestId(/^plan-subject-need-/)).toBeNull());
    expect(screen.getByTestId('plan-toallocate').textContent).toMatch(/-/);
    fireEvent.click(screen.getByTestId('plan-withdraw-all'));
    fireEvent.click(await screen.findByTestId('plan-withdraw-confirm-confirm'));
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).not.toMatch(/-/));
    const before = screen.getAllByTestId(/^plan-subject-need-/).length;
    expect(before).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByTestId(/^plan-subject-need-/)[0]);
    // a closed Sheet keeps its children, so the confirm button's absence proves nothing: the funding going through does
    await waitFor(() => expect(screen.queryAllByTestId(/^plan-subject-need-/)).toHaveLength(before - 1));
  }, 30_000);

  it('a subject the device cannot store stays in its editor with what was typed, which says so; the next press stores it', async () => {
    await startEmptyPlan();
    fireEvent.click(screen.getByTestId('plan-segment-add-expenses'));
    await screen.findByTestId('plan-editor');
    fireEvent.change(screen.getByTestId('plan-editor-name'), { target: { value: 'Housing' } });
    fireEvent.click(screen.getByTestId('plan-editor-cat-housing'));
    const editorNotes = () => screen.queryAllByTestId('plan-editor-blocker').map((note) => note.textContent);
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    expect(editorNotes()).toEqual(['Enter a target — 0 is fine while you do not know yet.']);
    // a target that stands there but is no amount is the field's to say
    fireEvent.change(screen.getByTestId('plan-editor-target'), { target: { value: '1.2.3' } });
    expect(await screen.findByTestId('unreadable-plan-editor-target')).toBeTruthy();
    expect(editorNotes()).toEqual([]);
    fireEvent.change(screen.getByTestId('plan-editor-target'), { target: { value: '500' } });
    const mend = refuseWrites('planSubject');
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    expect((await screen.findByTestId('plan-editor-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect((screen.getByTestId('plan-editor-name') as HTMLInputElement).value).toBe('Housing');
    expect((screen.getByTestId('plan-editor-target') as HTMLInputElement).value).toBe('500');
    await mend();
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    expect(await screen.findAllByTestId(/^plan-subject-need-/)).toHaveLength(1);
    // a tap on the page itself that the device cannot store says so on the page
    const mendAgain = refuseWrites('planSubject');
    fireEvent.click(screen.getAllByTestId(/^plan-subject-need-/)[0]);
    expect(await screen.findByTestId('plan-action-failed')).toBeTruthy();
    await mendAgain();
    fireEvent.click(screen.getAllByTestId(/^plan-subject-need-/)[0]);
    await waitFor(() => expect(screen.queryAllByTestId(/^plan-subject-need-/)).toHaveLength(0));
    expect(screen.queryByTestId('plan-action-failed')).toBeNull();
  }, 25_000);

  it('money for this period the device cannot store stays typed in its sheet, which says so; the next press stores it', async () => {
    await startEmptyPlan();
    fireEvent.click((await screen.findAllByTestId(/^plan-unplanned-(?!sheet|plan)/))[0]);
    fireEvent.change(await screen.findByTestId('plan-oneoff-input'), { target: { value: '25' } });
    const mend = refuseWrites('plan');
    fireEvent.click(screen.getByTestId('plan-oneoff-save'));
    expect((await screen.findByTestId('plan-oneoff-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect((screen.getByTestId('plan-oneoff-input') as HTMLInputElement).value).toBe('25');
    await mend();
    fireEvent.click(screen.getByTestId('plan-oneoff-save'));
    expect((await screen.findByTestId(/^plan-unplanned-oneoff-/)).textContent).toContain('25.00');
  }, 25_000);

  it('Fund all funds every subject of the segment to its target', async () => {
    await startEmptyPlan();
    await addHousingSubject('500');
    fireEvent.click(screen.getByTestId('plan-segment-add-expenses'));
    await screen.findByTestId('plan-editor');
    fireEvent.change(screen.getByTestId('plan-editor-name'), { target: { value: 'Food' } });
    fireEvent.click(screen.getByTestId('plan-editor-cat-consumption'));
    fireEvent.change(screen.getByTestId('plan-editor-target'), { target: { value: '400' } });
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    await waitFor(() => expect(screen.queryByTestId('plan-editor')).toBeNull());
    await screen.findByTestId('plan-segment-fundall-expenses');
    fireEvent.click(screen.getByTestId('plan-segment-fundall-expenses'));
    await waitFor(() => expect(screen.queryByTestId(/^plan-subject-need-/)).toBeNull());
    expect(screen.getByTestId('plan-segment-expenses').textContent).not.toMatch(/Needs/);
  }, 20_000);

  // pool rule: the head reads what the period started with, so a subject planned mid-period is born unfunded

  it('an unplanned main opens its sheet; Plan it makes a subject born unfunded whose spending reads Over by until it is funded', async () => {
    await startEmptyPlan();
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toMatch(/€[1-9]/));
    const before = screen.getByTestId('plan-toallocate').textContent;
    const row = (await screen.findAllByTestId(/^plan-unplanned-(?!sheet|plan)/))[0];
    const mainId = row.getAttribute('data-testid')!.replace('plan-unplanned-', '');
    fireEvent.click(row);
    await screen.findByTestId('plan-unplanned-sheet');
    expect(screen.getByTestId('plan-unplanned-sheet-spent').textContent).toMatch(/€[1-9]/);
    expect(screen.getByTestId('plan-unplanned-sheet-hint').textContent).toMatch(/already counts in the pool/);
    fireEvent.click(screen.getByTestId('plan-unplanned-plan'));
    await screen.findByTestId('plan-editor');
    expect((screen.getByTestId('plan-editor-target') as HTMLInputElement).value).toMatch(/[1-9]/);
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    await waitFor(() => expect(screen.queryByTestId('plan-editor')).toBeNull());
    await waitFor(() => expect(screen.queryByTestId(`plan-unplanned-${mainId}`)).toBeNull());
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Over by/));
    expect(screen.getByTestId('plan-toallocate').textContent).toBe(before);

    fireEvent.click(screen.getAllByTestId(/^plan-subject-(?!need-|status-|funded-|orphan-|logo-|bar-|overlap-|inpool-)/)[0]);
    await screen.findByTestId('plan-sheet');
    // #692: the subject's own page — nothing funded yet, so all that was spent is beyond the funding
    expect(screen.getByTestId('screen-plan-subject')).toBeTruthy();
    expect(screen.queryByTestId('plan-header')).toBeNull();
    expect(screen.getByTestId('plan-page-second').textContent).toMatch(/Overspent€[1-9]/);
    expect(screen.getByTestId('plan-page-spent').textContent).toMatch(/Spent€[1-9]/);
    // nothing changed yet: nothing to save, nothing to give back, and the pool still has money so it pays
    expect(screen.getByTestId('plan-fund-save')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('plan-fund-empty')).toHaveProperty('disabled', true);
    expect(screen.getByTestId('plan-fund-cover')).toHaveProperty('disabled', true);
    const poolBefore = screen.getByTestId('plan-page-pool').textContent;
    fireEvent.click(screen.getByTestId('plan-fund-fill'));
    // a draft: the page shows what the pool would be left with, the plan is untouched until Save changes
    expect(screen.getByTestId('plan-page-pool').textContent).not.toBe(poolBefore);
    expect(screen.getByTestId('plan-page-second').textContent).toMatch(/Not funded€0/);
    expect(screen.getByTestId('plan-fund-fill')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId('plan-fund-save'));
    await waitFor(() => expect(screen.queryByTestId('plan-sheet')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).not.toMatch(/Over by/));
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).not.toBe(before));
  }, 25_000);

  it('#613 #618: Back to the pool empties a subject in one tap, and the history names the subject and the amounts', async () => {
    await startEmptyPlan();
    const before = screen.getByTestId('plan-toallocate').textContent;
    await addHousingSubject('500');
    const openSubject = async () => {
      fireEvent.click((await screen.findAllByTestId(/^plan-subject-(?!need-|status-|funded-|orphan-|logo-|bar-|overlap-|inpool-)/))[0]);
      await screen.findByTestId('plan-sheet');
    };
    await openSubject();
    expect(screen.getByTestId('plan-fund-empty')).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByTestId('plan-fund-input'), { target: { value: '500' } });
    fireEvent.click(screen.getByTestId('plan-fund-save'));
    await waitFor(() => expect(screen.queryByTestId('plan-sheet')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).not.toBe(before));

    await openSubject();
    fireEvent.click(await screen.findByTestId('plan-fund-empty'));
    expect((screen.getByTestId('plan-fund-input') as HTMLInputElement).value).toBe('0.00');
    fireEvent.click(screen.getByTestId('plan-fund-save'));
    await waitFor(() => expect(screen.queryByTestId('plan-sheet')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toBe(before));

    fireEvent.click(screen.getAllByTestId('tab-home')[0]);
    await screen.findByTestId('screen-home');
    fireEvent.click(screen.getByTestId('home-notifications'));
    fireEvent.click(await screen.findByTestId('notif-tab-activity'));
    const list = await screen.findByTestId('history-list');
    await waitFor(() => expect(list.textContent).toContain('You took €500.00 back from Housing'));
    expect(list.textContent).toContain('You set aside €500.00 for Housing (was €0.00)');
    expect(list.textContent).toContain('You added Housing to the plan');
  }, 25_000);

  it('#614: the bell says a plan is in the red, and stops saying it once the plan is out of it', async () => {
    await startEmptyPlan();
    fireEvent.click((await screen.findAllByTestId(/^plan-unplanned-(?!sheet|plan)/))[0]);
    await screen.findByTestId('plan-unplanned-sheet');
    fireEvent.click(screen.getByTestId('plan-unplanned-plan'));
    await screen.findByTestId('plan-editor');
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Over by/));

    const redRow = () => [...document.querySelectorAll('[data-testid^="notif-inbox-"]')].find((el) => el.textContent?.includes('In the red in your plan'));
    const openBell = async () => {
      fireEvent.click(screen.getAllByTestId('tab-home')[0]);
      await screen.findByTestId('screen-home');
      fireEvent.click(screen.getByTestId('home-notifications'));
      await screen.findByTestId('notif-tab-notifications');
    };
    cleanup();
    renderApp('/planning');
    await screen.findByTestId('plan-header');
    await openBell();
    await waitFor(() => expect(redRow()).toBeTruthy());
    fireEvent.keyDown(document, { key: 'Escape' });

    fireEvent.click(screen.getAllByTestId('tab-planning')[0]);
    await screen.findByTestId('plan-header');
    fireEvent.click((await screen.findAllByTestId(/^plan-subject-(?!need-|status-|funded-|orphan-|logo-|bar-|overlap-|inpool-)/))[0]);
    await screen.findByTestId('plan-sheet');
    fireEvent.click(screen.getByTestId('plan-fund-fill'));
    fireEvent.click(screen.getByTestId('plan-fund-save'));
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).not.toMatch(/Over by/));

    await openBell();
    await waitFor(() => expect(redRow()).toBeUndefined());
  }, 30_000);

  // Plan it leaves the head unchanged: the money only moves from Unplanned into the subject

  it('a paid recurring cost is an Unplanned row with its logo; Plan it adds the mirrored subject and the head does not move', async () => {
    await seedPaidRecurring();
    await startEmptyPlan();
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toMatch(/€[1-9]/));
    const row = await screen.findByTestId('plan-unplanned-recurring-rec_plan');
    expect(row.textContent).toMatch(/Streamo/);
    expect(row.textContent).toMatch(/Recurring cost/);
    expect(row.textContent).toMatch(/15\.99/);
    expect(screen.getByTestId('plan-unplanned-logo-rec_plan').querySelector('img')?.getAttribute('src')).toBe('brands/netflix.svg');
    const before = screen.getByTestId('plan-toallocate').textContent;
    const startedBefore = screen.getByTestId('plan-pool-line').textContent;
    expect(startedBefore).toMatch(/Started with/);

    fireEvent.click(row);
    await screen.findByTestId('plan-unplanned-sheet');
    expect(screen.getByTestId('plan-unplanned-sheet-spent').textContent).toMatch(/15\.99/);
    expect(screen.getByTestId('plan-unplanned-sheet-hint').textContent).toMatch(/Recurring costs segment/);
    fireEvent.click(screen.getByTestId('plan-unplanned-plan'));
    await waitFor(() => expect(screen.queryByTestId('plan-unplanned-recurring-rec_plan')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('plan-segment-recurring').textContent).toMatch(/Streamo/));
    expect(screen.getAllByTestId(/^plan-subject-logo-/)).toHaveLength(1);
    expect(screen.getByTestId('plan-segment-recurring').textContent).toMatch(/Over by/);
    expect(screen.getByTestId('plan-toallocate').textContent).toBe(before);
    expect(screen.getByTestId('plan-pool-line').textContent).toBe(startedBefore);
  }, 30_000);

  it('Start over removes the plan after a confirm and the start screen comes back; starting again finds the money in the pool and the spending under Unplanned (#557)', async () => {
    await startEmptyPlan();
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toMatch(/€[1-9]/));
    const before = screen.getByTestId('plan-toallocate').textContent;
    const row = (await screen.findAllByTestId(/^plan-unplanned-(?!sheet|plan)/))[0];
    const mainId = row.getAttribute('data-testid')!.replace('plan-unplanned-', '');
    fireEvent.click(row);
    fireEvent.click(await screen.findByTestId('plan-unplanned-plan'));
    await screen.findByTestId('plan-editor');
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    await waitFor(() => expect(screen.queryByTestId('plan-editor')).toBeNull());
    await waitFor(() => expect(screen.queryByTestId(`plan-unplanned-${mainId}`)).toBeNull());
    await addHousingSubject('100');
    fireEvent.click(await screen.findByTestId('plan-segment-fundall-expenses'));
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).not.toBe(before));

    fireEvent.click(screen.getByTestId('plan-menu'));
    fireEvent.click(await screen.findByTestId('plan-menu-startOver'));
    await screen.findByTestId('plan-startover-confirm-body');
    fireEvent.click(screen.getByTestId('plan-startover-confirm-confirm'));
    await screen.findByTestId('plan-start');
    expect(screen.queryByTestId('plan-header')).toBeNull();
    expect(screen.queryByText('Housing')).toBeNull();
    fireEvent.click(screen.getByTestId('plan-start-empty'));
    await screen.findByTestId(`plan-unplanned-${mainId}`);
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toBe(before));
    expect(screen.getByTestId('plan-segment-empty-expenses')).toBeTruthy();
  }, 25_000);

  it('Start over belongs to this period: a period planned ahead does not offer it', async () => {
    await startEmptyPlan();
    await addHousingSubject('100');
    await screen.findByText('Housing');
    fireEvent.click(screen.getByTestId('plan-next'));
    fireEvent.click(await screen.findByTestId('plan-ahead-start'));
    await screen.findByTestId('plan-header');
    fireEvent.click(screen.getByTestId('plan-menu'));
    await screen.findByTestId('plan-menu-blueprints');
    expect(screen.queryByTestId('plan-menu-startOver')).toBeNull();
  }, 20_000);

  it('a subject in the red is covered from one with room; the tab wears the dot', async () => {
    await startEmptyPlan();
    await addHousingSubject('500');
    fireEvent.click(screen.getByTestId('plan-segment-add-expenses'));
    await screen.findByTestId('plan-editor');
    fireEvent.change(screen.getByTestId('plan-editor-name'), { target: { value: 'Food' } });
    fireEvent.click(screen.getByTestId('plan-editor-cat-consumption'));
    fireEvent.change(screen.getByTestId('plan-editor-target'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    await waitFor(() => expect(screen.queryByTestId('plan-editor')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Over by/));
    // the sidebar and the bottom bar both carry the tab, so both wear the dot
    await waitFor(() => expect(screen.getAllByTestId('tab-planning-dot').length).toBeGreaterThan(0));

    fireEvent.click(screen.getByTestId('plan-fill-all'));
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Funded/));
    // #692: while the pool has money the pool pays — Cover from… is for when nothing is left to give
    fireEvent.click(screen.getByText('Food'));
    await screen.findByTestId('plan-sheet');
    expect(screen.getByTestId('plan-fund-cover')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId('plan-page-back'));
    await screen.findByTestId('plan-header');
    // Housing takes everything the pool has, and more
    fireEvent.click(screen.getByText('Housing'));
    await screen.findByTestId('plan-sheet');
    fireEvent.change(screen.getByTestId('plan-fund-input'), { target: { value: '9999999' } });
    fireEvent.click(screen.getByTestId('plan-fund-save'));
    fireEvent.click(await screen.findByTestId('plan-overbudget-confirm'));
    await screen.findByTestId('plan-header');
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toMatch(/-/));

    fireEvent.click(screen.getByText('Food'));
    await screen.findByTestId('plan-sheet');
    expect(screen.getByTestId('plan-page-second').textContent).toMatch(/Overspent/);
    fireEvent.click(screen.getByTestId('plan-fund-cover'));
    await screen.findByTestId('plan-cover-list');
    // the candidate rows, not the list container
    fireEvent.click(screen.getAllByTestId(/^plan-cover-(?!list)/).find((el) => el.textContent?.includes('Housing'))!);
    // the page stays and shows the subject out of the red
    await waitFor(() => expect(screen.getByTestId('plan-page-second').textContent).not.toMatch(/Overspent/));
    fireEvent.click(screen.getByTestId('plan-page-back'));
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).not.toMatch(/Over by/));
  }, 30_000);

  it('blueprints keep a shape, the sandbox is a copy, a period ahead fills from what is left', async () => {
    await startEmptyPlan();
    await addHousingSubject('100');
    await screen.findByText('Housing');
    fireEvent.click(screen.getByTestId('plan-menu'));
    fireEvent.click(await screen.findByTestId('plan-menu-blueprints'));
    await screen.findByTestId('plan-blueprints');
    fireEvent.change(screen.getByTestId('plan-bp-name'), { target: { value: 'Normal' } });
    fireEvent.click(screen.getByTestId('plan-bp-save'));
    await waitFor(() => expect(screen.getAllByTestId(/^plan-bp-row-/)).toHaveLength(1));
    // the copied subjects land a tick after the blueprint row — wait for the count
    await waitFor(() => expect(screen.getByTestId(/^plan-bp-row-/).textContent).toMatch(/1 subjects/));
    fireEvent.change(screen.getByTestId('plan-bp-name'), { target: { value: 'Twin' } });
    fireEvent.click(screen.getByTestId('plan-bp-save'));
    await screen.findByTestId('plan-bp-same');
    fireEvent.keyDown(document.body, { key: 'Escape' });

    fireEvent.click(screen.getByTestId('plan-menu'));
    fireEvent.click(await screen.findByTestId('plan-menu-sandbox'));
    await screen.findByTestId('plan-sandbox-strip');
    await waitFor(() => expect(screen.getByTestId('plan-mode-sandbox').getAttribute('aria-pressed')).toBe('true'));
    fireEvent.click(screen.getByTestId('plan-sandbox-finalize'));
    await waitFor(() => expect(screen.queryByTestId('plan-sandbox-strip')).toBeNull(), { timeout: 5000 });
    await screen.findByText('Housing', {}, { timeout: 5000 });

    fireEvent.click(screen.getByTestId('plan-ahead'));
    await screen.findByTestId('plan-ahead-sheet');
    fireEvent.click(screen.getByTestId('plan-ahead-fund'));
    await waitFor(() => expect(screen.getAllByTestId(/^plan-ahead-row-/)).toHaveLength(1));
    // the copied subject is funded a tick after its row lands
    await waitFor(() => expect(screen.getByTestId('plan-ahead-sheet-circle-count').textContent).toBe('1/3'), { timeout: 5000 });
  }, 25_000);

  it('a blueprint’s new name is stored when the sheet is closed over it; one the device cannot store brings the sheet back', async () => {
    await startEmptyPlan();
    await addHousingSubject('100');
    await screen.findByText('Housing');
    const openSheet = async () => {
      fireEvent.click(screen.getByTestId('plan-menu'));
      fireEvent.click(await screen.findByTestId('plan-menu-blueprints'));
      await screen.findByTestId('plan-blueprints');
    };
    await openSheet();
    fireEvent.change(screen.getByTestId('plan-bp-name'), { target: { value: 'Normal' } });
    fireEvent.click(screen.getByTestId('plan-bp-save'));
    const row = await screen.findByTestId(/^plan-bp-row-/);
    const id = row.dataset.testid!.slice('plan-bp-row-'.length);
    const db = new MunniDB('munni_demo');
    const named = async () => (await db.plans.get(id))?.name;

    fireEvent.click(screen.getByTestId(`plan-bp-rename-${id}`));
    fireEvent.change(screen.getByTestId(`plan-bp-rename-input-${id}`), { target: { value: 'Lean month' } });
    const mend = refuseWrites('plan');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(await screen.findByTestId(`plan-bp-rename-failed-${id}`)).toBeTruthy();
    expect((screen.getByTestId(`plan-bp-rename-input-${id}`) as HTMLInputElement).value).toBe('Lean month');
    expect(await named()).toBe('Normal');
    await mend();
    fireEvent.click(screen.getByTestId(`plan-bp-rename-failed-${id}-retry`));
    await waitFor(async () => expect(await named()).toBe('Lean month'));
    await waitFor(() => expect(screen.queryByTestId(`plan-bp-rename-input-${id}`)).toBeNull());

    await openSheet();
    fireEvent.click(await screen.findByTestId(`plan-bp-rename-${id}`));
    fireEvent.change(await screen.findByTestId(`plan-bp-rename-input-${id}`), { target: { value: 'Holiday month' } });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(async () => expect(await named()).toBe('Holiday month'));
    db.close();
  }, 25_000);

  it('“in the red” opens a review that walks the red subjects one by one — nothing moves until a source is picked; covered past its target the bar wears stripes (#557, #517)', async () => {
    await startEmptyPlan();
    fireEvent.click(screen.getByTestId('plan-segment-add-expenses'));
    await screen.findByTestId('plan-editor');
    fireEvent.change(screen.getByTestId('plan-editor-name'), { target: { value: 'Food' } });
    fireEvent.click(screen.getByTestId('plan-editor-cat-consumption'));
    fireEvent.change(screen.getByTestId('plan-editor-target'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    await waitFor(() => expect(screen.queryByTestId('plan-editor')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Over by/));

    fireEvent.click(await screen.findByTestId('plan-attention-review'));
    await screen.findByTestId('plan-review');
    expect(screen.getByTestId('plan-review-progress').textContent).toBe('1 of 1');
    // #692: no explainer line — the red pill and the sources say it
    expect(screen.queryByTestId('plan-review-why')).toBeNull();
    expect(screen.getByTestId('plan-review-status').textContent).toMatch(/Over by/);
    expect(screen.getByTestId('plan-review-from-pool').textContent).toMatch(/leaves €[1-9]/);
    fireEvent.click(screen.getByTestId('plan-review-from-pool'));
    await screen.findByTestId('plan-review-done');
    expect(screen.getByTestId('plan-review-done').textContent).toMatch(/out of the red/);
    fireEvent.click(screen.getByTestId('plan-review-close'));
    await waitFor(() => expect(screen.queryByTestId('plan-attention')).toBeNull());
    expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/past target/);
    expect(screen.getAllByTestId(/^plan-subject-bar-.*-stripes$/)).toHaveLength(1);
  }, 30_000);

  it('#669: with nothing left to give, the review still offers the pool — it goes below zero and says so', async () => {
    await startEmptyPlan();
    await addHousingSubject('9999999');
    fireEvent.click((await screen.findAllByTestId(/^plan-subject-need-/))[0]);
    fireEvent.click(await screen.findByTestId('plan-overbudget-confirm'));
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toMatch(/-/));

    fireEvent.click(screen.getByTestId('plan-segment-add-expenses'));
    await screen.findByTestId('plan-editor');
    fireEvent.change(screen.getByTestId('plan-editor-name'), { target: { value: 'Food' } });
    fireEvent.click(screen.getByTestId('plan-editor-cat-consumption'));
    fireEvent.change(screen.getByTestId('plan-editor-target'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Over by/));

    fireEvent.click(await screen.findByTestId('plan-attention-review'));
    await screen.findByTestId('plan-review');
    const pool = screen.getByTestId('plan-review-from-pool');
    expect(pool.textContent).toMatch(/takes the pool to/);
    expect(pool.textContent).toMatch(/-€[1-9]/);
    fireEvent.click(pool);
    await screen.findByTestId('plan-review-done');
    expect(screen.getByTestId('plan-review-done').textContent).toMatch(/out of the red/);
  }, 30_000);

  it('an unplanned main is funded for this period only: the row reads funded, the head comes down, and nothing joins the plan (#494)', async () => {
    await startEmptyPlan();
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toMatch(/€[1-9]/));
    const before = screen.getByTestId('plan-toallocate').textContent;
    const row = (await screen.findAllByTestId(/^plan-unplanned-(?!sheet|plan|oneoff|logo)/))[0];
    const mainId = row.getAttribute('data-testid')!.replace('plan-unplanned-', '');
    fireEvent.click(row);
    await screen.findByTestId('plan-oneoff');
    expect(screen.getByTestId('plan-oneoff-hint').textContent).toMatch(/does not carry it over/);
    // what it holds and what it still lacks stand apart from the field, which is the total
    expect(screen.getByTestId('plan-oneoff-funded').textContent).toMatch(/Funded€0[.,]00/);
    expect(screen.getByTestId('plan-oneoff-needed').textContent).toMatch(/Still needed€[1-9]/);
    fireEvent.click(screen.getByTestId('plan-oneoff-chip-spent'));
    fireEvent.click(screen.getByTestId('plan-oneoff-save'));
    await screen.findByTestId(`plan-unplanned-oneoff-${mainId}`);
    fireEvent.click(screen.getByTestId(`plan-unplanned-${mainId}`));
    await waitFor(() => expect(screen.getByTestId('plan-oneoff-funded').textContent).toMatch(/Funded€[1-9]/));
    expect(screen.getByTestId('plan-oneoff-needed').textContent).toMatch(/Still needed€0[.,]00/);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByTestId(`plan-unplanned-${mainId}`).textContent).toMatch(/Funded/);
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).not.toBe(before));
    expect(screen.getByTestId('plan-segment-empty-expenses')).toBeTruthy();
  }, 20_000);

  it('a segment folds into one line and opens again (#518)', async () => {
    await startEmptyPlan();
    await addHousingSubject('100');
    fireEvent.click(screen.getByTestId('plan-segment-fold-expenses'));
    expect(screen.getByTestId('plan-segment-fold-expenses').getAttribute('aria-expanded')).toBe('false');
    await screen.findByTestId('plan-segment-summary-expenses');
    await waitFor(() => expect(screen.queryByText('Housing')).toBeNull());
    fireEvent.click(screen.getByTestId('plan-segment-summary-expenses'));
    await screen.findByText('Housing');
    await waitFor(() => expect(screen.queryByTestId('plan-segment-summary-expenses')).toBeNull());
  }, 20_000);

  it('a new period carries the last plan over by itself instead of showing the start screen (#557)', async () => {
    const previous = monthStart(-1);
    await seedDemo(async (repo) => {
      const last = planId(DEMO_SPACE_ID, 'actual', previous);
      await repo.upsert('plan', DEMO_SPACE_ID, last, { kind: 'actual', periodStart: previous });
      await repo.upsert('planSubject', DEMO_SPACE_ID, 'carry_housing', { planId: last, segment: 'expenses', order: 0, name: 'Housing', catIds: ['housing'], targetCents: 50_000, fundedCents: 50_000 });
    });
    renderApp('/planning');
    await screen.findByTestId('plan-header');
    expect(await screen.findByText('Housing')).toBeTruthy();
    expect(screen.queryByTestId('plan-start')).toBeNull();
    expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Needs/);
  }, 20_000);

  it('#692: with a last plan to carry over, a new sandbox asks how it begins and the start screen offers the carry-over after Start over', async () => {
    const previous = monthStart(-1);
    await seedDemo(async (repo) => {
      const last = planId(DEMO_SPACE_ID, 'actual', previous);
      await repo.upsert('plan', DEMO_SPACE_ID, last, { kind: 'actual', periodStart: previous });
      await repo.upsert('planSubject', DEMO_SPACE_ID, 'carry_housing', { planId: last, segment: 'expenses', order: 0, name: 'Housing', catIds: ['housing'], targetCents: 50_000, fundedCents: 50_000 });
    });
    renderApp('/planning');
    await screen.findByTestId('plan-header');
    await screen.findByText('Housing');

    fireEvent.click(screen.getByTestId('plan-menu'));
    fireEvent.click(await screen.findByTestId('plan-menu-sandbox'));
    await screen.findByTestId('plan-sandbox-from');
    expect(screen.getByTestId('plan-sandbox-from-plan').textContent).toMatch(/Copy of this plan/);
    fireEvent.click(screen.getByTestId('plan-sandbox-from-rollover'));
    await screen.findByTestId('plan-sandbox-strip');
    await waitFor(() => expect(screen.getByTestId('plan-mode-sandbox').getAttribute('aria-pressed')).toBe('true'));
    await screen.findByText('Housing');
    fireEvent.click(screen.getByTestId('plan-sandbox-discard'));
    fireEvent.click(await screen.findByTestId('plan-sandbox-discard-confirm-confirm'));
    await waitFor(() => expect(screen.queryByTestId('plan-sandbox-strip')).toBeNull(), { timeout: 5000 });

    fireEvent.click(screen.getByTestId('plan-menu'));
    fireEvent.click(await screen.findByTestId('plan-menu-startOver'));
    fireEvent.click(await screen.findByTestId('plan-startover-confirm-confirm'));
    await screen.findByTestId('plan-start');
    expect(screen.getByTestId('plan-start-rollover').textContent).toMatch(/Carry over from .+With what was set aside before/);
    expect(screen.getByTestId('plan-start-last').textContent).toMatch(/With nothing set aside yet/);
    fireEvent.click(screen.getByTestId('plan-start-rollover'));
    await screen.findByTestId('plan-header');
    expect(await screen.findByText('Housing')).toBeTruthy();
  }, 30_000);

  it('an event joins the plan from its own segment; its target spreads the estimate — or the person’s own total — over the periods until it starts (#504)', async () => {
    await seedDemo(async (repo) => {
      await saveEvent(repo, DEMO_SPACE_ID, 'evt_plan', { name: 'Ski trip', from: `${monthStart(2).slice(0, 8)}10`, budgetCents: 90_000 });
      await saveEvent(repo, DEMO_SPACE_ID, 'evt_old', { name: 'Old party', from: '2020-01-01', to: '2020-01-02', budgetCents: 1_000 });
    });
    await startEmptyPlan();
    fireEvent.click(screen.getByTestId('plan-segment-add-events'));
    await screen.findByTestId('plan-add-source');
    expect(screen.queryByTestId('plan-add-source-evt_old')).toBeNull();
    fireEvent.click(screen.getByTestId('plan-add-source-evt_plan'));
    fireEvent.click(screen.getByTestId('plan-add-source-save'));
    await waitFor(() => expect(screen.getByTestId('plan-segment-events').textContent).toMatch(/Ski trip/));
    // this period, the next and the trip's own: a third of €900
    expect(screen.getByTestId('plan-segment-events').textContent).toMatch(/300\.00/);
    fireEvent.click(screen.getByText('Ski trip'));
    await screen.findByTestId('plan-event-total');
    expect(screen.getByTestId('plan-event-total-note').textContent).toMatch(/estimate/);
    fireEvent.change(screen.getByTestId('plan-event-total-input'), { target: { value: '1200' } });
    fireEvent.click(screen.getByTestId('plan-event-total-save'));
    await waitFor(() => expect(screen.getByTestId('plan-sheet').textContent).toMatch(/400\.00/));
  }, 25_000);

  it('a budget that counts a category blocks it in the expense editor, and leaves the plan from right there (#535)', async () => {
    await seedDemo(async (repo) => {
      await repo.upsert('budget', DEMO_SPACE_ID, 'bud_food', { name: 'Food', amountCents: 20_000, every: 'month', anchor: monthStart(0), catIds: ['consumption'], active: 1 });
    });
    await startEmptyPlan();
    fireEvent.click(screen.getByTestId('plan-segment-add-budgets'));
    fireEvent.click(await screen.findByTestId('plan-add-source-bud_food'));
    fireEvent.click(screen.getByTestId('plan-add-source-save'));
    await waitFor(() => expect(screen.getByTestId('plan-segment-budgets').textContent).toMatch(/Food/));

    fireEvent.click(screen.getByTestId('plan-segment-add-expenses'));
    await screen.findByTestId('plan-editor');
    fireEvent.change(screen.getByTestId('plan-editor-name'), { target: { value: 'Consumption' } });
    fireEvent.click(screen.getByTestId('plan-editor-cat-consumption'));
    fireEvent.change(screen.getByTestId('plan-editor-target'), { target: { value: '100' } });
    expect(screen.getByTestId('plan-editor-budget-consumption').textContent).toMatch(/Counted by the budget Food/);
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    expect(screen.getAllByTestId('plan-editor-blocker').some((el) => /another subject/.test(el.textContent ?? ''))).toBe(true);
    expect(screen.getByTestId('plan-editor')).toBeTruthy();
    fireEvent.click(screen.getByTestId('plan-editor-remove-consumption'));
    await waitFor(() => expect(screen.queryByTestId('plan-editor-budget-consumption')).toBeNull());
    fireEvent.click(screen.getByTestId('plan-editor-save'));
    await waitFor(() => expect(screen.queryByTestId('plan-editor')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('plan-segment-expenses').textContent).toMatch(/Consumption/));
    expect(screen.getByTestId('plan-segment-empty-budgets')).toBeTruthy();
  }, 30_000);

  it('the money pool offers a credit card too (#532)', async () => {
    await seedDemo(async (repo) => {
      await repo.upsert('account', DEMO_SPACE_ID, 'card_plan', { name: 'Visa', type: 'credit', currency: 'EUR', balanceCents: -12_000, source: 'manual' });
    });
    await startEmptyPlan();
    fireEvent.click(screen.getByTestId('plan-menu'));
    fireEvent.click(await screen.findByTestId('plan-menu-pool'));
    await screen.findByTestId('plan-pool');
    expect(screen.getByTestId('plan-pool-card_plan').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('plan-pool-credit').textContent).toMatch(/credit card/);
    fireEvent.click(screen.getByTestId('plan-pool-card_plan'));
    expect(screen.getByTestId('plan-pool-card_plan').getAttribute('aria-pressed')).toBe('true');
  }, 20_000);

  it('the home block and the settings door open the plan; the recurring manager keeps a way back', async () => {
    await startEmptyPlan();
    fireEvent.click(screen.getByTestId('tab-home'));
    await screen.findByTestId('screen-home');
    await screen.findByTestId('home-planning');
    fireEvent.click(screen.getByTestId('home-recurring-all'));
    await screen.findByTestId('screen-recurring');
    expect(screen.getByTestId('recurring-back')).toBeTruthy();
    fireEvent.click(screen.getByTestId('tab-settings'));
    await screen.findByTestId('screen-settings');
    expect(screen.getByTestId('settings-recurring-row')).toBeTruthy();
    fireEvent.click(screen.getByTestId('settings-planning-row'));
    await screen.findByTestId('screen-planning');
  }, 20_000);
});

describe('Planning with an account in another currency (#804)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  const dollars = (repo: Repo) => repo.upsert('account', DEMO_SPACE_ID, 'usd_plan', { name: 'Dollars', type: 'checking', currency: 'USD', balanceCents: 125_00, source: 'manual' });

  it('with a rate the dollar account counts and the plan’s figures and the pool’s total read ≈', async () => {
    await seedDemo(async (repo) => {
      await dollars(repo);
      await repo.upsert('transaction', DEMO_SPACE_ID, 'usd_rent', { accountId: 'usd_plan', date: localToday(), amountCents: -25_00, currency: 'USD', merchant: 'Landlord', catId: 'housingRent', needsReview: 0 });
      await repo.store.metaPut('fxRates', { v: 2, fixings: { [localToday()]: { USD: '1.25' } }, asked: {} });
    });
    await startEmptyPlan();
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toMatch(/^≈ €[1-9]/));
    // the Unplanned row of a payment in dollars reads its spending in euro, marked
    expect(screen.getByTestId('plan-unplanned-housing').textContent).toMatch(/≈ €20\.00/);
    expect(screen.getByTestId('plan-pool-line').textContent).toMatch(/≈ €[1-9]/);
    expect(screen.queryByTestId('plan-not-counted')).toBeNull();
    fireEvent.click(screen.getByTestId('plan-menu'));
    fireEvent.click(await screen.findByTestId('plan-menu-pool'));
    await waitFor(() => expect(screen.getByTestId('plan-pool-total').textContent).toMatch(/^≈ €[1-9]/));
    expect(screen.queryByTestId('plan-pool-not-counted')).toBeNull();
  }, 20_000);

  it('a converted balance does not mark what was spent in the space’s own currency', async () => {
    await seedDemo(async (repo) => {
      await dollars(repo);
      await repo.store.metaPut('fxRates', { v: 2, fixings: { [localToday()]: { USD: '1.25' } }, asked: {} });
    });
    await startEmptyPlan();
    await waitFor(() => expect(screen.getByTestId('plan-pool-line').textContent).toMatch(/balances ≈ €[1-9]/));
    expect(screen.getByTestId('plan-pool-line').textContent).toMatch(/plus €[1-9]/);
  }, 20_000);

  it('without a rate the dollar account is left out and the plan says one amount is not counted', async () => {
    await seedDemo(dollars);
    await startEmptyPlan();
    await waitFor(() => expect(screen.getByTestId('plan-not-counted').textContent).toMatch(/1 amount without an exchange rate/));
    expect(screen.getByTestId('plan-toallocate').textContent).not.toMatch(/≈/);
    fireEvent.click(screen.getByTestId('plan-menu'));
    fireEvent.click(await screen.findByTestId('plan-menu-pool'));
    await waitFor(() => expect(screen.getByTestId('plan-pool-not-counted').textContent).toMatch(/1 amount/));
    expect(screen.getByTestId('plan-pool-total').textContent).not.toMatch(/≈/);
  }, 20_000);

  it('Home’s plan block marks what is left to give when the pool holds a converted account', async () => {
    await seedDemo(async (repo) => {
      await dollars(repo);
      await repo.store.metaPut('fxRates', { v: 2, fixings: { [localToday()]: { USD: '1.25' } }, asked: {} });
    });
    await startEmptyPlan();
    fireEvent.click(screen.getByTestId('tab-home'));
    await waitFor(() => expect(screen.getByTestId('home-planning-left').textContent).toMatch(/^≈ €[1-9]/), { timeout: 5000 });
    expect(screen.queryByTestId('home-planning-not-counted')).toBeNull();
  }, 20_000);

  it('Home’s plan block says one amount is not counted while the dollar account has no rate', async () => {
    await seedDemo(dollars);
    await startEmptyPlan();
    fireEvent.click(screen.getByTestId('tab-home'));
    await waitFor(() => expect(screen.getByTestId('home-planning-not-counted').textContent).toMatch(/1 amount/), { timeout: 5000 });
    expect(screen.getByTestId('home-planning-left').textContent).not.toMatch(/≈/);
  }, 20_000);

  it('a pool all in euro shows no mark and no note', async () => {
    await startEmptyPlan();
    await waitFor(() => expect(screen.getByTestId('plan-toallocate').textContent).toMatch(/€[1-9]/));
    expect(screen.getByTestId('plan-toallocate').textContent).not.toMatch(/≈/);
    expect(screen.queryByTestId('plan-not-counted')).toBeNull();
  }, 20_000);
});

describe('a change made elsewhere while a plan’s sheet is open', () => {
  const PLAN = planId(DEMO_SPACE_ID, 'actual', monthStart(0));

  /** this month's plan with three subjects, opened; `elsewhere` writes from another device */
  async function openPlan() {
    await seedDemo(async (repo) => {
      await repo.upsert('plan', DEMO_SPACE_ID, PLAN, { kind: 'actual', periodStart: monthStart(0) });
      for (const [order, name] of ['Rent', 'Food', 'Fun'].entries()) {
        await repo.upsert('planSubject', DEMO_SPACE_ID, `sub-${name}`, { planId: PLAN, segment: 'expenses', order, name, catIds: [], fundedCents: 0 });
      }
    });
    renderApp('/planning');
    await screen.findByTestId('plan-header');
  }
  const elsewhere = (write: (repo: Repo) => Promise<void>) => fromAnotherDevice('munni_demo', write);
  const menu = async (item: string) => {
    fireEvent.click(screen.getByTestId('plan-menu'));
    fireEvent.click(await screen.findByTestId(`plan-menu-${item}`));
  };
  const pressed = (id: string) => screen.getByTestId(id).getAttribute('aria-pressed');
  const stored = async <T,>(read: (db: MunniDB) => Promise<T>): Promise<T> => {
    const db = new MunniDB('munni_demo');
    try {
      return await read(db);
    } finally {
      db.close();
    }
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('keeps each pool account the person ticked or cleared, follows the space in every other one, and saves both', async () => {
    await openPlan();
    await menu('pool');
    await screen.findByTestId('plan-pool');
    expect(pressed('plan-pool-demo_save')).toBe('false');
    await elsewhere(async (repo) => {
      await repo.upsert('space', DEMO_SPACE_ID, DEMO_SPACE_ID, pickedFields(PLAN_POOL_SET, ['demo_main', 'demo_save']));
    });
    await waitFor(() => expect(pressed('plan-pool-demo_save')).toBe('true'));

    fireEvent.click(screen.getByTestId('plan-pool-demo_main'));
    expect(pressed('plan-pool-demo_main')).toBe('false');
    await elsewhere(async (repo) => {
      await repo.upsert('space', DEMO_SPACE_ID, DEMO_SPACE_ID, { [tickField(PLAN_POOL_SET, 'demo_save')]: 0, [tickField(PLAN_POOL_SET, 'jar')]: 1 } as never);
      // last, so that its row on show says the change above is in as well
      await repo.upsert('account', DEMO_SPACE_ID, 'jar', { name: 'Jar', type: 'cash', source: 'manual', currency: 'EUR', balanceCents: 1_000 });
    });
    await screen.findByTestId('plan-pool-jar');
    // whatever that drawing still sets off has had its turn
    await act(async () => undefined);
    // theirs stays cleared; the two they never touched are as the other device left them
    expect(['demo_main', 'demo_save', 'jar'].map((id) => pressed(`plan-pool-${id}`))).toEqual(['false', 'false', 'true']);

    fireEvent.click(screen.getByTestId('plan-pool-save'));
    await waitFor(async () => expect(tickedIn((await stored((db) => db.spaces.get(DEMO_SPACE_ID)))!, PLAN_POOL_SET)).toEqual(['jar']));
  }, 20_000);

  it('keeps a segment another device hid hidden when one is switched off here and saved', async () => {
    await openPlan();
    await menu('segments');
    await screen.findByTestId('plan-segments');
    const toggle = (kind: string) => screen.getByTestId(`plan-segments-toggle-${kind}`);
    const eventsShown = toggle('events').outerHTML;
    fireEvent.click(toggle('goals'));
    await elsewhere(async (repo) => {
      await repo.upsert('plan', DEMO_SPACE_ID, PLAN, { 'segmentHidden/events': 1, segmentOrder: ['goals', 'events'] });
    });
    await waitFor(() => expect(toggle('events').outerHTML).not.toBe(eventsShown));

    fireEvent.click(screen.getByTestId('plan-segments-save'));
    await waitFor(async () => {
      const plan = (await stored((db) => db.plans.get(PLAN)))!;
      expect(tickedIn(plan, 'segmentHidden')).toEqual(['events', 'goals']);
      // the order was not touched here: the other device's stands
      expect(plan.segmentOrder).toEqual(['goals', 'events']);
    });
  }, 20_000);

  it('leaves a segment switched off, also when the plan is written meanwhile', async () => {
    await openPlan();
    await menu('segments');
    await screen.findByTestId('plan-segments');
    const goals = () => screen.getByTestId('plan-segments-toggle-goals');
    const before = goals().outerHTML;
    fireEvent.click(goals());
    const off = goals().outerHTML;
    expect(off).not.toBe(before);
    await elsewhere(async (repo) => {
      await repo.upsert('planSubject', DEMO_SPACE_ID, 'sub-Food', { name: 'Dog biscuits' });
    });
    await screen.findByText('Dog biscuits');
    expect(goals().outerHTML).toBe(off);
  }, 20_000);

  it('leaves the subjects in the order they were dragged to, and puts one that joined meanwhile last', async () => {
    await openPlan();
    await menu('reorder');
    fireEvent.click(await screen.findByTestId('plan-reorder-expenses'));
    await screen.findByTestId('plan-reorder');
    const rows = () => screen.getAllByTestId(/^plan-reorder-row-/).map((row) => row.getAttribute('data-testid')!.replace('plan-reorder-row-sub-', ''));
    expect(rows()).toEqual(['Rent', 'Food', 'Fun']);
    for (const [i, row] of screen.getAllByTestId(/^plan-reorder-row-/).entries()) {
      row.getBoundingClientRect = () => ({ top: i * 40, bottom: i * 40 + 40, left: 0, width: 300, height: 40 }) as DOMRect;
    }
    const handle = screen.getByTestId('plan-reorder-drag-sub-Rent');
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 10 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 90 });
    fireEvent.pointerUp(handle, { pointerId: 1 });
    await waitFor(() => expect(rows()).toEqual(['Food', 'Fun', 'Rent']));
    await elsewhere(async (repo) => {
      await repo.upsert('planSubject', DEMO_SPACE_ID, 'sub-Aid', { planId: PLAN, segment: 'expenses', order: 0, name: 'Aid', catIds: [], fundedCents: 0 });
    });
    await waitFor(() => expect(rows()).toEqual(['Food', 'Fun', 'Rent', 'Aid']));
  }, 20_000);
});
