/**
 * tv-capacity.test.js — várias TVs, vários profissionais, reconexões, perda de cache e TV agressiva contra o backend REAL (planilha/cache/relógio simulados).
 * SIMULAÇÃO: mostra comportamento e margens do código, não a capacidade do Apps Script em produção (isso exige a homologação real).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, run } = require('./helpers/tv-capacity-sim');

const tvs = (n, pro = 0) => Array.from({ length: n }, () => ({ pro }));

test('1, 3 e 5 TVs de um profissional: nenhuma resposta de limite em 30 min; ≈2 leituras de planilha por minuto (reconstrução do snapshot), 0 nas demais consultas', () => {
  for (const n of [1, 3, 5]) {
    const w = createWorld(1), r = run(w, tvs(n), { minutes: 30, seed: 11 });
    assert.equal(r.limited, 0, `${n} TV(s)`); assert.equal(r.other, 0);
    assert.ok(r.maxGapS <= 40, `intervalo máximo entre sucessos ${r.maxGapS}s`);
    assert.ok(r.sheetReads <= 2 * 30 + 12, `${n} TV(s): ${r.sheetReads} leituras em 30 min, independente do nº de TVs (sem crescer com as consultas: ${r.requests})`);
    assert.equal(r.lockCalls, 0, 'consultas da TV não adquirem o lock do script (não competem com os agendamentos)');
  }
});

test('10 TVs: o limite de 30/min tem folga (nenhuma recusa em 30 min, 3 sementes); com o limite antigo de 20/min já havia recusas ocasionais', () => {
  let oldLimited = 0;
  for (const seed of [3, 7, 19]) {
    const r = run(createWorld(1), tvs(10), { minutes: 30, seed });
    assert.equal(r.limited, 0, 'semente ' + seed); assert.ok(r.maxGapS <= 40);
    oldLimited += run(createWorld(1, { limitCount: 20 }), tvs(10), { minutes: 30, seed }).limited;
  }
  assert.ok(oldLimited > 0, 'o limite antigo (20/min) estava no limite com 10 TVs: ' + oldLimited + ' recusas nas mesmas execuções');
});

test('12 TVs (acima da capacidade recomendada): há recusas, mas o recuo progressivo (≥ 60 s após limite) faz todas voltarem sozinhas e nenhuma insiste', () => {
  const w = createWorld(1, { limitCount: 20 }), r = run(w, tvs(12), { minutes: 40, seed: 5 });
  assert.ok(r.limited > 0, 'cenário de saturação precisa recusar algo');
  assert.ok(r.everyTvSucceeded, 'toda TV recebeu dados');
  assert.ok(r.maxConsecutiveLimited <= 6, 'recusas consecutivas limitadas: ' + r.maxConsecutiveLimited);
  assert.ok(r.limitedPct < 15, 'proporção de recusas ' + r.limitedPct + '%');
  // recusa não gera consultas agressivas: o total de consultas ≤ o das TVs sem recusa
  const base = run(createWorld(1), tvs(12), { minutes: 40, seed: 5 });
  assert.ok(r.requests <= base.requests, `com recusas há menos consultas (${r.requests}) que sem elas (${base.requests})`);
});

test('vários profissionais ao mesmo tempo (20 profissionais × 5 TVs): sem recusas; leituras de planilha crescem só com o nº de profissionais', () => {
  const list = []; for (let p = 0; p < 20; p++) for (let i = 0; i < 5; i++) list.push({ pro: p });
  const w = createWorld(20), r = run(w, list, { minutes: 20, seed: 2 });
  assert.equal(r.limited, 0); assert.equal(r.other, 0);
  assert.ok(r.sheetReads <= 3 * 20 * 20 + 60 && r.sheetReads < r.requests * 0.35, `${r.sheetReads} leituras para ${r.requests} consultas (≈ ${(r.sheetReads / 20 / 20).toFixed(1)} por profissional por minuto)`);
  assert.ok(r.requests >= 100 * 20 * 2 * 0.9);
});

test('fusível global: com o orçamento antigo (40.000/dia → 5.000/h) 100 TVs saturavam a plataforma inteira; com 160.000/dia não', () => {
  const list = []; for (let p = 0; p < 20; p++) for (let i = 0; i < 5; i++) list.push({ pro: p });
  const old = run(createWorld(20, { limitCount: 20, budget: 40000 }), list, { minutes: 50, seed: 4 });
  const now = run(createWorld(20), list, { minutes: 50, seed: 4 });
  assert.ok(old.limited > 0, 'antes: recusas globais (' + old.limited + ')');
  assert.equal(now.limited, 0, 'agora: nenhuma recusa para 100 TVs');
});

test('reconexão simultânea de 10 TVs e perda total do cache: sem recusas, sem erros; só aumenta o custo de reconstrução', () => {
  const a = run(createWorld(1), tvs(10), { minutes: 30, seed: 8, reconnectAtS: 600 });
  assert.equal(a.limited, 0); assert.equal(a.other, 0); assert.ok(a.everyTvSucceeded);
  const w = createWorld(1), clean = run(createWorld(1), tvs(10), { minutes: 30, seed: 8 }), lost = run(w, tvs(10), { minutes: 30, seed: 8, cacheLossAtS: 600 });
  assert.equal(lost.limited, 0); assert.equal(lost.other, 0);
  assert.ok(lost.sheetReads - clean.sheetReads <= 10, `perder o cache custou ${lost.sheetReads - clean.sheetReads} leituras a mais`);
});

test('TV agressiva (1 consulta/s): é contida pelo limite do profissional, NÃO afeta profissionais vizinhos nem outros escopos (agendamento/chat)', () => {
  const list = [{ pro: 0, aggressive: true }, ...tvs(3, 0), ...tvs(3, 1)];
  const w = createWorld(2), r = run(w, list, { minutes: 10, seed: 6 });
  const by = i => r.perTv[i];
  const pro1Limited = [4, 5, 6].reduce((a, i) => a + by(i).limited, 0);
  assert.equal(pro1Limited, 0, 'TVs do outro profissional não sofrem recusa');
  assert.ok(by(0).limited > 100, 'a TV agressiva foi contida: ' + by(0).limited + ' recusas');
  assert.doesNotThrow(() => w.api.Security.limit('chat', 'cliente-x', 25, 60, 4000), 'outros escopos (chat/agendamento) seguem disponíveis');
  assert.equal(r.lockCalls, 0);
  // trade-off documentado: o balde é por profissional, então as TVs do MESMO profissional compartilham a margem
  const sameProLimited = [1, 2, 3].reduce((a, i) => a + by(i).limited, 0);
  assert.ok(sameProLimited > 0, 'limitação conhecida e documentada: TVs do MESMO profissional compartilham o limite (' + sameProLimited + ' recusas)');
});

test('autorização continua validada em toda consulta mesmo sob carga: chave errada nunca recebe dados e a recusa por limite não vaza dados', () => {
  const w = createWorld(1);
  for (let i = 0; i < 40; i++) { try { w.api.TvBoard.dashboard('pro-0', 'f'.repeat(128), ''); assert.fail('aceitou chave errada'); } catch (e) { assert.equal(e.code, 'FORBIDDEN'); } }
  const ok = w.api.TvBoard.dashboard('pro-0', require('./helpers/tv-capacity-sim').keyOf(1), '');
  assert.ok(ok.version);
  for (let i = 0; i < 35; i++) { try { w.api.TvBoard.dashboard('pro-0', require('./helpers/tv-capacity-sim').keyOf(1), ok.version); } catch (e) { assert.equal(e.code, 'RATE_LIMIT'); assert.equal(JSON.stringify(e).includes('Profissional'), false); } }
});
