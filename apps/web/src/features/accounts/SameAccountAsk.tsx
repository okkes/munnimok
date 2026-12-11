import { useEffect, useMemo, useRef } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { useData } from '@/app/data';
import { useLiveConnectionIds } from '@/application/connections';
import { answerSameAccount, sameAccountQuestions, startAskingSince } from '@/application/sameAccount';
import type { SameAccountAnswer, SameAccountQuestion } from '@/application/sameAccount';
import type { AccountRow } from '@/db/types';
import { useQuery } from '@/db/useQuery';
import type { PartyNaming } from '@/domain/sameAccount';
import { isOpenBanking } from '@/features/connectors/BankPickerSheet';
import { partyName } from '@/features/connectors/logos';
import { useCatalogue } from '@/features/connectors/useCatalogue';
import { isMinaSheetGuarded } from '@/features/mina/lock';
import { useLang } from '@/i18n';
import { Button } from '@/ui/Button';
import { Icon } from '@/ui/Icon';
import { Sheet, useAnySheetOpen } from '@/ui/Sheet';
import { typeDef } from './accountTypes';
import { KIND_KEYS, sourceKindOf } from './MergeFlow';

// "Is this the same account as …?" (q7): asked once, after a connection's accounts have landed and no other sheet is
// open — never during a bank's sign-in; a pair that was there before is asked from a card on All accounts instead

export interface SameSearch {
  same?: string;
  sameAs?: string;
}

export interface SameAccountState {
  questions: readonly SameAccountQuestion[];
  naming: PartyNaming;
}

/** the pairs of accounts this person holds that look like one; none until their holdings are known */
export function useSameAccountQuestions(held: readonly AccountRow[]): SameAccountState {
  const { store } = useData();
  const catalogue = useCatalogue();
  useEffect(() => {
    void startAskingSince(store).catch(() => undefined);
  }, [store]);
  const naming = useMemo<PartyNaming>(
    () => ({
      aggregator: (provider) => {
        const manifest = catalogue.byId.get(provider);
        return !!manifest && isOpenBanking(manifest);
      },
      nameOf: (id) => catalogue.byId.get(id)?.name ?? partyName(id),
    }),
    [catalogue.byId],
  );
  const questions = useQuery(store, () => sameAccountQuestions(store, held, naming), [held, naming], [] as SameAccountQuestion[]);
  return { questions, naming };
}

const asSearch = (question: SameAccountQuestion): SameSearch => ({ same: question.account.id, sameAs: question.other.id });

/** the account's number as it states one: a masked card number, or a file's own reference */
const numberOf = (account: AccountRow): string | undefined => account.maskedNumber ?? account.iban;

function SideCard({ account, label, testId, naming }: Readonly<{ account: AccountRow; label: string; testId: string; naming: PartyNaming }>) {
  const { t } = useLang();
  const live = useLiveConnectionIds();
  const number = numberOf(account);
  return (
    <div className="min-w-0 flex-1 rounded-card border border-line bg-surface px-4 py-3" data-testid={testId}>
      <span className="m-cap block text-[10px] text-ink-4">{label}</span>
      <span className="block truncate text-[14px] font-semibold text-ink">{account.name}</span>
      <span className="block truncate text-[11px] text-ink-3">
        {t(KIND_KEYS[sourceKindOf(account, live, naming.aggregator)])}
        {number ? ` · ${number}` : ''}
      </span>
    </div>
  );
}

function Fact({ text, testId }: Readonly<{ text: string; testId: string }>) {
  return (
    <li className="flex items-start gap-2 px-4 py-2 text-[13px] text-ink-2" data-testid={testId}>
      <Icon name="check" size={16} color="var(--m-accent-deep)" />
      <span className="min-w-0 flex-1">{text}</span>
    </li>
  );
}

/** what the two have in common, in plain words */
function Evidence({ question }: Readonly<{ question: SameAccountQuestion }>) {
  const { t } = useLang();
  const { party, digits, name, payments, kind } = question.evidence;
  return (
    <ul className="overflow-hidden rounded-card border border-line bg-surface py-1" data-testid="same-evidence">
      {party && <Fact text={t('same.party', { party: party.label })} testId="same-party" />}
      <Fact text={t('same.kind', { kind: t(typeDef(kind).labelKey) })} testId="same-kind" />
      {digits && <Fact text={t('same.digits', { digits })} testId="same-digits" />}
      {name && <Fact text={t('same.name', { name })} testId="same-name" />}
      {payments ? (
        <Fact text={t('same.payments', { pairs: payments.pairs, n: Math.min(payments.here, payments.there), from: payments.from, to: payments.to })} testId="same-payments" />
      ) : (
        <li className="px-4 py-2 text-[12px] text-ink-4" data-testid="same-payments-none">
          {t('same.paymentsNone')}
        </li>
      )}
    </ul>
  );
}

function useAnswer(): (question: SameAccountQuestion, answer: SameAccountAnswer) => Promise<void> {
  const { store, repo } = useData();
  return (question, answer) => answerSameAccount(store, repo, question.key, answer).catch(() => undefined);
}

