// Inti layanan integrasi Edvanta. Tanpa dependensi (Node 18+).
// Tugas: (1) memeriksa pengguna lewat Edvanta, (2) memanggil Kiwi dan LingoGo dengan kunci milik server,
// (3) tahan gangguan: timeout, retry, cache, data basi saat mitra mati, pesan galat jelas, (4) mencatat log.
const crypto = require('node:crypto');
const KW = require('./kelasWisata');

const cfg = () => ({
  edvanta: (process.env.EDVANTA_BASE || 'https://edvanta.stei.site').replace(/\/$/, ''),
  kiwi: (process.env.KIWI_BASE || 'https://kiwi.stei.site').replace(/\/$/, ''),
  lingo: (process.env.LINGO_BASE || 'https://lingogo.stei.site').replace(/\/$/, ''),
  kiwiKey: process.env.KIWI_API_KEY || '',
  lingoKey: process.env.LINGO_API_KEY || '',
  timeoutMs: Number(process.env.TIMEOUT_MS || 3500),            // per panggilan ke mitra
  authTimeoutMs: Number(process.env.AUTH_TIMEOUT_MS || 3000),   // pemeriksaan token ke Edvanta
  budgetMs: Number(process.env.BUDGET_MS || 10000),             // batas total satu permintaan; di bawah timeout aplikasi (12 s)
  retries: Number(process.env.RETRIES ?? 1),
  freshMs: Number(process.env.FRESH_MS || 5 * 60 * 1000),      // data dianggap segar 5 menit
  staleMs: Number(process.env.STALE_MS || 24 * 3600 * 1000),   // data basi boleh dipakai 24 jam bila mitra mati
  tokenMs: Number(process.env.TOKEN_MS || 60 * 1000),
});

// Cache dan log disimpan di memori fungsi. Di Vercel isinya bertahan selama instance masih hangat dan hilang
// saat cold start, jadi ini lapisan best-effort. Lapisan yang tahan lama adalah salinan data di ponsel (aplikasi).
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
// Hasil: 'ok', 'invalid' (Edvanta menolak token) atau 'down' (Edvanta tidak terjangkau / galat server).
async function verifyUser(authHeader) {
  const m = /^Bearer\s+(.+)$/i.exec(authHeader || '');
  if (!m) return 'invalid';
  const c = cfg(); const h = crypto.createHash('sha256').update(m[1]).digest('hex');
  const exp = tokenOk.get(h); if (exp && exp > Date.now()) return 'ok';
  try {
    const r = await fetchTimeout(`${c.edvanta}/api/auth/auth-refresh`, { method: 'POST', headers: { Authorization: `Bearer ${m[1]}` } }, c.authTimeoutMs);
    if (r.ok) { tokenOk.set(h, Date.now() + c.tokenMs); return 'ok'; }
    if (r.status === 401 || r.status === 403) return 'invalid';
    return 'down'; // 5xx atau 530 dari Cloudflare: STB/tunnel bermasalah, bukan tokennya
  } catch {
    return 'down';
  }
}

// deadline: waktu (ms epoch) paling lambat panggilan boleh berjalan, agar total permintaan tetap di bawah budgetMs.
async function callPartner(route, url, key, c, deadline) {
  let lastErr = null, attempts = 0;
  for (let i = 0; i <= c.retries; i++) {
    const left = deadline - Date.now();
    if (left < 500) { lastErr = lastErr || 'timeout'; break; } // sisa waktu tidak cukup untuk mencoba lagi
    attempts++;
    try {
      const r = await fetchTimeout(url, { headers: { 'X-API-Key': key, Accept: 'application/json' } }, Math.min(c.timeoutMs, left));
      if (r.status >= 500) { lastErr = `HTTP ${r.status}`; continue; }       // coba lagi hanya untuk galat server
      const body = await r.text();
      return { ok: true, status: r.status, body, ctype: r.headers.get('content-type') || 'application/json', attempts };
    } catch (e) { lastErr = e.name === 'AbortError' ? 'timeout' : (e.cause?.code || e.message); }
  }
  return { ok: false, error: lastErr, attempts };
}

