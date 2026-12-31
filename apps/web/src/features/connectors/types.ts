import type { ConnectorSessionState } from '@/db/types';

// the relay's documents as the app receives them (docs/connectors/relay.md, contract.md):
// camelCase fields, snake_case enum values

export type ProviderKind = 'bank' | 'store' | 'registry';
export type ProviderState = 'healthy' | 'degraded' | 'paused' | 'retired';
export type AgentClass = 'inline' | 'pooled' | 'byo';
export type WebSupport = 'ephemeral' | 'none';
export type AuthFlow =
  | 'password'
  | 'password_sms'
  | 'password_totp'
  | 'two_step'
  | 'mobile_approval'
  | 'challenge_response'
  | 'qr_scan'
  | 'oauth_redirect'
  | 'device_persistent'
  | 'remote_browser';
export type ChallengeType =
  | 'mfa_code'
  | 'code_display'
  | 'qr_display'
  | 'app_approval'
  | 'image'
  | 'select_option'
  | 'redirect'
  | 'live_view';
/** `lookup`: a value the party lists at connect time (an aggregator's institutions) — the app asks the relay's options route */
export type FieldType = 'text' | 'password' | 'number' | 'date' | 'select' | 'iban' | 'phone' | 'lookup';

export interface LookupOption {
  value: string;
  label: string;
  hasLogo: boolean;
}
export type JobStep =
  | 'queued'
  | 'agent_assigned'
  | 'opening_provider'
  | 'authenticating'
  | 'awaiting_human'
  | 'selecting_accounts'
  | 'downloading'
  | 'parsing'
  | 'normalizing'
  | 'finalizing'
  | 'logging_out';
export type JobState = 'queued' | 'leased' | 'running' | 'awaiting_input' | 'succeeded' | 'failed' | 'expired';
export type UserAction = 'none' | 'retry' | 'reauth' | 'reconnect' | 'wait' | 'start_your_agent';
export type ResourceShape = 'account' | 'transaction' | 'receipt' | 'credit_registration' | 'student_debt';

export interface FieldSpec {
  key: string;
  type: FieldType;
  secret: boolean;
  required: boolean;
  labelKey?: string;
  pattern?: string;
  options?: string[];
  autofill?: string;
}

export interface AuthStep {
  id: string;
  labelKey?: string;
  fields: FieldSpec[];
}

export interface AgentRequirement {
  required: boolean;
  class: AgentClass;
  egress?: { country: string; kind: string };
  desktopBrowser: boolean;
}

export interface ProviderStatus {
  providerId: string;
  state: ProviderState;
  since: string;
  reasonKey?: string;
}

export interface ResourceSpec {
  id: string;
  returns: ResourceShape;
  maxHistoryDays?: number;
  typicalDurationSeconds: number;
  maxRecordsPerFetch: number;
  notesKey?: string;
}

export interface ProviderManifest {
  id: string;
  name: string;
  kind: ProviderKind;
  country: string;
  manifestVersion: number;
  runtime: 'http' | 'browser_once' | 'browser_interactive' | 'browser_persistent';
  agent: AgentRequirement;
  unattendedFetch: boolean;
  /** #526: the platform's own stand-in party — the relay leaves it out of the app's catalogue */
  fixture?: boolean;
  loginNeedsHeadedAgent: boolean;
  logout: 'none' | 'session' | 'account';
  offersCredentialStore: boolean;
  secretCustody: 'client' | 'server' | 'agent';
  webSupport: WebSupport;
  auth: {
    flow: AuthFlow;
    config: FieldSpec[];
    steps: AuthStep[];
    challenges: ChallengeType[];
    session: { ttlSeconds: number; refreshable: boolean; rotatesOnUse: boolean };
    reauth: { cheap: boolean; triggerCodes: string[] };
  };
  resources: ResourceSpec[];
  limits: {
    minIntervalSeconds: number;
    concurrency: number;
    minRequestGapMs: number;
    maxHistoryDays: number;
    settlementLagDays: number;
  };
  notesKey?: string;
  logoRef?: string;
  status: ProviderStatus;
}

export interface ServiceInfo {
  kinds: string[];
  version: string;
  manifestDigest: string;
}

export interface Catalogue {
  providers: ProviderManifest[];
  service: ServiceInfo;
}

/** `GET /connectors` — what this environment runs */
export interface RelayInfo {
  service: ServiceInfo;
  providers: number;
  householdAgents: boolean;
}

export interface ChallengeView {
  id: string;
  type: ChallengeType;
  answerKind: 'text' | 'taps';
  promptKey?: string;
  /** a control-plane path — the app never fetches it; it builds the relay's image route itself */
  imageUrl?: string;
  expiresAt: string;
  code?: string;
  delivery?: string;
  length?: number;
  options?: { value: string; label: string }[];
  url?: string;
  /** e.g. `appie://login-exit*` */
  returnPattern?: string;
}

/** a run's line for the person who waits on it; its words are the app's own */
export interface JobLogLine {
  kind: 'opening' | 'signing_in' | 'searching' | 'finding_accounts' | 'fetching' | 'fetched' | 'logging_out';
  /** the last characters of the account's number; absent for all accounts at once */
  account?: string | null;
  /** what kind of account it is, where it has no number to be named by */
  type?: 'current' | 'savings' | 'credit_card' | 'loan' | 'unknown' | null;
  from?: string | null;
  to?: string | null;
  count?: number | null;
}

