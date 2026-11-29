// Minimal Blizzard Game Data API client (no dependencies, Node 20+).
//
// Credentials, in order of preference:
//   BLIZZARD_CLIENT_ID + BLIZZARD_CLIENT_SECRET  -> mints a token each run (use this in CI)
//   BLIZZARD_TOKEN                               -> a pre-made access token (expires after ~24h)
import fs from 'node:fs';

export function loadEnv(file = '.env') {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

export const REGION = () => (process.env.REGION || 'us').toLowerCase();
export const GAME = () => process.env.GAME_VARIANT || 'forever';
export const DYNAMIC = () => `dynamic-${GAME()}-${REGION()}`;
export const STATIC = () => `static-${GAME()}-${REGION()}`;

let cachedToken = null;
async function token() {
  const id = process.env.BLIZZARD_CLIENT_ID, secret = process.env.BLIZZARD_CLIENT_SECRET;
  if (id && secret) {
    if (cachedToken && cachedToken.exp > Date.now() + 60_000) return cachedToken.value;
    const r = await fetch(`https://oauth.battle.net/token`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (!r.ok) throw new Error(`Blizzard OAuth failed: HTTP ${r.status}`);
    const j = await r.json();
    cachedToken = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
    return cachedToken.value;
  }
  if (process.env.BLIZZARD_TOKEN) return process.env.BLIZZARD_TOKEN;
  throw new Error('No Blizzard credentials. Set BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET (or BLIZZARD_TOKEN) in .env');
}

export class ApiError extends Error {
  constructor(status, path) { super(`Blizzard API HTTP ${status} for ${path}`); this.status = status; }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function api(path, params = {}) {
  const url = new URL(`https://${REGION()}.api.blizzard.com${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch(url, { headers: { Authorization: `Bearer ${await token()}` } });
    } catch (e) {
      if (attempt < 4) { await sleep(1000 * 2 ** attempt); continue; }
      throw e;
    }
    if ((r.status === 429 || r.status >= 500) && attempt < 5) { await sleep(1000 * 2 ** attempt); continue; }
    if (!r.ok) throw new ApiError(r.status, url.pathname);
    return { data: await r.json(), lastModified: r.headers.get('last-modified') };
  }
}

// Run fn over items with at most `n` in flight.
export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

export const en = v => (typeof v === 'string' ? v : v?.en_US ?? v?.en_GB ?? '');