// Satu panggilan GET ke mitra dengan cache segar, data basi saat mitra mati, timeout, retry, dan log.
// Hasil: { ok, status, body, ctype, cache: HIT|MISS|STALE, age } atau { ok:false, error } / { configMissing:true }.
async function partnerGet(partner, upstreamPath, qs, c, t0) {
  const base = partner === 'kiwi' ? c.kiwi : c.lingo;
  const key = partner === 'kiwi' ? c.kiwiKey : c.lingoKey;
  const q = qs.toString(); const ck = `${partner}:${upstreamPath}?${q}`;
  const hit = cache.get(ck); const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < c.freshMs) {
    log({ partner, path: upstreamPath, status: hit.status, cache: 'HIT', ms: Date.now() - t0 });
    return { ok: true, ...hit, cache: 'HIT' };
  }
  if (!key) {
    log({ partner, path: upstreamPath, status: 500, cache: 'NONE', ms: Date.now() - t0, note: 'kunci mitra belum diatur' });
    return { ok: false, configMissing: true };
  }
  const r = await callPartner(null, base + upstreamPath + (q ? `?${q}` : ''), key, c, t0 + c.budgetMs);
  if (r.ok) {
    if (r.status < 400) cache.set(ck, { body: r.body, status: r.status, ctype: r.ctype, at: Date.now() });
    log({ partner, path: upstreamPath, status: r.status, cache: 'MISS', attempts: r.attempts, ms: Date.now() - t0 });
    return { ok: true, status: r.status, body: r.body, ctype: r.ctype, cache: 'MISS' };
  }
  if (hit && age < c.staleMs) {
    log({ partner, path: upstreamPath, status: hit.status, cache: 'STALE', attempts: r.attempts, error: r.error, ms: Date.now() - t0 });
    return { ok: true, ...hit, cache: 'STALE', age: Math.round(age / 1000) };
  }
  log({ partner, path: upstreamPath, status: 502, cache: 'NONE', attempts: r.attempts, error: r.error, ms: Date.now() - t0 });
  return { ok: false, error: r.error };
}

const parseJson = (t) => { try { return JSON.parse(t); } catch { return null; } };

