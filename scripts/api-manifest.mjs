/**
 * Manifesto das operações da API: fonte ÚNICA das listas de permissão do Worker (worker/operations.generated.mjs) e do gateway do
 * Apps Script (ApiOperations.gs). Derivado de Code.gs (funções `apiXxx`) + regras de classificação abaixo. Nada é executado por nome
 * vindo do cliente: só entra aqui o que existe em Code.gs; o teste `pwa-api-manifest` falha se os arquivos gerados estiverem defasados.
 *
 * Uso: node scripts/api-manifest.mjs          → regrava os arquivos gerados
 *      node scripts/api-manifest.mjs --check  → só confere (código de saída 1 se defasado)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Leituras sem efeito colateral (podem ser repetidas com segurança em falha de transporte). */
const READ_ADMIN = /^apiAdmin(Overview|Accounts|UserSummary|UserSection|EngagementOverview|EngagementDiagnostics|LoyaltyPreview|LoyaltyDetail|Detail|Financial|Audit|Insights|Settings|Diagnostics|NotificationsOverview|NotificationsHistory|NotificationsIssues|NotificationsPreview|AiUsage|Reviews|ReviewHistory|Advertising|Announcements|Announcement|AnnouncementRecipients|GetOperation)$/;
/** Rotas que emitem credencial de sessão: o Worker guarda o valor em cookie HttpOnly e NUNCA o devolve ao navegador. */
const ISSUES = { apiLogin: ['authToken'], apiVerifyEmail: ['authToken'], apiAdminLogin: ['admin_token'] };
const REVOKES = { apiLogout: 'session', apiAdminLogout: 'admin' };
const AUTH_FLOW = new Set(['apiRegister', 'apiVerifyEmail', 'apiResendVerification', 'apiLogin', 'apiRequestPasswordReset', 'apiConfirmPasswordReset', 'apiAdminLogin', 'apiAdminReauth']);
const AI = new Set(['apiAskAiAssistant', 'apiAskAnalytics', 'apiImproveProfileBio', 'apiAdminAskAI']);

export function parseOperations(source) {
  const out = [];
  const re = /^function (api[A-Za-z0-9_]*)\s*\(([^)]*)\)/gm;
  let match;
  while ((match = re.exec(source))) {
    const name = match[1], params = match[2].split(',').map(p => p.trim()).filter(Boolean);
    const read = /^api(Get|Lookup)/.test(name) || READ_ADMIN.test(name);
    const sessionIndex = params.findIndex(p => p === 'authToken' || p === 'token');
    const adminIndex = params.findIndex(p => p === 'adminToken');
    const area = /^apiAdmin/.test(name) ? 'admin' : sessionIndex >= 0 ? 'session' : 'public';
    out.push({
      name, params, area, read,
      session: sessionIndex, admin: adminIndex,
      bucket: AUTH_FLOW.has(name) ? 'auth' : AI.has(name) ? 'ai' : read ? 'read' : 'write',
      issues: ISSUES[name] || null, revokes: REVOKES[name] || null,
      retry: read && !AI.has(name)                       // única classe que o Worker pode repetir sozinho
    });
  }
  return out;
}

export function generate() {
  const code = fs.readFileSync(path.join(ROOT, 'Code.gs'), 'utf8').replace(/\r\n/g, '\n');
  const ops = parseOperations(code);
  const table = Object.fromEntries(ops.map(op => [op.name, { p: op.params.length, s: op.session, a: op.admin, area: op.area, read: op.read, bucket: op.bucket,
    issues: op.issues, revokes: op.revokes, retry: op.retry }]));
  const mjs = '// GERADO por scripts/api-manifest.mjs a partir de Code.gs. Não edite à mão.\n' +
    'export const OPERATIONS = Object.freeze(' + JSON.stringify(table, null, 1).replace(/\n\s*/g, '') + ');\n';
  const gs = '/**\n * ApiOperations.gs — lista explícita das operações que o gateway (ApiGateway.gs) pode executar. GERADO por scripts/api-manifest.mjs\n' +
    ' * a partir de Code.gs; não edite à mão. Cada entrada aponta para uma função apiXxx já existente (nada é resolvido por nome em tempo de execução).\n */\n' +
    'const ApiOperations = (function () {\n  return Object.freeze({\n' +
    ops.map(op => `    ${op.name}: Object.freeze({ run: function () { return ${op.name}.apply(null, arguments); }, params: ${op.params.length}, session: ${op.session}, admin: ${op.admin}, read: ${op.read}, bucket: '${op.bucket}' })`).join(',\n') +
    '\n  });\n})();\n';
  return { ops, mjs, gs };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { mjs, gs, ops } = generate();
  const targets = [[path.join(ROOT, 'worker', 'operations.generated.mjs'), mjs], [path.join(ROOT, 'ApiOperations.gs'), gs]];
  if (process.argv.includes('--check')) {
    const stale = targets.filter(([file, text]) => !fs.existsSync(file) || fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== text).map(([file]) => path.basename(file));
    if (stale.length) { console.error('Defasado: ' + stale.join(', ') + ' — rode `node scripts/api-manifest.mjs`.'); process.exit(1); }
    console.log('Manifesto da API em dia (' + ops.length + ' operações).');
  } else {
    for (const [file, text] of targets) fs.writeFileSync(file, text);
    console.log('Gerado: ' + targets.map(([f]) => path.basename(f)).join(', ') + ' (' + ops.length + ' operações).');
  }
}
