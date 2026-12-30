import { useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { localDate } from '@/domain/periods';
import { useSpaceTransactions } from '@/application/transactions';
import type { SpaceTx } from '@/application/transactions';
import { LOCALES, useLang } from '@/i18n';
import { fmtCents } from '@/lib/money';
import { cleanBankText } from '@/lib/text';
import {
  creditRemainingCents,
  currencyIndex,
  givenCents,
  linkCreditCents,
  linkExpenseCents,
  netCentsOf,
  openCentsOf,
  reimbursedCentsOf,
} from '@/domain/reimbursement';
import type { LinkEnds } from '@/domain/reimbursement';
import type { TxReimbursement } from '@/db/types';
import { useReimburseLinks } from './useReimburseLinks';
import { Icon } from '@/ui/Icon';
import { WriteFailedNote, useWriteFailure } from '@/ui/WriteFailedNote';

/** candidates come from what the SPACE sees: reimbursements pair only transactions of accounts in the same space */
export const fmtLinkDay = (iso: string, lang: keyof typeof LOCALES): string =>
  localDate(iso).toLocaleDateString(LOCALES[lang], { weekday: 'short', day: 'numeric', month: 'short' });

/** the pair's links read on one side: their sum, or null while any of them has amounts to confirm */
function pairSide(links: readonly TxReimbursement[], read: (link: TxReimbursement) => number | null): number | null {
  let sum = 0;
  for (const link of links) {
    const cents = read(link);
    if (cents === null) return null;
    sum += cents;
  }
  return sum;
}

/** what one pair of payments holds, each side in its own payment's currency */
interface PairFigures {
  expenseCents: number | null;
  creditCents: number | null;
  twoCurrencies: boolean;
  estimated: boolean;
}

function pairFigures(expense: SpaceTx, credit: SpaceTx): PairFigures {
  const links = (expense.reimbursements ?? []).filter((r) => r.txId === credit.id);
  const ends: LinkEnds = { expenseCurrency: expense.currency, creditCurrency: credit.currency };
  return {
    expenseCents: pairSide(links, (link) => linkExpenseCents(link, ends)),
    creditCents: pairSide(links, (link) => linkCreditCents(link, ends)),
    twoCurrencies: expense.currency.toUpperCase() !== credit.currency.toUpperCase(),
    estimated: links.some((link) => !!link.fx),
  };
}

/** the amount a pair shows on one payment's page; the other side's own figure beneath when it is in another currency */
function PairAmount({
  own,
  ownCurrency,
  other,
  otherCurrency,
  figures,
  testId,
  sign,
}: Readonly<{
  own: number | null;
  ownCurrency: string;
  other: number | null;
  otherCurrency: string;
  figures: PairFigures;
  testId: string;
  sign: string;
}>) {
  const { t, lang } = useLang();
  if (own === null || other === null) {
    return (
      <span className="max-w-[45%] text-right text-[11px] leading-snug text-warning" data-testid={`reimb-confirm-${testId}`}>
        {t('reimb.toConfirm')}
      </span>
    );
  }
  return (
    <span className="flex shrink-0 flex-col items-end">
      <span className="m-num text-[14px] font-semibold text-accent-deep">
        {sign}
        {fmtCents(own, ownCurrency, lang)}
      </span>
      {figures.twoCurrencies && <span className="m-num text-[11px] text-ink-3">{fmtCents(other, otherCurrency, lang)}</span>}
      {figures.estimated && (
        <span className="text-[11px] text-ink-3" data-testid={`reimb-estimate-${testId}`}>
          {t('reimb.estimated')}
        </span>
      )}
    </span>
  );
}

/** an estimate the person accepts as it stands; a pair with amounts to confirm needs both amounts typed instead */
function ConfirmEstimate({ figures, testId, onConfirm }: Readonly<{ figures: PairFigures; testId: string; onConfirm: () => void }>) {
  const { t } = useLang();
  if (!figures.estimated || figures.expenseCents === null || figures.creditCents === null) return null;
  return (
    <button
      type="button"
      data-testid={`reimb-confirm-amounts-${testId}`}
      onClick={onConfirm}
      className="m-tap shrink-0 border-none bg-transparent p-0 text-[11px] font-semibold text-accent-deep"
    >
      {t('action.confirm')}
    </button>
  );
}

/** `manageOnly`: over a form, where a tap away would lose what was typed: the links are read and taken off, nothing else */
export function ReimburseSection({ tx, manageOnly = false }: Readonly<{ tx: SpaceTx; manageOnly?: boolean }>) {
  const { t, lang } = useLang();
  const navigate = useNavigate();

  const allTxs = useSpaceTransactions();
  const { unlink, confirmLinks } = useReimburseLinks(allTxs);
  const unlinking = useWriteFailure('reimburse.unlink');
  const confirming = useWriteFailure('reimburse.confirm');
  const currencyOf = useMemo(() => currencyIndex(allTxs ?? []), [allTxs]);
  const linkedIds = useMemo(() => (tx.reimbursements ?? []).map((r) => r.txId), [tx.reimbursements]);
  const linkedTxs = useMemo(() => allTxs?.filter((c) => linkedIds.includes(c.id)), [allTxs, linkedIds]);
  const reimburses = useMemo(() => allTxs?.filter((expense) => (expense.reimbursements ?? []).some((r) => r.txId === tx.id)), [allTxs, tx.id]);

  const openPicker = () => void navigate({ to: '/transactions/$txId/link-reimb', params: { txId: tx.id } });
  const openTx = (txId: string) => void navigate({ to: '/transactions/$txId', params: { txId } });
  const confirmPair = (expense: SpaceTx, creditId: string) => void confirming.run(() => confirmLinks(expense, creditId));

  if (tx.amountCents >= 0) {
    const given = givenCents(allTxs ?? [], tx.id);
    const giveable = creditRemainingCents(tx, given);

    return (
      <>
        <div className="m-cap mt-5 mb-1 flex items-center justify-between px-1">
          <span>{t('reimb.reimburses')}</span>
          {giveable > 0 && !manageOnly && (
            <button
              data-testid="reimb-add-out"
              onClick={openPicker}
              className="m-tap flex items-center gap-1 border-none bg-transparent text-[11px] font-semibold text-accent-deep"
            >
              <Icon name="plus" size={14} />
              {t('reimb.linkOut')}
            </button>
          )}
        </div>
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="reimb-reverse">
          {(reimburses ?? []).map((expense) => {
            const figures = pairFigures(expense, tx);
            return (
              <div key={expense.id} className="flex items-center gap-3 border-b border-line-2 px-4 py-3 last:border-0">
                <button
                  data-testid={`reimb-reverse-${expense.id}`}
                  onClick={() => openTx(expense.id)}
                  disabled={manageOnly}
                  className="m-tap flex min-w-0 flex-1 items-center gap-3 border-none bg-transparent p-0 text-left"
                >
                  <Icon name="cash-refund" size={20} color="var(--m-accent)" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] text-ink">{cleanBankText(expense.merchant)}</span>
                    <span className="block text-[11px] text-ink-3">
                      {fmtLinkDay(expense.date, lang)} · {fmtCents(netCentsOf(expense, currencyOf), expense.currency, lang, { sign: true })}
                    </span>
                  </span>
                  <PairAmount
                    own={figures.creditCents}
                    ownCurrency={tx.currency}
                    other={figures.expenseCents}
                    otherCurrency={expense.currency}
                    figures={figures}
                    testId={`out-${expense.id}`}
                    sign=""
                  />
                </button>
                <ConfirmEstimate figures={figures} testId={`out-${expense.id}`} onConfirm={() => confirmPair(expense, tx.id)} />
                <button
                  aria-label={t('action.delete')}
                  data-testid={`reimb-unlink-out-${expense.id}`}
                  onClick={() => void unlinking.run(() => unlink(expense, tx))}
                  className="m-tap border-none bg-transparent text-ink-3"
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
            );
          })}
          {given > 0 && giveable === 0 && (
            <div className="flex items-center gap-1.5 bg-bg-2 px-4 py-2 text-[12px] text-accent-deep" data-testid="reimb-settled">
              <Icon name="check-circle-outline" size={14} />
              {t('reimb.settled')}
            </div>
          )}
          {(reimburses ?? []).length === 0 && (
            <div className="px-4 py-4 text-center text-[12px] text-ink-3" data-testid="reimb-out-empty-note">
              {t('reimb.noneOutYet')}
            </div>
          )}
        </div>
        <WriteFailedNote show={unlinking.failed || confirming.failed} testId="reimb-unlink-failed" className="pt-1" />
      </>
    );
  }
  const total = reimbursedCentsOf(tx, currencyOf);
  const open = openCentsOf(tx, currencyOf);

  return (
    <>
      <div className="m-cap mt-5 mb-1 flex items-center justify-between px-1">
        <span>{t('reimb.section')}</span>
        {open > 0 && !manageOnly && (
          <button
            data-testid="reimb-add"
            onClick={openPicker}
            className="m-tap flex items-center gap-1 border-none bg-transparent text-[11px] font-semibold text-accent-deep"
          >
            <Icon name="plus" size={14} />
            {t('reimb.link')}
          </button>
        )}
      </div>
      {/* the section is the links only: the netted headline and the Details card already tell the money story (#231) */}
      <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="reimb-list">
        {(linkedTxs ?? []).map((linked) => {
          const figures = pairFigures(tx, linked);
          return (
            <div key={linked.id} className="flex items-center gap-3 border-b border-line-2 px-4 py-3 last:border-0">
              <button
                data-testid={`reimb-row-${linked.id}`}
                onClick={() => openTx(linked.id)}
                disabled={manageOnly}
                className="m-tap flex min-w-0 flex-1 items-center gap-3 border-none bg-transparent p-0 text-left"
              >
                <Icon name="cash-refund" size={20} color="var(--m-accent)" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] text-ink">{cleanBankText(linked.merchant)}</span>
                  <span className="block text-[11px] text-ink-3">
                    {fmtLinkDay(linked.date, lang)} · {fmtCents(linked.amountCents, linked.currency, lang, { sign: true })}
                  </span>
                </span>
                <PairAmount
                  own={figures.expenseCents}
                  ownCurrency={tx.currency}
                  other={figures.creditCents}
                  otherCurrency={linked.currency}
                  figures={figures}
                  testId={linked.id}
                  sign="+"
                />
              </button>
              <ConfirmEstimate figures={figures} testId={linked.id} onConfirm={() => confirmPair(tx, linked.id)} />
              <button
                aria-label={t('action.delete')}
                data-testid={`reimb-unlink-${linked.id}`}
                onClick={() => void unlinking.run(() => unlink(tx, linked))}
                className="m-tap border-none bg-transparent text-ink-3"
              >
                <Icon name="close" size={16} />
              </button>
            </div>
          );
        })}
        {total > 0 && open === 0 && (
          <div className="flex items-center gap-1.5 bg-bg-2 px-4 py-2 text-[12px] font-medium text-accent-deep" data-testid="reimb-settled">
            <Icon name="check-circle-outline" size={13} />
            {t('reimb.settled')}
          </div>
        )}
        {(linkedTxs ?? []).length === 0 && total === 0 && (
          <div className="px-4 py-4 text-center text-[12px] text-ink-3" data-testid="reimb-empty-note">
            {t('reimb.noneYet')}
          </div>
        )}
      </div>
      <WriteFailedNote show={unlinking.failed || confirming.failed} testId="reimb-unlink-failed" className="pt-1" />
    </>
  );
}
