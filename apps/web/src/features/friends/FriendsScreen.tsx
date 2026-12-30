import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from '@/app/session';
import { useData } from '@/app/data';
import { useLang } from '@/i18n';
import { stampJoinedSharedSpace } from '@/application/spaces';
import { apiFetch } from '@/lib/api';
import { sendChange } from '@/lib/serverChange';
import { friendAsked, friendEdges, postFriendRequest } from './sendFriendRequest';
import { useServerRefresh } from '@/lib/serverEvents';
import { Avatar } from '@/features/profile/ProfileScreen';
import { AppBar, IconButton } from '@/ui/AppBar';
import { Button } from '@/ui/Button';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { ChangeNote, useServerChange } from '@/ui/serverChange';
import { Sheet } from '@/ui/Sheet';
import { FriendProfileSheet } from './FriendProfileSheet';
import { takeFriendsAddIntent } from './friendsHandoff';
import { settleAnswered } from '@/application/deliveredResolve';

interface FriendDto {
  userId: string;
  displayName: string | null;
  picture?: string | null;
}
interface RequestDto {
  id: string;
  fromUserId: string;
  fromName: string | null;
  toUserId: string;
  toName: string | null;
  /** #169: set when accepting also joins the sender's space */
  spaceName?: string | null;
}
interface FriendsResponse {
  friends: FriendDto[];
  sentPending: RequestDto[];
  receivedPending: RequestDto[];
}

const short = (id: string) => `${id.slice(0, 8)}…`;

