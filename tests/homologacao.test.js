const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/harness');

const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'Announcements.gs', 'EditorTools.gs', 'Homologacao.gs'];
function world(props) {
  const h = createHarness({ files: FILES });
  // Executa como o proprietário no editor (ativa = efetiva): é o único contexto em que as funções homologacao* rodam.
  h.run("this.Session = { getActiveUser: () => ({ getEmail: () => 'dono@example.test' }), getEffectiveUser: () => ({ getEmail: () => 'dono@example.test' }) };");
  h.run('this.api = {DB, Homologacao, homologacaoFormulas, homologacaoMigracao, homologacaoLimpar};');
  for (const [k, v] of Object.entries(props || {})) h.run(`PropertiesService.getScriptProperties().setProperty(${JSON.stringify(k)}, ${JSON.stringify(v)});`);
  return h;
}

test('Homologacao: sem APP_ENVIRONMENT=homologacao recusa e não toca na planilha', () => {
  const h = world({});
  for (const fn of ['homologacaoFormulas', 'homologacaoMigracao', 'homologacaoLimpar']) {
    assert.throws(() => h.context.api[fn](), e => e.code === 'HOMOLOGATION_REFUSED', fn);
  }
  assert.equal(h.context.api.DB.getSpreadsheet().getSheets().length, 0, 'nenhuma aba criada');
});

test('Homologacao: ambiente certo mas sem HOMOLOGATION_SPREADSHEET_ID, ou com ID diferente da planilha em uso, também recusa', () => {
  assert.throws(() => world({ APP_ENVIRONMENT: 'homologacao' }).context.api.homologacaoMigracao(), e => e.code === 'HOMOLOGATION_REFUSED' && /HOMOLOGATION_SPREADSHEET_ID/.test(e.message));
  assert.throws(() => world({ APP_ENVIRONMENT: 'homologacao', HOMOLOGATION_SPREADSHEET_ID: 'outra_planilha' }).context.api.homologacaoMigracao(), e => e.code === 'HOMOLOGATION_REFUSED' && /não é a planilha de teste/.test(e.message));
  assert.throws(() => world({ APP_ENVIRONMENT: 'producao', HOMOLOGATION_SPREADSHEET_ID: 'sheet_simplification_test' }).context.api.homologacaoFormulas(), e => e.code === 'HOMOLOGATION_REFUSED');
});

test('Homologacao: com a trava satisfeita a migração é aditiva, repetível e a limpeza só remove abas temporárias (simulado em Node)', () => {
  const h = world({ APP_ENVIRONMENT: 'homologacao', HOMOLOGATION_SPREADSHEET_ID: 'sheet_simplification_test' });
  const api = h.context.api;
  const first = JSON.parse(JSON.stringify(api.homologacaoMigracao()));
  assert.ok(first.abas_criadas.includes('ANNOUNCEMENTS'));
  assert.deepEqual(first.abas_existentes_alteradas, []);
  assert.equal(first.segunda_execucao_identica, true);
  assert.equal(first.abas_de_comunicados.every(a => a.existe), true);
  const again = JSON.parse(JSON.stringify(api.homologacaoMigracao()));
  assert.deepEqual(again.abas_criadas, [], 'repetir não cria nada');
  assert.deepEqual(JSON.parse(JSON.stringify(api.homologacaoLimpar().removidas)), [], 'sem abas temporárias, nada é removido (abas de negócio intactas)');
  assert.ok(api.DB.getSpreadsheet().getSheetByName('ANNOUNCEMENTS'));
});
