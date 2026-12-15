// Regras compartilhadas pelos empacotadores (scripts/empacotar-*.mjs). Funções puras, testadas em tests/transfer-package.test.js.
// Nunca imprimem valores: só caminhos e o NOME do padrão que casou.

/** Arquivos que o Apps Script usa: .gs e .html da RAIZ do projeto (mesma regra do .claspignore: o resto não vai). */
export const isAppsScriptFile = name => /^[A-Za-z0-9_]+\.(gs|html)$/.test(name);

const SEG = p => p.split('/');
const EXCLUDED_DIRS = new Set(['node_modules', 'dist', 'dist-meta', 'dist-test', '.wrangler', '.wrangler-dry-run', 'pacotes', 'backups', '.git', 'evidence', '.claude']);
const EXCLUDED_FILES = [
  /^\.dev\.vars(\..*)?$/i,            // segredos locais do Worker (o .example é permitido, abaixo)
  /^\.clasp\.json$/i,                 // liga a pasta a um projeto (recriado no computador pessoal)
  /^\.clasprc\.json$/i,               // sessão do clasp
  /^segredos.*\.json$/i, /^secrets.*\.(json|env)$/i, /^\.env(\..*)?$/i,
  /\.(log|tmp|pem|key|p12|pfx)$/i,
  /^npm-debug\.log/i, /^thumbs\.db$/i, /^\.ds_store$/i,
];

/** true = NÃO entra no pacote de transferência. `rel` usa "/" como separador. */
export function excluidoDaTransferencia(rel) {
  const parts = SEG(String(rel).replace(/\\/g, '/'));
  const file = parts[parts.length - 1];
  if (file === '.dev.vars.example') return false;
  if (parts.slice(0, -1).some(p => EXCLUDED_DIRS.has(p))) return true;
  if (parts.length >= 3 && parts[0] === 'tests' && parts[1] === 'browser' && parts[2] === 'evidence') return true;
  return EXCLUDED_FILES.some(re => re.test(file));
}

const SECRET_PATTERNS = [
  ['chave privada', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['segredo de assinatura com valor', /GAS_API_SIGNING_SECRET["']?\s*[:=]\s*["'][A-Za-z0-9_\-+/=]{32,}["']/],
  ['token Cloudflare', /\bcfut_[A-Za-z0-9]{20,}/],
  ['token de acesso Google', /\bya29\.[A-Za-z0-9_-]{20,}/],
  ['refresh token Google', /["']refresh_token["']\s*:\s*["'][A-Za-z0-9_\-/.]{20,}/],
  ['chave de API (sk-)', /\bsk-[A-Za-z0-9_-]{24,}/],
];

/** Nomes dos padrões de segredo encontrados em `text` (nunca o valor). Em tests/ os valores de assinatura são fictícios de propósito (fixtures); os demais padrões valem em todo lugar. */
export function padroesDeSegredo(text, rel = '') {
  const emTeste = String(rel).replace(/\\/g, '/').startsWith('tests/');
  return SECRET_PATTERNS.filter(([name, re]) => !(emTeste && name.startsWith('segredo de assinatura')) && re.test(text)).map(([name]) => name);
}
