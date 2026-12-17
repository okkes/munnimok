import { useState } from 'react';
import { create } from 'zustand';
import { LOCALES, useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { phoneStoreNote, repairSeen } from '@/db/openStore';
import type { StoreRepair } from '@/db/openStore';
import { Button } from '@/ui/Button';
import { Sheet } from '@/ui/Sheet';
import { identityStore } from './identityStore';
import { useSession } from './session';

/** set by the open database (data.tsx) when a write found no room on the phone */
export const usePhoneFull = create<{ full: boolean; set: (full: boolean) => void }>((set) => ({ full: false, set: (full) => set({ full }) }));

function sentence(repair: StoreRepair): TranslationKey {
  if (repair.from === 'server') return 'store.putRightServer';
  if (repair.from === 'salvage') return 'store.putRightSalvage';
  if (repair.from === 'copy' && repair.gaps) return 'store.putRightGaps';
  return repair.from === 'copy' ? 'store.putRightCopy' : 'store.putRightWhole';
}

/** #739: munni rebuilt this phone's database by itself: said once, with what may be missing */
function RepairNotice() {
  const { t, lang } = useLang();
  const identity = useSession((s) => s.identity);
  const name = identity ? identityStore(identity).name : null;
  const [seen, setSeen] = useState(false);
  const note = name && !seen ? phoneStoreNote(name) : null;
  const repair = note?.tell ? note.repairs?.[0] : undefined;
  const dismiss = () => {
    if (name) repairSeen(name);
    setSeen(true);
  };
  const when = repair?.copyAt === undefined ? '' : new Date(repair.copyAt).toLocaleString(LOCALES[lang], { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <Sheet open={repair !== undefined} onOpenChange={(next) => !next && dismiss()} title={t('store.putRight')} size="compact">
      {repair && (
        <div className="flex flex-col gap-3 pt-1" data-testid="store-put-right" data-from={repair.from}>
          <p className="text-[14px] leading-relaxed text-ink-2">{t(sentence(repair), { when })}</p>
          <Button data-testid="store-put-right-ok" onClick={dismiss}>
            {t('action.done')}
          </Button>
        </div>
      )}
    </Sheet>
  );
}

function PhoneFullNotice() {
  const { t } = useLang();
  const { full, set } = usePhoneFull();
  return (
    <Sheet open={full} onOpenChange={(next) => !next && set(false)} title={t('store.full')} size="compact">
      {full && (
        <div className="flex flex-col gap-3 pt-1" data-testid="store-phone-full">
          <p className="text-[14px] leading-relaxed text-ink-2">{t('store.fullRunning')}</p>
          <Button data-testid="store-phone-full-ok" onClick={() => set(false)}>
            {t('action.done')}
          </Button>
        </div>
      )}
    </Sheet>
  );
}

export function StoreNotices() {
  return (
    <>
      <RepairNotice />
      <PhoneFullNotice />
    </>
  );
}
