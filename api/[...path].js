// Titik masuk Vercel: semua jalur /api/* diarahkan ke handler yang sama.
const { handler } = require('../lib');
module.exports = (req, res) => handler(req, res);
