/** Capacidade do Modo TV — SIMULAÇÃO (backend real, planilha/cache/relógio em memória). Uso: node tests/measure-tv-capacity.js
 *  Mostra recusas por limite (RATE_LIMIT), maior intervalo entre dados recebidos e leituras de planilha. NÃO é medição de produção. */
const { createWorld, run } = require('./helpers/tv-capacity-sim');
const tvs = (n, pro = 0) => Array.from({ length: n }, () => ({ pro }));
const out = { aviso: 'simulação local; seeds 3/7/19; 30 min simulados por execução', por_profissional: {} };
for (const limit of [20, 30]) {
  for (const n of [1, 3, 5, 10, 12]) {
    const rs = [3, 7, 19].map(seed => run(createWorld(1, { limitCount: limit }), tvs(n), { minutes: 30, seed }));
    out.por_profissional[`limite ${limit}/min · ${n} TV(s)`] = { consultas: rs.map(r => r.requests), recusas: rs.map(r => r.limited), recusas_pct_max: Math.max(...rs.map(r => r.limitedPct)),
      maior_intervalo_s: Math.max(...rs.map(r => r.maxGapS)), leituras_de_planilha: rs.map(r => r.sheetReads) };
  }
}
const many = []; for (let p = 0; p < 20; p++) for (let i = 0; i < 5; i++) many.push({ pro: p });
const a = run(createWorld(20, { limitCount: 20, budget: 40000 }), many, { minutes: 50, seed: 4 }), b = run(createWorld(20), many, { minutes: 50, seed: 4 });
out.cem_tvs_20_profissionais_50min = { antes_20min_e_orcamento_40000: { consultas: a.requests, recusas: a.limited, recusas_pct: a.limitedPct }, agora_30min_e_orcamento_160000: { consultas: b.requests, recusas: b.limited, leituras_de_planilha: b.sheetReads } };
const rc = run(createWorld(1), tvs(10), { minutes: 30, seed: 8, reconnectAtS: 600 }), cl = run(createWorld(1), tvs(10), { minutes: 30, seed: 8, cacheLossAtS: 600 }), base = run(createWorld(1), tvs(10), { minutes: 30, seed: 8 });
out.eventos_10_TVs = { reconexao_simultanea: { recusas: rc.limited, erros: rc.other }, perda_total_do_cache: { recusas: cl.limited, erros: cl.other, leituras_a_mais: cl.sheetReads - base.sheetReads } };
console.log(JSON.stringify(out, null, 1));
