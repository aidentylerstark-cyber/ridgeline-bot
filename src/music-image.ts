import { loadImage } from '@napi-rs/canvas';
import { ICON_PATH } from './assets.js';
import { frame, GREEN, label, line, panel, photo, waveform, WHITE } from './artwork.js';
import { brand } from './config.js';
import { download } from './download.js';

export interface MusicTrack {
  title: string;
  artistName: string;
  artistAvatarUrl?: string | null;
  coverUrl?: string | null;
  hasSensitiveArtwork?: boolean;
  isExplicit?: boolean;
}

/** Only use public, unflagged artwork from Pulsify's own media store. */
export function artworkUrl(track: MusicTrack | null, kind: 'coverUrl' | 'artistAvatarUrl') {
  const path = track?.[kind];
  if (!path || track?.hasSensitiveArtwork !== false || track.isExplicit) return;
  try {
    const url = new URL(path, brand.links.website);
    if (url.origin === brand.links.website && /^\/api\/storage\/files\/[\w-]+\.(png|jpe?g|webp|gif)$/i.test(url.pathname)) {
      return url.origin + url.pathname;
    }
  } catch {
    // Legacy releases can have malformed or external URLs.
  }
}

export async function renderRadio(track: MusicTrack | null, onAir: boolean, art?: Buffer) {
  const { canvas, ctx } = panel(1100, 570);
  await frame(ctx, onAir ? art : undefined, 45, 45, 480, 480, 30);
  const text = onAir && track ? track.title : 'Pulse Radio';
  const artist = onAir && track ? track.artistName : 'Los Santos';
  const color = onAir ? GREEN : '#b4bcba';
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(588, 104, 12, 0, Math.PI * 2);
  ctx.fill();
  label(ctx, onAir ? 'ON AIR' : 'OFF AIR', 621, 115, 32, color);
  line(ctx, text, 572, 235, 485, 76);
  line(ctx, artist, 575, 307, 480, 51, 400);
  if (onAir) waveform(ctx, text + artist, 578, 393, 470);
  else {
    ctx.fillStyle = '#505853';
    ctx.fillRect(578, 391, 470, 4);
  }
  label(ctx, brand.stationDial.toUpperCase(), 577, 494, 27);
  return canvas.encode('png');
}

export async function renderChart(edition: number, art?: Buffer) {
  const { canvas, ctx } = panel(960, 1100);
  const artist = art && (await photo(art, 1440, true).catch(() => undefined));
  if (artist) {
    // Leave the upper right open for the artist's face.
    const scale = Math.max(960 / artist.width, 965 / artist.height);
    const w = artist.width * scale;
    const h = artist.height * scale;
    ctx.drawImage(artist, (960 - w) / 2, (965 - h) * 0.15, w, h);
  } else {
    ctx.drawImage(await loadImage(ICON_PATH), 376, 8, 560, 560);
  }
  const tint = ctx.createLinearGradient(0, 0, 960, 0);
  tint.addColorStop(0, '#001b0dec');
  tint.addColorStop(0.6, '#00160b14');
  tint.addColorStop(1, '#00fa6a40');
  ctx.fillStyle = tint;
  ctx.fillRect(0, 0, 960, 1100);
  const shade = ctx.createLinearGradient(0, 300, 0, 965);
  shade.addColorStop(0, 'transparent');
  shade.addColorStop(0.5, '#030906b0');
  shade.addColorStop(1, '#030906');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 300, 960, 800);

  label(ctx, 'WEEKLY', 57, 332, 29, WHITE);
  label(ctx, 'CHART', 57, 371, 29, WHITE);
  ctx.fillStyle = GREEN;
  ctx.fillRect(57, 409, 75, 6);
  label(ctx, 'ED. ' + String(edition).padStart(3, '0'), 57, 80, 25, WHITE);

  ctx.save();
  ctx.transform(1, 0, -0.18, 1, 0, 0);
  ctx.fillStyle = WHITE;
  ctx.font = '800 192px Inter';
  ctx.letterSpacing = '-8px';
  ctx.fillText('THE', 132, 591, 405);
  ctx.fillText('PULSIFY', 161, 754, 850);
  ctx.fillStyle = GREEN;
  ctx.font = '800 548px Inter';
  ctx.letterSpacing = '-34px';
  ctx.scale(1.25, 1);
  ctx.fillText('10', 138, 1134);
  ctx.restore();
  return canvas.encode('png');
}

export async function musicArtwork(url?: string) {
  return url ? download(url).catch(() => undefined) : undefined;
}
