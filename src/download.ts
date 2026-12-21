// Discord CDN URLs are short lived. Keep reads bounded even when Content-Length is missing.
export async function download(url: string, limit = 8 * 1024 * 1024): Promise<Buffer> {
  const source = new URL(url);
  if (source.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net', 'pulsify.world'].includes(source.hostname))
    throw new Error('Unexpected attachment source');
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
  if (!res.ok || !res.body) throw new Error('Download failed (' + res.status + ')');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of res.body) {
    bytes += chunk.byteLength;
    if (bytes > limit) throw new Error('Attachment too large');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
