'use strict';
// Código de Transport.html (módulo compartilhado de comunicação) para os testes que executam os clientes em vm.
const fs = require('node:fs');
const path = require('node:path');
module.exports = fs.readFileSync(path.join(__dirname, '..', '..', 'Transport.html'), 'utf8').replace(/<\/?script[^>]*>/gi, '');
