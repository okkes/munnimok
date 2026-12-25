import { MunniDB, identityDbName } from '@/db/schema';
import { DexieBackend } from '@/db/backend';
import type { StorageBackend } from '@/db/backend';
import { appendNotification, notificationTitle } from '@/application/notifications';
import { buildPlanning, hasCurrentPlan, loadPlanningData, storedPlanLens } from '@/application/planningModel';
import { localIsoDay } from '@/domain/periods';
import type { Lang } from '@/i18n';
import { readSwSession } from './swSync';

// #128: one notice per space per day (inbox row + OS notification); the app's layout and the service worker's push
// wake-up share this code and the marker, so a day never hears it twice

const LANGS: readonly Lang[] = ['en', 'nl', 'tr'];

const TEXTS: Record<Lang, { one: string; many: string }> = {
  en: { one: '{name} is in the red — cover it in your plan', many: '{n} subjects of your plan are in the red: {names}' },
  nl: { one: '{name} staat rood — dek het in je plan', many: '{n} onderwerpen van je plan staan rood: {names}' },
  tr: { one: '{name} eksiye düştü — planında karşıla', many: 'Planındaki {n} konu eksiye düştü: {names}' },
};

export interface PlanAlert {
  title: string;
  body: string;
  /** coalescing tag, unique per space and day */
  tag: string;
  url: string;
}

const markerKey = (spaceId: string, today: string) => `planOverspentNotified_${spaceId}_${today}`;

export async function collectPlanAlerts(store: StorageBackend, spaceId: string, lang: string, today = localIsoDay()): Promise<PlanAlert[]> {
  if (!(await hasCurrentPlan(store, spaceId))) return [];
  const key = markerKey(spaceId, today);
  if (await store.metaGet(key)) return [];
  const data = await loadPlanningData(store, spaceId);
  // the worker knows no identity: it converts by the rates the device keeps and never asks the server
  const model = buildPlanning(data, await storedPlanLens(store, data, today), today);
  const red = model.attention;
  if (red.length === 0) return [];
  await store.metaPut(key, Date.now());

  const safeLang: Lang = LANGS.find((known) => known === lang) ?? 'en';
  const texts = TEXTS[safeLang];
  const names = red.map((v) => v.subject.name);
  const body =
    red.length === 1
      ? texts.one.replace('{name}', names[0])
      : texts.many.replace('{n}', String(red.length)).replace('{names}', names.join(', '));
  await appendNotification(store, 'planOverspent', { n: String(red.length), names: names.join(', '), spaceId }, key);
  return [{ title: await notificationTitle(store, spaceId), body, tag: `plan-${spaceId}-${today}`, url: `./#/planning?space=${spaceId}` }];
}

export async function evaluatePlanAlertsFromWorker(spaceId: string | undefined, lang: string): Promise<PlanAlert[]> {
  if (!spaceId) return [];
  const session = await readSwSession();
  if (!session) return [];
  const store = new DexieBackend(new MunniDB(identityDbName(session.identityKey)));
  try {
    return await collectPlanAlerts(store, spaceId, lang);
  } finally {
    store.close();
  }
}
