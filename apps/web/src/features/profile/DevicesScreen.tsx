import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router';
import { LOCALES, useLang } from '@/i18n';
import type { Lang } from '@/i18n';
import { useData } from '@/app/data';
import { logActivity } from '@/application/activity';
import { getDeviceId } from '@/db/device';
import { sendChange } from '@/lib/serverChange';
import { fmtTimeAgo } from '@/lib/text';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { ChoiceMark } from '@/ui/ChoiceMark';
import { DangerConfirmSheet } from '@/ui/DangerConfirmSheet';
import { Icon } from '@/ui/Icon';
import { ChangeNote, troubleSays, useServerChange } from '@/ui/serverChange';
import { Sheet } from '@/ui/Sheet';
import { DeviceAfresh } from './DeviceAfresh';
import { fetchDevices, revokeDevices, useDeviceList } from './deviceList';
import type { DeviceDto, DeviceListStatus } from './deviceList';

const PLATFORM_ICONS: Record<string, string> = {
  android: 'cellphone',
  ios: 'cellphone',
  web: 'laptop',
};

// #158: only this device's browser is known (the server keeps no UA)
// order matters: Edge/Opera UAs also carry "Chrome", Chrome carries "Safari"
export function browserLabel(): string | null {
  const ua = navigator.userAgent;
  if (ua.includes('Firefox/')) return 'Firefox';
  if (ua.includes('Edg/')) return 'Edge';
  if (ua.includes('OPR/')) return 'Opera';
  if (ua.includes('Chrome/')) return 'Chrome';
  if (ua.includes('Safari/')) return 'Safari';
  return null;
}

const fmtConnected = (iso: string, lang: Lang): string =>
  new Date(iso).toLocaleDateString(LOCALES[lang], { day: 'numeric', month: 'short', year: 'numeric' });

// this device can never be disconnected from here, and a disconnected one is already gone
const isSelectable = (device: DeviceDto, myId: string) => device.id !== myId && !device.revoked;

function useDisplayNames(devices: DeviceDto[] | null, platformLabel: (device: DeviceDto) => string) {
  // #158: twins get " (2)", " (3)" by createdAt age; the oldest keeps the bare name
  return useMemo(() => {
    const counts = new Map<string, number>();
    const names = new Map<string, string>();
    for (const device of [...(devices ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const base = device.name ?? platformLabel(device);
      const n = (counts.get(base) ?? 0) + 1;
      counts.set(base, n);
      names.set(device.id, n === 1 ? base : `${base} (${n})`);
    }
    return names;
  }, [devices, platformLabel]);
}

function ListStatusNote({ status, hasList, fetchedAt }: Readonly<{ status: DeviceListStatus; hasList: boolean; fetchedAt: string | null }>) {
  const { t, lang } = useLang();
  if (status !== 'failed') return null;
  // the app works offline: a failed refresh keeps the last list and says how old it is
  const text =
    hasList && fetchedAt ? t('devices.refreshFailed', { when: fmtTimeAgo(fetchedAt, lang) }) : t('devices.loadFailed');
  return (
    <output className="mb-3 flex items-start gap-2 text-[12px] text-negative" data-testid="devices-refresh-failed">
      <Icon name="cloud-off-outline" size={15} />
      <span>{text}</span>
    </output>
  );
}

function RefreshButton({ status, onRefresh }: Readonly<{ status: DeviceListStatus; onRefresh: () => void }>) {
  const { t } = useLang();
  return (
    <IconButton label={t('devices.refresh')} testId="devices-refresh" onClick={onRefresh}>
      {status === 'loading' ? (
        <span className="inline-flex animate-spin" data-testid="devices-refreshing">
          <Icon name="loading" size={22} />
        </span>
      ) : (
        <Icon name="refresh" size={22} />
      )}
    </IconButton>
  );
}

function SelectToolbar({
  selecting,
  count,
  canSelect,
  onStart,
  onAllOthers,
  onDisconnectOthers,
  onCancel,
}: Readonly<{
  selecting: boolean;
  count: number;
  canSelect: boolean;
  onStart: () => void;
  onAllOthers: () => void;
  onDisconnectOthers: () => void;
  onCancel: () => void;
}>) {
  const { t } = useLang();
  const link = 'm-tap border-none bg-transparent text-[13px] font-semibold text-accent-deep';
  if (!selecting) {
    if (!canSelect) return null;
    return (
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        {/* one step for "sign me out everywhere else": the same confirmation as a selection, every other device ticked */}
        <button
          data-testid="devices-disconnect-others"
          onClick={onDisconnectOthers}
          className="m-tap border-none bg-transparent text-[13px] font-semibold text-negative"
        >
          {t('devices.disconnectOthers')}
        </button>
        <button data-testid="devices-select" onClick={onStart} className={link}>
          {t('devices.select')}
        </button>
      </div>
    );
  }
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className="flex-1 text-[13px] text-ink-2" data-testid="devices-selected-count">
        {t('devices.selectedCount', { n: count })}
      </span>
      <button data-testid="devices-select-all" onClick={onAllOthers} className={link}>
        {t('devices.selectAllOthers')}
      </button>
      <button data-testid="devices-select-cancel" onClick={onCancel} className={link}>
        {t('action.cancel')}
      </button>
    </div>
  );
}

interface RowProps {
  device: DeviceDto;
  label: string;
  mine: boolean;
  selecting: boolean;
  selected: boolean;
  onToggle: () => void;
  onRename: () => void;
  onRevoke: () => void;
}

function DeviceRowText({ device, label, mine }: Readonly<Pick<RowProps, 'device' | 'label' | 'mine'>>) {
  const { t, lang } = useLang();
  const myBrowser = mine && (device.platform ?? 'web') === 'web' ? browserLabel() : null;
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-center gap-2 text-[14px] text-ink">
        <span className="truncate">{label}</span>
        {mine && (
          <span className="rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent-deep" data-testid="device-this">
            {t('devices.thisDevice')}
          </span>
        )}
      </span>
      <span className="block text-[11px] text-ink-3">
        {/* #158: only this device knows its own browser; the server has no UA */}
        {myBrowser && <span data-testid="device-browser">{myBrowser} · </span>}
        {device.revoked ? t('devices.revoked') : t('devices.seen', { when: fmtTimeAgo(device.lastSeenAt, lang) })}
        {/* #685: twins of one phone tell apart by when each came: the newest is the app as it is installed now */}
        {!device.revoked && (
          <>
            {' · '}
            <span className="whitespace-nowrap" data-testid={`device-since-${device.id}`}>
              {t('devices.since', { date: fmtConnected(device.createdAt, lang) })}
            </span>
          </>
        )}
      </span>
    </span>
  );
}

