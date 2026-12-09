// Layanan gabungan "Kelas Bahasa Wisata".
// Menggabungkan tiga sumber menjadi satu paket belajar untuk satu kota:
//   - LingoGo  : buku frasa kota (wajib)       -> materi teks + soal kuis pilihan ganda
//   - Edvanta  : kelas yang relevan (opsional) -> rekomendasi kelas mentor
//   - Kiwi     : bab sejarah yang menyebut kota/provinsi (opsional) -> konteks budaya
// Fungsi di berkas ini murni (tanpa jaringan) supaya mudah diuji.

const str = (v) => (v === null || v === undefined ? '' : String(v)).trim();

// Hash sederhana agar urutan pilihan jawaban selalu sama untuk frasa yang sama (hasil bisa di-cache dan diuji).
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function shuffled(items, seed) {
  const a = items.slice(); let x = seed || 1;
  for (let i = a.length - 1; i > 0; i--) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    const j = x % (i + 1); [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Ambil semua frasa dari respons buku frasa LingoGo dalam bentuk datar.
function flattenPhrases(book) {
  const cats = Array.isArray(book && book.categories) ? book.categories : [];
  const out = [];
  for (const c of cats) {
    for (const p of Array.isArray(c.phrases) ? c.phrases : []) {
      const text = str(p.text); const meaning = str(p.meaning && p.meaning.text);
      if (!text || !meaning) continue;
      out.push({ key: str(p.key) || text, category: str(c.name), text, meaning,
        pronunciation: str(p.pronunciation && p.pronunciation.guide) });
    }
  }
  return out;
}

// Materi teks untuk satu pelajaran Edvanta (dipakai mentor saat mengimpor).
function buildMateri(book, phrases) {
  const city = str(book.city && book.city.name); const lang = str(book.language && book.language.name);
  const lines = [`Frasa penting bahasa ${lang} untuk wisatawan di ${city}.`, ''];
  let lastCat = null;
  for (const p of phrases) {
    if (p.category !== lastCat) { lines.push('', `${p.category}`); lastCat = p.category; }
    lines.push(`- ${p.text}${p.pronunciation ? ` (dibaca: ${p.pronunciation})` : ''}: ${p.meaning}`);
  }
  lines.push('', 'Sumber frasa: LingoGo.');
  return { title: `Frasa wisata ${city} (${lang})`, content: lines.join('\n').replace(/\n{3,}/g, '\n\n') };
}

// Soal pilihan ganda: "Apa arti <frasa>?" dengan 1 jawaban benar dan hingga 3 pengecoh dari frasa lain.
// Formatnya sama dengan koleksi quizzes Edvanta: { question, options, answer }.
function buildQuiz(book, phrases, count = 5) {
  const lang = str(book.language && book.language.name);
  const meanings = [...new Set(phrases.map((p) => p.meaning))];
  if (meanings.length < 2) return { title: `Kuis frasa ${lang}`, passing_score: 60, questions: [] };
  const picked = shuffled(phrases, hash(str(book.city && book.city.code) + lang)).slice(0, Math.max(1, Math.min(count, 10)));
  const questions = picked.map((p) => {
    const sameCat = meanings.filter((m) => m !== p.meaning && phrases.some((q) => q.meaning === m && q.category === p.category));
    const others = meanings.filter((m) => m !== p.meaning && !sameCat.includes(m));
    const distractors = shuffled([...sameCat, ...others], hash(p.key)).slice(0, 3);
    const options = shuffled([p.meaning, ...distractors], hash(p.key + 'opsi'));
    return { question: `Apa arti "${p.text}" dalam bahasa ${lang}?`, options, answer: options.indexOf(p.meaning) };
  });
  return { title: `Kuis frasa ${lang}`, passing_score: 60, questions };
}

// Kata kunci untuk mencari kelas Edvanta yang relevan.
function keywords(book) {
  const k = [str(book.city && book.city.name), str(book.city && book.city.province && book.city.province.name),
    str(book.language && book.language.name)];
  return [...new Set(k.filter((x) => x.length >= 3))];
}

// Filter PocketBase: judul, deskripsi, atau kategori kelas memuat salah satu kata kunci.
function classFilter(words) {
  const safe = words.map((w) => w.replace(/['"\\]/g, ''));
  return safe.map((w) => `title~'${w}' || description~'${w}' || category~'${w}'`).join(' || ');
}

// Bab sejarah Kiwi yang menyebut kota atau provinsi pada judul/ringkasannya.
function relatedHistory(path, book, limit = 5) {
  const words = [str(book.city && book.city.name), str(book.city && book.city.province && book.city.province.name)]
    .filter((w) => w.length >= 3).map((w) => w.toLowerCase());
  const out = [];
  for (const era of Array.isArray(path && path.data) ? path.data : []) {
    for (const ch of Array.isArray(era.chapters) ? era.chapters : []) {
      const hay = `${str(ch.title)} ${str(ch.summary)}`.toLowerCase();
      if (words.some((w) => hay.includes(w))) out.push({ era: str(era.title || era.name), step: ch.step, title: str(ch.title), videoUrl: ch.videoUrl || null });
    }
  }
  return out.slice(0, limit);
}

function mapClasses(json) {
  const items = Array.isArray(json && json.items) ? json.items : [];
  return items.slice(0, 5).map((c) => ({ id: str(c.id), title: str(c.title), category: str(c.category),
    mentor: str(c.expand && c.expand.mentor && c.expand.mentor.name) }));
}

module.exports = { flattenPhrases, buildMateri, buildQuiz, keywords, classFilter, relatedHistory, mapClasses };
