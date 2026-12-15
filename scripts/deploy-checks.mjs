// Verificações de segurança da publicação (funções puras, testadas em tests/deploy-config.test.js). Nunca imprimem valores de segredos.
import fs from 'node:fs';
import path from 'node:path';

export const WORKER_NAME = 'agenda-de-cortes';
export const SECRET_NAMES = Object.freeze(['GAS_API_URL', 'GAS_API_SIGNING_SECRET', 'GAS_API_KEY_ID']);

/** Lê wrangler.jsonc (JSON com comentários de linha inteira) sem depender de bibliotecas. */
export function readWranglerConfig(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replace(/^\s*\/\/.*$/gm, '');
  return JSON.parse(text);
}

export function checkWranglerConfig(config) {
  const problems = [];
  if (config.name !== WORKER_NAME) problems.push('wrangler.jsonc: "name" deve ser "' + WORKER_NAME + '" (está "' + config.name + '").');
  if (!/^[0-9a-f]{32}$/.test(String(config.account_id || ''))) problems.push('wrangler.jsonc: falta "account_id" (32 caracteres hexadecimais da SUA conta; veja o guia, passo "Conta correta"). Sem ele a publicação é recusada.');
  if (!config.vars || config.vars.APP_ENVIRONMENT !== 'producao') problems.push('wrangler.jsonc: vars.APP_ENVIRONMENT deve ser "producao".');
  if (config.workers_dev !== true) problems.push('wrangler.jsonc: workers_dev deve ser true (URL workers.dev).');
  if (config.preview_urls !== false) problems.push('wrangler.jsonc: preview_urls deve ser false (sem URLs de pré-visualização públicas).');
  if (!config.assets || config.assets.binding !== 'ASSETS' || !Array.isArray(config.assets.run_worker_first) || !config.assets.run_worker_first.includes('/api/*')) problems.push('wrangler.jsonc: bloco "assets" fora do padrão (binding ASSETS e run_worker_first com /api/*).');
  for (const key of ['routes', 'route', 'triggers']) if (config[key]) problems.push('wrangler.jsonc: "' + key + '" não faz parte desta publicação (domínio próprio/cron não são usados).');
  const required = config.secrets && Array.isArray(config.secrets.required) ? config.secrets.required.slice().sort().join(',') : '';
  if (required !== SECRET_NAMES.slice().sort().join(',')) problems.push('wrangler.jsonc: "secrets.required" deve listar exatamente ' + SECRET_NAMES.join(', ') + ' (impede publicação sem os segredos).');
  for (const name of SECRET_NAMES) if (config.vars && name in config.vars) problems.push('wrangler.jsonc: "' + name + '" é segredo e não pode estar em vars.');
  return problems;
}

/** Frase de confirmação que o responsável precisa digitar: liga o Worker à conta (primeiros 8 caracteres do account_id). */
export function expectedConfirmation(config) { return WORKER_NAME + '@' + String(config.account_id || '').slice(0, 8); }

export function checkSecretsFile(file, projectRoot) {
  const problems = [];
  if (!file) return ['Arquivo de segredos não informado. Crie-o com: npm run segredos'];
  const abs = path.resolve(file), root = path.resolve(projectRoot);
  const rel = path.relative(root, abs);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) problems.push('O arquivo de segredos precisa ficar FORA da pasta do projeto (evita enviá-lo ao Apps Script ou ao Git).');
  if (!fs.existsSync(abs)) return problems.concat('Arquivo de segredos não encontrado.');
  let data;
  try { data = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (_) { return problems.concat('Arquivo de segredos não é um JSON válido.'); }
  const keys = Object.keys(data || {}).sort();
  if (keys.join(',') !== SECRET_NAMES.slice().sort().join(',')) problems.push('O arquivo deve conter exatamente: ' + SECRET_NAMES.join(', ') + '.');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{20,}\/exec$/.test(String(data.GAS_API_URL || ''))) problems.push('GAS_API_URL deve ser a URL da implantação do Apps Script: https://script.google.com/macros/s/<id>/exec');
  if (String(data.GAS_API_SIGNING_SECRET || '').length < 32) problems.push('GAS_API_SIGNING_SECRET precisa ter 32 caracteres ou mais.');
  if (!/^[A-Za-z0-9_-]{1,20}$/.test(String(data.GAS_API_KEY_ID || ''))) problems.push('GAS_API_KEY_ID deve ter de 1 a 20 letras, números, "_" ou "-".');
  return problems;
}