function RowActions({ device, mine, onRename, onRevoke }: Readonly<Pick<RowProps, 'device' | 'mine' | 'onRename' | 'onRevoke'>>) {
  const { t } = useLang();
  // a disconnected device erases itself on its next connection and signs in again as a new one: its name has no use left
  if (device.revoked) return null;
  return (
    <>
      <button
        aria-label={t('devices.rename')}
        data-testid={`device-rename-${device.id}`}
        onClick={onRename}
        className="m-tap border-none bg-transparent text-ink-3"
      >
        <Icon name="pencil-outline" size={17} />
      </button>
      {!mine && (
        <button
          aria-label={t('devices.disconnect')}
          data-testid={`device-revoke-${device.id}`}
          onClick={onRevoke}
          className="m-tap border-none bg-transparent text-negative"
        >
          <Icon name="link-off" size={18} />
        </button>
      )}
    </>
  );
}

function DeviceRow(props: Readonly<RowProps>) {
  const { device, mine, selecting, selected, onToggle } = props;
  const rowClass = 'flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-4 py-3 text-left last:border-0';
  const platformIcon = <Icon name={PLATFORM_ICONS[device.platform ?? 'web'] ?? 'laptop'} size={20} color={device.revoked ? 'var(--m-ink-4)' : 'var(--m-ink-3)'} />;
  if (selecting && !mine && !device.revoked) {
    return (
      <button
        aria-pressed={selected}
        data-testid={`device-row-${device.id}`}
        onClick={onToggle}
        className={`m-tap ${rowClass}`}
      >
        <span data-testid={`device-tick-${device.id}`} className="inline-flex">
          <ChoiceMark of="several" on={selected} />
        </span>
        {platformIcon}
        <DeviceRowText device={device} label={props.label} mine={mine} />
      </button>
    );
  }
  return (
    <div data-testid={`device-row-${device.id}`} className={rowClass}>
      {/* keeps the names aligned with the selectable rows */}
      {selecting && <span className="inline-block w-5 shrink-0" />}
      {platformIcon}
      <DeviceRowText device={device} label={props.label} mine={mine} />
      {!selecting && <RowActions {...props} />}
    </div>
  );
}