// Layanan gabungan: GET /api/integrasi/kelas-wisata/{kode}?lang=&soal=
// LingoGo wajib; Edvanta dan Kiwi pelengkap (bila gagal, bagiannya kosong dan ditandai di "sumber").
async function kelasWisata(req, res, u, code, c, t0) {
  const qs = new URLSearchParams({ ui: 'id', pron: 'id' });
  const lang = u.searchParams.get('lang'); if (lang && /^[A-Za-z_]{2,20}$/.test(lang)) qs.set('lang', lang);
  const soal = Math.max(1, Math.min(10, Number(u.searchParams.get('soal')) || 5));

  const lingoP = partnerGet('lingo', `/api/cities/${code}/phrasebook`, qs, c, t0);
  const kiwiP = partnerGet('kiwi', '/api/public/learning-path', new URLSearchParams(), c, t0);
  const lingo = await lingoP;
  if (lingo.configMissing) return json(res, 500, { error: 'Konfigurasi integrasi belum lengkap', code: 'CONFIG_MISSING' });
  if (!lingo.ok) return json(res, 502, { error: 'Layanan LingoGo sedang tidak tersedia, coba lagi nanti', code: 'PARTNER_DOWN', partner: 'lingo' });
  if (lingo.status === 404) return json(res, 404, { error: 'Kota tidak ditemukan di LingoGo', code: 'NOT_FOUND' });
  const book = parseJson(lingo.body);
  if (lingo.status >= 400 || !book) return json(res, 502, { error: 'Respons LingoGo tidak dapat dibaca', code: 'PARTNER_BAD_RESPONSE', partner: 'lingo' });

  const phrases = KW.flattenPhrases(book);
  const words = KW.keywords(book);

  // Kelas Edvanta yang relevan, memakai token pengguna sendiri (hak akses tetap mengikuti Edvanta).
  const edvantaP = (async () => {
    if (!words.length) return { items: [], status: 'ok' };
    const url = `${c.edvanta}/api/classes?perPage=20&expand=mentor&filter=${encodeURIComponent(KW.classFilter(words))}`;
    try {
      const r = await fetchTimeout(url, { headers: { Authorization: req.headers.authorization } }, Math.min(c.authTimeoutMs, Math.max(500, t0 + c.budgetMs - Date.now())));
      if (!r.ok) return { items: [], status: `gagal (HTTP ${r.status})` };
      return { items: KW.mapClasses(parseJson(await r.text())), status: 'ok' };
    } catch (e) { return { items: [], status: e.name === 'AbortError' ? 'gagal (timeout)' : 'gagal' }; }
  })();

  const [kiwi, edvanta] = await Promise.all([kiwiP, edvantaP]);
  const history = kiwi.ok && kiwi.status < 400 ? KW.relatedHistory(parseJson(kiwi.body), book) : [];

  log({ partner: 'gabungan', path: `/kelas-wisata/${code}`, status: 200, lingo: lingo.cache, kiwi: kiwi.ok ? kiwi.cache : 'gagal', edvanta: edvanta.status, ms: Date.now() - t0 });
  return json(res, 200, {
    kota: { code: String(book.city?.code || code), name: book.city?.name || '', province: book.city?.province?.name || '' },
    bahasa: { code: book.language?.code || '', name: book.language?.name || '', nativeName: book.language?.native_name || '' },
    jumlahFrasa: phrases.length,
    materi: KW.buildMateri(book, phrases),
    kuis: KW.buildQuiz(book, phrases, soal),
    kelasTerkait: edvanta.items,
    sejarahTerkait: history,
    sumber: { lingogo: lingo.cache, kiwi: kiwi.ok ? kiwi.cache : 'gagal', edvanta: edvanta.status },
    dibuatPada: new Date().toISOString(),
  });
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

  const auth = await verifyUser(req.headers.authorization);
  if (auth === 'down') {
    log({ path, status: 503, note: 'Edvanta tidak terjangkau saat memeriksa token', ms: Date.now() - t0 });
    return json(res, 503, { error: 'Server Edvanta sedang tidak dapat dihubungi, coba lagi nanti', code: 'EDVANTA_DOWN' });
  }
  if (auth !== 'ok') {
    return json(res, 401, { error: 'Masuk ke Edvanta terlebih dahulu (Bearer token tidak valid)', code: 'UNAUTHORIZED' });
  }

  if (path === '/api/integrasi/log') return json(res, 200, { count: LOG.length, data: LOG.slice().reverse() });

  const kw = /^\/api\/integrasi\/kelas-wisata\/([A-Za-z0-9_-]{1,40})$/.exec(path);
  if (kw) return kelasWisata(req, res, u, kw[1], c, t0);

  for (const rt of ROUTES) {
    const m = rt.re.exec(path); if (!m) continue;
    const qs = new URLSearchParams();
    for (const k of rt.params) if (u.searchParams.has(k)) qs.set(k, u.searchParams.get(k));
    const r = await partnerGet(rt.partner, rt.upstream(m), qs, c, t0);
    if (r.configMissing) return json(res, 500, { error: 'Konfigurasi integrasi belum lengkap', code: 'CONFIG_MISSING' });
    if (r.ok) {
      const h = { 'Content-Type': r.ctype, 'X-Cache': r.cache, 'X-Partner': rt.partner, 'Access-Control-Allow-Origin': '*' };
      if (r.cache === 'STALE') h['X-Cache-Age'] = String(r.age);
      res.writeHead(r.status, h); return res.end(r.body);
    }
    return json(res, 502, { error: `Layanan ${rt.name} sedang tidak tersedia, coba lagi nanti`, code: 'PARTNER_DOWN', partner: rt.partner });
  }
  return json(res, 404, { error: 'Jalur tidak dikenal', code: 'NOT_FOUND' });
}

const _reset = () => { cache.clear(); tokenOk.clear(); LOG.length = 0; };
module.exports = { handler, _reset };
