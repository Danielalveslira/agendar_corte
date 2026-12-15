/**
 * transfer-package.test.js — pacotes para atualização manual do Apps Script e para levar o projeto ao computador pessoal.
 * Funções puras + conteúdo do pacote do Apps Script. Não cria zip, não toca em Google nem Cloudflare.
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
// Os testes geram pacotes/ para verificá-lo; se a pasta não existia antes, ela some no fim (a árvore do projeto não fica com cópias dos arquivos do Apps Script).
const PACOTES_EXISTIA = fs.existsSync(path.join(ROOT, 'pacotes'));
test.after(() => { if (!PACOTES_EXISTIA) fs.rmSync(path.join(ROOT, 'pacotes'), { recursive: true, force: true }); });
const rules = () => import('../scripts/pacote-regras.mjs');
const unstamp = text => text.replace(/\n*\/\/ agenda-release \w+\nconst AGENDA_RELEASE_\w+ = '\w+';\n?$/, '\n').replace(/\n*<!-- agenda-release:\w+ -->\n?$/, '\n');

test('T01 transferência: nunca leva credenciais, sessões, dependências nem artefatos gerados — mas leva o que é preciso para retomar', async () => {
  const { excluidoDaTransferencia: ex } = await rules();
  for (const bad of ['node_modules/x/index.js', 'dist/index.html', 'dist-meta/m.json', '.wrangler/state/x', '.wrangler-dry-run/a.js', '.dev.vars', '.dev.vars.local', '.clasp.json', '.clasprc.json', 'segredos.json', 'segredos-producao.json', '.env', '.env.local', 'debug.log', 'chave.pem', 'pacotes/apps-script/Code.gs', 'tests/browser/evidence/a.png', '.claude/settings.local.json', 'docs/node_modules/a.js', 'sub/.dev.vars', 'backups/pre-pwa-2026-12-14.tar.gz'])
    assert.equal(ex(bad), true, bad + ' deveria ficar de fora');
  for (const ok of ['Code.gs', 'Index.html', 'ApiGateway.gs', 'frontend/sw.js', 'worker/index.mjs', 'wrangler.jsonc', 'package.json', 'package-lock.json', 'scripts/deploy.mjs', 'tests/api-gateway.test.js', 'docs/GUIA_PUBLICACAO_PRODUCAO.md', '.dev.vars.example', '.claspignore', '.gitignore', '.github/workflows/ci.yml', '.github/workflows/apps-script-publicar.yml', 'README.md', 'scripts/versao-instalada.json'])
    assert.equal(ex(ok), false, ok + ' deveria entrar');
});

test('T02 varredura de segredos: acusa o NOME do padrão (nunca o valor) e ignora texto comum', async () => {
  const { padroesDeSegredo: scan } = await rules();
  const fake = 'A'.repeat(40);
  assert.deepEqual(scan('-----' + 'BEGIN PRIVATE KEY' + '-----\nabc'), ['chave privada']);
  assert.deepEqual(scan('{"GAS_API_SIGNING_SECRET": "' + fake + '"}'), ['segredo de assinatura com valor']);
  assert.deepEqual(scan('token cfut_' + fake), ['token Cloudflare']);
  assert.deepEqual(scan('{"refresh_token":"1//' + fake + '"}'), ['refresh token Google']);
  assert.deepEqual(scan('GAS_API_SIGNING_SECRET é o nome da propriedade; use npm run segredos'), []);
  assert.deepEqual(scan('{"GAS_API_SIGNING_SECRET": "' + fake + '"}', 'tests/x.test.js'), [], 'fixtures de teste usam valores fictícios');
  assert.deepEqual(scan('token cfut_' + fake, 'tests/x.test.js'), ['token Cloudflare'], 'o resto continua valendo em tests/');
  assert.equal(scan(JSON.stringify(fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8'))).length, 0);
});

test('T03 pacote do Apps Script: só .gs/.html da raiz, idêntico ao projeto, com todos os includes resolvidos e sem arquivos do PWA', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'empacotar-apps-script.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const dir = path.join(ROOT, 'pacotes', 'apps-script');
  const names = fs.readdirSync(dir).sort();
  assert.ok(names.length >= 71);
  assert.ok(names.includes('Diagnostico.gs'), 'o pacote leva o verificador de instalação');
  for (const n of names) {
    assert.match(n, /^[A-Za-z0-9_]+\.(gs|html)$/, n + ' não é arquivo de Apps Script');
    if (n === 'Diagnostico.gs') continue;   // gerado, não existe no projeto
    assert.equal(unstamp(fs.readFileSync(path.join(dir, n), 'utf8')).trimEnd(), fs.readFileSync(path.join(ROOT, n), 'utf8').trimEnd(), n + ' difere do projeto (além do carimbo de versão)');
  }
  for (const must of ['Code.gs', 'ApiGateway.gs', 'ApiOperations.gs', 'BackupInventario.gs', 'Transport.html', 'Index.html', 'Scripts.html']) assert.ok(names.includes(must), 'faltou ' + must);
  let includes = 0;
  for (const n of names.filter(x => x.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(dir, n), 'utf8');
    for (const m of html.matchAll(/include_?\(\s*['"]([A-Za-z0-9_]+)['"]\s*\)/g)) { includes++; assert.ok(names.includes(m[1] + '.html'), n + ' inclui ' + m[1] + ', que não está no pacote'); }
  }
  assert.ok(includes >= 20, 'a verificação de includes não pode ser vazia');
  const exclusivePwa = /^(sw\.js|manifest|offline|_headers|index\.mjs|deploy|build|smoke|wrangler)/i;
  assert.equal(names.some(n => exclusivePwa.test(n)), false);
  assert.ok(fs.existsSync(path.join(ROOT, 'pacotes', 'apps-script.sha256.txt')));
});

test('T04 .claspignore e .gitignore cobrem pacotes/, e os scripts npm existem', () => {
  assert.ok(fs.readFileSync(path.join(ROOT, '.claspignore'), 'utf8').includes('pacotes/**'));
  assert.ok(/^pacotes\/$/m.test(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['pacote:apps-script'], 'node scripts/empacotar-apps-script.mjs');
  assert.equal(pkg.scripts['pacote:transferencia'], 'node scripts/empacotar-transferencia.mjs');
});

test('T05 carimbo de versão e verificador: pacote coerente passa; arquivo ausente, antigo ou de outra versão é apontado pelo nome', () => {
  const vm = require('node:vm');
  const dir = path.join(ROOT, 'pacotes', 'apps-script');
  assert.equal(spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'empacotar-apps-script.mjs')], { encoding: 'utf8' }).status, 0);
  const names = fs.readdirSync(dir);
  // todo .gs carimbado continua sendo JavaScript válido
  for (const n of names.filter(x => x.endsWith('.gs'))) assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(dir, n), 'utf8'), { filename: n }), n);
  const stampOf = n => /const AGENDA_RELEASE_\w+ = '(\w+)';/.exec(fs.readFileSync(path.join(dir, n), 'utf8'))[1];
  const own = n => require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(ROOT, n), 'utf8').replace(/\r\n/g, '\n').replace(/\s*$/, '\n')).digest('hex').slice(0, 10);
  // carimbo por arquivo = hash do CONTEÚDO do próprio arquivo: mudar um arquivo não muda o carimbo dos demais (atualização parcial possível)
  for (const n of names.filter(x => x !== 'Diagnostico.gs')) {
    if (n.endsWith('.gs')) assert.equal(stampOf(n), own(n), n + ' com carimbo diferente do hash do conteúdo');
    else assert.ok(fs.readFileSync(path.join(dir, n), 'utf8').trimEnd().endsWith('<!-- agenda-release:' + own(n) + ' -->'), n + ' sem carimbo do conteúdo');
  }
  const diagText = fs.readFileSync(path.join(dir, 'Diagnostico.gs'), 'utf8');
  for (const n of names.filter(x => x !== 'Diagnostico.gs')) assert.ok(diagText.includes('"' + n.replace(/\.(gs|html)$/, '') + '":["' + own(n) + '"'), 'Diagnostico não espera o carimbo certo de ' + n);
  const run = (omit, stale, html) => {
    const logs = [];
    const ctx = vm.createContext({ Logger: { log: t => logs.push(t) }, HtmlService: { createHtmlOutputFromFile: name => { if (!html[name]) throw new Error('x'); return { getContent: () => html[name] }; } } });
    for (const n of names.filter(x => x.endsWith('.gs'))) {
      let text = fs.readFileSync(path.join(dir, n), 'utf8');
      const base = n.slice(0, -3);
      if (omit.includes(base)) continue;
      const line = new RegExp("const AGENDA_RELEASE_" + base + " = '\\w+';");
      const mine = stampOf(n);
      vm.runInContext(line.exec(text)[0].replace(mine, stale[base] || mine), ctx);   // só o carimbo: o restante do arquivo não é o objeto deste teste
      if (base === 'Diagnostico') vm.runInContext(text.replace(/const AGENDA_RELEASE_Diagnostico = '\w+';/, ''), ctx);
    }
    return { result: vm.runInContext('diagnosticoInstalacao_()', ctx), log: logs.join('\n') };
  };
  const htmlOk = Object.fromEntries(names.filter(n => n.endsWith('.html')).map(n => [n.slice(0, -5), fs.readFileSync(path.join(dir, n), 'utf8')]));
  const good = run([], {}, htmlOk);
  assert.equal(good.result.ok, true, good.log); assert.match(good.log, /Instalação coerente/);
  const missing = run(['Reviews'], { Users: 'old1234567' }, Object.assign({}, htmlOk, { ProPanel: '<p>antigo</p>', Transport: undefined }));
  assert.equal(missing.result.ok, false);
  const text = missing.result.problems.join('|');
  assert.match(text, /FALTA ou é de versão muito antiga: Reviews\.gs/);
  assert.match(text, /DESATUALIZADO: Users\.gs/);
  assert.match(text, /DESATUALIZADO: ProPanel\.html/);
  assert.match(text, /FALTA: Transport\.html/);
  assert.equal(missing.result.problems.length, 4, 'só o que realmente está errado é apontado');
});

test('T06 pacote incremental: parte da versão instalada de referência, lista criar/substituir/remover/manter e só inclui o que mudou (mais o Diagnostico.gs)', () => {
  const crypto = require('node:crypto');
  const run = () => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'empacotar-apps-script.mjs')], { encoding: 'utf8' });
  const referenceFile = path.join(ROOT, 'scripts', 'versao-instalada.json');
  const original = fs.readFileSync(referenceFile, 'utf8');
  try {
    const ref = JSON.parse(original);
    const own = n => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, n), 'utf8').replace(/\r\n/g, '\n').replace(/\s*$/, '\n')).digest('hex').slice(0, 10);
    // Referência = exatamente o projeto atual, menos um arquivo "novo", um arquivo "alterado" e um arquivo "removido".
    const names = fs.readdirSync(ROOT).filter(n => /^[A-Za-z0-9_]+\.(gs|html)$/.test(n));
    const synthetic = Object.fromEntries(names.filter(n => n !== 'EditorTools.gs').map(n => [n, { conteudo: own(n), carimbo: own(n) }]));
    synthetic['Auth.gs'] = { conteudo: 'antigo0000', carimbo: 'antigo0000' };
    synthetic['ArquivoRemovido.gs'] = { conteudo: 'x', carimbo: 'x' };
    fs.writeFileSync(referenceFile, JSON.stringify({ conjunto: 'teste', arquivos: synthetic }));
    const r = run(); assert.equal(r.status, 0, r.stderr);
    const text = fs.readFileSync(path.join(ROOT, 'pacotes', 'INSTRUCOES_DE_ATUALIZACAO.txt'), 'utf8');
    assert.match(text, /CRIAR[^\n]*\n\s+- EditorTools\.gs/); assert.match(text, /SUBSTITUIR[\s\S]*- Auth\.gs[\s\S]*- Diagnostico\.gs/); assert.match(text, /REMOVER DO EDITOR[^\n]*\n\s+- ArquivoRemovido\.gs/);
    const inc = fs.readdirSync(path.join(ROOT, 'pacotes', 'atualizacao-incremental')).sort();
    assert.deepEqual(inc, ['Auth.gs', 'Diagnostico.gs', 'EditorTools.gs'], 'só o novo, o alterado e o verificador');
    const full = fs.readdirSync(path.join(ROOT, 'pacotes', 'apps-script'));
    for (const n of inc) assert.equal(fs.readFileSync(path.join(ROOT, 'pacotes', 'atualizacao-incremental', n), 'utf8'), fs.readFileSync(path.join(ROOT, 'pacotes', 'apps-script', n), 'utf8'), n + ' idêntico ao do pacote completo');
    assert.ok(full.length > inc.length);
    // Sem mudança nenhuma desde a referência: não há pasta incremental e as instruções dizem isso.
    fs.writeFileSync(referenceFile, JSON.stringify({ conjunto: 'igual', arquivos: Object.fromEntries(names.map(n => [n, { conteudo: own(n), carimbo: own(n) }])) }));
    assert.equal(run().status, 0);
    assert.equal(fs.existsSync(path.join(ROOT, 'pacotes', 'atualizacao-incremental')), false);
    assert.match(fs.readFileSync(path.join(ROOT, 'pacotes', 'INSTRUCOES_DE_ATUALIZACAO.txt'), 'utf8'), /nada mudou desde a versão instalada/);
    // Sem referência: só o pacote completo, e a instrução manda colar tudo.
    fs.rmSync(referenceFile);
    assert.equal(run().status, 0);
    assert.equal(fs.existsSync(path.join(ROOT, 'pacotes', 'atualizacao-incremental')), false);
    assert.match(fs.readFileSync(path.join(ROOT, 'pacotes', 'INSTRUCOES_DE_ATUALIZACAO.txt'), 'utf8'), /TODOS os arquivos da pasta completa/);
  } finally {
    fs.writeFileSync(referenceFile, original);
    assert.equal(run().status, 0);   // deixa pacotes/ coerente com a referência real
  }
});

test('T07 o diagnóstico aceita o carimbo antigo SÓ dos arquivos cujo conteúdo é idêntico ao da referência instalada', () => {
  const vm = require('node:vm');
  const dir = path.join(ROOT, 'pacotes', 'apps-script');
  assert.equal(spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'empacotar-apps-script.mjs')], { encoding: 'utf8' }).status, 0);
  const ref = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'versao-instalada.json'), 'utf8'));
  const diag = fs.readFileSync(path.join(dir, 'Diagnostico.gs'), 'utf8');
  const legacy = Object.entries(ref.arquivos).filter(([n, v]) => v.carimbo !== v.conteudo && fs.existsSync(path.join(dir, n)));
  assert.ok(legacy.length > 0, 'a referência traz arquivos com carimbo antigo (pacote c5e555faf2)');
  const own = n => require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(ROOT, n), 'utf8').replace(/\r\n/g, '\n').replace(/\s*$/, '\n')).digest('hex').slice(0, 10);
  for (const [n, v] of legacy) {
    const unchanged = v.conteudo === own(n);
    const accepted = new RegExp('"' + n.replace(/\.(gs|html)$/, '') + '":\\[[^\\]]*"' + v.carimbo + '"').test(diag);
    assert.equal(accepted, unchanged, n + (unchanged ? ': conteúdo igual ⇒ carimbo antigo aceito' : ': conteúdo mudou ⇒ carimbo antigo recusado'));
  }
  assert.ok(legacy.some(([n, v]) => v.conteudo !== own(n)), 'há ao menos um arquivo alterado desde a referência (carimbo antigo recusado)');
});
