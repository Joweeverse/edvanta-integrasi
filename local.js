// Jalankan lokal: node local.js  (membaca variabel lingkungan; PORT bawaan 3100)
require('node:http').createServer(require('./lib').handler).listen(process.env.PORT || 3100, () => console.log('integrasi lokal di port', process.env.PORT || 3100));