// the fold is the screen's state, not the list's: a refresh leaves it as it was
function DisconnectedFold({ count, children }: Readonly<{ count: number; children: ReactNode }>) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  if (count === 0) return null;
  return (
    <div className="mt-3" data-testid="devices-disconnected">
      <button
        data-testid="devices-disconnected-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="m-tap flex w-full items-center gap-2 border-none bg-transparent px-1 py-1.5 text-left text-[12px] font-medium text-ink-3"
      >
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={14} />
        {open ? t('devices.hideDisconnected') : t('devices.showDisconnected', { n: count })}
      </button>
      {open && (
        <div className="mt-1.5 overflow-hidden rounded-card border border-line bg-surface" data-testid="devices-disconnected-list">
          {children}
        </div>
      )}
    </div>
  );
}

function useSelectMode(devices: DeviceDto[] | null, myId: string) {
  const { select } = useSearch({ strict: false }) as { select?: boolean };
  const navigate = useNavigate();
  const router = useRouter();
  const selecting = select === true;
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (!selecting) setSelected(new Set());
  }, [selecting]);

  const selectable = useMemo(() => (devices ?? []).filter((d) => isSelectable(d, myId)).map((d) => d.id), [devices, myId]);
  // a device that left the list (or got disconnected elsewhere) leaves the selection
  const chosen = useMemo(() => selectable.filter((id) => selected.has(id)), [selectable, selected]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return {
    selecting,
    chosen,
    canSelect: selectable.length > 0,
    toggle,
    setSelected,
    start: () => void navigate({ to: '/devices', search: { select: true } }),
    // select mode is a history entry: back leaves it, with or without the confirmation
    startWithAllOthers: () => {
      setSelected(new Set(selectable));
      void navigate({ to: '/devices', search: { select: true } });
    },
    allOthers: () => setSelected(new Set(selectable)),
    stop: () => router.history.back(),
  };
}

function bulkCopy(t: ReturnType<typeof useLang>['t'], n: number) {
  return n === 1
    ? { title: t('devices.bulkTitleOne'), body: t('devices.bulkBodyOne') }
    : { title: t('devices.bulkTitle', { n }), body: t('devices.bulkBody', { n }) };
}

