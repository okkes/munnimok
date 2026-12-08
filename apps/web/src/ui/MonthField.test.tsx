// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useState } from 'react';
import { LangProvider } from '@/i18n';
import { MonthField } from './MonthField';

const picks: string[] = [];

function Host({ start = '' }: Readonly<{ start?: string }>) {
  const [value, setValue] = useState(start);
  return (
    <LangProvider>
      <MonthField
        testId="mf"
        label="Paid off by"
        min="2027-07"
        value={value}
        onPick={(month) => {
          picks.push(month);
          setValue(month);
        }}
      />
      <button type="button" data-testid="outside-clear" onClick={() => setValue('')}>
        clear
      </button>
    </LangProvider>
  );
}

const month = () => screen.getByTestId('mf-month') as HTMLSelectElement;
const year = () => screen.getByTestId('mf-year') as HTMLSelectElement;
const choose = (list: HTMLSelectElement, value: string) => fireEvent.change(list, { target: { value } });

afterEach(() => {
  cleanup();
  picks.length = 0;
  localStorage.clear();
});

describe('MonthField (#513) — a month from two lists, as every browser has them', () => {
  it('is a pick once both the month and the year are chosen, in either order', () => {
    render(<Host />);
    expect(month().value).toBe('');
    expect(year().value).toBe('');
    choose(month(), '09');
    expect(picks).toEqual([]);
    choose(year(), '2031');
    expect(picks).toEqual(['2031-09']);
    cleanup();
    picks.length = 0;
    render(<Host />);
    choose(year(), '2030');
    expect(picks).toEqual([]);
    choose(month(), '02');
    expect(picks).toEqual(['2030-02']);
  });

  it('shows the month it is given and follows a change of either list', () => {
    render(<Host start="2029-11" />);
    expect(month().value).toBe('11');
    expect(year().value).toBe('2029');
    choose(month(), '03');
    choose(year(), '2032');
    expect(picks).toEqual(['2029-03', '2032-03']);
  });

  it('is no pick again when a list goes back to its name, and keeps the other list', () => {
    render(<Host start="2029-11" />);
    choose(month(), '');
    expect(picks).toEqual(['']);
    expect(year().value).toBe('2029');
    choose(month(), '05');
    expect(picks).toEqual(['', '2029-05']);
  });

  it('empties both lists when the month is cleared from outside', () => {
    render(<Host start="2029-11" />);
    fireEvent.click(screen.getByTestId('outside-clear'));
    expect(month().value).toBe('');
    expect(year().value).toBe('');
    expect(picks).toEqual([]);
  });

  it('starts at the first month allowed: the years begin there and that year’s earlier months cannot be chosen', () => {
    render(<Host />);
    const years = [...year().options].map((o) => o.value).filter(Boolean);
    expect(years[0]).toBe('2027');
    expect(years.at(-1)).toBe('2077');
    const off = () => [...month().options].filter((o) => o.disabled).map((o) => o.value);
    expect(off()).toEqual([]);
    choose(year(), '2027');
    expect(off()).toEqual(['01', '02', '03', '04', '05', '06']);
    choose(year(), '2028');
    expect(off()).toEqual([]);
  });

  it('names the months and the lists in the app’s language', () => {
    localStorage.setItem('munni_lang', 'nl');
    render(<Host />);
    expect(month().options[0].textContent).toBe('Maand');
    expect(year().options[0].textContent).toBe('Jaar');
    expect(month().options[3].textContent).toBe('maart');
    expect(screen.getByRole('group', { name: 'Paid off by' })).toBe(screen.getByTestId('mf'));
  });
});
