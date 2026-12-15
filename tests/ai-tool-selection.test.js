const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function tools() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'AiTools.gs'), 'utf8') + '\nthis.AiTools = AiTools;', context);
  return context.AiTools;
}
const names = (list) => list.map(d => d.function.name);

test('tool offering follows the message while core booking tools are always present', () => {
  const AiTools = tools();
  const ctx = {authenticated: true};
  const all = AiTools.definitions(ctx);
  const simple = AiTools.definitions(ctx, 'Tem horário amanhã?');
  for (const core of ['consultar_disponibilidade', 'consultar_servicos', 'consultar_profissionais', 'selecionar_profissional', 'preparar_agendamento'])
    assert.ok(names(simple).includes(core), core);
  assert.equal(names(simple).includes('preparar_cancelamento'), false);
  assert.ok(JSON.stringify(simple).length < JSON.stringify(all).length * 0.6);

  assert.ok(names(AiTools.definitions(ctx, 'quero cancelar')).includes('preparar_cancelamento'));
  assert.ok(names(AiTools.definitions(ctx, 'Onde fica?')).includes('consultar_localizacao'));
  assert.ok(names(AiTools.definitions(ctx, 'qual o whatsapp?')).includes('consultar_contato'));
  // A short confirmation with a pending proposal keeps every tool available.
  assert.equal(AiTools.definitions({authenticated: true, pending: {}}, 'pode').length, all.length + 1 - 0);
  // Unauthenticated users never get the private reviews tool, whatever they ask.
  assert.equal(names(AiTools.definitions({authenticated: false}, 'minhas avaliações')).includes('consultar_avaliacoes_cliente'), false);
  // Schema validation knows the whole catalog; the assistant loop (AiAssistent.converse) additionally refuses tools that were not offered.
  assert.deepEqual(JSON.stringify(AiTools.validate('consultar_regras', {})), '{}');
});
