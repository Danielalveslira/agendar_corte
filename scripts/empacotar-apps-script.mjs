// Monta a pasta com EXCLUSIVAMENTE os arquivos que o Apps Script usa, para atualização manual pelo editor.
//   npm run pacote:apps-script                       → pacotes/apps-script/ (completo) + pacotes/apps-script.sha256.txt
//                                                       + pacotes/INSTRUCOES_DE_ATUALIZACAO.txt (criar / substituir / remover / manter)
//                                                       + pacotes/atualizacao-incremental/ (só o que mudou desde a versão instalada de referência)
//   npm run pacote:marcar-instalado                  → grava a versão atual como "instalada" (scripts/versao-instalada.json). Rode DEPOIS de colar os arquivos
//                                                       no editor e de a função diagnosticarInstalacao responder "Instalação coerente".
//   npm run pacote:apps-script -- --referencia=<pasta> → grava como referência o conteúdo de uma pasta de pacote antigo (uso raro: semear a referência)
// Cada arquivo do pacote leva um CARIMBO próprio = hash do CONTEÚDO do arquivo: se o arquivo não mudou, o carimbo não muda. O Diagnostico.gs
// traz o carimbo esperado de cada arquivo (e, para arquivos sem mudança, também o carimbo que a instalação de referência tinha). Depois de colar,
// rode diagnosticarInstalacao: ela diz exatamente quais arquivos faltam ou estão defasados. O código-fonte do projeto NÃO recebe carimbo: só as cópias do pacote.
// Só lê o projeto e escreve em pacotes/ (e em scripts/versao-instalada.json com --marcar-instalado). Não fala com Google nem Cloudflare.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAppsScriptFile, padroesDeSegredo } from './pacote-regras.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = path.join(root, 'pacotes');
const out = path.join(outRoot, 'apps-script');
const incrementalDir = path.join(outRoot, 'atualizacao-incremental');
const referenceFile = path.join(root, 'scripts', 'versao-instalada.json');
const argValue = name => ((process.argv.find(a => a.startsWith('--' + name + '=')) || '').slice(name.length + 3));
const markInstalled = process.argv.includes('--marcar-instalado');
const seedFrom = argValue('referencia');

const files = fs.readdirSync(root).filter(n => isAppsScriptFile(n) && fs.statSync(path.join(root, n)).isFile()).sort();
const problems = [];
for (const name of files) { const found = padroesDeSegredo(fs.readFileSync(path.join(root, name), 'utf8')); if (found.length) problems.push(name + ': parece conter ' + found.join(', ')); }
if (problems.length) { console.error('Pacote NÃO gerado:\n - ' + problems.join('\n - ')); process.exit(1); }

const normalized = name => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');
const hash10 = text => crypto.createHash('sha256').update(text.replace(/\s*$/, '\n')).digest('hex').slice(0, 10);
const own = name => hash10(normalized(name));   // carimbo do arquivo = hash do próprio conteúdo
const release = crypto.createHash('sha256').update(files.map(n => n + '\0' + own(n)).join('\0')).digest('hex').slice(0, 10);   // identifica o conjunto
const gsNames = files.filter(n => n.endsWith('.gs')).map(n => n.slice(0, -3)), htmlNames = files.filter(n => n.endsWith('.html')).map(n => n.slice(0, -5));
if (gsNames.some(n => !/^[A-Za-z0-9_]+$/.test(n))) { console.error('Nome de arquivo .gs inválido para carimbo.'); process.exit(1); }

const stampRe = /(?:\/\/ agenda-release |<!-- agenda-release:)([0-9a-f]+)/;
const unstampText = t => t.replace(/\r\n/g, '\n').replace(/\n*\/\/ agenda-release [0-9a-f]+\nconst AGENDA_RELEASE_\w+ = '[0-9a-f]+';\s*$/, '').replace(/\s*<!-- agenda-release:[0-9a-f]+ -->\s*$/, '').replace(/\s*$/, '');

