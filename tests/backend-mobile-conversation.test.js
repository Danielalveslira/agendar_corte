const test = require('node:test');
const assert = require('node:assert/strict');
const {createWorld} = require('./ai-chat-world.js');

const plain = v => JSON.parse(JSON.stringify(v));
const SLOTS = ['09:00', '10:00', '14:00', '19:00'];

test('deterministic path: availability slots are exposed as verifiedSlots with professional and service context', () => {
  const w = createWorld({ai: false});
  const r = w.say('quais horários tem amanhã?');
  assert.ok(r.availability && r.availability.slots.length === 4, r.reply);
  assert.equal(Array.isArray(r.verifiedSlots), true);
  assert.deepEqual(plain(r.verifiedSlots), SLOTS.map(time => ({date: '2026-12-12', time, slug: 'ana', service_id: 'svc_1', service_name: 'Corte'})));
  assert.equal(r.verifiedKind, 'book');
  // The slots come from the availability source, not from the wording of the reply.
  assert.deepEqual(plain(r.verifiedSlots.map(s => [s.date, s.time])), plain(r.availability.slots.map(s => [s.date, s.time])));
});

test('verifiedSlots is capped at 20 entries and old clients still find date/time keys', () => {
  const w = createWorld({ai: false});
  w.data.days = [{date: '2026-12-12', slots: Array.from({length: 30}, (_, i) => ({time: String(7 + Math.floor(i / 2)).padStart(2, '0') + (i % 2 ? ':30' : ':00')}))}];
  const r = w.say('tem horário amanhã?');
  assert.equal(r.verifiedSlots.length, 20);
  assert.ok(r.verifiedSlots.every(s => /^\d{4}-\d{2}-\d{2}$/.test(s.date) && /^\d{2}:\d{2}$/.test(s.time)));
});

test('reschedule conversations flag verifiedKind=reschedule', () => {
  const w = createWorld({ai: false});
  w.data.active = {appointment_id: 'apt_9', appointment_date: '2026-12-20', start_time: '09:00', service_id: 'svc_1', service_name: 'Corte', service_price: 45, revision: 'rev_1',
    professional: {name: 'Ana Souza', slug: 'ana'}};
  const r = w.say('quero remarcar para amanhã');
  assert.ok(r.availability, r.reply);
  assert.equal(r.verifiedKind, 'reschedule');
  assert.equal(r.verifiedSlots.length, 4);
  assert.equal(r.verifiedSlots[0].slug, 'ana');
});

test('AI path: verifiedSlots carries the same enriched contract and only tool-verified slots', () => {
  const w = createWorld();
  w.script.push(w.toolCalls(['consultar_disponibilidade', {date_start: '2026-12-12', date_end: '2026-12-12'}]),
    w.reply('Amanhã tenho horários às 9h, 10h, 14h e 19h.'));
  const r = w.say('tem vaga amanhã para o meu filho?');   // pedido composto: segue para a IA (consultas simples não usam IA)
  assert.equal(r.aiAvailable, true);
  assert.deepEqual(plain(r.verifiedSlots), SLOTS.map(time => ({date: '2026-12-12', time, slug: 'ana', service_id: 'svc_1', service_name: 'Corte'})));
  assert.equal(r.verifiedKind, 'book');
});

test('AI path: invented times in the model text never become slots', () => {
  const w = createWorld();
  w.script.push(w.toolCalls(['consultar_disponibilidade', {date_start: '2026-12-12', date_end: '2026-12-12'}]),
    w.reply('Temos 09:00, 10:00, 14:00 e 19:00. Também 16:30 livre.'));
  const r = w.say('tem vaga amanhã para o meu filho?');
  assert.equal(r.verifiedSlots.some(s => s.time === '16:30'), false);
  assert.ok(r.verifiedSlots.every(s => SLOTS.includes(s.time)));
});

test('AI path without availability returns an empty verifiedSlots array', () => {
  const w = createWorld();
  w.script.push(w.toolCalls(['consultar_servicos', {}]), w.reply('Corte: 30 min, R$ 45,00.'));
  const r = w.say('quais serviços?');
  assert.deepEqual(plain(r.verifiedSlots), []);
  assert.equal(r.verifiedKind, undefined);
});

