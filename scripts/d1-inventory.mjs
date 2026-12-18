import { readFileSync, writeFileSync } from 'node:fs';
import { OPERATIONS } from '../worker/operations.generated.mjs';

const source = readFileSync(new URL('../Database.gs', import.meta.url), 'utf8');
const schema = source.match(/const SCHEMA = (\{[\s\S]*?\n  \});/);
if (!schema) throw new Error('SCHEMA ausente em Database.gs');
const sheetNames = [...schema[1].matchAll(/^    ([A-Z_]+): \[/gm)].map(match => match[1]);
const operationRows = Object.entries(OPERATIONS).map(([name, spec]) =>
  `| ${name} | ${spec.area} | ${spec.read ? 'leitura' : 'escrita'} | Apps Script → Sheets | ${name === 'apiGetEngagementFeatures' ? 'PARTIAL (D1 local)' : 'LEGACY_GAS'} |`);
const lines = [
  '# Migração Cloudflare D1 — inventário e estado',
  '',
  '> Estado: **incompleta; não publicar**. Gerado a partir do manifesto e de `Database.gs`.',
  '',
  `Branch auditada: limpeza-cloudflare; base: 229127b. ${operationRows.length} operações RPC e ${sheetNames.length} abas.`,
  '',
  '## Arquitetura',
  '',
  'Atual: PWA → Worker BFF → Apps Script → Sheets. Alvo: PWA → Worker → D1. O Worker publicado continua no fluxo atual. O modo `DATA_BACKEND=d1` é local e recusa operações ainda não portadas; não faz fallback para Sheets.',
  '',
  '## Abas persistentes',
  '',
  sheetNames.join(', ') + '.',
  '',
  'Colunas completas e sua ordem estão em `Database.gs:SCHEMA`; esta lista é extraída automaticamente e não inventaria fórmulas externas à aplicação.',
  '',
  '## Matriz de operações',
  '',
  '| Operação | Área | Tipo | Responsável atual | D1 |',
  '|---|---|---|---|---|',
  ...operationRows,
  '',
  'Além das RPCs, `/api/v1/bootstrap` chama `apiGetBootstrap`; `/api/v1/session` e `/api/v1/health` são locais ao Worker.',
  '',
  '## Implementado localmente',
  '',
  '- `migrations/0001_core.sql` e `0002_appointment_states.sql`: base inicial para identidade, sessões, profissionais, serviços, horário, exceções, agendamentos, idempotência, outbox e configurações. Não cobre todas as 29 abas.',
  '- `wrangler.d1.local.jsonc`: D1 isolado para desenvolvimento local, com ID fictício. Não vincula a produção.',
  '- Defaults: fuso America/Sao_Paulo, 45 dias de antecedência, nome Agenda de Cortes; lista de espera e fidelidade desligadas.',
  '- `apiGetEngagementFeatures` possui handler D1 local ligado ao roteador. O smoke HTTP com Wrangler local passou, mas a cobertura de regressão e a integração com os demais módulos ainda faltam; classificação PARTIAL.',
  '- Nenhuma conta ou histórico da planilha foi importado.',
  '',
  '## Bloqueios para a migração completa',
  '',
  '- Portar e testar as 133 operações, autenticação, TOTP, autorização, limites compartilhados, todos os domínios, jobs e integrações externas.',
  '- Completar schema, contratos, índices, fixtures e testes de concorrência com D1 real; mapear cada operação a tabelas, cache e efeitos externos.',
  '- Trocar o roteador apenas depois da cobertura integral. Fallback automático ao Sheets após o corte é proibido.',
  '- Medir carga, custos e quotas reais; nenhuma métrica de produção foi coletada.',
  '',
  '## Verificação e comandos',
  '',
  '- Local: `npx wrangler d1 migrations apply agenda-d1-local --local --config wrangler.d1.local.jsonc`.',
  '- Local: iniciar `wrangler dev` com `wrangler.d1.local.jsonc` e um segredo CSRF sintético; executar `node scripts/d1-smoke.mjs`. Esse teste exige o Worker local na porta 8791.',
  '- Local: `npx wrangler d1 execute agenda-d1-local --local --config wrangler.d1.local.jsonc --command "SELECT name FROM sqlite_master ORDER BY name"`.',
  '- `PRAGMA quick_check` retornou `ok` no Wrangler local. `PRAGMA integrity_check` foi recusado com `SQLITE_AUTH`; usar `quick_check` e `foreign_key_check`.',
  '- Não executar `--remote`, criar D1 remoto ou publicar antes da conclusão e autorização expressa.',
  '',
  '## Publicação e reversão',
  '',
  'Na publicação autorizada: criar banco vazio; aplicar migrações; configurar binding e segredos por canal protegido; provisionar o primeiro Superadmin sem senha fixa e com TOTP; validar todos os módulos; publicar Worker e PWA compatíveis; desligar triggers legados; monitorar D1. Contas de teste antigas não existirão. Antes de dados novos, reversão de código pode ser avaliada; depois de escritas no D1, manter o D1 como fonte e corrigir o código, sem retornar ao Sheets desatualizado.',
  '',
  'Backup: exportar D1 para armazenamento privado e testar restauração em banco separado antes do corte. Nunca versionar exportações com dados pessoais.',
  '',
  '## Quotas de referência',
  '',
  'Cloudflare Free: 5 milhões de linhas lidas/dia, 100 mil escritas/dia, 500 MB/banco e 50 consultas por invocação. Confirmar novamente antes da publicação. Sem telemetria remota, alertas de 70/85/95% e projeções de 100–5.000 usuários/dia permanecem pendentes.',
  ''
];
writeFileSync(new URL('../docs/MIGRACAO_D1.md', import.meta.url), lines.join('\n'));
