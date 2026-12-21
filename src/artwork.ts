import { createCanvas, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import sharp from 'sharp';
import { ICON_PATH } from './assets.js';
import './fonts.js';

export const GREEN = '#00ff66';
export const INK = '#080b0a';
export const WHITE = '#fcfdfc';

export function panel(width: number, height: number) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.beginPath();
  ctx.roundRect(0, 0, width, height, 28);
  ctx.clip();
  const ground = ctx.createLinearGradient(0, 0, width, height);
  ground.addColorStop(0, '#12231b');
  ground.addColorStop(0.45, INK);
  ground.addColorStop(1, '#101413');
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, width, height);
  return { canvas, ctx };
}

/** Limit the first frame before handing untrusted uploads to Canvas. */
export async function photo(bytes: Buffer, size: number, grayscale = false) {
  const image = sharp(bytes, { limitInputPixels: 16_777_216 });
  const { format } = await image.metadata();
  if (!['png', 'jpeg', 'webp', 'gif'].includes(format)) throw new Error('Unsupported image');
  const normalized = image.autoOrient().resize(size, size, { fit: 'inside', withoutEnlargement: true });
  return loadImage(await normalized.grayscale(grayscale).png().toBuffer());
}

export async function frame(
  ctx: SKRSContext2D,
  bytes: Buffer | undefined,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
  portrait = false,
) {
  const image = bytes && (await photo(bytes, Math.max(w, h) * 2, portrait).catch(() => undefined));
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.clip();
  ctx.fillStyle = '#10261b';
  ctx.fillRect(x, y, w, h);
  if (image) {
    const scale = Math.max(w / image.width, h / image.height);
    const sw = w / scale;
    const sh = h / scale;
    ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) * (portrait ? 0.2 : 0.5), sw, sh, x, y, w, h);
  } else {
    const side = Math.min(w, h) * 0.75;
    ctx.drawImage(await loadImage(ICON_PATH), x + (w - side) / 2, y + (h - side) / 2, side, side);
  }
  ctx.restore();
}

export function label(ctx: SKRSContext2D, text: string, x: number, y: number, size: number, color = GREEN) {
  ctx.fillStyle = color;
  ctx.font = `800 ${size}px Inter`;
  ctx.letterSpacing = '4px';
  ctx.fillText(text, x, y);
  ctx.letterSpacing = '0px';
}

export function line(ctx: SKRSContext2D, text: string, x: number, y: number, width: number, size: number, weight = 800) {
  let value = text.replace(/\s+/g, ' ').trim().slice(0, 160);
  ctx.fillStyle = WHITE;
  ctx.font = `${weight} ${size}px Inter`;
  while (ctx.measureText(value).width > width && size > 30) {
    size -= 2;
    ctx.font = `${weight} ${size}px Inter`;
  }
  if (ctx.measureText(value).width > width) {
    const parts = Array.from(new Intl.Segmenter().segment(value), (s) => s.segment);
    do {
      parts.pop();
      value = parts.join('') + '…';
    } while (parts.length && ctx.measureText(value).width > width);
  }
  ctx.fillText(value, x, y);
}

/** A stable decorative waveform, not a live seek indicator. */
export function waveform(ctx: SKRSContext2D, seed: string, x: number, y: number, width: number) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const count = Math.floor(width / 11);
  for (let i = 0; i < count; i++) {
    h = Math.imul(h ^ (h >>> 13), 1274126177) ^ i;
    const height = 9 + ((h >>> 0) % 46) * (0.35 + 0.65 * Math.sin((i / count) * Math.PI));
    ctx.fillStyle = i < count * 0.47 ? GREEN : '#606964';
    ctx.fillRect(x + i * 11, y - height / 2, 6, height);
  }
}
