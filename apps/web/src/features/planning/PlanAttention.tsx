import { useEffect } from 'react';
import { create } from 'zustand';
import { useData, usePulledRounds } from '@/app/data';
import { usePlanningDot } from '@/application/planning';
import { settleInbox } from '@/application/inboxResolve';
import { osNotifyAllowed } from '@/application/spaceNotifications';
import { useLang } from '@/i18n';
import { hapticNotify } from '@/lib/platform';
import { collectPlanAlerts } from '@/sync/swPlanning';

/** the tab bar lives outside the data provider, so the planning dot travels through a module store */
interface PlanDotState {
  dot: boolean;
  set: (dot: boolean) => void;
}

export const usePlanDot = create<PlanDotState>((set) => ({
  dot: false,
  set: (dot) => set({ dot }),
}));

export function PlanAttention() {
  const { store, spaceId, engine } = useData();
  const { lang } = useLang();
  const pulled = usePulledRounds(engine);
  const dot = usePlanningDot();
  const publish = usePlanDot((s) => s.set);
  useEffect(() => {
    publish(dot);
  }, [dot, publish]);

  // #614: when the app opens and whenever this plan goes into or out of the red, the bell lets go of what no longer holds
  useEffect(() => {
    void settleInbox(store).catch(() => undefined);
  }, [store, spaceId, dot]);

  useEffect(() => {
    void (async () => {
      const alerts = await collectPlanAlerts(store, spaceId, lang);
      if (alerts.length === 0) return;
      // #549: the inbox row stays; the OS notification only where the space's notifications are on
      if (!(await osNotifyAllowed(store, spaceId))) return;
      const registration = await navigator.serviceWorker?.ready.catch(() => undefined);
      if (!registration) return;
      for (const alert of alerts) {
        hapticNotify('WARNING');
        await registration.showNotification(alert.title, {
          body: alert.body,
          icon: 'icon-192.png',
          badge: 'icon-192.png',
          tag: alert.tag,
          data: { url: alert.url },
        });
      }
    })().catch(() => undefined); // best-effort; a closing db must not throw
  }, [store, spaceId, lang, pulled]);
  return null;
}
