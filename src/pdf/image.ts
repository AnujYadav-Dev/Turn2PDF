import type { Quality } from '../types';
import type { PageImage } from './build';

const JPEG = { high: 0.95, small: 0.8 };

/** Encodes a saved page for the PDF at full resolution. */
export async function encodeImage(blob: Blob, quality: Quality): Promise<PageImage> {
  const bmp = await createImageBitmap(blob);
  const { width, height } = bmp;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: quality === 'best' })!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  if (quality !== 'best') {
    const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG[quality] });
    return { kind: 'jpeg', bytes: new Uint8Array(await out.arrayBuffer()) };
  }
  // Lossless: RGB rows with the PNG "up" filter, which compresses flat page areas well.
  const { data } = ctx.getImageData(0, 0, width, height);
  const stride = width * 3 + 1;
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    let o = y * stride;
    rows[o++] = 2;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) rows[o++] = data[i + k] - (y ? data[i + k - width * 4] : 0);
    }
  }
  const zipped = new Response(new Blob([rows]).stream().pipeThrough(new CompressionStream('deflate')));
  return { kind: 'raw', bytes: new Uint8Array(await zipped.arrayBuffer()) };
}
