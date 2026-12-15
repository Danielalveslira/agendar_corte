// Gera o pacote do projeto COMPLETO para levar ao computador pessoal (um .zip + hash), sem credenciais.
//   npm run pacote:transferencia
// Entra: backend (.gs), frontend tradicional (.html), frontend PWA (frontend/), Worker (worker/), wrangler.jsonc, scripts, testes,
//        documentação, package.json + package-lock.json, .github, .claspignore/.gitignore/.dev.vars.example, README.md.
// Fica de fora (scripts/pacote-regras.mjs): node_modules, dist*, .wrangler*, .dev.vars*, .clasp.json, .clasprc.json, segredos*.json,
//        .env*, *.log, chaves/certificados, capturas de teste, backups/ e a pasta pacotes/ (regenere com npm run pacote:apps-script).
// Nome FIXO (agenda-de-cortes-transferencia.zip): cada geração substitui a anterior; zips/hashes antigos de pacotes/ são removidos para a pasta não crescer.
// Depois de criar, abre o zip numa pasta temporária e confere: nada excluído entrou, nenhum padrão de segredo aparece, contagem confere.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { excluidoDaTransferencia, padroesDeSegredo } from './pacote-regras.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'pacotes');
const zip = path.join(outDir, 'agenda-de-cortes-transferencia.zip');
const tarBin = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'; // bsdtar sabe criar .zip

function walk(dir, rel = '') {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + entry.name : entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) { if (!excluidoDaTransferencia(r + '/x')) result.push(...walk(path.join(dir, entry.name), r)); }
    else if (!excluidoDaTransferencia(r)) result.push(r);
  }
  return result;
}

const files = walk(root).sort();
const isText = f => /\.(gs|html|css|js|mjs|json|jsonc|md|txt|yml|yaml|svg|webmanifest|example|gitignore|claspignore)$/i.test(f) || !path.extname(f);
const scanProblems = [];
for (const f of files) if (isText(f)) { const found = padroesDeSegredo(fs.readFileSync(path.join(root, f), 'utf8'), f); if (found.length) scanProblems.push(f + ': ' + found.join(', ')); }
if (scanProblems.length) { console.error('Pacote NÃO gerado — possível segredo em:\n - ' + scanProblems.join('\n - ')); process.exit(1); }

fs.mkdirSync(outDir, { recursive: true });
for (const old of fs.readdirSync(outDir)) if (/^agenda-de-cortes-transferencia.*\.(zip|sha256)$/.test(old)) fs.rmSync(path.join(outDir, old), { force: true });   // versões antigas (nome com data) e hash antigo
const listFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-pacote-')), 'lista.txt');
fs.writeFileSync(listFile, files.join('\n') + '\n');
const made = spawnSync(tarBin, ['-a', '-cf', zip, '-C', root, '-T', listFile], { encoding: 'utf8', windowsHide: true });
fs.rmSync(path.dirname(listFile), { recursive: true, force: true });
if (made.status !== 0) { console.error('Falha ao criar o zip: ' + String(made.stderr || '').split(/\r?\n/)[0]); process.exit(1); }

// Verificação: abre o zip em pasta temporária e reconfere tudo.
const check = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-verifica-'));
try {
  const ex = spawnSync(tarBin, ['-xf', zip, '-C', check], { encoding: 'utf8', windowsHide: true });
  if (ex.status !== 0) throw new Error('não consegui abrir o zip criado');
  const inside = walkAll(check);
  const bad = inside.filter(excluidoDaTransferencia);
  if (bad.length) throw new Error('entrou item proibido: ' + bad.slice(0, 5).join(', '));
  if (inside.length !== files.length) throw new Error('contagem diferente (' + inside.length + ' no zip, ' + files.length + ' esperados)');
  for (const f of inside) if (isText(f) && padroesDeSegredo(fs.readFileSync(path.join(check, f), 'utf8'), f).length) throw new Error('padrão de segredo em ' + f);
  for (const must of ['package.json', 'package-lock.json', 'wrangler.jsonc', 'Code.gs', 'ApiGateway.gs', 'frontend/sw.js', 'worker/index.mjs', 'scripts/deploy.mjs', 'docs/GUIA_PUBLICACAO_PRODUCAO.md', 'README.md', '.claspignore']) if (!inside.includes(must)) throw new Error('faltou ' + must);
} catch (e) { console.error('Pacote REPROVADO na verificação: ' + e.message); fs.rmSync(zip, { force: true }); process.exit(1); }
finally { fs.rmSync(check, { recursive: true, force: true }); }

function walkAll(dir, rel = '') { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walkAll(path.join(dir, e.name), rel ? rel + '/' + e.name : e.name) : [rel ? rel + '/' + e.name : e.name]); }

const hash = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
fs.writeFileSync(zip.replace(/\.zip$/, '.sha256'), hash + '  ' + path.basename(zip) + '\n');
const mb = (fs.statSync(zip).size / 1048576).toFixed(1);
console.log('✔ ' + zip + '\n  ' + files.length + ' arquivos, ' + mb + ' MB · SHA-256 em agenda-de-cortes-transferencia.sha256');
console.log('  Verificado: sem node_modules/dist/.wrangler/.dev.vars/.clasp*/segredos; nenhum padrão de credencial no conteúdo.');
