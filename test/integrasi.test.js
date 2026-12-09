const test = require('node:test'); const assert = require('node:assert');
const http = require('node:http');

const listen = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, () => r(s)); });
const url = (s) => `http://127.0.0.1:${s.address().port}`;

let kiwiUp = true, lingoUp = true, kiwiCalls = 0, lingoCalls = 0, seenKiwiKey = null, seenLingoKey = null, kiwiMode = 'ok';
let edvanta, kiwi, lingo, svc, lib;

test.before(async () => {
  edvanta = await listen((req, res) => {
    if (req.url === '/api/auth/auth-refresh' && req.headers.authorization === 'Bearer GOOD') { res.writeHead(200); return res.end('{}'); }
    res.writeHead(401); res.end('{}');
  });
  kiwi = await listen((req, res) => {
    if (req.url === '/api/health') { res.writeHead(kiwiUp ? 200 : 503); return res.end('{}'); }
    kiwiCalls++; seenKiwiKey = req.headers['x-api-key'];
    if (!kiwiUp) { res.writeHead(503); return res.end('{}'); }
    if (kiwiMode === 'slow') return; // tidak pernah membalas -> timeout
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ totalEras: 1, data: [{ id: 1, chapters: [] }] }));
  });
  lingo = await listen((req, res) => {
    if (req.url === '/api/health') { res.writeHead(200); return res.end('{}'); }
    lingoCalls++; seenLingoKey = req.headers['x-api-key'];
    if (!lingoUp) { res.writeHead(503); return res.end('{}'); }
    if (req.url.startsWith('/api/cities/XX/')) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"detail":"tidak ada"}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ url: req.url }));
  });
  process.env.EDVANTA_BASE = url(edvanta); process.env.KIWI_BASE = url(kiwi); process.env.LINGO_BASE = url(lingo);
  process.env.KIWI_API_KEY = 'rahasia-kiwi'; process.env.LINGO_API_KEY = 'rahasia-lingo';
  process.env.TIMEOUT_MS = '300'; process.env.RETRIES = '1'; process.env.FRESH_MS = '200'; process.env.STALE_MS = '60000';
  lib = require('../lib'); svc = await listen(lib.handler);
});
test.after(() => [edvanta, kiwi, lingo, svc].forEach((s) => s.close()));
test.beforeEach(() => { lib._reset(); kiwiUp = true; lingoUp = true; kiwiMode = 'ok'; kiwiCalls = 0; lingoCalls = 0; });

const get = (p, token = 'GOOD') => fetch(url(svc) + p, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

test('health terbuka tanpa login', async () => { const r = await get('/api/health', null); assert.equal(r.status, 200); });
test('tanpa token atau token salah -> 401', async () => {
  assert.equal((await get('/api/integrasi/history/learning-path', null)).status, 401);
  assert.equal((await get('/api/integrasi/history/learning-path', 'BAD')).status, 401);
});
test('kunci mitra disisipkan server dan data diteruskan', async () => {
  const r = await get('/api/integrasi/history/learning-path'); assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-cache'), 'MISS'); assert.equal(seenKiwiKey, 'rahasia-kiwi');
  assert.equal((await r.json()).totalEras, 1);
});
test('lingo: hanya parameter yang diizinkan yang diteruskan', async () => {
  const r = await get('/api/integrasi/lingo/cities?q=bandung&ui=id&limit=5&hack=1'); const j = await r.json();
  assert.equal(seenLingoKey, 'rahasia-lingo'); assert.ok(j.url.includes('q=bandung')); assert.ok(!j.url.includes('hack'));
});
test('cache: permintaan kedua dalam masa segar tidak memanggil mitra', async () => {
  await get('/api/integrasi/history/learning-path'); const r = await get('/api/integrasi/history/learning-path');
  assert.equal(r.headers.get('x-cache'), 'HIT'); assert.equal(kiwiCalls, 1);
});
test('mitra mati dan ada cache -> data basi (STALE), bukan galat', async () => {
  await get('/api/integrasi/history/learning-path'); await new Promise((r) => setTimeout(r, 250)); kiwiUp = false;
  const r = await get('/api/integrasi/history/learning-path'); assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-cache'), 'STALE'); assert.equal((await r.json()).totalEras, 1);
  assert.equal(kiwiCalls, 1 + 2); // 1 sukses + 2 percobaan (retry) yang gagal
});
test('mitra mati dan tidak ada cache -> 502 dengan pesan jelas', async () => {
  kiwiUp = false; const r = await get('/api/integrasi/history/learning-path'); const j = await r.json();
  assert.equal(r.status, 502); assert.equal(j.code, 'PARTNER_DOWN'); assert.match(j.error, /tidak tersedia/);
});
test('mitra menggantung -> timeout lalu 502, layanan tidak ikut menggantung', async () => {
  kiwiMode = 'slow'; const t = Date.now(); const r = await get('/api/integrasi/history/learning-path');
  assert.equal(r.status, 502); assert.ok(Date.now() - t < 2000);
});
test('404 dari mitra diteruskan apa adanya (kota tidak ditemukan)', async () => {
  const r = await get('/api/integrasi/lingo/cities/XX/phrasebook?ui=id'); assert.equal(r.status, 404);
});
test('jalur di luar daftar ditolak dan non-GET ditolak', async () => {
  assert.equal((await get('/api/integrasi/lingo/users')).status, 404);
  assert.equal((await fetch(url(svc) + '/api/integrasi/lingo/cities', { method: 'POST', headers: { Authorization: 'Bearer GOOD' } })).status, 405);
});
test('status mitra terbuka dan melaporkan mitra mati', async () => {
  kiwiUp = false; const j = await (await get('/api/integrasi/status', null)).json();
  assert.equal(j.partners.find((p) => p.partner === 'kiwi').up, false); assert.equal(j.partners.find((p) => p.partner === 'lingogo').up, true);
});
test('log pemanggilan tersedia dan tidak memuat kunci mitra', async () => {
  await get('/api/integrasi/history/learning-path'); const t = await (await get('/api/integrasi/log')).text();
  assert.ok(t.includes('"partner":"kiwi"')); assert.ok(!t.includes('rahasia-kiwi'));
});
