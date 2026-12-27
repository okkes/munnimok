// disabled renders muted and inert, never absent, so the layout never jumps between rows
export function Switch({
  on,
  disabled = false,
  label,
  testId,
  onToggle,
}: Readonly<{ on: boolean; disabled?: boolean; label: string; testId: string; onToggle: () => void }>) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-disabled={disabled || undefined}
      aria-label={label}
      data-testid={testId}
      onClick={() => {
        if (!disabled) onToggle();
      }}
      className={`flex h-5 w-9 shrink-0 items-center rounded-full border-none p-0.5 transition-colors ${
        on ? 'justify-end bg-accent' : 'justify-start bg-ink-4'
      } ${disabled ? 'opacity-40' : 'cursor-pointer'}`}
    >
      <span className="h-4 w-4 rounded-full bg-surface shadow" />
    </button>
  );
}
