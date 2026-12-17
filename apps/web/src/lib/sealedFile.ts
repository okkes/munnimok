import { fromB64, toB64 } from './base64';

// a file only its password opens: a readable header (how the key is made, nothing about a person), then pieces of
// AES-256-GCM. Each piece is bound to the header and to its place, and the last one says it is the last: a file that was
// cut short, or put together from two, does not open. It is written and read piece by piece, never held whole

const MAGIC = new TextEncoder().encode('munni-sealed\n');
const VERSION = 1;
const ITERATIONS = 600_000;
const PIECE = 1 << 20;
const TAG = 16;
/** the header is a few hundred bytes; a file that claims more is not one of ours */
const HEADER_MAX = 4_096;

/** foreign: not a file of munni's; newer: made by a later munni; password: that, or its very start is damaged */
export type SealedFault = 'foreign' | 'newer' | 'password' | 'damaged' | 'unsupported';

export class SealedFileError extends Error {
  constructor(readonly fault: SealedFault) {
    super(`the sealed file: ${fault}`);
    this.name = 'SealedFileError';
  }
}

interface Header {
  version: number;
  iterations: number;
  salt: string;
  gzip: boolean;
}

type Bytes = Uint8Array<ArrayBuffer>;

const encode = (text: string): Bytes => new TextEncoder().encode(text);

function join(...parts: Uint8Array[]): Bytes {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

function uint32(n: number): Bytes {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, n);
  return bytes;
}

async function keyOf(password: string, salt: Bytes, iterations: number): Promise<CryptoKey> {
  // one phone's keyboard composes an accent and another's does not: the same password either way
  const raw = await crypto.subtle.importKey('raw', encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// the key is this file's alone (its own salt), so a piece's number is a nonce that never comes back
function nonce(piece: number, last: boolean): Bytes {
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setUint32(4, piece);
  iv[11] = last ? 1 : 0;
  return iv;
}

function streamOf(texts: AsyncIterator<string>): ReadableStream<Bytes> {
  return new ReadableStream<Bytes>({
    async pull(controller) {
      const next = await texts.next();
      if (next.done) controller.close();
      else controller.enqueue(encode(next.value));
    },
  });
}

/** `head` is sealed as a piece of its own: it can be read before the rest is */
export async function sealFile(write: (bytes: Bytes) => Promise<void>, password: string, head: unknown, texts: AsyncIterable<string>): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const gzip = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
  const header: Header = { version: VERSION, iterations: ITERATIONS, salt: toB64(salt), gzip };
  const facts = encode(JSON.stringify(header));
  const opening = join(MAGIC, uint32(facts.length), facts);
  const key = await keyOf(password, salt, ITERATIONS);
  await write(opening);

  let piece = 0;
  const put = async (plain: Bytes, last: boolean) => {
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce(piece, last), additionalData: opening }, key, plain));
    piece += 1;
    await write(join(uint32(sealed.length), sealed));
  };
  await put(encode(JSON.stringify(head)), false);

  const plain = streamOf(texts[Symbol.asyncIterator]());
  const reader = (gzip ? plain.pipeThrough(new CompressionStream('gzip')) : plain).getReader();
  let waiting: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    waiting.push(value);
    size += value.length;
    if (size < PIECE) continue;
    const all = join(...waiting);
    let at = 0;
    for (; all.length - at >= PIECE; at += PIECE) await put(all.slice(at, at + PIECE), false);
    waiting = [all.slice(at)];
    size = all.length - at;
  }
  await put(join(...waiting), true);
}

export interface OpenedFile {
  head: unknown;
  /** the sealed text, line by line */
  lines: () => AsyncGenerator<string>;
}

async function headerOf(file: Blob): Promise<{ header: Header; opening: Bytes }> {
  const start = new Uint8Array(await file.slice(0, MAGIC.length + 4).arrayBuffer());
  if (start.length < MAGIC.length + 4 || MAGIC.some((byte, i) => start[i] !== byte)) throw new SealedFileError('foreign');
  const length = new DataView(start.buffer).getUint32(MAGIC.length);
  if (length > HEADER_MAX) throw new SealedFileError('damaged');
  const opening = new Uint8Array(await file.slice(0, MAGIC.length + 4 + length).arrayBuffer());
  let header: Header;
  try {
    header = JSON.parse(new TextDecoder().decode(opening.subarray(MAGIC.length + 4))) as Header;
  } catch {
    throw new SealedFileError('damaged');
  }
  if (header.version !== VERSION) throw new SealedFileError('newer');
  // what the file says it takes: a number no phone gets through would hang the app on a file somebody made up
  if (!Number.isInteger(header.iterations) || header.iterations < 1 || header.iterations > ITERATIONS * 10) throw new SealedFileError('damaged');
  if (header.gzip && typeof DecompressionStream === 'undefined') throw new SealedFileError('unsupported');
  return { header, opening };
}

/** throws a SealedFileError: what is wrong with the file or the password */
export async function openSealedFile(file: Blob, password: string): Promise<OpenedFile> {
  const { header, opening } = await headerOf(file);
  const key = await keyOf(password, fromB64(header.salt), header.iterations);

  const pieceAt = async (at: number, piece: number): Promise<{ plain: Bytes; next: number }> => {
    const lead = new Uint8Array(await file.slice(at, at + 4).arrayBuffer());
    const length = lead.length === 4 ? new DataView(lead.buffer).getUint32(0) : 0;
    const next = at + 4 + length;
    if (length < TAG || length > PIECE + TAG || next > file.size) throw new SealedFileError('damaged');
    const sealed = await file.slice(at + 4, next).arrayBuffer();
    try {
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce(piece, next === file.size), additionalData: opening }, key, sealed);
      return { plain: new Uint8Array(plain), next };
    } catch {
      throw new SealedFileError(piece === 0 ? 'password' : 'damaged');
    }
  };

  const first = await pieceAt(opening.length, 0);
  const head = JSON.parse(new TextDecoder().decode(first.plain)) as unknown;

  async function* lines(): AsyncGenerator<string> {
    let at = first.next;
    let piece = 1;
    const plain = new ReadableStream<Bytes>({
      async pull(controller) {
        // even an empty text has its last piece: a file that ends behind its head was cut
        if (at >= file.size) {
          if (piece === 1) throw new SealedFileError('damaged');
          controller.close();
          return;
        }
        const read = await pieceAt(at, piece);
        at = read.next;
        piece += 1;
        if (read.plain.length > 0) controller.enqueue(read.plain);
        else controller.close();
      },
    });
    const reader = (header.gzip ? plain.pipeThrough(new DecompressionStream('gzip')) : plain).getReader();
    const decoder = new TextDecoder();
    // a line of pictures runs over many reads: only what is new is searched for its end
    let begun: string[] = [];
    try {
      for (;;) {
        const { done, value } = await reader.read().catch((err: unknown) => {
          throw err instanceof SealedFileError ? err : new SealedFileError('damaged');
        });
        const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
        const end = text.lastIndexOf('\n');
        if (end >= 0) {
          yield* (begun.join('') + text.slice(0, end)).split('\n');
          begun = [];
        }
        begun.push(text.slice(end + 1));
        if (done) break;
      }
      const rest = begun.join('');
      if (rest) yield rest;
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  }
  return { head, lines };
}