function PersonRow({
  name,
  sub,
  note,
  picture,
  onClick,
  testId,
  children,
}: {
  name: string;
  sub?: string;
  note?: string;
  picture?: string | null;
  onClick?: () => void;
  testId?: string;
  children?: React.ReactNode;
}) {
  const body = (
    <>
      {picture ? (
        <Avatar picture={picture} size={36} />
      ) : (
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-deep">
          <Icon name="account-outline" size={19} />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium text-ink">{name}</span>
        {sub && <span className="block truncate font-mono text-[11px] text-ink-3">{sub}</span>}
        {note && <span className="block truncate text-[11px] text-accent-deep">{note}</span>}
      </span>
      {children}
    </>
  );
  const rowCls = 'flex items-center gap-3 border-b border-line-2 px-4 py-3 last:border-0';
  // rows with row-level controls stay divs: nested buttons are invalid
  if (onClick) {
    // no border-none: the divider IS a border
    return (
      <button data-testid={testId} onClick={onClick} className={`m-tap w-full bg-transparent text-left ${rowCls}`}>
        {body}
      </button>
    );
  }
  return (
    <div data-testid={testId} className={rowCls}>
      {body}
    </div>
  );
}

export function FriendsScreen() {
  const { t } = useLang();
  // friends are server-mediated: demo/offline identities stay local and make zero network calls
  const isUser = useSession((s) => s.identity?.kind === 'user');
  const { store, repo, engine } = useData();
  const [me, setMe] = useState<{ userId: string } | null>(null);
  const [data, setData] = useState<FriendsResponse | null>(null);
  const [addId, setAddId] = useState('');
  const [copied, setCopied] = useState(false);
  // #195: Add stays enabled — an empty click says why instead
  const [attempted, setAttempted] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const change = useServerChange();
  const [profile, setProfile] = useState<FriendDto | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<{ userId: string; name: string } | null>(null);
  const addRef = useRef<HTMLInputElement>(null);
  const [focusAdd] = useState(() => takeFriendsAddIntent());
  useEffect(() => {
    if (focusAdd) addRef.current?.focus();
  }, [focusAdd]);

  const reload = useCallback(async () => {
    const res = await apiFetch('/friends').catch(() => null);
    if (!res?.ok) return;
    const body = (await res.json()) as FriendsResponse;
    setData(body);
    // #614: with the last request answered the phone lets go of its notice
    void settleAnswered({ friendRequests: body.receivedPending.length }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!isUser) return;
    void apiFetch('/me')
      .then(async (res) => res.ok && setMe(await res.json()))
      .catch(() => undefined);
    void reload();
  }, [reload, isUser]);
  // identity-gated: local-only sessions make zero network calls
  const refresh = useCallback(() => {
    if (isUser) void reload();
  }, [isUser, reload]);
  useServerRefresh(refresh);

  const sendRequest = async () => {
    const id = addId.trim();
    if (!id) {
      setAttempted(true);
      return;
    }
    setAttempted(false);
    let unknownId = false;
    await change.run({
      intent: `ask:${id}`,
      send: async (key) => {
        const outcome = await postFriendRequest({ toUserId: id }, key);
        unknownId = outcome === 'notFound';
        return outcome === 'notFound' ? 'refused' : outcome;
      },
      stands: () => friendAsked(id),
      // the input clears only once the request went; an id typed since then stays
      landed: () => {
        setAddId((typed) => (typed.trim() === id ? '' : typed));
        return reload();
      },
    });
    // #291: 404 = no such user: the typed id stays for fixing, and the field says so
    setNotFound(unknownId);
    if (unknownId) change.clear();
    await reload();
  };
  const syncQuietly = async () => {
    await engine?.syncAll().catch(() => undefined);
  };
  const accept = async (request: RequestDto) => {
    // #277: the accept answer names no space id: snapshot the known spaces so what sync delivers NEW is stamped shared
    // (the sender owns the space, so their name backfills the creator line)
    const known = request.spaceName ? new Set((await store.allRows('space')).map((s) => s.id)) : null;
    await change.run({
      intent: `accept:${request.id}`,
      send: async (key) => (await sendChange(`/friends/requests/${request.id}/accept`, { method: 'POST' }, key)).outcome,
      stands: async () => {
        const edges = await friendEdges();
        return edges && edges.friends.has(request.fromUserId);
      },
      landed: async () => {
        await reload();
        if (!known || !request.spaceName) return;
        await stampJoinedSharedSpace(
          store,
          repo,
          syncQuietly,
          { except: known, name: request.spaceName },
          request.fromName ?? null,
        );
      },
    });
  };
  const removeFriend = (userId: string) =>
    change.run({
      intent: `remove:${userId}`,
      send: async (key) => (await sendChange(`/friends/${userId}`, { method: 'DELETE' }, key)).outcome,
      stands: async () => {
        const edges = await friendEdges();
        return edges && !edges.friends.has(userId) && !edges.asking.has(userId) && !edges.asked.has(userId);
      },
      landed: reload,
    });

  const copyMyId = () => {
    if (!me) return;
    void navigator.clipboard?.writeText(me.userId);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="m-fade flex h-full flex-col" data-testid="screen-friends">
      <AppBar
        title={t('settings.friends')}
        leading={
          <IconButton label={t('action.back')} testId="friends-back" onClick={() => window.history.back()}>
            <Icon name="chevron-left" size={24} />
          </IconButton>
        }
      />
      {!isUser && (
        <div className="flex flex-1 items-center justify-center px-8 text-center text-[14px] text-ink-3" data-testid="friends-requires-account">
          {t('friends.requiresAccount')}
        </div>
      )}
      {isUser && (
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6">
        <div className="mt-2 rounded-card border border-line bg-surface px-4 py-3">
          <div className="m-cap">{t('friends.myId')}</div>
          <button data-testid="friends-copy-id" onClick={copyMyId} className="m-tap mt-1 flex w-full items-center gap-2 border-none bg-transparent p-0 text-left">
            <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink-2 select-text">{me?.userId ?? '…'}</span>
            <Icon name={copied ? 'check' : 'content-copy'} size={16} color={copied ? 'var(--m-accent)' : 'var(--m-ink-3)'} />
          </button>
        </div>

        <div className="m-cap mt-5 mb-1 px-1">{t('friends.addById')}</div>
        <FormBlockerNote show={attempted && !addId.trim()} text={t('form.needId')} testId="friends-add-blocker" className="mb-1 px-1" />
        <FormBlockerNote show={notFound} text={t('friends.userNotFound')} testId="friends-add-notfound" className="mb-1 px-1" />
        <div className="flex gap-2">
          <input
            ref={addRef}
            data-testid="friends-add-input"
            value={addId}
            onChange={(e) => {
              setAddId(e.target.value);
              setNotFound(false);
            }}
            placeholder={t('friends.idPlaceholder')}
            aria-invalid={(attempted && !addId.trim()) || notFound}
            className={`h-11 min-w-0 flex-1 rounded-input border border-line bg-surface px-4 font-mono text-[13px] text-ink outline-none placeholder:text-ink-3${blockerRing((attempted && !addId.trim()) || notFound)}`}
          />
          <Button size="sm" className="h-11" data-testid="friends-add-send" onClick={() => void sendRequest()}>
            {t('action.add')}
          </Button>
        </div>

        <ChangeNote said={change.said} testId="friends-action-failed" className="mt-3 px-1" />

        {(data?.receivedPending.length ?? 0) > 0 && (
          <>
            <div className="m-cap mt-5 mb-1 px-1">{t('friends.pendingReceived')}</div>
            <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="friends-received">
              {data!.receivedPending.map((r) => (
                <PersonRow
                  key={r.id}
                  name={r.fromName ?? short(r.fromUserId)}
                  sub={short(r.fromUserId)}
                  note={r.spaceName ? t('invite.viaSpace', { space: r.spaceName }) : undefined}
                >
                  <Button size="sm" data-testid={`friends-accept-${r.id}`} onClick={() => void accept(r)}>
                    {t('friends.accept')}
                  </Button>
                  <button aria-label={t('friends.decline')} onClick={() => void removeFriend(r.fromUserId)} className="m-tap border-none bg-transparent text-ink-3">
                    <Icon name="close" size={18} />
                  </button>
                </PersonRow>
              ))}
            </div>
          </>
        )}

        {(data?.sentPending.length ?? 0) > 0 && (
          <>
            <div className="m-cap mt-5 mb-1 px-1">{t('friends.pendingSent')}</div>
            <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="friends-sent">
              {data!.sentPending.map((r) => (
                <PersonRow key={r.id} name={r.toName ?? short(r.toUserId)} sub={short(r.toUserId)}>
                  <Icon name="clock-outline" size={16} color="var(--m-ink-4)" />
                </PersonRow>
              ))}
            </div>
          </>
        )}

        <div className="m-cap mt-5 mb-1 px-1">{t('settings.friends')}</div>
        <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="friends-list">
          {(data?.friends ?? []).map((f) => (
            <PersonRow
              key={f.userId}
              testId={`friends-row-${f.userId}`}
              name={f.displayName ?? short(f.userId)}
              sub={short(f.userId)}
              picture={f.picture}
              onClick={() => setProfile(f)}
            >
              <Icon name="chevron-right" size={17} color="var(--m-ink-4)" />
            </PersonRow>
          ))}
          {data?.friends.length === 0 && (
            <div className="px-4 py-6 text-center text-[13px] text-ink-3">{t('friends.empty')}</div>
          )}
        </div>
      </div>
      )}

      <FriendProfileSheet
        friend={profile}
        onOpenChange={(open) => !open && setProfile(null)}
        onRemove={(f) => setConfirmRemove({ userId: f.userId, name: f.displayName ?? short(f.userId) })}
      />

      <Sheet
        open={confirmRemove !== null}
        onOpenChange={(open) => !open && setConfirmRemove(null)}
        title={t('friends.removeTitle')}
        size="compact"
      >
        <p className="pt-1 pb-4 text-[14px] leading-relaxed text-ink-2" data-testid="friends-remove-text">
          {t('friends.removeText', { name: confirmRemove?.name ?? '' })}
        </p>
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" data-testid="friends-remove-cancel" onClick={() => setConfirmRemove(null)}>
            {t('action.cancel')}
          </Button>
          <Button
            variant="danger"
            className="flex-1"
            data-testid="friends-remove-confirm"
            onClick={() => {
              if (confirmRemove) void removeFriend(confirmRemove.userId);
              setConfirmRemove(null);
              setProfile(null);
            }}
          >
            {t('action.delete')}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