/** Referência = versão que o usuário confirmou ter instalada: por arquivo, o hash do conteúdo e o carimbo que o arquivo tinha no editor. */
function readReference() {
  if (!fs.existsSync(referenceFile)) return null;
  const ref = JSON.parse(fs.readFileSync(referenceFile, 'utf8'));
  return ref && ref.arquivos ? ref : null;
}
function referenceFromFolder(dir) {
  const arquivos = {};
  for (const n of fs.readdirSync(dir).filter(isAppsScriptFile).sort()) {
    if (n === 'Diagnostico.gs') continue;
    const text = fs.readFileSync(path.join(dir, n), 'utf8'), m = stampRe.exec(text);
    arquivos[n] = { conteudo: hash10(unstampText(text)), carimbo: m ? m[1] : '' };
  }
  return arquivos;
}
function writeReference(arquivos, conjunto, descricao) {
  fs.writeFileSync(referenceFile, JSON.stringify({ descricao, conjunto, arquivos }, null, 1) + '\n');
}
if (seedFrom) {
  const dir = path.resolve(seedFrom);
  if (!fs.existsSync(dir)) { console.error('Pasta --referencia não encontrada.'); process.exit(1); }
  const previous = readReference();
  writeReference(referenceFromFolder(dir), path.basename(dir), 'Versão instalada de referência (semeada de uma pasta de pacote antigo).');
  console.log('✔ scripts/versao-instalada.json gravado a partir de ' + dir + (previous ? ' (substituiu a referência anterior)' : '') + '.');
  process.exit(0);
}
if (markInstalled) {
  writeReference(Object.fromEntries(files.map(n => [n, { conteudo: own(n), carimbo: own(n) }])), release, 'Versão instalada de referência: o pacote que você colou e que o diagnosticarInstalacao aprovou.');
  console.log('✔ Referência atualizada: o conjunto ' + release + ' passa a ser a versão instalada. Os próximos pacotes incrementais partem dele.');
}
const reference = readReference();

