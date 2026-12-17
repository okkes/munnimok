import { useEffect, useState } from 'react';
import { useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { rebuildStore, replaceStore } from '@/db/openStore';
import type { StoreTrouble, TroubleReason } from '@/db/storeFaults';
import { RestoreSheet } from '@/features/settings/RestoreSheet';
import { leaveStep, useBackStep } from '@/lib/backStep';
import { bundledWebBuild } from '@/lib/platform';
import { Button } from '@/ui/Button';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { diagnoseText } from './diagnose';
import { identityStore } from './identityStore';
import { signOutToLogin } from './session';
import type { Identity } from './session';

/** how often a phone that is still locked is asked again (a test seam) */
export const troubleTuning = { lockedMs: 3_000 };

const ICON: Record<TroubleReason, string> = {
  locked: 'cellphone-lock',
  full: 'harddisk-plus',
  key: 'key-alert-outline',
  damaged: 'database-alert-outline',
  missing: 'database-off-outline',
  unknown: 'database-alert-outline',
};

const TITLE: Record<TroubleReason, TranslationKey> = {
  locked: 'store.locked',
  full: 'store.full',
  key: 'store.cannotOpen',
  damaged: 'store.damaged',
  missing: 'store.missing',
  unknown: 'store.cannotOpen',
};

function bodyOf({ reason, readable }: StoreTrouble, own: boolean): TranslationKey {
  if (reason === 'key' && readable) return 'store.keyCopy';
  if (reason === 'key') return own ? 'store.keyOwn' : 'store.keySynced';
  if (reason === 'damaged') return own ? 'store.damagedOwn' : 'store.damagedSynced';
  return ({ locked: 'store.lockedBody', full: 'store.fullBody', missing: 'store.missingBody', unknown: 'store.unknownBody' } as const)[reason];
}

/** what may be done about it. A profile without a server whose key is gone has nothing to rebuild from, unless it still
 *  stands on the copy an earlier build ran on */
function waysOut({ reason, readable }: StoreTrouble, own: boolean): { rebuild: boolean; file: boolean } {
  const broken = reason === 'key' || reason === 'damaged' || reason === 'unknown';
  return { rebuild: broken && !(own && reason === 'key' && !readable), file: own && (broken || reason === 'missing') };
}

type Step = 'rebuild' | 'empty' | 'file';

/**
 * The app cannot start on this phone's database: why, and what can be done about it. `again` starts once more, after
 * `first` has run.
 */
export function StoreTroubleScreen({ trouble, identity, again }: Readonly<{ trouble: StoreTrouble; identity: Identity; again: (first?: () => Promise<void>) => void }>) {
  const { t } = useLang();
  const [step, setStep] = useState<Step | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const close = () => setStep(null);
  useBackStep(step === 'rebuild' || step === 'empty', close);

  const { reason, detail } = trouble;
  const { name, use } = identityStore(identity);
  const own = use === 'own';
  const ways = waysOut(trouble, own);
  // only where the phone holds a key it does not give: everywhere else the key that stands is the one to use
  const options = { use, build: bundledWebBuild(), newKey: reason === 'key' };
  const others = reason === 'key' ? t('store.keyOthers') : undefined;
  let rebuildBody = t(own ? 'store.rebuildOwn' : 'store.rebuildSynced');
  if (others) rebuildBody = `${t(trouble.readable ? 'store.rebuildCopy' : 'store.rebuildKey')} ${others}`;

  useEffect(() => {
    if (reason !== 'locked') return;
    const ask = () => {
      if (document.visibilityState === 'visible') again();
    };
    const timer = setInterval(ask, troubleTuning.lockedMs);
    document.addEventListener('visibilitychange', ask);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', ask);
    };
  }, [reason, again]);

  const diagnose = async () => setReport(`trouble: ${reason} ${detail}\n${await diagnoseText(identity)}`);

  return (
    <div className="m-fade flex h-full flex-col items-center overflow-y-auto bg-bg px-window" data-testid="store-trouble" data-reason={reason}>
      <div className="my-auto flex w-full max-w-[400px] flex-col items-center py-8 text-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-warning-soft">
          <Icon name={ICON[reason]} size={30} color="var(--m-warning)" />
        </span>
        <h1 className="m-h2 mt-4 text-ink">{t(TITLE[reason])}</h1>
        <p className="mt-2 text-[14px] leading-relaxed text-ink-2" data-testid="store-trouble-body">
          {t(bodyOf(trouble, own))}
        </p>
        {reason !== 'locked' && (
          <div className="mt-6 flex w-full max-w-[320px] flex-col gap-2">
            <Button data-testid="store-again" onClick={() => again()}>
              <Icon name="refresh" size={18} />
              {t('store.tryAgain')}
            </Button>
            {ways.file && (
              <Button variant="outline" data-testid="store-file" onClick={() => setStep('file')}>
                <Icon name="file-lock-outline" size={18} />
                {t('store.fromFile')}
              </Button>
            )}
            {ways.rebuild && (
              <Button variant="outline" data-testid="store-rebuild" onClick={() => setStep('rebuild')}>
                <Icon name="database-refresh-outline" size={18} />
                {t('store.rebuild')}
              </Button>
            )}
            {ways.file && (
              <Button variant="ghost" data-testid="store-empty" onClick={() => setStep('empty')}>
                {t('store.empty')}
              </Button>
            )}
            <div className="mt-2 flex items-center justify-center gap-4 text-[13px] font-medium text-ink-3">
              <button type="button" data-testid="store-diagnose" onClick={() => void diagnose()} className="m-tap border-none bg-transparent p-2 underline">
                {t('sync.diagnose')}
              </button>
              <button type="button" data-testid="store-signout" onClick={signOutToLogin} className="m-tap border-none bg-transparent p-2 underline">
                {t(own ? 'store.otherProfile' : 'settings.signOut')}
              </button>
            </div>
          </div>
        )}
        {report && (
          <textarea
            readOnly
            data-testid="store-report"
            value={report}
            rows={8}
            className="mt-3 w-full rounded-input border border-line bg-surface p-2 text-left font-mono text-[10px] text-ink-2"
            onFocus={(e) => e.currentTarget.select()}
          />
        )}
      </div>

      <DangerConfirmSheet
        open={step === 'rebuild'}
        onOpenChange={(next) => !next && leaveStep()}
        title={t('store.rebuild')}
        body={rebuildBody}
        confirmLabel={t('store.rebuild')}
        testId="store-rebuild"
        onConfirm={() => {
          leaveStep();
          again(() => rebuildStore(name, options));
        }}
      />
      <DangerConfirmSheet
        open={step === 'empty'}
        onOpenChange={(next) => !next && leaveStep()}
        title={t('store.empty')}
        body={others ? `${t('store.emptyBody')} ${others}` : t('store.emptyBody')}
        confirmLabel={t('store.empty')}
        testId="store-empty"
        onConfirm={() => {
          leaveStep();
          again(() => replaceStore(name, options, null));
        }}
      />
      <RestoreSheet
        open={step === 'file'}
        onClose={close}
        warning={others}
        restore={(backup, onProgress) => replaceStore(name, options, (store) => backup.fill(store, onProgress))}
        onRestored={() => {
          leaveStep();
          again();
        }}
      />
    </div>
  );
}
