import { describe, expect, it } from 'vitest';
import { toB64 } from './base64';
import { SealedFileError, openSealedFile, sealFile } from './sealedFile';

async function sealed(texts: string[], password = 'correct horse', head: unknown = { name: 'Home' }): Promise<Blob> {
  const parts: BlobPart[] = [];
  async function* source() {
    yield* texts;
  }
  await sealFile(async (bytes) => void parts.push(bytes), password, head, source());
  return new Blob(parts);
}

const linesOf = async (file: Blob, password = 'correct horse'): Promise<string[]> => {
  const out: string[] = [];
  for await (const line of (await openSealedFile(file, password)).lines()) out.push(line);
  return out;
};

const faultOf = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => 'none',
    (err: unknown) => (err instanceof SealedFileError ? err.fault : `not a sealed file's error: ${String(err)}`),
  );

const bytesOf = async (file: Blob): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(await file.arrayBuffer());

// text that does not shrink, so the file runs over several pieces
const noise = (length: number): string => {
  // getRandomValues gives 64 KB at a time
  const bytes = Array.from({ length: Math.ceil(length / 60_000) }, () => toB64(crypto.getRandomValues(new Uint8Array(45_000))));
  return bytes.join('').slice(0, length);
};

describe('a file only its password opens (#739)', () => {
  it('gives back its head and every line, however the text was cut', async () => {
    const long = noise(2_600_000);
    const file = await sealed(['one\ntw', 'o\n', `${long}\n`, 'the last, with no end of line']);
    expect(file.size).toBeGreaterThan(1_200_000);
    expect((await openSealedFile(file, 'correct horse')).head).toEqual({ name: 'Home' });
    expect(await linesOf(file)).toEqual(['one', 'two', long, 'the last, with no end of line']);
    expect(await linesOf(await sealed([]))).toEqual([]);
  }, 20_000);

  it('holds nothing readable, and the same text is another file every time', async () => {
    const [one, two] = [await sealed(['a secret line\n']), await sealed(['a secret line\n'])];
    const text = new TextDecoder().decode(await bytesOf(one));
    expect(text).not.toContain('secret');
    expect(text).not.toContain('Home');
    expect(await bytesOf(one)).not.toEqual(await bytesOf(two));
  });

  it('a password is the same one however the keyboard builds its accents', async () => {
    const file = await sealed(['x\n'], 'café-koffie');
    expect(await linesOf(file, 'café-koffie')).toEqual(['x']);
  });

  it('says what is wrong: another kind of file, a wrong password, a later munni', async () => {
    const file = await sealed(['x\n']);
    expect(await faultOf(linesOf(new Blob(['just some text'])))).toBe('foreign');
    expect(await faultOf(linesOf(new Blob([])))).toBe('foreign');
    expect(await faultOf(linesOf(file, 'wrong'))).toBe('password');
    const later = await bytesOf(file);
    const at = new TextDecoder('latin1').decode(later).indexOf('"version":1') + '"version":'.length;
    later[at] = '2'.charCodeAt(0);
    expect(await faultOf(linesOf(new Blob([later])))).toBe('newer');
  });

  it('a file that was cut short or changed does not pass for a whole one', async () => {
    const file = await sealed([`${noise(2_600_000)}\n`]);
    const bytes = await bytesOf(file);
    const header = 13 + 4 + new DataView(bytes.buffer).getUint32(13);
    const pieces: [number, number][] = [];
    for (let at = header; at < bytes.length; ) {
      const next = at + 4 + new DataView(bytes.buffer).getUint32(at);
      pieces.push([at, next]);
      at = next;
    }
    expect(pieces.length).toBeGreaterThan(2);
    const [, [from, to]] = pieces;

    expect(await faultOf(linesOf(file.slice(0, file.size - 10)))).toBe('damaged');
    // …exactly behind a piece, and behind the head alone
    expect(await faultOf(linesOf(file.slice(0, to)))).toBe('damaged');
    expect(await faultOf(linesOf(file.slice(0, from)))).toBe('password');
    // two pieces in each other's place
    const [, , [second, end]] = pieces;
    expect(await faultOf(linesOf(new Blob([file.slice(0, from), file.slice(second, end), file.slice(from, to), file.slice(end)])))).toBe('damaged');
    const flipped = bytes.slice();
    flipped[to - 100] ^= 1;
    expect(await faultOf(linesOf(new Blob([flipped])))).toBe('damaged');
  }, 20_000);

  it('a header somebody made up does not hang the app', async () => {
    const file = await bytesOf(await sealed(['x\n']));
    const text = new TextDecoder('latin1').decode(file);
    const at = text.indexOf('600000');
    file.set(new TextEncoder().encode('9e9999'), at);
    expect(await faultOf(linesOf(new Blob([file])))).toBe('damaged');
  });
});
