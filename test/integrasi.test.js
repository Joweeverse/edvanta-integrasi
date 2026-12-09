const test = require('node:test'); const assert = require('node:assert');
const http = require('node:http');

const ph = (key, text, meaning) => ({ key, text, pronunciation: { guide: text.toLowerCase() }, meaning: { lang: 'id', text: meaning } });
const BOOK = { city: { code: '3578', name: 'Surabaya', province: { code: '35', name: 'Jawa Timur' } },
  language: { code: 'jv_ID', name: 'Jawa', native_name: 'Basa Jawa' },
  categories: [
    { code: 'greeting', name: 'Salam', phrases: [ph('g1', 'Sugeng enjing', 'Selamat pagi'), ph('g2', 'Matur nuwun', 'Terima kasih'), ph('g3', 'Nuwun sewu', 'Permisi')] },
    { code: 'food', name: 'Makanan', phrases: [ph('f1', 'Pinten regine?', 'Berapa harganya?'), ph('f2', 'Enak tenan', 'Enak sekali'), ph('f3', 'Ngombe', 'Minum')] }] };

const listen = (h) => new Promise((r) => { const s = http.createServer(h); s.listen(0, () => r(s)); });
const url = (s) => `http://127.0.0.1:${s.address().port}`;

let edvantaMode = 'ok', classesMode = 'ok', lastClassesUrl = null, kiwiUp = true, lingoUp = true, kiwiCalls = 0, lingoCalls = 0, seenKiwiKey = null, seenLingoKey = null, kiwiMode = 'ok';
let edvanta, kiwi, lingo, svc, lib;

test.before(async () => {
  edvanta = await listen((req, res) => {
    if (edvantaMode === 'tunnel-down') { res.writeHead(530); return res.end('error 1033'); }
    if (req.url === '/api/auth/auth-refresh' && req.headers.authorization === 'Bearer GOOD') { res.writeHead(200); return res.end('{}'); }
    if (req.url.startsWith('/api/classes')) {
      lastClassesUrl = decodeURIComponent(req.url);
      if (classesMode === 'down') { res.writeHead(502); return res.end('{}'); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ items: [{ id: 'k1', title: 'Bahasa Jawa untuk Pemula', category: 'Bahasa', expand: { mentor: { name: 'Bu Sari' } } }] }));
    }
    res.writeHead(401); res.end('{}');
  });
  kiwi = await listen((req, res) => {
    if (req.url === '/api/health') { res.writeHead(kiwiUp ? 200 : 503); return res.end('{}'); }
    kiwiCalls++; seenKiwiKey = req.headers['x-api-key'];
    if (!kiwiUp) { res.writeHead(503); return res.end('{}'); }
    if (kiwiMode === 'slow') return; // tidak pernah membalas -> timeout
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ totalEras: 1, data: [{ id: 1, title: 'Kerajaan Hindu-Buddha', chapters: [
      { id: 1, step: 1, title: 'Majapahit', summary: 'Pusat kerajaan di Jawa Timur', videoUrl: 'https://youtu.be/x' },
      { id: 2, step: 2, title: 'Kutai', summary: 'Kalimantan Timur' }] }] }));
  });
  lingo = await listen((req, res) => {
    if (req.url === '/api/health') { res.writeHead(200); return res.end('{}'); }
    lingoCalls++; seenLingoKey = req.headers['x-api-key'];
    if (!lingoUp) { res.writeHead(503); return res.end('{}'); }
    if (req.url.startsWith('/api/cities/3578/phrasebook')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(BOOK)); }
    if (req.url.startsWith('/api/cities/XX/')) { res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"detail":"tidak ada"}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ url: req.url }));
  });
  process.env.EDVANTA_BASE = url(edvanta); process.env.KIWI_BASE = url(kiwi); process.env.LINGO_BASE = url(lingo);
  process.env.KIWI_API_KEY = 'rahasia-kiwi'; process.env.LINGO_API_KEY = 'rahasia-lingo';
  process.env.TIMEOUT_MS = '300'; process.env.RETRIES = '1'; process.env.FRESH_MS = '200'; process.env.STALE_MS = '60000';
  lib = require('../lib'); svc = await listen(lib.handler);
});
test.after(() => [edvanta, kiwi, lingo, svc].forEach((s) => s.close()));
test.beforeEach(() => { lib._reset(); edvantaMode = 'ok'; classesMode = 'ok'; lastClassesUrl = null; delete process.env.BUDGET_MS; kiwiUp = true; lingoUp = true; kiwiMode = 'ok'; kiwiCalls = 0; lingoCalls = 0; });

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

