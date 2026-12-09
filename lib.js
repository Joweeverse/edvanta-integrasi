// Inti layanan integrasi Edvanta. Tanpa dependensi (Node 18+).
// Tugas: (1) memeriksa pengguna lewat Edvanta, (2) memanggil Kiwi dan LingoGo dengan kunci milik server,
// (3) tahan gangguan: timeout, retry, cache, data basi saat mitra mati, pesan galat jelas, (4) mencatat log.
const crypto = require('node:crypto');

const cfg = () => ({
  edvanta: (process.env.EDVANTA_BASE || 'https://edvanta.stei.site').replace(/\/$/, ''),
  kiwi: (process.env.KIWI_BASE || 'https://thehistoryofid.stei.site').replace(/\/$/, ''),
  lingo: (process.env.LINGO_BASE || 'https://lingogo.stei.site').replace(/\/$/, ''),
  kiwiKey: process.env.KIWI_API_KEY || '',
  lingoKey: process.env.LINGO_API_KEY || '',
  timeoutMs: Number(process.env.TIMEOUT_MS || 6000),
  retries: Number(process.env.RETRIES ?? 1),
  freshMs: Number(process.env.FRESH_MS || 5 * 60 * 1000),      // data dianggap segar 5 menit
  staleMs: Number(process.env.STALE_MS || 24 * 3600 * 1000),   // data basi boleh dipakai 24 jam bila mitra mati
  tokenMs: Number(process.env.TOKEN_MS || 60 * 1000),
});

const cache = new Map();   // key -> { body, status, ctype, at }
const tokenOk = new Map(); // sha256(token) -> kedaluwarsa
const LOG = [];            // 100 log terakhir (juga dicetak ke console agar muncul di log Vercel)

function log(entry) {
  const e = { ts: new Date().toISOString(), ...entry };
  LOG.push(e); if (LOG.length > 100) LOG.shift();
  console.log(JSON.stringify(e));
}

// Hanya jalur dan parameter yang kita butuhkan yang boleh diteruskan.
const ROUTES = [
  { partner: 'kiwi', name: 'TheHistoryOfIndonesia (Kiwi)', re: /^\/api\/integrasi\/history\/(learning-path|eras)$/, upstream: (m) => `/api/public/${m[1]}`, params: [] },
  { partner: 'lingo', name: 'LingoGo', re: /^\/api\/integrasi\/lingo\/cities$/, upstream: () => '/api/cities', params: ['q', 'ui', 'limit'] },
  { partner: 'lingo', name: 'LingoGo', re: /^\/api\/integrasi\/lingo\/cities\/([A-Za-z0-9_-]{1,40})\/phrasebook$/, upstream: (m) => `/api/cities/${m[1]}/phrasebook`, params: ['ui', 'pron', 'lang'] },
];

function json(res, status, obj, headers = {}) {
  const b = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*', ...headers });
  res.end(b);
}

async function fetchTimeout(url, opt, ms) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try { return await fetch(url, { ...opt, signal: c.signal }); } finally { clearTimeout(t); }
}

// Pengguna harus login di Edvanta: tokennya diperiksa ke Edvanta (auth-refresh), hasilnya disimpan 60 detik.
async function verifyUser(authHeader) {
  const m = /^Bearer\s+(.+)$/i.exec(authHeader || '');
  if (!m) return false;
  const c = cfg(); const h = crypto.createHash('sha256').update(m[1]).digest('hex');
  const exp = tokenOk.get(h); if (exp && exp > Date.now()) return true;
  try {
    const r = await fetchTimeout(`${c.edvanta}/api/auth/auth-refresh`, { method: 'POST', headers: { Authorization: `Bearer ${m[1]}` } }, c.timeoutMs);
    if (r.ok) { tokenOk.set(h, Date.now() + c.tokenMs); return true; }
  } catch { /* Edvanta tidak terjangkau: perlakukan sebagai tidak sah */ }
  return false;
}

async function callPartner(route, url, key, c) {
  let lastErr = null, attempts = 0;
  for (let i = 0; i <= c.retries; i++) {
    attempts++;
    try {
      const r = await fetchTimeout(url, { headers: { 'X-API-Key': key, Accept: 'application/json' } }, c.timeoutMs);
      if (r.status >= 500) { lastErr = `HTTP ${r.status}`; continue; }       // coba lagi hanya untuk galat server
      const body = await r.text();
      return { ok: true, status: r.status, body, ctype: r.headers.get('content-type') || 'application/json', attempts };
    } catch (e) { lastErr = e.name === 'AbortError' ? 'timeout' : (e.cause?.code || e.message); }
  }
  return { ok: false, error: lastErr, attempts };
}

