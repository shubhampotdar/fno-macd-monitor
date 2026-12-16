/**
 * The dashboard's HTTP server.
 *
 *   GET  /             the dashboard (one self-contained HTML page)
 *   GET  /api/state    the latest snapshot as JSON (gzipped when the client accepts it);
 *                      ?u=fno|n500|nse limits the stocks and sector board to one universe;
 *                      ?part=screened gives the NSE stocks excluded from daily data alone
 *   GET  /healthz      "ok" (no password; used by hosting health checks)
 *   POST /api/quit     desktop app only: stop the app
 *   POST /api/autostart {on}  desktop app only (Windows): start at login
 *
 * When `password` is set, every route except /healthz needs HTTP Basic auth
 * (any username). POST routes also need an `X-MACD: 1` header, which a page on
 * another site cannot send without a CORS preflight we never answer.
 */
import { timingSafeEqual } from 'node:crypto';

const noStore = { 'Cache-Control': 'no-store' };
/** Gzips each new snapshot once per universe; every poll in between reuses the bytes. */
function snapshotGzipper() {
  const cache = new Map(); // universe -> { source, bytes }
  return (key, text) => {
    let entry = cache.get(key);
    if (entry?.source !== text) {
      entry = { source: text, bytes: Bun.gzipSync(Buffer.from(text)) };
      cache.set(key, entry);
    }
    return entry.bytes;
  };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...noStore } });

function passwordMatches(header, password) {
  const encoded = header?.match(/^Basic (.+)$/)?.[1];
  if (!encoded) return false;
  const given = Buffer.from(Buffer.from(encoded, 'base64').toString('utf8').split(':').slice(1).join(':'));
  const expected = Buffer.from(password);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * @param {object} options
 * @param {string} options.host
 * @param {number} options.port
 * @param {string} options.html
 * @param {(universe: string, part: string) => string} options.snapshot the snapshot JSON, for one universe or ('') all
 * @param {string} [options.password]
 * @param {{quit?: () => void, setAutostart?: (on:boolean) => boolean|null}} [options.desktop]
 */
export function startServer({ host, port, html, snapshot, password, desktop = {} }) {
  const gzip = snapshotGzipper();
  return Bun.serve({
    hostname: host,
    port,
    async fetch(req) {
      const url = new URL(req.url);
      const { pathname } = url;
      if (pathname === '/healthz') return new Response('ok');

      if (password && !passwordMatches(req.headers.get('authorization'), password)) {
        return new Response('Password required', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="F&O MACD Monitor"' } });
      }

      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', ...noStore } });
      }
      if (req.method === 'GET' && pathname === '/api/state') {
        const headers = { 'Content-Type': 'application/json', Vary: 'Accept-Encoding', ...noStore };
        const clean = (name) => (url.searchParams.get(name) || '').replace(/[^a-z0-9]/g, '').slice(0, 10);
        const [universe, part] = [clean('u'), clean('part')];
        const text = snapshot(universe, part);
        if (!/\bgzip\b/.test(req.headers.get('accept-encoding') || '')) return new Response(text, { headers });
        return new Response(gzip(`${universe}|${part}`, text), { headers: { ...headers, 'Content-Encoding': 'gzip' } });
      }

      if (req.method === 'POST' && pathname.startsWith('/api/')) {
        if (req.headers.get('x-macd') !== '1') return json({ error: 'forbidden' }, 403);
        if (pathname === '/api/quit' && desktop.quit) {
          desktop.quit();
          return json({ ok: true });
        }
        if (pathname === '/api/autostart' && desktop.setAutostart) {
          const body = await req.json().catch(() => ({}));
          return json({ autostart: desktop.setAutostart(Boolean(body.on)) });
        }
      }
      return new Response('Not found', { status: 404 });
    },
  });
}
