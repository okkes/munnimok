// what the server gives back, or the app works out again from what the server gives back. Every other key is the
// device's own — its lock, the chosen space, what was seen or dismissed here, changes the server refused — and is kept
// wherever a copy is filled afresh: a key this list does not know is the device's own
const SYNC_STATE = new Set([
  'lastSyncAt',
  'spaceRoles',
  'feedReadableFrom',
  'feedAttention',
  'heldConnections',
  'catalog',
  'catalogEtag',
  'connectorCatalogue',
  'receiptMatchFingerprint',
  'reservedCarryFingerprint',
  'reviewSuggest:fingerprint',
  'eventFollowPulled',
  'replacedRowsPulled',
  'eventFilesStripped',
  'fxRates',
  'serverGeneration',
  'syncRecovery',
  'awaitingServer',
]);
const SYNC_STATE_PREFIXES = ['syncCursor_', 'syncSnapshot_', 'syncOpen_', 'syncBrought_', 'syncSettled_', 'undoPending_', 'evictedSpace_'];

export const isSyncState = (key: string): boolean => SYNC_STATE.has(key) || SYNC_STATE_PREFIXES.some((prefix) => key.startsWith(prefix));
