import { useLang } from '@/i18n';
import { MASK } from '@/features/privacy/sensitive';

/** a total leaves out what it has no rate for; this line says so beside it, and nothing while every amount counts */
export function NotCountedNote({
  count,
  testId,
  onBrand = false,
  className = '',
}: Readonly<{ count: number; testId: string; onBrand?: boolean; className?: string }>) {
  const { t } = useLang();
  if (count <= 0) return null;
  // no padding of its own: the note starts where the figure above it starts
  const tone = onBrand ? 'opacity-80' : 'text-ink-3';
  return (
    <span className={`block text-[11px] leading-snug ${tone} ${className}`.trim()} data-testid={testId}>
      {count === 1 ? t('fx.notCountedOne') : t('fx.notCounted', { count })}
    </span>
  );
}

/** one ≈ on a figure that holds an estimate, also when the display lens already put its own there */
export const markEstimated = (text: string, estimated: boolean): string =>
  estimated && text !== MASK && text !== '—' && !text.startsWith('≈') ? `≈ ${text}` : text;
