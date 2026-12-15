/**
 * Medição SINTÉTICA (simulação em Node, não é Apps Script real) do custo da página pública de avaliações.
 * Uso: node tests/measure-reviews.js   — imprime leituras de planilha, bytes e tempo por volume de avaliações.
 */
const { createHarness } = require('./helpers/harness');
const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'CommercialPolicy.gs', 'Reputation.gs', 'Reviews.gs', 'ProfileService.gs', 'Users.gs', 'Code.gs'];
const rows = [];
for (const total of [10, 100, 1000, 5000]) {
  const h = createHarness({ files: FILES });
  h.run('this.api = {DB, Utils, Reputation, Reviews, AppCache};');
  const api = h.context.api; api.DB.ensureInitialized(true);
  const now = api.Utils.nowIso();
  api.DB.appendRows('USERS', [{ user_id: 'pro_1', name: 'Rafael', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', created_at: now, updated_at: now }]);
  const apts = [], revs = [];
  for (let i = 0; i < total; i++) {
    apts.push({ appointment_id: 'a' + i, user_id: 'pro_1', client_user_id: 'c' + (i % 50), appointment_date: '2026-11-10', start_time: '09:00', end_time: '09:30', status: 'completed', service_id: 's1', service_name: 'Corte', created_at: now, updated_at: now });
    revs.push({ id: 'r' + i, appointment_id: 'a' + i, user_id: 'pro_1', client_user_id: 'c' + (i % 50), technical: String(1 + i % 5), expectation: '4', service: '5', environment: '', hygiene: '', punctuality: '', value: '',
      comment: 'Comentário ' + i, comment_status: i % 3 ? 'public' : 'private', review_status: 'active', created_at: '2026-12-01T10:' + String(i % 60).padStart(2, '0') + ':00', updated_at: now, comment_public_opt_in: i % 3 ? 'true' : 'false' });
  }
  api.DB.appendRows('APPOINTMENTS', apts); api.DB.appendRows('REVIEWS', revs);
  const reads = () => api.DB.readCount();
  api.Reputation.invalidate('pro_1');
  let r0 = reads(), t0 = process.hrtime.bigint();
  const cold = api.Reviews.publicPage('rafael', 'recent', 1);
  const coldMs = Number(process.hrtime.bigint() - t0) / 1e6, coldReads = reads() - r0;
  r0 = reads(); t0 = process.hrtime.bigint();
  const warm = api.Reviews.publicPage('rafael', 'high', 2);
  const warmMs = Number(process.hrtime.bigint() - t0) / 1e6, warmReads = reads() - r0;
  rows.push({ avaliacoes: total, comentarios_publicos: cold.comments.total, itens_por_pagina: cold.comments.items.length,
    bytes_resposta: JSON.stringify(cold).length, leituras_planilha_frio: coldReads, leituras_planilha_resumo_em_cache: warmReads,
    ms_frio: Math.round(coldMs), ms_resumo_em_cache: Math.round(warmMs) });
}
console.table(rows);
console.log(JSON.stringify(rows));