test('greetings in informal variants are answered as greetings', () => {
  for (const text of ['oi', 'oii', 'oiii', 'Olá', 'olaa', 'opa', 'e aí', 'eai', 'fala', 'salve', 'hey', 'hello', 'Bom dia', 'boa tarde!', 'boa noite', 'oi, tudo bem?', 'bom dia tudo bem', 'Oi!!', 'oi bom dia']) {
    const w = createWorld({ai: false});
    const r = w.say(text);
    assert.equal(r.reply, 'Olá! Como posso ajudar com seu atendimento?', 'greeting: ' + text);
  }
});

test('requests that start with a greeting are not swallowed as pure greetings', () => {
  for (const text of ['oi quero cortar amanhã', 'olá, tem horário amanhã?', 'bom dia, quanto custa o corte', 'oi quero agendar']) {
    const w = createWorld({ai: false});
    const r = w.say(text);
    assert.notEqual(r.reply, 'Olá! Como posso ajudar com seu atendimento?', 'not a greeting: ' + text);
  }
});

test('thanks in informal variants are answered as thanks', () => {
  for (const text of ['obrigado', 'obrigada!', 'Obg', 'brigado', 'valeu', 'vlw', 'agradecido', 'agradecida.', 'muito obrigado', 'muito obrigada', 'valeu demais', 'obrigado, valeu']) {
    const w = createWorld({ai: false});
    const r = w.say(text);
    assert.match(r.reply, /^Por nada!/, 'thanks: ' + text);
  }
  const w = createWorld({ai: false});
  assert.doesNotMatch(w.say('obrigado, quero cortar amanhã').reply, /^Por nada!/);
});

test("notice 'ai_unavailable' marks only the exclusive AI-outage reply", () => {
  const w = createWorld({ai: false});
  const r = w.say('blablabla qualquer coisa');
  assert.match(r.reply, /atendimento por IA está indisponível/);
  assert.equal(r.aiAvailable, false);
  assert.equal(r.notice, 'ai_unavailable');
  // A normal deterministic answer carries no notice.
  const other = createWorld({ai: false});
  assert.equal(other.say('quanto custa o corte?').notice, undefined);
  // With the AI up the generic reply does not carry the flag either.
  const up = createWorld();
  up.script.push(up.reply('Posso ajudar com a agenda.'));
  assert.equal(up.say('blablabla qualquer coisa').notice, undefined);
});

/* ---------- consultas simples: zero chamada de IA ---------- */
for (const [text, check] of [
  ['tem vaga hoje?', r => r.availability && r.availability.slots.length > 0],
  ['amanhã à tarde', r => r.verifiedSlots && r.verifiedSlots.length >= 0 && /amanh|tarde|hor/i.test(r.reply)],
  ['depois das 15h', r => r.availability && r.availability.slots.every(s => s.time >= '15:00')],
  ['tem horário amanhã de manhã?', r => r.availability && r.availability.slots.every(s => s.time < '12:00')],
  ['tem vaga?', r => !!r.availability]
]) {
  test('consulta simples "' + text + '" é resolvida localmente, sem chamar a IA e com slots verificados', () => {
    const w = createWorld();                                     // IA disponível, mas sem nenhuma resposta programada: qualquer chamada falharia
    const r = w.say(text);
    assert.equal(w.fetches.length, 0, 'nenhuma chamada ao provedor de IA');
    assert.ok(check(r), JSON.stringify(plain(r)).slice(0, 300));
    if (r.availability) assert.deepEqual(plain(r.verifiedSlots.map(s => [s.date, s.time])), plain(r.availability.slots.map(s => [s.date, s.time])), 'só horários vindos da disponibilidade');
  });
}

test('pedidos compostos ou com palavras desconhecidas continuam indo para a IA', () => {
  for (const text of ['tem vaga amanhã com a Ana Souza?', 'amanhã à tarde mas só se o corte for degradê', 'preciso de um horário que não atrapalhe o meu almoço de amanhã']) {
    const w = createWorld();
    w.script.push(w.reply('Posso ajudar.'));
    w.say(text);
    assert.ok(w.fetches.length >= 1, 'deveria consultar a IA: ' + text);
  }
});

test('consulta simples com proposta pendente descarta a proposta (nunca confirma sem um sim explícito)', () => {
  const w = createWorld({ai: false});
  w.say('quero agendar amanhã às 10h');
  const r = w.say('tem vaga hoje?');
  assert.equal(w.calls.create.length, 0);
  assert.ok(r.availability || /hor/i.test(r.reply));
});
