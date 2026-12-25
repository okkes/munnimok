import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useLang } from '@/i18n';
import { Button } from './Button';
import { Sheet } from './Sheet';

// a cooldown before Confirm arms: a stray double-tap must not destroy anything
const DEFAULT_COOLDOWN = import.meta.env.MODE === 'test' ? 0 : 5;

/** seconds left before a destructive button arms, counted from the moment it shows */
export function useArmDelay(showing: boolean, seconds: number = DEFAULT_COOLDOWN): number {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    if (!showing) return;
    setLeft(seconds);
    if (seconds === 0) return;
    const timer = setInterval(() => setLeft((v) => (v <= 1 ? 0 : v - 1)), 1000);
    return () => clearInterval(timer);
  }, [showing, seconds]);
  return left;
}

export function DangerConfirmSheet({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  busy,
  busyText,
  error,
  onConfirm,
  testId,
  cooldown,
  children,
}: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: string;
  confirmLabel?: string;
  busy?: boolean;
  /** #185: stage-specific note while busy — overrides "still running" */
  busyText?: string;
  error?: string | null;
  onConfirm: () => void;
  testId: string;
  /** seconds before Confirm arms; 0 for low-stakes deletes (a single transaction never warrants the wait) */
  cooldown?: number;
  /** a choice the confirm is about, above the body that explains it */
  children?: ReactNode;
}>) {
  const { t } = useLang();
  const left = useArmDelay(open, cooldown);

  const label = confirmLabel ?? t('action.confirm');
  return (
    // #203: while the destructive work runs, dismissal attempts say so
    // instead of closing over it (the delete kept running invisibly)
    <Sheet open={open} onOpenChange={onOpenChange} title={title} size="form" busyNote={busy ? (busyText ?? t('sheet.stillRunning')) : null}>
      <div className="flex flex-col gap-4 pt-1">
        {children}
        <p className="text-[14px] leading-relaxed text-ink-2" data-testid={`${testId}-body`}>
          {body}
        </p>
        {error && (
          <p className="text-[12px] text-negative" data-testid={`${testId}-error`}>
            {error}
          </p>
        )}
        <Button variant="danger" data-testid={`${testId}-confirm`} disabled={busy || left > 0} onClick={onConfirm}>
          {left > 0 ? `${label} (${left})` : label}
        </Button>
        <Button variant="outline" data-testid={`${testId}-cancel`} onClick={() => onOpenChange(false)}>
          {t('action.cancel')}
        </Button>
      </div>
    </Sheet>
  );
}
