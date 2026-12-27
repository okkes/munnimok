import { useReadOnlySpaceIds } from '@/app/useCanEdit';
import { useLang } from '@/i18n';
import { ChoiceMark } from '@/ui/ChoiceMark';

// a connection is global and the person picks its spaces afterwards, like a bank account;
// #505: a space the person only reads stays as it is
export function SpacePicker({
  spaces,
  selected,
  disabled,
  onToggle,
  testId,
}: Readonly<{
  spaces: readonly { id: string; name: string }[];
  selected: readonly string[];
  disabled?: boolean;
  onToggle: (spaceId: string) => void;
  testId: string;
}>) {
  const { t } = useLang();
  const readOnly = useReadOnlySpaceIds();
  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid={testId}>
      {spaces.map((entry) => {
        const included = selected.includes(entry.id);
        const locked = readOnly.has(entry.id);
        return (
          <button
            key={entry.id}
            data-testid={`conn-space-${entry.id}`}
            aria-pressed={included}
            disabled={disabled || locked}
            onClick={() => onToggle(entry.id)}
            className={`m-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-4 py-3 text-left last:border-0${locked ? ' opacity-60' : ''}`}
          >
            <ChoiceMark of="several" on={included} />
            <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{entry.name}</span>
            {locked && <span className="shrink-0 text-[11px] text-ink-3">{t('space.sharedReadOnly')}</span>}
          </button>
        );
      })}
    </div>
  );
}
