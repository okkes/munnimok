import { identityKey, readSessionIdentity } from '@/app/session';

// typed values live for this page load only and are never stored (a password is in them); dropped when a sign-in lands
// keyed by the connection signing in again, else by the party
const drafts = new Map<string, Record<string, string>>();
// they belong to who typed them: whoever signs in next in the same page load starts with an empty form
let owner: string | null = null;

function mine(): Map<string, Record<string, string>> {
  const identity = readSessionIdentity();
  const now = identity ? identityKey(identity) : null;
  if (now !== owner) {
    drafts.clear();
    owner = now;
  }
  return drafts;
}

export const draftKeyOf = (reconnectId: string | null, provider: string): string => reconnectId ?? provider;

export const typedValues = (key: string): Record<string, string> => mine().get(key) ?? {};

export const keepTypedValues = (key: string, values: Record<string, string>): void => {
  mine().set(key, values);
};

export const forgetTypedValues = (reconnectId: string | null, provider: string): void => {
  mine().delete(draftKeyOf(reconnectId, provider));
};