export interface ProgressView {
  step: JobStep;
  stepsDone: JobStep[];
  /** while queued: how many jobs wait ahead of this one (any party’s — the fleet takes the oldest first) */
  ahead?: number | null;
  /** records the run gathered so far, as the agent counted them page by page; absent until it counted anything */
  found?: number | null;
  /** what the run did so far, line by line; absent until it said anything */
  log?: JobLogLine[] | null;
}

export interface ErrorEnvelope {
  code: string;
  retriable: boolean;
  userAction: UserAction;
  messageKey: string;
  detailId?: string | null;
  retryAfterSeconds?: number | null;
}

export interface SessionView {
  sessionId: string;
  state: ConnectorSessionState;
  /** shown until this device says it has stored it */
  bundle?: string;
  bundleNumber?: number | null;
  credentialBundle?: string;
  expiresAt?: string;
  providerAccount?: { displayName: string; externalId?: string };
  challenge?: ChallengeView;
  progress?: ProgressView;
  custody?: 'ephemeral';
  label?: string;
  config?: Record<string, string>;
  notes?: string[];
  error?: ErrorEnvelope;
  /** #441 L1: the failed sign-in whose last picture waits on the person's word — the sheet asks */
  artifactsJobId?: string | null;
}

export interface IngestedCounts {
  records: number;
  receipts: number;
  accounts: number;
  transactions: number;
  positions: number;
  dropped: number;
}

export interface RotatedSession {
  bundle: string;
  /** which of the session's sign-ins this is: the higher number is the newer */
  number?: number | null;
  rotated: boolean;
}

export interface JobView {
  jobId: string;
  sessionId: string;
  state: JobState;
  resource?: string;
  progress?: ProgressView;
  challenge?: ChallengeView;
  cursor?: string;
  complete: boolean;
  /** the rotated bundle, shown until this device says it has stored it */
  session?: RotatedSession;
  notes?: string[];
  error?: ErrorEnvelope;
  ingested?: IngestedCounts;
  /** #460: on a collect that finished a partial walk, the oldest day it brought — the next pass asks up to it */
  oldest?: string;
  /** #441 L1: this job, when its last picture waits on the person's word */
  artifactsJobId?: string | null;
}

export interface SyncOutcome {
  sessionId: string;
  state: ConnectorSessionState;
  ingested: IngestedCounts;
  session?: RotatedSession;
  /** false when the party holds more history than one pass fetches (newest first) */
  complete?: boolean;
  /** #460: with complete false, the oldest day the pass brought — the next pass asks up to it */
  oldest?: string;
  /** a shop's older receipts, which the server brings in after the first fetch */
  history?: HistoryView | null;
}

/** where a shop's older receipts stand: `filling` in the background, `waiting` for the next sync, `done` for a day */
export interface HistoryView {
  state: 'filling' | 'waiting' | 'done';
  /** the day down to which the receipts are in; absent once all are */
  until?: string | null;
}

export interface BindingView {
  sessionId: string;
  provider: string;
  connectionId: string;
  state: ConnectorSessionState;
  label?: string;
  createdAt: string;
  lastSeenAt: string;
  /** the relay keeps a household-agent bundle for it and syncs it by itself (§5.5) */
  scheduled: boolean;
  lastScheduledSyncAt?: string | null;
  lastScheduleError?: string | null;
  /** the party asked for a pause: the relay holds its own syncs until then */
  scheduleNotBefore?: string | null;
  /** #441 L1: a scheduled run failed and left a picture that waits on the person's word — the hub asks */
  artifactsJobId?: string | null;
  history?: HistoryView | null;
  /** the server was put back from a backup and cannot tell whether this was removed since: nothing is fetched until its owner says so */
  held?: boolean;
}

export interface ConnectionAccountLink {
  connectionId: string;
  provider: string;
  feedSpaceId: string;
  accountId: string;
}

export interface AgentView {
  id: string;
  name: string;
  class: string;
  revoked: boolean;
  lastHeartbeatAt?: string | null;
  online: boolean;
  stale: boolean;
  profiles: { id: string; provider: string; healthy: boolean; lastOkAt?: string | null }[];
  /** munni’s own container that serves one person at a time (#420 A2) — in the caller’s list only while bound to them */
  hosted?: boolean;
  bound?: boolean;
  resetting?: boolean;
  /** #562: it runs an older browser than the platform, or one from before it said which */
  browserBehind?: boolean;
  browserVersion?: string | null;
  platformBrowserVersion?: string | null;
}

export interface EnrollmentView {
  code: string;
  expiresAt: string;
  controlPlaneUrl?: string | null;
  composeCommand?: string | null;
}

export interface PrivateAgentRequest {
  id: string;
  state: 'pending' | 'approved' | 'denied' | 'withdrawn' | 'released';
  createdAt: string;
  decidedAt?: string | null;
  agentId?: string | null;
}

export interface PrivateAgentStatus {
  /** whether this environment hosts any slot at all — false hides the whole offer */
  offered: boolean;
  free: number;
  request?: PrivateAgentRequest | null;
  agent?: AgentView | null;
}

export interface ConnectorFrame {
  kind: 'connector';
  provider: string;
  sessionId: string;
  jobId?: string;
  state: string;
  challenge?: ChallengeView;
  progress?: ProgressView;
  error?: ErrorEnvelope;
  complete?: boolean;
}

export interface LiveFrame {
  sequence: number;
  width: number;
  height: number;
  origin?: string;
  blob: Blob;
}

export interface LiveInputEvent {
  kind: 'move' | 'down' | 'up' | 'scroll' | 'text' | 'key';
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  deltaY?: number;
  sequence: number;
}
