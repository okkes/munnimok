/** characters a call takes as arguments at once: a longer list overflows the stack of a phone's web view */
const SLICE = 8_192;

export function toB64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let text = '';
  for (let at = 0; at < bytes.length; at += SLICE) text += String.fromCodePoint(...bytes.subarray(at, at + SLICE));
  return btoa(text);
}

// TS 5.7 types Uint8Array over ArrayBufferLike; WebCrypto wants a plain
// ArrayBuffer-backed view — construct one explicitly
export function fromB64(b64: string): Uint8Array<ArrayBuffer> {
  const raw = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.codePointAt(i)!;
  return bytes;
}
