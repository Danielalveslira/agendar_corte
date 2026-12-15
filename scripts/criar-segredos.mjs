// Cria o arquivo de segredos usado por `npm run deploy:producao`, fora da pasta do projeto, sem que os valores apareçam na tela,
// no chat nem no histórico do terminal.
//
//   npm run segredos                       → modo interativo (digitação oculta)
//   npm run segredos -- --clasp [--implantacao=<início do id>] [--pasta=<pasta com .clasp.json>]
//                                          → descobre a URL /exec da implantação com `clasp deployments` (somente leitura),
//                                            GERA o segredo (crypto.randomBytes) e o COPIA para a área de transferência
//                                            (nada é impresso). Cole-o na propriedade GAS_API_SIGNING_SECRET do Apps Script.
//   npm run segredos -- --copiar           → recopia o segredo já gravado para a área de transferência (para a propriedade do Apps Script)
//   npm run segredos -- --status           → diz se o arquivo existe e se está válido (sem mostrar valores)
//   opções: --id-chave=k1   --sem-copiar (modo --clasp: mostra o segredo UMA vez na tela, como o modo interativo)
//
// Nunca sobrescreve um arquivo existente. Em Windows restringe o arquivo ao usuário atual (icacls).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkSecretsFile } from './deploy-checks.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(os.homedir(), 'agenda-de-cortes-segredos');
const file = path.join(dir, 'segredos.json');
const args = process.argv.slice(2);
const flag = name => args.includes('--' + name);
const opt = name => { const a = args.find(x => x.startsWith('--' + name + '=')); return a ? a.slice(name.length + 3) : ''; };

function restrictAcl(target) { // só o usuário atual lê/grava (Windows); em outros sistemas o modo 0o600 já basta
  if (process.platform !== 'win32') return true;
  const who = spawnSync('whoami', [], { encoding: 'utf8', windowsHide: true }).stdout.trim();
  if (!who) return false;
  const r = spawnSync('icacls', [target, '/inheritance:r', '/grant:r', who + ':(F)'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0;
}

function toClipboard(text) {
  const cmd = process.platform === 'win32' ? ['clip', []] : process.platform === 'darwin' ? ['pbcopy', []] : ['xclip', ['-selection', 'clipboard']];
  const r = spawnSync(cmd[0], cmd[1], { input: text, windowsHide: true, shell: process.platform === 'win32' });
  return r.status === 0;
}

function ask(question, hidden) {
  return new Promise(resolve => {
    process.stdout.write(question);
    const stdin = process.stdin;
    let value = '';
    if (!hidden || !stdin.isTTY) { stdin.setEncoding('utf8'); stdin.once('data', d => { stdin.pause(); resolve(String(d).replace(/\r?\n$/, '')); }); stdin.resume(); return; } // resume(): após um prompt anterior o stdin fica pausado
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    const onData = ch => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') { stdin.setRawMode(false); stdin.pause(); stdin.removeListener('data', onData); process.stdout.write('\n'); resolve(value); return; }
        if (c === '\u0003') { process.stdout.write('\n'); process.exit(1); }
        if (c === '\u007f' || c === '\b') value = value.slice(0, -1); else value += c;
      }
    };
    stdin.on('data', onData);
  });
}

/** URL /exec da implantação do Apps Script, lida de `clasp deployments` (somente leitura). Imprime só prefixos do id. */
function urlFromClasp() {
  const cwd = path.resolve(opt('pasta') || root);
  if (!fs.existsSync(path.join(cwd, '.clasp.json'))) { console.error('Não há .clasp.json em ' + cwd + '. Veja o guia (Parte 5.1) ou use --pasta=<pasta do clone>.'); process.exit(1); }
  const clasp = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'clasp.cmd' : 'clasp');
  const r = spawnSync(clasp, ['deployments'], { cwd, encoding: 'utf8', shell: process.platform === 'win32', windowsHide: true, timeout: 90000 });
  if (r.status !== 0) { console.error('`clasp deployments` falhou (faça `npx clasp login` antes). Detalhe: ' + String(r.stderr || r.stdout || '').split(/\r?\n/).filter(Boolean).slice(-2).join(' | ').replace(/[A-Za-z0-9_-]{25,}/g, '<id>')); process.exit(1); }
  const found = [];
  for (const line of String(r.stdout).split(/\r?\n/)) {
    const m = /([A-Za-z0-9_-]{20,})\s+@(\S+)/.exec(line);
    if (m && m[2] !== 'HEAD') found.push({ id: m[1], version: m[2], text: line.replace(m[1], m[1].slice(0, 6) + '…').trim() });
  }
  if (!found.length) { console.error('Nenhuma implantação versionada (não-HEAD) encontrada. A implantação do aplicativo web precisa existir (guia, Parte 5).'); process.exit(1); }
  const prefix = opt('implantacao');
  const chosen = prefix ? found.filter(d => d.id.startsWith(prefix)) : found;
  if (chosen.length !== 1) {
    console.error(chosen.length ? 'Há mais de uma implantação. Repita com --implantacao=<primeiros caracteres do id>:' : 'Nenhuma implantação começa com esse prefixo. Disponíveis:');
    found.forEach(d => console.error('   ' + d.text));
    process.exit(1);
  }
  console.log('Implantação escolhida: ' + chosen[0].text);
  return 'https://script.google.com/macros/s/' + chosen[0].id + '/exec';
}

