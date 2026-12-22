// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { draftKeyOf, forgetTypedValues, keepTypedValues, typedValues } from './typedDrafts';

const signIn = (sub: string) => localStorage.setItem('munni_session', JSON.stringify({ kind: 'user', sub, testAuth: true }));

describe('what was typed into a sign-in form', () => {
  beforeEach(() => {
    localStorage.clear();
    signIn('first');
    forgetTypedValues(null, 'bank-a');
  });

  it('is there again when the form is opened again, and gone once the sign-in landed', () => {
    const key = draftKeyOf(null, 'bank-a');
    keepTypedValues(key, { username: 'made-up-name', password: 'made-up-word' });
    expect(typedValues(key)).toEqual({ username: 'made-up-name', password: 'made-up-word' });
    expect(typedValues(draftKeyOf('conn-1', 'bank-a'))).toEqual({});

    forgetTypedValues(null, 'bank-a');
    expect(typedValues(key)).toEqual({});
  });

  it('is never shown to whoever uses the page next: another account, no account, or the first one back again', () => {
    const key = draftKeyOf(null, 'bank-a');
    keepTypedValues(key, { username: 'made-up-name', password: 'made-up-word' });

    signIn('second');
    expect(typedValues(key)).toEqual({});
    signIn('first');
    expect(typedValues(key)).toEqual({});

    keepTypedValues(key, { username: 'made-up-name' });
    localStorage.removeItem('munni_session');
    expect(typedValues(key)).toEqual({});
    signIn('first');
    expect(typedValues(key)).toEqual({});
  });
});