async function handler(req, res) {
  const t0 = Date.now(); const c = cfg();
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type' }); return res.end(); }
  const u = new URL(req.url, 'http://x'); const path = u.pathname.replace(/\/$/, '');

  if (path === '/api/health') return json(res, 200, { service: 'edvanta-integrasi', status: 'ok' });

  if (req.method !== 'GET') return json(res, 405, { error: 'Hanya GET yang diizinkan', code: 'METHOD_NOT_ALLOWED' });

  // Status mitra: terbuka, hanya memeriksa /api/health milik mitra. Dipakai sebagai bukti ketersediaan.
  if (path === '/api/integrasi/status') {
    const check = async (name, base) => {
      const s = Date.now();
      try { const r = await fetchTimeout(`${base}/api/health`, {}, c.timeoutMs); return { partner: name, up: r.ok, httpStatus: r.status, ms: Date.now() - s }; }
      catch (e) { return { partner: name, up: false, httpStatus: 0, error: e.name === 'AbortError' ? 'timeout' : 'tidak terjangkau', ms: Date.now() - s }; }
    };
    const [kiwi, lingo] = await Promise.all([check('kiwi', c.kiwi), check('lingogo', c.lingo)]);
    return json(res, 200, { checkedAt: new Date().toISOString(), partners: [kiwi, lingo] });
  }

  if (!(await verifyUser(req.headers.authorization))) {
    return json(res, 401, { error: 'Masuk ke Edvanta terlebih dahulu (Bearer token tidak valid)', code: 'UNAUTHORIZED' });
  }

  if (path === '/api/integrasi/log') return json(res, 200, { count: LOG.length, data: LOG.slice(-50).reverse() });

  for (const rt of ROUTES) {
    const m = rt.re.exec(path); if (!m) continue;
    const qs = new URLSearchParams();
    for (const k of rt.params) if (u.searchParams.has(k)) qs.set(k, u.searchParams.get(k));
    const upstream = (rt.partner === 'kiwi' ? c.kiwi : c.lingo) + rt.upstream(m) + (qs.toString() ? `?${qs}` : '');
    const key = rt.partner === 'kiwi' ? c.kiwiKey : c.lingoKey;
    const ck = `${rt.partner}:${rt.upstream(m)}?${qs}`;
    const hit = cache.get(ck); const age = hit ? Date.now() - hit.at : Infinity;

    if (hit && age < c.freshMs) {
      log({ partner: rt.partner, path: rt.upstream(m), status: hit.status, cache: 'HIT', ms: Date.now() - t0 });
      res.writeHead(hit.status, { 'Content-Type': hit.ctype, 'X-Cache': 'HIT', 'X-Partner': rt.partner, 'Access-Control-Allow-Origin': '*' }); return res.end(hit.body);
    }
    if (!key) {
      log({ partner: rt.partner, path: rt.upstream(m), status: 500, cache: 'NONE', ms: Date.now() - t0, note: 'kunci mitra belum diatur' });
      return json(res, 500, { error: 'Konfigurasi integrasi belum lengkap', code: 'CONFIG_MISSING' });
    }
    const r = await callPartner(rt, upstream, key, c);
    if (r.ok) {
      if (r.status < 400) cache.set(ck, { body: r.body, status: r.status, ctype: r.ctype, at: Date.now() });
      log({ partner: rt.partner, path: rt.upstream(m), status: r.status, cache: 'MISS', attempts: r.attempts, ms: Date.now() - t0 });
      res.writeHead(r.status, { 'Content-Type': r.ctype, 'X-Cache': 'MISS', 'X-Partner': rt.partner, 'Access-Control-Allow-Origin': '*' }); return res.end(r.body);
    }
    // Mitra tidak tersedia: pakai data basi bila ada, jika tidak beri pesan yang jelas.
    if (hit && age < c.staleMs) {
      log({ partner: rt.partner, path: rt.upstream(m), status: hit.status, cache: 'STALE', attempts: r.attempts, error: r.error, ms: Date.now() - t0 });
      res.writeHead(hit.status, { 'Content-Type': hit.ctype, 'X-Cache': 'STALE', 'X-Cache-Age': String(Math.round(age / 1000)), 'X-Partner': rt.partner, 'Access-Control-Allow-Origin': '*' }); return res.end(hit.body);
    }
    log({ partner: rt.partner, path: rt.upstream(m), status: 502, cache: 'NONE', attempts: r.attempts, error: r.error, ms: Date.now() - t0 });
    return json(res, 502, { error: `Layanan ${rt.name} sedang tidak tersedia, coba lagi nanti`, code: 'PARTNER_DOWN', partner: rt.partner });
  }
  return json(res, 404, { error: 'Jalur tidak dikenal', code: 'NOT_FOUND' });
}

const _reset = () => { cache.clear(); tokenOk.clear(); LOG.length = 0; };
module.exports = { handler, _reset };