function readExisting() { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } }

if (flag('status')) {
  if (!fs.existsSync(file)) { console.log('Arquivo de segredos: NÃO existe (' + file + ').'); process.exit(1); }
  const problems = checkSecretsFile(file, root);
  console.log(problems.length ? 'Arquivo existe, mas tem problemas:\n - ' + problems.join('\n - ') : 'Arquivo existe e está válido (' + file + '). Valores não exibidos.');
  process.exit(problems.length ? 1 : 0);
}

if (flag('copiar')) {
  const data = fs.existsSync(file) ? readExisting() : null;
  if (!data || !data.GAS_API_SIGNING_SECRET) { console.error('Não há segredo gravado em ' + file + '. Rode: npm run segredos'); process.exit(1); }
  if (!toClipboard(data.GAS_API_SIGNING_SECRET)) { console.error('Não consegui usar a área de transferência.'); process.exit(1); }
  console.log('✔ Segredo de assinatura copiado para a área de transferência (não foi exibido).');
  console.log('  Cole em Apps Script → Configurações do projeto → Propriedades do script → GAS_API_SIGNING_SECRET.');
  console.log('  Depois limpe a área de transferência:  Set-Clipboard -Value $null');
  console.log('  Id da chave (propriedade GAS_API_KEY_ID): ' + data.GAS_API_KEY_ID);
  process.exit(0);
}

if (fs.existsSync(file)) { console.error('Já existe ' + file + '. Não sobrescrevo segredos existentes. Use --status para validar ou --copiar para recopiar o segredo.'); process.exit(1); }

const viaClasp = flag('clasp');
const url = viaClasp ? urlFromClasp() : (await ask('URL da implantação do Apps Script (https://script.google.com/macros/s/.../exec) [oculto]: ', true)).trim();
const kid = viaClasp ? (opt('id-chave') || 'k1') : ((await ask('Id da chave [k1]: ', false)).trim() || 'k1');
let secret = viaClasp ? '' : (await ask('Segredo de assinatura (Enter = gerar um aleatório) [oculto]: ', true)).trim();
let generated = false;
if (!secret) { secret = crypto.randomBytes(48).toString('base64url'); generated = true; }
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(file, JSON.stringify({ GAS_API_URL: url, GAS_API_SIGNING_SECRET: secret, GAS_API_KEY_ID: kid }, null, 2), { mode: 0o600 });
const problems = checkSecretsFile(file, root);
if (problems.length) { fs.rmSync(file, { force: true }); console.error('Arquivo NÃO criado:'); problems.forEach(p => console.error(' - ' + p)); process.exit(1); }
const aclOk = restrictAcl(dir) && restrictAcl(file);
console.log('\n✔ Criado: ' + file + '  (fora do projeto' + (aclOk ? '; acesso restrito ao seu usuário' : '; ATENÇÃO: não consegui restringir as permissões, confira o acesso à pasta') + ')');
console.log('Id da chave: ' + kid + '  → propriedade GAS_API_KEY_ID do Apps Script.');
if (generated) {
  if (viaClasp && !flag('sem-copiar') && toClipboard(secret)) {
    console.log('\n✔ Segredo gerado e COPIADO para a área de transferência (não foi exibido). Cole-o agora na propriedade GAS_API_SIGNING_SECRET do Apps Script.');
    console.log('  Para recopiar depois: npm run segredos -- --copiar      Para limpar a área de transferência: Set-Clipboard -Value $null');
  } else {
    console.log('\nSEGREDO GERADO — copie agora para (1) o seu gerenciador de senhas e (2) a propriedade GAS_API_SIGNING_SECRET do Apps Script.');
    console.log('Ele não será mostrado de novo (mas: npm run segredos -- --copiar recopia):\n\n    ' + secret + '\n');
  }
}

process.exit(0); // encerra mesmo com o stdin ainda aberto