test('STB/tunnel Edvanta mati saat cek token -> 503 EDVANTA_DOWN, bukan 401', async () => {
  edvantaMode = 'tunnel-down';
  const r = await get('/api/integrasi/history/learning-path'); const j = await r.json();
  assert.equal(r.status, 503); assert.equal(j.code, 'EDVANTA_DOWN');
});
test('Edvanta tidak terjangkau sama sekali -> 503 EDVANTA_DOWN', async () => {
  const asli = process.env.EDVANTA_BASE; process.env.EDVANTA_BASE = 'http://127.0.0.1:1';
  try { assert.equal((await get('/api/integrasi/history/learning-path')).status, 503); }
  finally { process.env.EDVANTA_BASE = asli; }
});
test('batas waktu total dipatuhi: retry dilewati bila sisa waktu tidak cukup', async () => {
  kiwiMode = 'slow'; process.env.BUDGET_MS = '600';
  const t = Date.now(); const r = await get('/api/integrasi/history/learning-path');
  assert.equal(r.status, 502); assert.equal(kiwiCalls, 1); assert.ok(Date.now() - t < 900);
});

test('kelas-wisata: menggabungkan LingoGo, Edvanta, dan Kiwi', async () => {
  const r = await get('/api/integrasi/kelas-wisata/3578?soal=4'); const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.kota.name, 'Surabaya'); assert.equal(j.jumlahFrasa, 6);
  assert.match(j.materi.content, /Sugeng enjing/); assert.match(j.materi.content, /Sumber frasa: LingoGo/);
  assert.equal(j.kuis.questions.length, 4);
  for (const q of j.kuis.questions) {
    assert.ok(q.options.length >= 2 && q.options.length <= 4);
    assert.ok(q.answer >= 0 && q.answer < q.options.length);
    assert.equal(new Set(q.options).size, q.options.length); // tidak ada pilihan ganda yang sama
  }
  assert.equal(j.kelasTerkait[0].title, 'Bahasa Jawa untuk Pemula'); assert.equal(j.kelasTerkait[0].mentor, 'Bu Sari');
  assert.deepEqual(j.sejarahTerkait.map((h) => h.title), ['Majapahit']); // menyebut Jawa Timur
  assert.equal(j.sumber.edvanta, 'ok'); assert.equal(seenLingoKey, 'rahasia-lingo');
  assert.match(lastClassesUrl, /title~'Surabaya'/);
});
test('kelas-wisata: jawaban kuis sesuai arti frasa dan hasilnya stabil', async () => {
  const a = await (await get('/api/integrasi/kelas-wisata/3578')).json();
  const arti = { 'Sugeng enjing': 'Selamat pagi', 'Matur nuwun': 'Terima kasih', 'Nuwun sewu': 'Permisi', 'Pinten regine?': 'Berapa harganya?', 'Enak tenan': 'Enak sekali', Ngombe: 'Minum' };
  for (const q of a.kuis.questions) { const frasa = /"(.+)"/.exec(q.question)[1]; assert.equal(q.options[q.answer], arti[frasa]); }
  lib._reset(); const b = await (await get('/api/integrasi/kelas-wisata/3578')).json();
  assert.deepEqual(a.kuis, b.kuis);
});
test('kelas-wisata: Edvanta dan Kiwi gagal -> paket tetap dibuat dari LingoGo', async () => {
  classesMode = 'down'; kiwiUp = false;
  const r = await get('/api/integrasi/kelas-wisata/3578'); const j = await r.json();
  assert.equal(r.status, 200); assert.ok(j.kuis.questions.length > 0);
  assert.deepEqual(j.kelasTerkait, []); assert.deepEqual(j.sejarahTerkait, []);
  assert.equal(j.sumber.kiwi, 'gagal'); assert.match(j.sumber.edvanta, /gagal/);
});
test('kelas-wisata: LingoGo mati tanpa cache -> 502, kota tidak ada -> 404', async () => {
  assert.equal((await get('/api/integrasi/kelas-wisata/XX')).status, 404);
  lingoUp = false; const r = await get('/api/integrasi/kelas-wisata/3578');
  assert.equal(r.status, 502); assert.equal((await r.json()).partner, 'lingo');
});
test('kelas-wisata: butuh login', async () => {
  assert.equal((await get('/api/integrasi/kelas-wisata/3578', null)).status, 401);
});
