// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { downscaleImage, fitWithin, hasTransparency, isDataImage, ownPicture } from './image';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ownPicture — what a synced picture may point at', () => {
  it('lets through what the app made: an embedded image, a preview, one of its own files', () => {
    for (const mine of ['data:image/jpeg;base64,AAAA', 'data:image/webp;base64,AAAA', 'blob:https://app.example/1b2c', '/events/beach.jpg', '/goals/house.jpg']) {
      expect(ownPicture(mine)).toBe(mine);
    }
  });

  it('holds back every address that would be fetched from somewhere else, and an empty one', () => {
    for (const other of ['https://tracker.example/p.png', 'http://tracker.example/p.png', '//tracker.example/p.png', 'javascript:alert(1)', 'data:text/html,<p>x</p>', 'tracker.example/p.png', '', null, undefined]) {
      expect(ownPicture(other)).toBeUndefined();
    }
  });
});

describe('fitWithin', () => {
  it('keeps small images untouched', () => {
    expect(fitWithin(100, 80, 256)).toEqual({ width: 100, height: 80 });
  });

  it('scales down preserving aspect ratio on the long side', () => {
    expect(fitWithin(1024, 512, 256)).toEqual({ width: 256, height: 128 });
    expect(fitWithin(512, 1024, 256)).toEqual({ width: 128, height: 256 });
    expect(fitWithin(3000, 3000, 128)).toEqual({ width: 128, height: 128 });
  });

  it('never collapses a dimension to zero', () => {
    expect(fitWithin(10_000, 1, 128).height).toBe(1);
  });
});

describe('isDataImage', () => {
  it('detects data-URL images and nothing else', () => {
    expect(isDataImage('data:image/jpeg;base64,abc')).toBe(true);
    expect(isDataImage('account-outline|#08372B')).toBe(false);
    expect(isDataImage('data:text/plain;base64,x')).toBe(false);
    expect(isDataImage(null)).toBe(false);
    expect(isDataImage(undefined)).toBe(false);
  });
});

const pixels = (transparent: boolean) => new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, transparent ? 0 : 255]);

function stubCanvas(rgba: Uint8ClampedArray, encodes: (type: string) => string) {
  const drawn = { fillRect: vi.fn(), drawImage: vi.fn(), composite: '' };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        drawImage: drawn.drawImage,
        fillRect: drawn.fillRect,
        getImageData: () => ({ data: rgba }),
        set globalCompositeOperation(value: string) {
          drawn.composite = value;
        },
        fillStyle: '',
      }) as never,
  );
  const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((type?: string) => encodes(type ?? 'image/png'));
  return { drawn, toDataURL };
}

describe('#522: a transparent picture never comes back on black', () => {
  it('spots a see-through pixel', () => {
    expect(hasTransparency(pixels(false))).toBe(false);
    expect(hasTransparency(pixels(true))).toBe(true);
  });

  it('a small transparent picture keeps its alpha — WebP where the browser encodes it', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 64, height: 64, close: vi.fn() }));
    stubCanvas(pixels(true), (type) => `data:${type};base64,x`);
    expect(await downscaleImage(new Blob(['x']), 256)).toBe('data:image/webp;base64,x');
  });

  it('…and PNG where it cannot (WebKit hands back PNG for a WebP ask)', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 64, height: 64, close: vi.fn() }));
    stubCanvas(pixels(true), () => 'data:image/png;base64,x');
    expect(await downscaleImage(new Blob(['x']), 256)).toBe('data:image/png;base64,x');
  });

  it('a see-through picture too heavy for the field it is stored in is drawn smaller until it fits', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 256, height: 256, close: vi.fn() }));
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ drawImage, getImageData: () => ({ data: pixels(true) }) }) as never);
    // a photo as PNG, a character per pixel: at 256×256 more than the 65,536 the server takes for a profile picture
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
      return `data:image/png;base64,${'x'.repeat(this.width * this.height)}`;
    });

    const url = await downscaleImage(new Blob(['x']), 256);
    expect(url.length).toBeLessThan(65_536);
    expect(url.startsWith('data:image/png')).toBe(true);
    expect(drawImage).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 192, 192);
  });

  it('a large transparent picture lands on a white page, still a JPEG', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 2000, height: 1000, close: vi.fn() }));
    const { drawn, toDataURL } = stubCanvas(pixels(true), (type) => `data:${type};base64,x`);
    expect(await downscaleImage(new Blob(['x']), 1080, 0.72)).toBe('data:image/jpeg;base64,x');
    expect(drawn.composite).toBe('destination-over');
    expect(drawn.fillRect).toHaveBeenCalled();
    expect(toDataURL).toHaveBeenCalledWith('image/jpeg', 0.72);
  });
});

describe('downscaleImage', () => {
  it('downscales the bitmap to the fitted size and returns the JPEG data URL', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 1000, height: 500, close }));
    const drawImage = vi.fn();
    let canvas: HTMLCanvasElement | undefined;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      canvas = this;
      return { drawImage, getImageData: () => ({ data: pixels(false) }) } as never;
    });
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,tiny');

    const url = await downscaleImage(new Blob(['x']), 256);
    expect(url).toBe('data:image/jpeg;base64,tiny');
    expect(canvas?.width).toBe(256);
    expect(canvas?.height).toBe(128);
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalled();
  });

  it('releases the bitmap when the canvas is unavailable', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 10, height: 10, close }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(downscaleImage(new Blob(['x']))).rejects.toThrow('canvas unavailable');
    expect(close).toHaveBeenCalled();
  });
});
