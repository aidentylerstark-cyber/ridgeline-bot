import { loadImage } from '@napi-rs/canvas';
import { ICON_PATH } from './assets.js';
import { frame, GREEN, label, line, panel, waveform, WHITE } from './artwork.js';
import { download } from './download.js';

export interface JoinCardInfo {
  name: string;
  avatarUrl: string;
  position: number;
}

export async function renderJoinCard({ name, avatarUrl, position }: JoinCardInfo): Promise<Buffer> {
  const avatar = await download(avatarUrl).catch(() => undefined);
  const { canvas, ctx } = panel(1440, 360);
  const wash = ctx.createLinearGradient(730, 0, 1440, 0);
  wash.addColorStop(0, 'transparent');
  wash.addColorStop(0.68, '#00ff6680');
  wash.addColorStop(1, '#00ff6622');
  ctx.strokeStyle = wash;
  for (let i = 0; i < 25; i++) {
    ctx.beginPath();
    ctx.moveTo(730, 310 - 2 * i);
    ctx.bezierCurveTo(1090, 510 - 11 * i, 1120, 20 - 4 * i, 1440, 130 + 9 * i);
    ctx.stroke();
  }
  ctx.fillStyle = GREEN;
  ctx.beginPath();
  ctx.arc(183, 180, 151, 0, Math.PI * 2);
  ctx.fill();
  await frame(ctx, avatar, 36, 33, 294, 294, 147);
  ctx.drawImage(await loadImage(ICON_PATH), 1304, 16, 110, 110);
  label(ctx, 'WELCOME TO PULSIFY', 375, 83, 26);
  line(ctx, name, 370, 185, 895, 104);
  ctx.fillStyle = WHITE;
  ctx.beginPath();
  ctx.moveTo(380, 217);
  ctx.lineTo(402, 233);
  ctx.lineTo(380, 249);
  ctx.fill();
  waveform(ctx, name, 430, 233, 510);
  line(ctx, 'Member #' + position, 375, 305, 500, 30, 400);
  return canvas.encode('png');
}
