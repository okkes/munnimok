import { LOCALES, useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import type { FileChoice, ImportRoute } from '@/domain/importRoute';
import { partyName } from '@/features/connectors/logos';
import { Icon } from '@/ui/Icon';
import type { ImportPlanAccount } from './importCamt';

/** a yyyy-mm-dd read as the local day it names */
export const fmtDay = (day: string, lang: Lang): string =>
  new Date(`${day}T00:00:00`).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });

function ChoiceButton({
  testId,
  selected,
  title,
  sub,
  onClick,
}: Readonly<{ testId: string; selected: boolean; title: string; sub: string; onClick: () => void }>) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-testid={testId}
      onClick={onClick}
      className={`m-tap flex w-full items-start gap-3 rounded-card border bg-surface px-4 py-3 text-left ${selected ? 'border-accent' : 'border-line'}`}
    >
      <Icon name={selected ? 'radiobox-marked' : 'radiobox-blank'} size={20} color={selected ? 'var(--m-accent-deep)' : 'var(--m-ink-4)'} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[13px] font-medium text-ink">{title}</span>
        <span className="text-[11px] leading-snug text-ink-3">{sub}</span>
      </span>
    </button>
  );
}

/** the one question a statement for a bank-fed account asks, or the one line that says why nothing is asked */
export function ImportChoice({
  index,
  route,
  total,
  choice,
  onChoose,
}: Readonly<{
  index: number;
  route: ImportRoute;
  /** the statement's rows */
  total: number;
  choice: FileChoice | undefined;
  onChoose: (choice: FileChoice) => void;
}>) {
  const { t, lang } = useLang();
  if (route.kind === 'plain') return null;
  const bank = route.bank.name;
  if (route.kind === 'apart') {
    return (
      <p className="px-1 pt-1.5 text-[12px] leading-snug text-ink-3" data-testid={`import-route-apart-${index}`}>
        {t('import.apartMember')}
      </p>
    );
  }
  const date = fmtDay(route.cutOver, lang);
  if (route.kind === 'older') {
    return (
      <p className="px-1 pt-1.5 text-[12px] leading-snug text-ink-3" data-testid={`import-route-older-${index}`}>
        {t('import.olderAll', { n: route.older, bank, date })}
      </p>
    );
  }
  const party = route.bank.provider ? partyName(route.bank.provider) : t('import.fedByParty');
  return (
    <div className="flex flex-col gap-2 pt-2" data-testid={`import-ask-${index}`}>
      <p className="px-1 text-[12px] leading-snug font-medium text-ink-2">{t('import.askTitle', { bank, party })}</p>
      <ChoiceButton
        testId={`import-choose-older-${index}`}
        selected={choice === 'older'}
        title={t('import.askOlder')}
        sub={t('import.askOlderSub', { older: route.older, newer: route.newer, date, bank })}
        onClick={() => onChoose('older')}
      />
      <ChoiceButton
        testId={`import-choose-apart-${index}`}
        selected={choice === 'apart'}
        title={t('import.askApart')}
        sub={route.apart ? t('import.askApartInto', { n: total, name: route.apart.name, bank }) : t('import.askApartSub', { n: total, bank })}
        onClick={() => onChoose('apart')}
      />
      {route.preselect && (
        <p className="px-1 text-[11px] leading-snug text-ink-4" data-testid={`import-ask-remembered-${index}`}>
          {t(route.preselect === 'older' ? 'import.askRememberedOlder' : 'import.askRememberedApart')}
        </p>
      )}
    </div>
  );
}

/** where a file's older history went, and what the bank kept for itself */
export function OlderHistoryNotes({ accounts }: Readonly<{ accounts: readonly ImportPlanAccount[] }>) {
  const { t, lang } = useLang();
  return (
    <>
      {accounts.map((account) =>
        account.olderHistory ? (
          <div key={account.accountId} className="w-full rounded-card border border-line bg-surface px-4 py-3 text-left" data-testid="import-older-note">
            <p className="text-[13px] font-medium text-ink">{t('import.olderTitle')}</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-ink-3">
              {t(account.olderHistory.left > 0 ? 'import.olderBody' : 'import.olderBodyAll', {
                n: account.txCount,
                name: account.accountName,
                date: fmtDay(account.olderHistory.cutOver, lang),
                left: account.olderHistory.left,
              })}
            </p>
          </div>
        ) : null,
      )}
    </>
  );
}