// a remote disconnect WIPES the other device on its next connection
export function DevicesScreen() {
  const { t } = useLang();
  const { store, repo, spaceId } = useData();
  const { devices, status, fetchedAt, reload } = useDeviceList();
  const [renaming, setRenaming] = useState<DeviceDto | null>(null);
  const [name, setName] = useState('');
  const [revoking, setRevoking] = useState<DeviceDto | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const change = useServerChange();
  const [bulkNote, setBulkNote] = useState<{ done: number; total: number } | null>(null);
  const myId = getDeviceId();
  const select = useSelectMode(devices, myId);

  const platformLabel = useCallback(
    (device: DeviceDto) => {
      if (device.platform === 'android') return t('devices.android');
      if (device.platform === 'ios') return t('devices.ios');
      return t('devices.web');
    },
    [t],
  );
  const displayNames = useDisplayNames(devices, platformLabel);
  const logName = (device: DeviceDto) => device.name ?? platformLabel(device);

  useEffect(() => {
    if (!select.selecting) setBulkNote(null);
  }, [select.selecting]);

  const saveRename = async () => {
    if (!renaming || !name.trim()) return;
    const { id } = renaming;
    const wanted = name.trim();
    await change.run({
      intent: `rename:${id}:${wanted}`,
      send: async () => (await sendChange(`/me/devices/${id}`, { method: 'PATCH', body: JSON.stringify({ name: wanted }) })).outcome,
      stands: async () => (await fetchDevices())?.some((device) => device.id === id && device.name === wanted) ?? null,
      landed: () => {
        setRenaming(null);
        return reload();
      },
    });
  };

  const confirmRevoke = async () => {
    if (!revoking) return;
    const device = revoking;
    await change.run({
      intent: `revoke:${device.id}`,
      send: async () => (await sendChange(`/me/devices/${device.id}/revoke`, { method: 'POST' })).outcome,
      stands: async () => (await fetchDevices())?.every((now) => now.id !== device.id || now.revoked) ?? null,
      landed: () => {
        void logActivity(store, repo, spaceId, 'deviceRevoke', logName(device));
        setRevoking(null);
        return reload();
      },
    });
  };

  const confirmBulk = async () => {
    const ids = select.chosen;
    setBulkBusy(true);
    const { revoked, failed } = await revokeDevices(ids);
    for (const device of (devices ?? []).filter((d) => revoked.includes(d.id))) {
      void logActivity(store, repo, spaceId, 'deviceRevoke', logName(device));
    }
    setBulkBusy(false);
    setBulkOpen(false);
    if (failed.length === 0) {
      select.stop();
    } else {
      select.setSelected(new Set(failed));
      setBulkNote({ done: revoked.length, total: ids.length });
    }
    await reload();
  };

  const bulk = bulkCopy(t, select.chosen.length);
  const live = (devices ?? []).filter((device) => !device.revoked);
  const gone = (devices ?? []).filter((device) => device.revoked);
  const mine = (devices ?? []).find((device) => device.id === myId);
  const row = (device: DeviceDto) => (
    <DeviceRow
      key={device.id}
      device={device}
      label={displayNames.get(device.id) ?? logName(device)}
      mine={device.id === myId}
      selecting={select.selecting}
      selected={select.chosen.includes(device.id)}
      onToggle={() => select.toggle(device.id)}
      onRename={() => {
        change.clear();
        setRenaming(device);
        setName(logName(device));
      }}
      onRevoke={() => {
        change.clear();
        setRevoking(device);
      }}
    />
  );

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-devices">
      <AppBar
        title={t('devices.title')}
        leading={
          <IconButton label={t('action.back')} testId="devices-back" onClick={() => window.history.back()}>
            <Icon name="chevron-left" size={24} />
          </IconButton>
        }
        trailing={<RefreshButton status={status} onRefresh={() => void reload()} />}
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <p className="mt-1 mb-3 text-[12px] text-ink-3">{t('devices.sub')}</p>
        <ChangeNote said={change.said} only="arrived" testId="devices-arrived" className="mb-2" />
        <ListStatusNote status={status} hasList={devices !== null} fetchedAt={fetchedAt} />
        <SelectToolbar
          selecting={select.selecting}
          count={select.chosen.length}
          canSelect={select.canSelect}
          onStart={select.start}
          onAllOthers={select.allOthers}
          onDisconnectOthers={() => {
            select.startWithAllOthers();
            setBulkOpen(true);
          }}
          onCancel={select.stop}
        />
        {bulkNote && (
          <output className="mb-2 block text-[12px] text-negative" data-testid="devices-bulk-result">
            {t('devices.bulkPartial', { done: bulkNote.done, total: bulkNote.total })}
          </output>
        )}
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="devices-list">
          {live.map(row)}
          {devices !== null && live.length === 0 && <div className="px-4 py-6 text-center text-[12px] text-ink-3">—</div>}
        </div>
        <DisconnectedFold count={gone.length}>{gone.map(row)}</DisconnectedFold>
        {!select.selecting && <DeviceAfresh deviceName={mine ? logName(mine) : t('devices.thisDevice')} />}
      </div>

      {select.selecting && (
        <div className="shrink-0 border-t border-line bg-bg px-5 pt-3 pb-4">
          <Button
            variant="danger"
            className="w-full"
            data-testid="devices-bulk-disconnect"
            disabled={select.chosen.length === 0}
            onClick={() => setBulkOpen(true)}
          >
            <Icon name="link-off" size={18} />
            {t('devices.bulkDisconnect', { n: select.chosen.length })}
          </Button>
        </div>
      )}

      <Sheet open={renaming !== null} onOpenChange={(open) => !open && setRenaming(null)} title={t('devices.rename')} size="compact">
        <div className="flex flex-col gap-3 pt-1">
          <input
            data-testid="device-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none"
          />
          <ChangeNote said={change.said} testId="device-name-failed" />
          <Button data-testid="device-name-save" onClick={() => void saveRename()}>
            {t('action.save')}
          </Button>
        </div>
      </Sheet>

      <DangerConfirmSheet
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={t('devices.disconnect')}
        body={t('devices.disconnectBody', { name: revoking ? logName(revoking) : '' })}
        error={troubleSays(t, change.said)}
        onConfirm={() => void confirmRevoke()}
        testId="device-revoke-confirm"
      />

      <DangerConfirmSheet
        open={bulkOpen}
        onOpenChange={(open) => !open && !bulkBusy && setBulkOpen(false)}
        title={bulk.title}
        body={bulk.body}
        busy={bulkBusy}
        busyText={t('devices.bulkBusy')}
        onConfirm={() => void confirmBulk()}
        testId="devices-bulk-confirm"
      />
    </div>
  );
}
