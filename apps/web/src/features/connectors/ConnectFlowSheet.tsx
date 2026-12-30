import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useLang } from '@/i18n';
import type { TranslationKey } from '@/i18n';
import { en } from '@/i18n/en';
import { useData } from '@/app/data';
import { useConnectionOps } from '@/application/connections';
import type { AdoptResult } from '@/application/connections';
import { Button } from '@/ui/Button';
import { ChoiceMark } from '@/ui/ChoiceMark';
import { FormBlockerNote, blockerRing } from '@/ui/FormBlockerNote';
import { Icon } from '@/ui/Icon';
import { Sheet } from '@/ui/Sheet';
import { publicOrigin } from '@/app/config';
import { connectorApi, deviceClass, failureOf, relayAway } from './api';
import { isUnreachable } from '@/lib/unreachable';
import { ChallengeCard } from './ChallengeCard';
import { rememberReturn } from './connectorReturn';
import { noteSignInFailure, settleQuestion } from './connectorSync';
import type { FailureNoted } from './connectorSync';
import { ReportAsk } from './ReportAsk';
import { subscribeConnectorFrames } from './events';
import { LookupField } from './LookupField';
import {
  TERMINAL_STATES,
  appProvidedConfig,
  approvalInApp,
  copyKey,
  errorKeyNow,
  failedWith,
  formSteps,
  needsOwnComputer,
  ownReturn,
  progressKey,
  splitValues,
  validateValues,
} from './manifestForm';
import type { FieldProblem, FormField } from './manifestForm';
import { pendingFromView, pendingStateOf, usePendingLogins } from './pendingLogins';
import { sameBankConnections } from './sameBank';
import { draftKeyOf, forgetTypedValues, keepTypedValues, typedValues } from './typedDrafts';
import type { AgentView, ErrorEnvelope, ProviderManifest, SessionView } from './types';

// closing the sheet DETACHES: the session keeps running on the platform, the hub lists it as pending (`resume`)
// a streamed page the platform ends (the sign-in landed) moves the sheet on at once
type Phase =
  | { kind: 'form' }
  | { kind: 'running'; view: SessionView }
  | { kind: 'challenge'; view: SessionView }
  // waitedMinutes: the sign-in ended while it waited on an approval in the party's app
  | { kind: 'failed'; error: ErrorEnvelope; artifactsJobId?: string; waitedMinutes?: number }
  // the bank picked is one a connection already reaches: renew that one, or add another login
  | { kind: 'same'; matches: { id: string; name: string }[] }
  | { kind: 'done' };

// how a run that waited on an approval in the party's app ends when none came: it cannot tell a refusal or a login the
// party never accepted from a wait that ran out, so the ending says all three
const APPROVAL_ENDS: ReadonlySet<string> = new Set(['invalid_credentials', 'mfa_timeout', 'challenge_expired']);

export interface ResumeLogin {
  connectionId: string;
  sessionId: string;
  reconnect: boolean;
}

const POLL_MS = 2_500;
// a phone that slept or a server that stalls costs a look, not the sign-in: a minute of them in a row does
const POLL_MISSES = 24;
const INPUT = 'h-12 w-full rounded-input border border-line bg-surface px-4 text-[15px] text-ink outline-none placeholder:text-ink-3';


type ReportState = 'pending' | 'ask' | 'yes' | 'no';
const answerOf = (report: ReportState): 'yes' | 'no' | null => (report === 'yes' || report === 'no' ? report : null);

const inputModeFor = (field: FormField): React.HTMLAttributes<HTMLInputElement>['inputMode'] => {
  if (field.type === 'number') return 'numeric';
  if (field.type === 'phone') return 'tel';
  if (field.autofill === 'username' || field.autofill === 'email') return 'email';
  return undefined;
};

const INPUT_TYPE: Partial<Record<FormField['type'], string>> = { password: 'password', date: 'date' };
const inputTypeFor = (field: FormField): string => INPUT_TYPE[field.type] ?? 'text';

function useElapsedSeconds(active: boolean): number {
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) {
      setSince(null);
      return;
    }
    const started = Date.now();
    setSince((s) => s ?? started);
    setNow(started);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return since === null ? 0 : Math.max(0, Math.round((now - since) / 1000));
}

/** a placeholder view while a resumed session is read: the sheet opens on the run, not on the form */
const resumingView = (sessionId: string): SessionView => ({ sessionId, state: 'running' });