/** the question as its own step: Yes opens "Merge into…" in its place, No and Not now step back */
function QuestionSheet({ question, naming }: Readonly<{ question: SameAccountQuestion | undefined; naming: PartyNaming }>) {
  const { t } = useLang();
  const navigate = useNavigate();
  const router = useRouter();
  const answer = useAnswer();
  const open = !!question;
  // shown is asked: however it is left, it never comes back by itself — only the account's sheet asks once more
  const key = question?.key;
  const later = question?.later;
  useEffect(() => {
    if (question && !later) void answer(question, 'later');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per pair shown
  }, [key, later]);
  const reply = (value: SameAccountAnswer) => {
    if (question) void answer(question, value);
    router.history.back();
  };
  const merge = () => {
    if (!question) return;
    void navigate({ to: '/accounts', search: { merge: question.account.id, with: question.other.id, offer: '1' } as never, replace: true });
  };
  return (
    <Sheet open={open} onOpenChange={(next) => !next && router.history.back()} title={t('same.title', { name: question?.other.name ?? '' })} size="tall">
      {question && (
        <div className="flex flex-col gap-3 pt-1" data-testid="same-ask">
          <div className="flex flex-col gap-2 lg:flex-row">
            <SideCard account={question.account} label={t('same.this')} testId="same-this" naming={naming} />
            <SideCard account={question.other} label={t('same.that')} testId="same-that" naming={naming} />
          </div>
          <div className="m-cap px-1">{t('same.why')}</div>
          <Evidence question={question} />
          <p className="px-1 text-[12px] leading-relaxed text-ink-3">{t('same.safe')}</p>
          <Button data-testid="same-yes" onClick={merge}>
            {t('same.yes')}
          </Button>
          <Button variant="outline" data-testid="same-no" onClick={() => reply('no')}>
            {t('same.no')}
          </Button>
          <Button variant="ghost" data-testid="same-later" onClick={() => reply('later')}>
            {t('same.later')}
          </Button>
        </div>
      )}
    </Sheet>
  );
}

// a flow of its own on the screen (a merge, a connect, the hub bringing a row into view) goes first
const BUSY_KEYS = ['same', 'merge', 'merged', 'connect', 'join', 'connection', 'uncovered'] as const;

/** "Is this the same account as …?" on All accounts: the step itself, and the ask that opens it once an account lands */
export function SameAccountAsk({ state }: Readonly<{ state: SameAccountState }>) {
  const { questions, naming } = state;
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as SameSearch & Record<string, unknown>;
  const anySheet = useAnySheetOpen();
  const popped = useRef(new Set<string>());
  const question = questions.find((q) => q.account.id === search.same && q.other.id === search.sameAs);
  const next = questions.find((q) => q.fresh && !q.later && !popped.current.has(q.key));
  const busy = anySheet || isMinaSheetGuarded() || BUSY_KEYS.some((key) => !!search[key]);
  useEffect(() => {
    if (!next || busy) return;
    popped.current.add(next.key);
    void navigate({ to: '/accounts', search: asSearch(next) as never });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the pair to ask and whether anything else is open
  }, [next?.key, busy]);
  return <QuestionSheet question={question} naming={naming} />;
}

/** a pair that was there before this build asked: one card on All accounts until it is answered */
export function SameAccountCards({ questions }: Readonly<{ questions: readonly SameAccountQuestion[] }>) {
  const { t } = useLang();
  const navigate = useNavigate();
  return (
    <>
      {questions
        .filter((q) => !q.fresh && !q.later)
        .map((q) => (
          <button
            key={q.key}
            data-testid={`account-same-${q.account.id}`}
            onClick={() => void navigate({ to: '/accounts', search: asSearch(q) as never })}
            className="m-tap mb-2 flex w-full items-center gap-2.5 rounded-card border border-accent bg-accent-soft px-4 py-3 text-left text-[13px] font-medium text-accent-deep"
          >
            <Icon name="help-circle-outline" size={18} />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{t('same.card', { name: q.account.name, other: q.other.name })}</span>
              <span className="block text-[11px] font-normal">{t('same.cardHint')}</span>
            </span>
            <Icon name="chevron-right" size={16} />
          </button>
        ))}
    </>
  );
}

/** on the account's sheet: the question once more after "Not now", until it is answered */
export function SameAccountNote({ questions, accountId, onLeave }: Readonly<{ questions: readonly SameAccountQuestion[]; accountId: string; onLeave: () => void }>) {
  const { t } = useLang();
  const navigate = useNavigate();
  const answer = useAnswer();
  const mine = questions.filter((q) => q.later && (q.account.id === accountId || q.other.id === accountId));
  return (
    <>
      {mine.map((q) => {
        const other = q.account.id === accountId ? q.other : q.account;
        return (
          <div key={q.key} className="mb-3 flex flex-col gap-2 rounded-card border border-accent bg-accent-soft px-4 py-3" data-testid={`attach-same-${other.id}`}>
            <p className="text-[13px] font-medium text-accent-deep">{t('same.title', { name: other.name })}</p>
            <Evidence question={q} />
            <div className="flex flex-col gap-2 lg:flex-row">
              <Button
                size="sm"
                data-testid={`attach-same-yes-${other.id}`}
                onClick={() => {
                  onLeave();
                  void navigate({ to: '/accounts', search: { merge: accountId, with: other.id, offer: '1' } as never });
                }}
              >
                {t('same.yes')}
              </Button>
              <Button size="sm" variant="outline" data-testid={`attach-same-no-${other.id}`} onClick={() => void answer(q, 'no')}>
                {t('same.no')}
              </Button>
            </div>
          </div>
        );
      })}
    </>
  );
}
