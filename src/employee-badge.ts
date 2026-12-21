import { loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import { WORDMARK_PATH } from './assets.js';
import { frame, GREEN, INK, label, line, panel } from './artwork.js';

export interface EmployeeSheet {
  name: string;
  phone: string;
  position: string;
  routing: string;
}

export interface BadgeInput {
  name: string;
  position: string;
  photo: Buffer;
  employeeNo: number;
}

/** Barcode stripes derived from the name, so each badge has its own. */
function barcode(ctx: SKRSContext2D, seed: string, x: number, y: number, w: number, h: number): void {
  let hash = 2166136261;
  for (const ch of seed) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  ctx.fillStyle = '#E8EFEA';
  let cx = x;
  while (cx < x + w) {
    hash = Math.imul(hash ^ (hash >>> 15), 2246822507);
    const bar = 2 + ((hash >>> 0) % 4);
    const gap = 2 + ((hash >>> 8) % 4);
    ctx.fillRect(cx, y, Math.min(bar, x + w - cx), h);
    cx += bar + gap;
  }
}

/** Only the private directory needs the phone and routing fields. */
export async function renderEmployeeBadge(input: BadgeInput): Promise<Buffer> {
  const { canvas, ctx } = panel(1100, 620);
  await frame(ctx, input.photo, 40, 40, 396, 540, 24, true);
  ctx.drawImage(await loadImage(WORDMARK_PATH), 460, 45, 380, 108);
  line(ctx, input.name, 482, 273, 575, 80);
  line(ctx, input.position, 485, 350, 570, 46, 400);
  ctx.fillStyle = '#8d9892';
  ctx.fillRect(485, 410, 570, 2);
  ctx.fillStyle = GREEN;
  ctx.beginPath();
  ctx.roundRect(485, 463, 211, 74, 10);
  ctx.fill();
  label(ctx, 'STAFF', 515, 515, 38, INK);
  barcode(ctx, input.name + input.employeeNo, 746, 463, 309, 74);
  label(ctx, 'NO. ' + String(input.employeeNo).padStart(4, '0'), 747, 577, 20, '#a3afa8');
  return canvas.encode('png');
}
