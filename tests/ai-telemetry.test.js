const test = require('node:test');
const assert = require('node:assert/strict');
const {createWorld} = require('./ai-chat-world.js');

const PRICES = JSON.stringify({prices: {'gpt-test': {input_cents_per_million: 15, output_cents_per_million: 60, cached_cents_per_million: 7}}});
const plain = v => JSON.parse(JSON.stringify(v));
const quality = w => plain(w.api.AiOperations.summary('2026-12-01', '2026-12-31').quality);
const meta = {operation: 'attendance', professional_id: 'pro_1', first: true};

test('real provider usage is aggregated apart from estimated tokens; cost is measured, estimated or unavailable', () => {
  const w = createWorld();
  w.props.AI_OPERATIONS_CONFIG_V1 = PRICES;
  const ops = w.api.AiOperations;
  ops.record(meta, 'gpt-test', 400, 200, {prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: {cached_tokens: 100}});
  ops.record(meta, 'gpt-test', 500, 200, null, undefined, {in_chars: 4000, out_chars: 800});
  ops.record(meta, 'other-model', 500, 200, {prompt_tokens: 10, completion_tokens: 5});
  const q = quality(w);
  assert.deepEqual(q.tokens.measured, {calls: 2, input: 1010, output: 205, cached: 100});
  assert.deepEqual(q.tokens.estimated, {calls: 1, input: 1000, output: 200});
  // measured: (900*15 + 100*7 + 200*60) ; estimated: (1000*15 + 200*60) ; other-model has no price
  assert.equal(q.cost_microcents.measured, 900 * 15 + 100 * 7 + 200 * 60);
  assert.equal(q.cost_microcents.estimated, 1000 * 15 + 200 * 60);
  assert.equal(q.cost_microcents.unavailable_calls, 1);
});

test('latency median and p95, failure rate and failure reasons come from a bounded histogram', () => {
  const w = createWorld();
  const ops = w.api.AiOperations;
  for (let i = 0; i < 18; i++) ops.record(meta, 'gpt-test', 400, 200, {prompt_tokens: 10, completion_tokens: 5});
  ops.record(meta, 'gpt-test', 2500, 200, {prompt_tokens: 10, completion_tokens: 5});
  ops.record(meta, 'gpt-test', 9000, 503, null);
  ops.record(meta, 'gpt-test', 100, 0, null, 'AI_NETWORK');
  const q = quality(w);
  assert.equal(q.calls, 21);
  assert.equal(q.failures, 2);
  assert.equal(q.failure_rate_percent, 9.5);
  assert.ok(q.latency.median_ms > 250 && q.latency.median_ms <= 500, String(q.latency.median_ms));
  assert.ok(q.latency.p95_ms > 2000 && q.latency.p95_ms <= 12000, String(q.latency.p95_ms));
  assert.deepEqual(q.failure_reasons, {AI_HTTP_503: 1, AI_NETWORK: 1});
  // One small property per day, whatever the volume.
  const key = Object.keys(w.props).filter(k => k.startsWith('AI_TELEM_V1_'));
  assert.equal(key.length, 1);
  assert.ok(w.props[key[0]].length < 1500);
});

test('an empty period reports "no data", never zero rates', () => {
  const q = quality(createWorld());
  assert.equal(q.failure_rate_percent, null);
  assert.equal(q.latency.median_ms, null);
  assert.equal(q.latency.p95_ms, null);
  assert.equal(q.chat.fallback_rate_percent, null);
});

test('chat events are batched in memory and written once per turn; no message content or PII is stored', () => {
  const w = createWorld();
  w.script.push(w.toolCalls(['consultar_servicos', {}]), w.reply('O corte custa R$ 45,00.'));
  w.say('meu e-mail é joao.secreto@exemplo.com, quanto custa o corte?');
  w.say('oi');                       // deterministic greeting
  w.script.push(w.httpError(503, ''));
  w.say('quero agendar amanhã às 14h');   // provider down -> deterministic fallback
  w.script.push(w.toolCalls(['consultar_servicos', {}]), w.reply('O corte custa R$ 99,00.'));
  w.say('qual o preço do corte, por favor?');  // divergent answer replaced by the backend
  const q = quality(w);
  assert.equal(q.chat.ai_turns, 3);
  assert.equal(q.chat.fallbacks, 1);
  assert.equal(q.chat.fallback_rate_percent, 33.3);
  assert.equal(q.chat.substituted_answers, 1);
  assert.ok(q.chat.deterministic_answers >= 1);
  assert.equal(q.tools.calls, 2);
  assert.deepEqual(q.tools.by_name, {consultar_servicos: 2});
  assert.ok(q.chat.fallback_reasons.AI_HTTP_503 === 1);
  const stored = Object.entries(w.props).filter(([k]) => k.startsWith('AI_')).map(([, v]) => v).join('\n');
  assert.equal(/joao|secreto|exemplo\.com|quanto custa|agendar amanh/i.test(stored), false);
});

test('maintenance drops telemetry older than the retention window and keeps recent days', () => {
  const w = createWorld();
  w.props['AI_TELEM_V1_2020-01-01'] = JSON.stringify({day: '2020-01-01', calls: 1});
  w.props['AI_TELEM_V1_' + new Date().toISOString().slice(0, 10)] = JSON.stringify({day: new Date().toISOString().slice(0, 10), calls: 1});
  w.api.AiOperations.flush_();
  assert.equal('AI_TELEM_V1_2020-01-01' in w.props, false);
  assert.equal(Object.keys(w.props).filter(k => k.startsWith('AI_TELEM_V1_')).length, 1);
});

test('telemetry never blocks or fails a customer turn: a busy lock only skips the write', () => {
  const w = createWorld();
  w.sandbox.LockService.getScriptLock = () => ({tryLock: () => false, releaseLock() {}});
  w.api.AiOperations.note('fallback', 'AI_CONFIG');
  assert.equal(w.api.AiOperations.commitNotes(), false);
  assert.doesNotThrow(() => w.api.AiOperations.commitNotes());
});