export function ConnectFlowSheet({
  open,
  manifest,
  reconnectId,
  resume,
  onOpenChange,
  onDone,
}: Readonly<{
  open: boolean;
  manifest: ProviderManifest | null;
  reconnectId: string | null;
  resume?: ResumeLogin | null;
  onOpenChange: (open: boolean) => void;
  onDone: (result: AdoptResult, reconnect: boolean) => void;
}>) {
  const { t } = useLang();
  const navigate = useNavigate();
  const { store } = useData();
  const ops = useConnectionOps();
  // config the app answers itself (where a party brings the person back) is never a field
  const provided = useMemo(() => appProvidedConfig(publicOrigin()), []);
  const steps = useMemo(() => (manifest ? formSteps(manifest, provided) : []), [manifest, provided]);
  const ownComputer = !!manifest && needsOwnComputer(manifest);
  const [phase, setPhase] = useState<Phase>({ kind: 'form' });
  // the clock on a waiting run — a hook, so above every early return
  const elapsed = useElapsedSeconds(phase.kind === 'running');
  const [stepIndex, setStepIndex] = useState(0);
  const [values, setValues] = useState<Record<string, string>>({});
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ReportState>('pending');
  // a party that only talks to a browser on the person's own machine: the agent that will hold the sign-in
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  // the streamed page's shape, width over height: a phone's until its first picture says otherwise
  const [pageShape, setPageShape] = useState(390 / 844);
  // #543: signing in again with the login this device keeps sealed (the party offers the store) — nothing to type
  const [savedLogin, setSavedLogin] = useState(false);
  const connectionId = useRef('');
  const attempt = useRef(0);
  // a start whose answer got lost, with what it asked: in memory alone, as the typed fields are
  const lostStart = useRef<{ key: string; asked: string } | null>(null);
  const stopFollowing = useRef<() => void>(() => {});
  const inFlight = useRef(false);
  const landed = useRef('');
  // closed, or gone with the hub: whatever is still pending is the hub's to follow
  const released = useRef(true);
  const startedAt = useRef('');
  // when the card first asked for an approval in the party's app: a failure after it says how long munni waited
  const approvalSince = useRef<number | null>(null);
  // the resumed session is read once the handlers below exist (they close over this render)
  const pickUp = useRef<(sessionId: string) => void>(() => {});
  // the connection a renewal signs in again as, picked on the question above; read when the sign-in lands
  const renewing = useRef<string | null>(null);
  const draftKey = draftKeyOf(reconnectId, manifest?.id ?? '');

  useEffect(() => {
    if (!open) return;
    setStepIndex(0);
    setValues(typedValues(draftKey));
    setAttempted(false);
    setBusy(false);
    setAgents(null);
    setAgentId(null);
    setPageShape(390 / 844);
    setSavedLogin(false);
    attempt.current += 1;
    released.current = false;
    renewing.current = null;
    if (resume) {
      connectionId.current = resume.connectionId;
      startedAt.current = usePendingLogins.getState().logins[resume.connectionId]?.startedAt ?? new Date().toISOString();
      setPhase({ kind: 'running', view: resumingView(resume.sessionId) });
      pickUp.current(resume.sessionId);
    } else {
      connectionId.current = reconnectId ?? crypto.randomUUID();
      setPhase({ kind: 'form' });
    }
    return () => {
      stopFollowing.current();
      released.current = true;
      usePendingLogins.getState().patch(connectionId.current, { attached: false });
    };
  }, [open, reconnectId, resume, draftKey]);

  useEffect(() => {
    if (!open || !reconnectId || resume || !manifest?.offersCredentialStore) return;
    let alive = true;
    store
      .connectorConnGet(reconnectId)
      .then((row) => alive && setSavedLogin(!!row?.credentialBundle))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open, reconnectId, resume, manifest, store]);

  useEffect(() => {
    if (!open || !ownComputer) return;
    let alive = true;
    connectorApi
      .agents()
      .then((list) => {
        if (!alive) return;
        const usable = list.filter((a) => !a.revoked);
        setAgents(usable);
        setAgentId(usable.find((a) => a.online)?.id ?? null);
      })
      .catch(() => alive && setAgents([]));
    return () => {
      alive = false;
    };
  }, [open, ownComputer]);

  if (!manifest) return null;
  const provider = manifest.id;
  const isReconnect = (): boolean => (resume ? resume.reconnect : !!reconnectId || renewing.current !== null);
  const step = steps[stepIndex];
  const problems: Record<string, FieldProblem> = step ? validateValues(step.fields, values) : {};
  const pending = usePendingLogins.getState();

  // the failure's word goes on the device row too, so a picture question outlives this sheet; the sheet asks only once the
  // row has had its say, so no question flashes before a standing "always report" answer
  const noteFailure = async (error: ErrorEnvelope, artifactsJobId?: string) => {
    const at = attempt.current;
    const noted = await noteSignInFailure(store, connectionId.current, error, artifactsJobId).catch((): FailureNoted => 'asked');
    // a later attempt has its own failure, or none: this word is stale
    if (attempt.current === at) setReport(noted === 'shared' ? 'yes' : 'ask');
  };

  const fail = (error: ErrorEnvelope, artifactsJobId?: string) => {
    stopFollowing.current();
    // the person reads the failure here; the hub needs no second copy of it
    pending.remove(connectionId.current);
    // a kept login the party refused (or one past its life) is typed afresh on the retry
    setSavedLogin(false);
    setReport('pending');
    const waited = approvalSince.current;
    approvalSince.current = null;
    const waitedMinutes = waited !== null && APPROVAL_ENDS.has(error.code) ? Math.max(1, Math.round((Date.now() - waited) / 60_000)) : undefined;
    setPhase({ kind: 'failed', error, artifactsJobId, waitedMinutes });
    void noteFailure(error, artifactsJobId);
  };

  const answerReport = async (jobId: string, share: boolean) => {
    setBusy(true);
    // a question the relay no longer holds has lapsed by itself
    await (share ? connectorApi.shareArtifacts(provider, jobId) : connectorApi.declineArtifacts(provider, jobId)).catch(() => undefined);
    // answered here, the hub's card must not ask it again (user 2026-10-07)
    await settleQuestion(store, connectionId.current, jobId).catch(() => undefined);
    setReport(share ? 'yes' : 'no');
    setBusy(false);
  };

  const notePending = (view: SessionView) => {
    // attached: this sheet follows the session; the hub's follower takes over only once the sheet lets go
    pending.put({ ...pendingFromView({ connectionId: connectionId.current, provider, reconnect: isReconnect(), startedAt: startedAt.current }, view), attached: true });
  };

  /** the sheet let go of the sign-in an answer belongs to — closed, or showing another one — while the answer was on its way */
  const letGo = (id: string) => released.current || id !== connectionId.current;

  const land = async (view: SessionView, id: string): Promise<void> => {
    // the bundle is handed over exactly once: on the settling answer, or
    // on the first view read after it
    const full = view.bundle ? view : await connectorApi.login(provider, view.sessionId);
    const reconnect = isReconnect();
    const result = await ops.adopt({ manifest, view: full, connectionId: id, reconnect });
    // two reads can cross as a sign-in lands, and the relay gives the bundle to one of them (#430):
    // both answers are adopted, the sheet finishes once
    if (landed.current === full.sessionId) return;
    landed.current = full.sessionId;
    pending.remove(id);
    forgetTypedValues(reconnectId, manifest?.id ?? '');
    if (!letGo(id)) setPhase({ kind: 'done' });
    onDone(result, reconnect);
  };

  const handleView = async (view: SessionView, id = connectionId.current): Promise<void> => {
    if (!letGo(id)) stopFollowing.current();
    if (view.state === 'active') return land(view, id);
    if (letGo(id)) {
      // the hub follows it from here: attaching again would leave a poller nobody can see or stop
      pending.patch(id, pendingStateOf(view));
      return;
    }
    if (view.state === 'awaiting_input' && view.challenge) {
      if (view.challenge.type === 'redirect' && view.challenge.code && ownReturn(view.challenge.returnPattern, publicOrigin())) {
        rememberReturn({
          provider,
          sessionId: view.sessionId,
          challengeId: view.challenge.id,
          code: view.challenge.code,
          connectionId: connectionId.current,
          reconnect: isReconnect(),
        });
      }
      notePending(view);
      if (approvalInApp(view.challenge)) approvalSince.current ??= Date.now();
      // the same question again is not a new render (a picture challenge would refetch its picture on every poll); a new
      // step is, as it tells the person the run saw the approval
      setPhase((prev) =>
        prev.kind === 'challenge' && prev.view.challenge?.id === view.challenge?.id && prev.view.progress?.step === view.progress?.step ? prev : { kind: 'challenge', view },
      );
      // still followed: the platform ends a streamed page by itself once
      // the sign-in lands, and the session moves on without a tap here
      follow(view.sessionId);
      return;
    }
    if (TERMINAL_STATES.has(view.state)) {
      fail(view.error ?? failedWith(view.state), view.artifactsJobId ?? undefined);
      return;
    }
    notePending(view);
    setPhase({ kind: 'running', view });
    follow(view.sessionId);
  };

  const guarded = async (work: () => Promise<void>) => {
    const id = connectionId.current;
    setBusy(true);
    try {
      await work();
    } catch (err) {
      // a sign-in the sheet let go of meanwhile is the hub's to read, its failure included
      if (!letGo(id)) fail(failureOf(err, failedWith('failed')));
    } finally {
      setBusy(false);
    }
  };

  const follow = (sessionId: string) => {
    const id = connectionId.current;
    let missed = 0;
    const look = async () => {
      let view: SessionView;
      try {
        view = await connectorApi.login(provider, sessionId);
      } catch (err) {
        missed += 1;
        if (relayAway(err) && missed < POLL_MISSES) return;
        throw err;
      }
      await handleView(view, id);
    };
    const refresh = () => {
      if (inFlight.current) return;
      inFlight.current = true;
      void look()
        .catch((err: unknown) => {
          if (!letGo(id)) fail(failureOf(err, failedWith('failed')));
        })
        .finally(() => {
          inFlight.current = false;
        });
    };
    const unsubscribe = subscribeConnectorFrames(sessionId, refresh);
    const timer = setInterval(refresh, POLL_MS);
    stopFollowing.current = () => {
      unsubscribe();
      clearInterval(timer);
      stopFollowing.current = () => {};
    };
  };

  /** reads where the sign-in stands now; a look that got no answer goes on with the following */
  const readNow = (sessionId: string) => {
    const id = connectionId.current;
    void guarded(async () => {
      const view = await connectorApi.login(provider, sessionId).catch((err: unknown) => {
        if (!relayAway(err)) throw err;
        return null;
      });
      if (view) await handleView(view, id);
      else if (!letGo(id)) follow(sessionId);
    });
  };

  pickUp.current = readNow;

  const start = () =>
    guarded(async () => {
      const id = connectionId.current;
      const { inputs, config } = splitValues(manifest, values, provided);
      const reusing = reconnectId ?? renewing.current;
      const device = reusing ? await store.connectorConnGet(reusing) : undefined;
      startedAt.current = new Date().toISOString();
      approvalSince.current = null;
      const asked = JSON.stringify([inputs, config, savedLogin, agentId]);
      const idempotencyKey = lostStart.current?.asked === asked ? lostStart.current.key : `${id}:${attempt.current}`;
      lostStart.current = null;
      const { view } = await connectorApi.startLogin(provider, {
        connectionId: id,
        // #543: no inputs with a kept login — the connector opens the sealed one in their place
        inputs: !savedLogin && Object.keys(inputs).length ? inputs : undefined,
        config: Object.keys(config).length ? config : undefined,
        credentialBundle: device?.credentialBundle,
        preferAgent: ownComputer ? (agentId ?? undefined) : undefined,
        idempotencyKey,
      }).catch((err: unknown) => {
        // it may have begun: the same sign-in asked again joins it instead of signing in at the party a second time
        if (isUnreachable(err)) lostStart.current = { key: idempotencyKey, asked };
        throw err;
      });
      await handleView(view, id);
    });

  const toAgents = () => {
    onOpenChange(false);
    void navigate({ to: '/connections/agents' });
  };

  // a fresh sign-in at a bank the person already reaches asks first; a renewal or a picked-up one already chose
  const askOrStart = async () => {
    if (reconnectId || resume || renewing.current) return start();
    const matches = await sameBankConnections(store, manifest, values).catch(() => []);
    if (matches.length === 0) return start();
    setPhase({ kind: 'same', matches: matches.map((meta) => ({ id: meta.id, name: meta.displayName })) });
  };

  // a renewal signs in again AS the connection: the same card, accounts and history, and the server ends the old
  // consent once the renewed one has fetched
  const renew = (id: string) => {
    renewing.current = id;
    connectionId.current = id;
    void start();
  };

  const next = () => {
    if (savedLogin) {
      void start();
      return;
    }
    if (Object.keys(problems).length > 0 || (ownComputer && !agentId)) {
      setAttempted(true);
      return;
    }
    if (stepIndex < steps.length - 1) {
      setStepIndex((i) => i + 1);
      setAttempted(false);
      return;
    }
    void askOrStart();
  };

  const answer = (view: SessionView) => (value: string) =>
    guarded(async () => {
      if (!view.challenge) return;
      const id = connectionId.current;
      await handleView(await connectorApi.answer(provider, view.sessionId, view.challenge.id, value), id);
    });

  const live = phase.kind === 'challenge' && phase.view.challenge?.type === 'live_view';

  const close = () => {
    stopFollowing.current();
    pending.patch(connectionId.current, { attached: false });
    onOpenChange(false);
  };

  const cancel = () => {
    stopFollowing.current();
    if (phase.kind === 'running' || phase.kind === 'challenge') {
      void connectorApi.cancel(provider, phase.view.sessionId).catch(() => undefined);
    }
    pending.remove(connectionId.current);
    onOpenChange(false);
  };

  const retry = () => {
    attempt.current += 1;
    setPhase({ kind: 'form' });
    setStepIndex(0);
    setAttempted(false);
  };

  // a refusal in the party's app is nothing the run can see: the person stops the sign-in and starts over
  const restart = () => {
    stopFollowing.current();
    if (phase.kind === 'challenge') void connectorApi.cancel(provider, phase.view.sessionId).catch(() => undefined);
    pending.remove(connectionId.current);
    approvalSince.current = null;
    retry();
  };

  const liveEnded = (view: SessionView) => {
    stopFollowing.current();
    readNow(view.sessionId);
  };

  const controlFor = (field: FormField, value: string, invalid: boolean, set: (v: string) => void) => {
    if (field.type === 'lookup') {
      const context = Object.fromEntries((step?.fields ?? []).filter((f) => f.key !== field.key).map((f) => [f.key, values[f.key] ?? '']));
      return <LookupField provider={provider} field={field.key} value={value} context={context} invalid={invalid} onChange={(v) => set(v)} />;
    }
    if (field.type === 'select') {
      return (
        <select data-testid={`connect-field-${field.key}`} value={value} onChange={(e) => set(e.target.value)} className={`${INPUT}${blockerRing(invalid)}`}>
          <option value="">—</option>
          {(field.options ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
    }
    return (
      <input
        data-testid={`connect-field-${field.key}`}
        type={inputTypeFor(field)}
        inputMode={inputModeFor(field)}
        autoComplete={field.autofill ?? 'off'}
        value={value}
        onChange={(e) => set(e.target.value)}
        aria-invalid={invalid}
        className={`${INPUT}${blockerRing(invalid)}`}
      />
    );
  };

  const renderField = (field: FormField) => {
    const problem = attempted ? problems[field.key] : undefined;
    const value = values[field.key] ?? '';
    // remembered as typed: a refusal or a close must not empty the form
    const set = (v: string) => {
      const next = { ...values, [field.key]: v };
      keepTypedValues(draftKey, next);
      setValues(next);
    };
    // a lookup (search box + button list) must not sit in a <label>: Safari re-dispatches a tap on any descendant to the first
    // labelable element, so a picked bank unpicked itself; a plain field keeps the label, which names its input
    const Wrapper = field.type === 'lookup' ? 'div' : 'label';
    return (
      <Wrapper key={field.key} className="flex flex-col gap-1 text-[12px] text-ink-3" data-testid={`connect-fieldset-${field.key}`}>
        {t(field.labelKey)}
        {controlFor(field, value, !!problem, set)}
        <FormBlockerNote show={!!problem} text={t(problem === 'pattern' ? 'connect.field.pattern' : 'connect.field.required')} testId={`connect-field-${field.key}-blocker`} />
      </Wrapper>
    );
  };

  const title = isReconnect() ? t('connect.reconnectTitle', { name: manifest.name }) : t('connect.title', { name: manifest.name });

  const renderSame = (matches: { id: string; name: string }[]) => (
    <div className="flex flex-col gap-2 pt-1" data-testid="connect-same">
      <p className="pb-1 text-[13px] leading-relaxed text-ink-2">{t('connect.same.body', { name: matches.map((match) => match.name).join(', ') })}</p>
      {matches.map((match) => (
        <button
          key={match.id}
          data-testid={`connect-same-renew-${match.id}`}
          disabled={busy}
          onClick={() => renew(match.id)}
          className="m-tap flex w-full items-start gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left disabled:opacity-60"
        >
          <Icon name="refresh" size={20} color="var(--m-accent-deep)" />
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-medium text-ink">{t('connect.same.renew', { name: match.name })}</span>
            <span className="block text-[12px] leading-snug text-ink-3">{t('connect.same.renewSub')}</span>
          </span>
        </button>
      ))}
      <button
        data-testid="connect-same-add"
        disabled={busy}
        onClick={() => void start()}
        className="m-tap flex w-full items-start gap-3 rounded-card border border-line bg-surface px-4 py-3 text-left disabled:opacity-60"
      >
        <Icon name="plus-circle-outline" size={20} color="var(--m-ink-2)" />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium text-ink">{t('connect.same.add')}</span>
          <span className="block text-[12px] leading-snug text-ink-3">{t('connect.same.addSub')}</span>
        </span>
      </button>
      <Button variant="ghost" data-testid="connect-same-back" onClick={() => setPhase({ kind: 'form' })}>
        {t('action.back')}
      </Button>
    </div>
  );

  const renderForm = () => (
    <div className="flex flex-col gap-3 pt-1" data-testid="connect-form">
      <p className="text-[13px] leading-relaxed text-ink-2" data-testid="connect-notes">
        {t(copyKey(manifest.notesKey, 'connect.notes.generic'))}
      </p>
      {manifest.resources
        .filter((r) => r.notesKey && r.notesKey in en)
        .map((r) => (
          <p key={r.id} className="text-[12px] leading-relaxed text-ink-3" data-testid={`connect-resource-note-${r.id}`}>
            {t(r.notesKey as TranslationKey)}
          </p>
        ))}
      {deviceClass() === 'web' && (
        <p className="rounded-card bg-bg-2 px-3 py-2 text-[12px] leading-relaxed text-ink-3" data-testid="connect-web-note">
          {t('connect.webNote')}
        </p>
      )}
      {ownComputer && stepIndex === 0 && (
        <div className="flex flex-col gap-2" data-testid="connect-agent-step">
          <p className="text-[12px] leading-relaxed text-ink-3">{t('connect.agentNote')}</p>
          {agents !== null && agents.length === 0 && (
            <>
              <p className="text-[12px] text-warning" data-testid="connect-agent-none">
                {t('connect.agentNone')}
              </p>
              <Button variant="outline" data-testid="connect-agent-setup" onClick={toAgents}>
                {t('connect.agentSetup')}
              </Button>
            </>
          )}
          {agents !== null && agents.length > 0 && (
            <div className="overflow-hidden rounded-card border border-line bg-surface" data-testid="connect-agents">
              {agents.map((agent) => (
                <button
                  key={agent.id}
                  data-testid={`connect-agent-${agent.id}`}
                  aria-pressed={agentId === agent.id}
                  disabled={!agent.online}
                  onClick={() => setAgentId(agent.id)}
                  className="m-tap flex w-full items-center gap-3 border-b border-line-2 bg-transparent px-4 py-3 text-left last:border-0 disabled:opacity-60"
                >
                  <ChoiceMark of="one" on={agentId === agent.id} />
                  <span className="min-w-0 flex-1 truncate text-[14px] text-ink">{agent.name}</span>
                  {!agent.online && <span className="text-[11px] text-ink-3">{t('connect.agentOffline')}</span>}
                </button>
              ))}
            </div>
          )}
          <FormBlockerNote show={attempted && !agentId} text={t('connect.agentNone')} testId="connect-agent-blocker" />
        </div>
      )}
      {savedLogin ? (
        <div className="flex flex-col gap-1 rounded-card bg-bg-2 px-3 py-2.5" data-testid="connect-saved-login">
          <span className="flex items-center gap-2 text-[13px] text-ink-2">
            <Icon name="key-chain-variant" size={16} color="var(--m-accent-deep)" />
            {t('connect.savedLogin')}
          </span>
          <button
            data-testid="connect-saved-login-other"
            onClick={() => setSavedLogin(false)}
            className="m-tap self-start border-none bg-transparent p-0 text-[12px] font-medium text-accent-deep"
          >
            {t('connect.savedLoginOther')}
          </button>
        </div>
      ) : (
        step && (
          <>
            {steps.length > 1 && (
              <div className="m-cap px-1" data-testid="connect-step-title">
                {stepIndex + 1}/{steps.length} · {t(step.labelKey)}
              </div>
            )}
            {step.fields.map(renderField)}
          </>
        )
      )}
      <Button data-testid="connect-next" disabled={busy} onClick={next}>
        {savedLogin || stepIndex >= steps.length - 1 ? t('connect.start') : t('connect.next')}
      </Button>
    </div>
  );

  const renderRunning = (view: SessionView) => {
    const current = view.progress?.step ?? 'queued';
    const ahead = view.progress?.ahead ?? null;
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-10 text-center" data-testid="connect-progress">
        <Icon name="progress-clock" size={34} color="var(--m-accent-deep)" />
        <p className="text-[14px] font-medium text-ink-2" data-testid="connect-progress-step">
          {t(progressKey(current))}
        </p>
        {current === 'queued' && ahead !== null && ahead > 0 && (
          <p className="text-[12px] text-ink-3" data-testid="connect-progress-ahead">
            {t('connect.progress.ahead', { n: ahead })}
          </p>
        )}
        {current === 'opening_provider' && (
          <p className="text-[12px] text-ink-3" data-testid="connect-progress-hint">
            {t('connect.progress.openingHint')}
          </p>
        )}
        <p className="text-[11px] text-ink-3" data-testid="connect-progress-elapsed">
          {t('connect.progress.elapsed', { s: elapsed })}
        </p>
        {view.notes?.[0] && <p className="text-[12px] text-ink-3">{view.notes[0]}</p>}
        <p className="mt-2 text-[11px] text-ink-3" data-testid="connect-progress-closenote">
          {t('connect.progress.closeNote')}
        </p>
        <Button size="sm" variant="ghost" data-testid="connect-running-close" onClick={close}>
          {t('connect.progress.close')}
        </Button>
      </div>
    );
  };

  const body = () => {
    switch (phase.kind) {
      case 'form':
        return renderForm();
      case 'same':
        return renderSame(phase.matches);
      case 'running':
        return renderRunning(phase.view);
      case 'challenge':
        return (
          <div className={live ? '' : 'pt-1'}>
            <ChallengeCard
              provider={provider}
              sessionId={phase.view.sessionId}
              challenge={phase.view.challenge!}
              busy={busy}
              onAnswer={(value) => void answer(phase.view)(value)}
              partyLabel={manifest.name}
              step={phase.view.progress?.step}
              onRestart={restart}
              onClose={close}
              onEnded={() => liveEnded(phase.view)}
              onFrame={(size) => setPageShape(size.width / size.height)}
            />
          </div>
        );
      case 'failed':
        return (
          <div className="flex flex-col gap-3 pt-1" data-testid="connect-failed">
            <p className="text-[14px] font-medium text-ink">{t('connect.failedTitle')}</p>
            <p className="text-[13px] leading-relaxed text-negative" data-testid="connect-error">
              {phase.waitedMinutes === undefined ? t(errorKeyNow(phase.error.code)) : t('connect.approval.ended', { party: manifest.name, minutes: phase.waitedMinutes })}
            </p>
            {phase.artifactsJobId && report !== 'pending' && (
              <ReportAsk testId="connect-report" answered={answerOf(report)} busy={busy} onAnswer={(share) => void answerReport(phase.artifactsJobId ?? '', share)} />
            )}
            {/* offered after EVERY refusal: a "no" is as often a typo as a dead account, and the form returns with what was typed */}
            <Button data-testid="connect-retry" onClick={retry}>
              {t('connect.action.retry')}
            </Button>
            <Button variant="outline" data-testid="connect-cancel" onClick={cancel}>
              {t('connect.cancel')}
            </Button>
          </div>
        );
      case 'done':
        return (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center" data-testid="connect-done">
            <Icon name="check-circle" size={34} color="var(--m-accent-deep)" />
            <p className="text-[14px] font-medium text-ink">{t('connect.done')}</p>
            <p className="text-[12px] text-ink-3">{t('connect.doneSub')}</p>
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <Sheet open={open} onOpenChange={(next) => !next && close()} title={title} size={live ? 'full' : 'tall'} dragLock={live} fitWindow={live ? { aspect: pageShape } : undefined}>
      {body()}
    </Sheet>
  );
}
