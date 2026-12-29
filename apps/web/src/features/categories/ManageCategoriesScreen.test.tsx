// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { renderApp } from '@/test/harness';
import { refuseWrites } from '@/test/refusedWrites';
import { MDI_NAMES } from '@/generated/mdiNames';
import { DEMO_SPACE_ID } from '@/db/seed';

const openScreen = async () => {
  renderApp('/categories');
  // groups start collapsed (user redesign) — headers are the ready signal
  await screen.findByTestId('cats-group-consumption');
};

const expandGroup = (id: string) => fireEvent.click(screen.getByTestId(`cats-group-${id}`));

const openGroupMenu = async (id: string) => {
  fireEvent.pointerDown(screen.getByTestId(`cats-group-${id}`));
  await new Promise((resolve) => setTimeout(resolve, 550));
  fireEvent.pointerUp(screen.getByTestId(`cats-group-${id}`));
  await screen.findByTestId('cats-group-menu');
};

describe('ManageCategoriesScreen (demo identity)', { timeout: 15_000 }, () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('lists built-in categories as read-only rows', async () => {
    await openScreen();
    expandGroup('grocery');
    const row = await screen.findByTestId('managecat-groceries');
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect(row.dataset.custom).toBeUndefined();
  });

  it('#651: a main is one card as wide as the list — it says how many subs it holds, and they open inside it', async () => {
    await openScreen();
    const card = screen.getByTestId('cats-card-grocery');
    expect(card.contains(screen.getByTestId('cats-group-grocery'))).toBe(true);
    expect(screen.getByTestId('cats-count-grocery').textContent).toBe('18 sub-categories');
    expect(screen.getByTestId('cats-count-adjustment').textContent).toBe('1 sub-category');
    expandGroup('grocery');
    const sub = await screen.findByTestId('cats-subrow-groceryDairy');
    expect(card.contains(sub)).toBe(true);
    expect(card.contains(screen.getByTestId('cats-addsub-grocery'))).toBe(true);
    // the catalog's Other closes its main's list, whatever its id
    const rows = [...card.querySelectorAll('[data-testid^="cats-subrow-"]')].map((el) => el.getAttribute('data-testid'));
    expect(rows.at(-1)).toBe('cats-subrow-groceries');
  });

  it('#261: Adjustment is a locked special — ◆-marked, no add-sub door through either entrance', async () => {
    await openScreen();
    await screen.findByTestId('cats-group-adjustment');
    expect(screen.getByTestId('speccat-adjustment')).toBeTruthy();
    expect(screen.queryByTestId('cats-addsub-adjustment')).toBeNull();
    // the hold menu must hide add-sub too (#261: it slipped the gate)
    await openGroupMenu('adjustment');
    expect(screen.queryByTestId('cats-menu-addsub-adjustment')).toBeNull();
    expect(screen.getByTestId('cats-togglemain-adjustment')).toBeTruthy();
  });

  it('a quick tap cancels the hold: no menu, the group just toggles', async () => {
    await openScreen();
    const header = screen.getByTestId('cats-group-consumption');
    // press shorter than the 450ms hold window (arms the grow highlight,
    // then cancels it) — the trailing click must still expand the group
    fireEvent.pointerDown(header);
    expect(header.className).toContain('m-holding');
    fireEvent.pointerUp(header);
    expect(header.className).not.toContain('m-holding');
    fireEvent.click(header);
    await screen.findByTestId('managecat-restaurants');
    expect(screen.queryByTestId('cats-group-menu')).toBeNull();
  });

  it('creates a custom MAIN category — always expense-typed (#244), with color and a locked Other sub', async () => {
    await openScreen();
    fireEvent.click(screen.getByTestId('cats-add'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Music lessons' } });
    expect(screen.getByTestId('catform-expense-note')).toBeTruthy();
    expect(screen.queryByTestId('catform-type-income')).toBeNull();
    fireEvent.click(screen.getByTestId('catform-color-3498DB'));
    fireEvent.click(screen.getByTestId('catform-icon-laptop'));
    fireEvent.click(screen.getByTestId('catform-save'));

    // generous timeout: coverage instrumentation slows the live query
    await waitFor(() => expect(screen.getByText('Music lessons')).toBeTruthy(), { timeout: 5000 });
    const header = screen.getByText('Music lessons').closest('button')!;
    expect(header.textContent).toContain('Expense');
    fireEvent.click(header);
    // the auto "Other" sub lands in a second write: wait for its own live-query emission
    const group = header.closest('[data-cat-group]')!;
    await waitFor(() => {
      const other = [...group.querySelectorAll('[data-testid^="managecat-"]')].find((b) =>
        b.textContent?.includes('Other'),
      ) as HTMLButtonElement;
      expect(other).toBeTruthy();
      expect(other.disabled).toBe(true);
    });
  }, 15_000);

  it('a category the device cannot store stays in its form with what was typed, which says so; a main never lands without its Other', async () => {
    await openScreen();
    fireEvent.click(screen.getByTestId('cats-add'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Music lessons' } });
    // the main itself is let in: the Other that belongs to it is refused
    const mend = refuseWrites('category', 1);
    fireEvent.click(screen.getByTestId('catform-save'));
    expect((await screen.findByTestId('catform-save-failed')).textContent).toBe('Not saved: nothing was changed. Try again.');
    expect((screen.getByTestId('catform-name') as HTMLInputElement).value).toBe('Music lessons');
    await mend();
    expect(screen.queryByText('Music lessons')).toBeNull();
    fireEvent.click(screen.getByTestId('catform-save'));
    expect(await screen.findAllByText('Music lessons', {}, { timeout: 5000 })).toHaveLength(1);
    await waitFor(() => expect(screen.queryByTestId('catform-save-failed')).toBeNull());
  });

  it('hides a main per space via the hold menu; it stays manageable', async () => {
    await openScreen();
    expandGroup('pet');
    await screen.findByTestId('managecat-petFood');
    await openGroupMenu('pet');
    fireEvent.click(screen.getByTestId('cats-togglemain-pet'));
    await screen.findByTestId('cats-hiddennote-pet', {}, { timeout: 5000 });
    expect(screen.queryByTestId('managecat-petFood')).toBeNull();
    expect(screen.queryByTestId('cats-addsub-pet')).toBeNull();
    await openGroupMenu('pet');
    fireEvent.click(screen.getByTestId('cats-togglemain-pet'));
    await screen.findByTestId('managecat-petFood', {}, { timeout: 5000 });
  }, 15_000);

  it('creates a sub under a builtin parent — type AND direction follow the parent (#244)', async () => {
    await openScreen();
    expandGroup('sport');
    fireEvent.click(screen.getByTestId('cats-addsub-sport'));
    expect((await screen.findByTestId('catform-inherited-type')).textContent).toBe('Expense');
    fireEvent.change(screen.getByTestId('catform-name'), { target: { value: 'Padel' } });
    expect(screen.queryByTestId('catform-direction-debit')).toBeNull();
    // #389: "gym" already wears the dumbbell under sport — the grid shows it asleep and refuses the tap
    const dumbbell = screen.getByTestId('catform-icon-dumbbell') as HTMLButtonElement;
    expect(dumbbell.dataset.taken).toBe('1');
    expect(dumbbell.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('catform-icon-tent'));
    expect(screen.getByTestId('catform-icon-tent').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByTestId('catform-icon-taken')).toBeNull();
    fireEvent.click(screen.getByTestId('catform-save'));

    // live query re-render after the write can lag under coverage load
    const custom = await screen.findByText('Padel', {}, { timeout: 5000 });
    expect(custom.closest('button')!.dataset.custom).toBe('1');
    expect((custom.closest('button') as HTMLButtonElement).disabled).toBe(false);
  });

  it('drags a custom sub onto another main group to move it (restored)', async () => {
    await openScreen();
    expandGroup('sport');
    fireEvent.click(screen.getByTestId('cats-addsub-sport'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Padel' } });
    fireEvent.click(screen.getByTestId('catform-save'));
    await screen.findByText('Padel', {}, { timeout: 5000 });

    const subRow = screen.getByText('Padel').closest('[data-testid^="cats-subrow-"]') as HTMLElement;
    const subId = subRow.getAttribute('data-testid')!.replace('cats-subrow-', '');
    const handle = screen.getByTestId(`cats-drag-${subId}`);

    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 10, clientY: 120 });
    const drop = await screen.findByTestId('cats-drop-entertainment');
    expect(screen.getByTestId('cats-drag-ghost')).toBeTruthy();

    // happy-dom has no real hit-testing — route the rail probe to the row
    const originalFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => drop;
    try {
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 10, clientY: 440 });
      fireEvent.pointerUp(window, { pointerId: 1 });
      fireEvent.click(await screen.findByTestId('cats-move-confirm'));
    } finally {
      document.elementFromPoint = originalFromPoint;
    }

    await waitFor(async () => {
      const { MunniDB } = await import('@/db/schema');
      const db = new MunniDB('munni_demo');
      const row = await db.categories.get(subId);
      db.close();
      expect(row?.parentId).toBe('entertainment');
    }, { timeout: 5000 });
  });

  it('drop conflicts show the drag error; cancel paths commit nothing', async () => {
    await openScreen();
    expandGroup('entertainment');
    fireEvent.click(screen.getByTestId('cats-addsub-entertainment'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Padel' } });
    fireEvent.click(screen.getByTestId('catform-save'));
    await screen.findByText('Padel', {}, { timeout: 5000 });
    expandGroup('sport');
    fireEvent.click(screen.getByTestId('cats-addsub-sport'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Padel' } });
    // a face of its own (#389: entertainment's Padel took the first free icon — the same one would refuse the drop)
    fireEvent.click(screen.getByTestId('catform-icon-tent'));
    fireEvent.click(screen.getByTestId('catform-save'));
    // the SPORT copy is the one being dragged — wait for it inside its group
    const findSportRow = () =>
      [...document.querySelectorAll('[data-cat-group="sport"] [data-testid^="cats-subrow-"]')].find((el) =>
        el.textContent?.includes('Padel'),
      ) as HTMLElement | undefined;
    await waitFor(() => expect(findSportRow()).toBeTruthy(), { timeout: 5000 });
    const subId = findSportRow()!.getAttribute('data-testid')!.replace('cats-subrow-', '');

    fireEvent.pointerDown(screen.getAllByTestId(`cats-drag-${subId}`).at(-1)!, { pointerId: 1, clientY: 120 });
    await screen.findByTestId('cats-drop-entertainment');
    fireEvent.pointerCancel(window, { pointerId: 1 });
    await waitFor(() => expect(screen.queryByTestId('cats-drop-entertainment')).toBeNull());
    expect(screen.queryByTestId('cats-move-confirm')).toBeNull();

    fireEvent.pointerDown(screen.getAllByTestId(`cats-drag-${subId}`).at(-1)!, { pointerId: 2, clientY: 120 });
    const drop = await screen.findByTestId('cats-drop-entertainment');
    const originalFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => drop;
    try {
      fireEvent.pointerMove(window, { pointerId: 2, clientY: 300 });
      fireEvent.pointerUp(window, { pointerId: 2 });
    } finally {
      document.elementFromPoint = originalFromPoint;
    }
    await screen.findByTestId('cats-drag-error');
    expect(screen.queryByTestId('cats-move-confirm')).toBeNull();
  });

  it('#572: lifting a sub folds the groups into drop rows over a transition, and the drop unfolds them again', async () => {
    await openScreen();
    expandGroup('sport');
    fireEvent.click(screen.getByTestId('cats-addsub-sport'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Padel' } });
    fireEvent.click(screen.getByTestId('catform-save'));
    await screen.findByText('Padel', {}, { timeout: 5000 });
    const subId = screen.getByText('Padel').closest('[data-testid^="cats-subrow-"]')!.getAttribute('data-testid')!.replace('cats-subrow-', '');

    fireEvent.pointerDown(screen.getByTestId(`cats-drag-${subId}`), { pointerId: 1, clientY: 120 });
    // both views share the moment: the drop rows unfold while the groups are still folding away
    await screen.findByTestId('cats-drop-entertainment');
    expect(screen.getByTestId('cats-group-entertainment')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('cats-group-entertainment')).toBeNull());

    fireEvent.pointerCancel(window, { pointerId: 1 });
    await screen.findByTestId('cats-group-entertainment');
    expect(screen.getByTestId('cats-drop-entertainment')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('cats-drop-entertainment')).toBeNull());
  });

  it('#389: a lifted sub cannot land where a sub already wears its icon; the row says why', async () => {
    await openScreen();
    expandGroup('sport');
    fireEvent.click(screen.getByTestId('cats-addsub-sport'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Padel' } });
    fireEvent.click(screen.getByTestId('catform-icon-tent'));
    fireEvent.click(screen.getByTestId('catform-save'));
    await screen.findByText('Padel', {}, { timeout: 5000 });
    expandGroup('entertainment');
    fireEvent.click(screen.getByTestId('cats-addsub-entertainment'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Camping' } });
    fireEvent.click(screen.getByTestId('catform-icon-tent'));
    fireEvent.click(screen.getByTestId('catform-save'));
    await screen.findByText('Camping', {}, { timeout: 5000 });

    const subId = screen.getByText('Padel').closest('[data-testid^="cats-subrow-"]')!.getAttribute('data-testid')!.replace('cats-subrow-', '');
    fireEvent.pointerDown(screen.getByTestId(`cats-drag-${subId}`), { pointerId: 1, clientY: 120 });
    const refused = await screen.findByTestId('cats-nodrop-entertainment');
    expect(refused.dataset.reason).toBe('icon');
    expect(refused.closest('[data-cat-group]')).toBeNull();
    expect(screen.getByTestId('cats-drop-housing').closest('[data-cat-group]')?.getAttribute('data-cat-group')).toBe('housing');
    fireEvent.pointerCancel(window, { pointerId: 1 });
  });

  it('#389: a move that lands the icon on a sibling says so at once, and Save waits for a free one', async () => {
    await openScreen();
    expandGroup('entertainment');
    fireEvent.click(screen.getByTestId('cats-addsub-entertainment'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Camping' } });
    fireEvent.click(screen.getByTestId('catform-icon-tent'));
    fireEvent.click(screen.getByTestId('catform-save'));
    await screen.findByText('Camping', {}, { timeout: 5000 });
    expandGroup('sport');
    fireEvent.click(screen.getByTestId('cats-addsub-sport'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Padel' } });
    fireEvent.click(screen.getByTestId('catform-icon-tent'));
    fireEvent.click(screen.getByTestId('catform-save'));
    fireEvent.click((await screen.findByText('Padel', {}, { timeout: 5000 })).closest('button')!);

    // the add form's Save is still mounted: Move is what says the edit form is up
    const move = await screen.findByTestId('catform-move-open', {}, { timeout: 5000 });
    expect((screen.getByTestId('catform-save') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(move);
    fireEvent.click(await screen.findByTestId('catform-move-entertainment'));
    await screen.findByTestId('catform-icon-taken');
    expect((screen.getByTestId('catform-save') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('catform-icon-tent') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('catform-icon-bike'));
    expect(screen.queryByTestId('catform-icon-taken')).toBeNull();
    expect((screen.getByTestId('catform-save') as HTMLButtonElement).disabled).toBe(false);
  }, 15_000);

  it('#563: the icon grid holds the whole font — the suggestions lead, every other glyph follows on scroll', async () => {
    await openScreen();
    fireEvent.click(screen.getByTestId('cats-add'));
    await screen.findByTestId('catform-name');
    expect(screen.getByTestId('catform-icon-laptop')).toBeTruthy();
    expect(screen.getByTestId('catform-icon-all').textContent).toBe('All icons');
    expect(screen.getByTestId(`catform-icon-${MDI_NAMES[0]}`)).toBeTruthy();
    // only the rows in view are drawn: the font's last glyph appears once the grid is scrolled to its end
    const lastGlyph = MDI_NAMES.at(-1)!;
    expect(screen.queryByTestId(`catform-icon-${lastGlyph}`)).toBeNull();
    const grid = screen.getByTestId('catform-icons');
    Object.defineProperty(grid, 'scrollTop', { value: 10_000_000, configurable: true, writable: true });
    fireEvent.scroll(grid);
    expect(await screen.findByTestId(`catform-icon-${lastGlyph}`)).toBeTruthy();
    fireEvent.click(screen.getByTestId(`catform-icon-${lastGlyph}`));
    expect(screen.getByTestId(`catform-icon-${lastGlyph}`).getAttribute('aria-pressed')).toBe('true');
  });

  it('#390: copying from another space shows every sub to pick — the main reads half while some stay behind', async () => {
    await openScreen();
    await (globalThis as { __munniBootChain?: Promise<unknown> }).__munniBootChain;
    const { MunniDB } = await import('@/db/schema');
    const { Repo } = await import('@/db/repo');
    const { DexieBackend } = await import('@/db/backend');
    const { HlcClock } = await import('@/sync/hlc');
    const db = new MunniDB('munni_demo');
    const repo = new Repo(new DexieBackend(db), new HlcClock('t'), { trackOutbox: false });
    await repo.upsert('space', 's-family', 's-family', { name: 'Family', kind: 'shared', currency: 'EUR', periodType: 'month', periodDay: 1 });
    const custom = { color: '', txType: 'expense', direction: 'debit', sortOrder: 999, builtin: 0 } as const;
    await repo.upsert('category', 's-family', 'fam-groceries', { ...custom, name: 'Groceries', icon: 'cart', color: '#E91E63', isParent: 1 });
    await repo.upsert('category', 's-family', 'fam-other', { ...custom, parentId: 'fam-groceries', name: 'Other', icon: 'cart', isOther: 1, sortOrder: 9999 });
    await repo.upsert('category', 's-family', 'fam-spices', { ...custom, parentId: 'fam-groceries', name: 'Spices', icon: 'shaker-outline' });
    await repo.upsert('category', 's-family', 'fam-bread', { ...custom, parentId: 'fam-groceries', name: 'Bread', icon: 'baguette' });
    await repo.upsert('category', 's-family', 'fam-padel', { ...custom, parentId: 'sport', name: 'Padel', icon: 'tennis-ball' });
    db.close();

    // the banner counts the new main once and the sub that joins Sport here (the live query may land the writes one by one)
    await waitFor(() => expect(screen.getByTestId('cats-copy-open').textContent).toContain('2 custom categories'), { timeout: 5000 });
    fireEvent.click(screen.getByTestId('cats-copy-open'));
    const main = (await screen.findByTestId('cats-copy-unit-fam-groceries')) as HTMLInputElement;
    expect(screen.getByTestId('cats-copy-sub-fam-bread')).toBeTruthy();
    expect(screen.queryByTestId('cats-copy-sub-fam-other')).toBeNull();
    expect(screen.getByTestId('cats-copy-into-s-family-sport')).toBeTruthy();
    fireEvent.click(screen.getByTestId('cats-copy-sub-fam-spices'));
    expect([main.checked, main.indeterminate]).toEqual([false, true]);
    fireEvent.click(main);
    expect([main.checked, main.indeterminate]).toEqual([true, false]);
    // Enter ticks a row too, as it did while the row was a button
    fireEvent.keyDown(screen.getByTestId('cats-copy-sub-fam-bread'), { key: 'Enter' });
    expect(screen.getByTestId('cats-copy-commit').textContent).toContain('2');
    fireEvent.click(screen.getByTestId('cats-copy-commit'));

    await waitFor(
      async () => {
        const check = new MunniDB('munni_demo');
        const here = (await check.categories.toArray()).filter((r) => r.spaceId === DEMO_SPACE_ID && r.deleted === 0);
        check.close();
        const copied = here.find((r) => r.name === 'Groceries' && r.isParent === 1);
        expect(copied).toBeTruthy();
        expect(here.filter((r) => r.parentId === copied!.id).map((r) => r.name).sort()).toEqual(['Other', 'Spices']);
        expect(here.some((r) => r.name === 'Padel')).toBe(false);
      },
      { timeout: 5000 },
    );
  }, 15_000);

  it('renames and deletes an unused custom sub without a warning', async () => {
    await openScreen();
    expandGroup('sport');
    fireEvent.click(screen.getByTestId('cats-addsub-sport'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Padel' } });
    fireEvent.click(screen.getByTestId('catform-save'));
    const row = (await screen.findByText('Padel')).closest('button')!;

    fireEvent.click(row);
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Padel & Tennis' } });
    fireEvent.click(screen.getByTestId('catform-save'));
    await waitFor(() => expect(screen.getByText('Padel & Tennis')).toBeTruthy());

    fireEvent.click(screen.getByText('Padel & Tennis').closest('button')!);
    fireEvent.click(await screen.findByTestId('catform-delete'));
    await waitFor(() => expect(screen.queryByText('Padel & Tennis')).toBeNull());
  });

  it('holding a custom sub opens its action menu; Move to… jumps into the move picker', async () => {
    await openScreen();
    expandGroup('sport');
    fireEvent.click(screen.getByTestId('cats-addsub-sport'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Padel' } });
    fireEvent.click(screen.getByTestId('catform-save'));
    const row = (await screen.findByText('Padel', {}, { timeout: 5000 })).closest('button')!;
    const catId = row.getAttribute('data-testid')!.replace('managecat-', '');

    fireEvent.pointerDown(screen.getByTestId(`managecat-${catId}`));
    await new Promise((resolve) => setTimeout(resolve, 550));
    fireEvent.pointerUp(screen.getByTestId(`managecat-${catId}`));
    await screen.findByTestId('cats-sub-menu');

    fireEvent.click(screen.getByTestId(`cats-movesub-${catId}`));
    fireEvent.click(await screen.findByTestId('catform-move-entertainment'));
    fireEvent.click(screen.getByTestId('catform-save'));
    expandGroup('entertainment');
    await waitFor(
      () => {
        const moved = screen.getByText('Padel').closest('[data-cat-group]');
        expect(moved?.getAttribute('data-cat-group')).toBe('entertainment');
      },
      { timeout: 5000 },
    );
  }, 15_000);

  it('moving a sub via Move to… works instantly when types match', async () => {
    await openScreen();
    expandGroup('sport');
    fireEvent.click(screen.getByTestId('cats-addsub-sport'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Padel' } });
    fireEvent.click(screen.getByTestId('catform-save'));
    const row = (await screen.findByText('Padel')).closest('button')!;

    fireEvent.click(row);
    fireEvent.click(await screen.findByTestId('catform-move-open'));
    fireEvent.click(await screen.findByTestId('catform-move-entertainment'));
    fireEvent.click(screen.getByTestId('catform-save'));
    expandGroup('entertainment');
    await waitFor(() => {
      const moved = screen.getByText('Padel').closest('[data-cat-group]');
      expect(moved?.getAttribute('data-cat-group')).toBe('entertainment');
    });
  });
});

describe('category impact warnings (demo identity)', { timeout: 15_000 }, () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    indexedDB.deleteDatabase('munni_demo');
  });

  it('deleting a category that transactions use warns first, then detaches them', async () => {
    await openScreen();
    expandGroup('consumption');
    fireEvent.click(screen.getByTestId('cats-addsub-consumption'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Doomed' } });
    fireEvent.click(screen.getByTestId('catform-save'));
    const row = (await screen.findByText('Doomed')).closest('button')!;
    const catId = row.getAttribute('data-testid')!.replace('managecat-', '');

    // assign directly through the demo db (dm6 is an expense)
    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await db.transactions.update('dm6', { catId });
    db.close();

    fireEvent.click(row);
    fireEvent.click(await screen.findByTestId('catform-delete'));
    const warning = await screen.findByTestId('cats-impact-text');
    expect(warning.textContent).toBe('1 transaction uses this category and will be moved to Uncategorized, flagged for review.');

    fireEvent.click(screen.getByTestId('cats-impact-confirm'));
    await waitFor(() => expect(screen.queryByText('Doomed')).toBeNull());

    const check = new MunniDB('munni_demo');
    const tx = await check.transactions.get('dm6');
    // the row waits again, and a waiting row takes munni's own guess within a moment: only the dead category is sure to be gone
    expect(tx?.catId).not.toBe(catId);
    expect(tx?.needsReview).toBe(1);
    check.close();
  });

  it('cancelling the warning keeps everything unchanged', async () => {
    await openScreen();
    expandGroup('consumption');
    fireEvent.click(screen.getByTestId('cats-addsub-consumption'));
    fireEvent.change(await screen.findByTestId('catform-name'), { target: { value: 'Kept' } });
    fireEvent.click(screen.getByTestId('catform-save'));
    const row = (await screen.findByText('Kept')).closest('button')!;
    const catId = row.getAttribute('data-testid')!.replace('managecat-', '');

    const { MunniDB } = await import('@/db/schema');
    const db = new MunniDB('munni_demo');
    await db.transactions.update('dm6', { catId });
    db.close();

    fireEvent.click(row);
    fireEvent.click(await screen.findByTestId('catform-delete'));
    await screen.findByTestId('cats-impact-text');
    fireEvent.click(screen.getByTestId('cats-impact-cancel'));

    const check = new MunniDB('munni_demo');
    expect((await check.transactions.get('dm6'))?.catId).toBe(catId);
    check.close();
    expect(screen.getByText('Kept')).toBeTruthy();
  });
});