/** Carimbos aceitos por arquivo: o do conteúdo atual e, se o conteúdo é idêntico ao da referência, o carimbo que a instalação tinha. */
const accepted = name => {
  const list = [own(name)], ref = reference && reference.arquivos[name];
  if (ref && ref.conteudo === own(name) && ref.carimbo && !list.includes(ref.carimbo)) list.push(ref.carimbo);
  return list;
};
const expectedGs = Object.fromEntries(gsNames.map(n => [n, accepted(n + '.gs')])), expectedHtml = Object.fromEntries(htmlNames.map(n => [n, accepted(n + '.html')]));
const diag = `/** Gerado por npm run pacote:apps-script (conjunto ${release}). Somente leitura: confere se TODOS os arquivos colados no editor são os deste pacote (carimbo = hash do conteúdo de cada arquivo). */
function diagnosticoInstalacao_() {
  const RELEASE = '${release}';
  const GS = ${JSON.stringify(expectedGs)};
  const HTML = ${JSON.stringify(expectedHtml)};
  const problems = [];
  Object.keys(GS).forEach(function (name) {
    let found;
    try { found = (0, eval)('AGENDA_RELEASE_' + name); } catch (_) { found = undefined; }
    if (found === undefined) problems.push('FALTA ou é de versão muito antiga: ' + name + '.gs');
    else if (GS[name].indexOf(found) < 0) problems.push('DESATUALIZADO: ' + name + '.gs (versão ' + found + ', esperado ' + GS[name][0] + ')');
  });
  Object.keys(HTML).forEach(function (name) {
    try {
      const html = HtmlService.createHtmlOutputFromFile(name).getContent();
      if (!HTML[name].some(function (stamp) { return html.indexOf('agenda-release:' + stamp) >= 0; })) problems.push('DESATUALIZADO: ' + name + '.html');
    } catch (_) { problems.push('FALTA: ' + name + '.html'); }
  });
  const text = problems.length
    ? 'INSTALAÇÃO INCOMPLETA (conjunto esperado ' + RELEASE + '). Substitua/crie estes arquivos e rode de novo:\\n - ' + problems.join('\\n - ')
    : 'Instalação coerente: ' + (Object.keys(GS).length + 1) + ' arquivos .gs e ' + Object.keys(HTML).length + ' .html do conjunto ' + RELEASE + '.';
  Logger.log(text);
  return { ok: problems.length === 0, release: RELEASE, problems: problems };
}
const AGENDA_RELEASE_Diagnostico = '${release}';   // o próprio verificador: se ele roda, está instalado
`;
fs.mkdirSync(outRoot, { recursive: true });
fs.rmSync(out, { recursive: true, force: true });
fs.rmSync(incrementalDir, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const lines = [];
const stamp = name => name.endsWith('.gs')
  ? fs.readFileSync(path.join(root, name), 'utf8').replace(/\s*$/, '\n') + '\n// agenda-release ' + own(name) + '\nconst AGENDA_RELEASE_' + name.slice(0, -3) + " = '" + own(name) + "';\n"
  : fs.readFileSync(path.join(root, name), 'utf8').replace(/\s*$/, '\n') + '<!-- agenda-release:' + own(name) + ' -->\n';
const shaText = text => crypto.createHash('sha256').update(text).digest('hex');
const stamped = new Map();
for (const name of files) { const text = stamp(name); stamped.set(name, text); fs.writeFileSync(path.join(out, name), text); lines.push(shaText(text) + '  ' + name); }
stamped.set('Diagnostico.gs', diag); fs.writeFileSync(path.join(out, 'Diagnostico.gs'), diag); lines.push(shaText(diag) + '  Diagnostico.gs');
fs.writeFileSync(path.join(outRoot, 'apps-script.sha256.txt'), lines.join('\n') + '\n');
const gs = gsNames.length + 1, html = htmlNames.length, total = files.length + 1;

// Plano de atualização em relação à versão instalada de referência.
let plan = null;
if (reference) {
  const refNames = Object.keys(reference.arquivos);
  const create = files.filter(n => !reference.arquivos[n]);
  const replace = files.filter(n => reference.arquivos[n] && reference.arquivos[n].conteudo !== own(n));
  const remove = refNames.filter(n => !files.includes(n));
  const keep = files.filter(n => reference.arquivos[n] && reference.arquivos[n].conteudo === own(n));
  const changed = create.length + replace.length + remove.length > 0;
  // Diagnostico.gs (gerado) traz os carimbos esperados: sempre é substituído quando algo muda.
  plan = { create, replace: changed ? [...replace, 'Diagnostico.gs'].sort() : [], remove, keep, changed };
  if (changed) {
    fs.mkdirSync(incrementalDir, { recursive: true });
    for (const n of [...plan.create, ...plan.replace]) fs.writeFileSync(path.join(incrementalDir, n), stamped.get(n));
  }
}
const list = names => names.length ? names.map(n => '    - ' + n).join('\n') : '    (nenhum)';
const instructions = [
  'INSTRUÇÕES DE ATUALIZAÇÃO DO APPS SCRIPT — conjunto ' + release,
  '',
  'Pasta completa : pacotes\\apps-script\\   (' + total + ' arquivos: ' + gs + ' .gs + ' + html + ' .html) — é a única pasta de onde se copia.',
  plan && plan.changed ? 'Pasta parcial  : pacotes\\atualizacao-incremental\\   (' + (plan.create.length + plan.replace.length) + ' arquivos: só o que mudou desde a versão instalada de referência ' + reference.conjunto + ')'
    : (plan ? 'Pasta parcial  : não há — nada mudou desde a versão instalada de referência (' + reference.conjunto + ').' : 'Pasta parcial  : indisponível — não há versão instalada de referência (scripts/versao-instalada.json). Use a pasta completa.'),
  'Conferência   : pacotes\\apps-script.sha256.txt (SHA-256 de cada arquivo)',
  '',
  ...(plan ? [
    'O QUE FAZER NO EDITOR (em relação à versão instalada de referência ' + reference.conjunto + '):',
    '  CRIAR (arquivo novo: "+" › Script ou HTML, com o mesmo nome, sem extensão):',
    list(plan.create),
    '  SUBSTITUIR (apague o conteúdo do arquivo existente e cole o novo):',
    list(plan.replace),
    '  REMOVER DO EDITOR (existiam na versão de referência e não existem mais):',
    list(plan.remove),
    '  MANTER SEM ALTERAÇÃO: ' + plan.keep.length + ' arquivos.',
    '',
    'ATENÇÃO: a referência assume que você colou e validou a versão ' + reference.conjunto + '. Se não tem certeza, cole a pasta COMPLETA (mesmos nomes, substituindo tudo).',
  ] : ['Sem versão de referência: crie/substitua TODOS os arquivos da pasta completa.']),
  '',
  'DEPOIS DE COLAR:',
  '  1. No editor, execute a função diagnosticarInstalacao. Ela deve terminar com "Instalação coerente". Se acusar FALTA ou DESATUALIZADO, o nome do arquivo está na mensagem.',
  '  2. Implantar › Gerenciar implantações › editar a implantação existente › Nova versão (mantém a mesma URL).',
  '  3. Só depois de coerente e implantada: npm run pacote:marcar-instalado (grava esta versão como a instalada; os próximos incrementais partem dela).',
  '',
  'LIMITES: o Apps Script não permite que o código liste os arquivos do próprio projeto sem ampliar permissões (API do Apps Script). Por isso o diagnóstico NÃO detecta',
  'arquivos extras esquecidos no editor: compare visualmente a lista de arquivos do editor com apps-script.sha256.txt (os ' + total + ' nomes). appsscript.json (manifesto) não faz parte do pacote: mantenha o do seu projeto.',
  ''
].join('\r\n');
fs.writeFileSync(path.join(outRoot, 'INSTRUCOES_DE_ATUALIZACAO.txt'), instructions);

console.log('✔ ' + out + '\n  ' + total + ' arquivos (' + gs + ' .gs + ' + html + ' .html), versão ' + release + '. Lista de verificação: pacotes\\apps-script.sha256.txt');
if (plan) console.log('  Em relação à referência ' + reference.conjunto + ': criar ' + plan.create.length + ', substituir ' + plan.replace.length + ', remover ' + plan.remove.length + ', manter ' + plan.keep.length + '. Incremental: ' + (plan.changed ? 'pacotes\\atualizacao-incremental' : 'nada a atualizar') + '.');
console.log('  Instruções: pacotes\\INSTRUCOES_DE_ATUALIZACAO.txt. Depois de colar, rode a função diagnosticarInstalacao (docs/ATUALIZACAO_APPS_SCRIPT.md).');
