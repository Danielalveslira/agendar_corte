/** Medições locais e sintéticas da Tela de TV (backend simulado em memória; NÃO são tempos de produção).
 *  Uso: node tests/measure-tv.js
 *  Mede: leituras de planilha por sincronização (consulta antiga vs. nova, cache frio e aquecido), tamanho do payload e peso da página. */
const fs = require('node:fs');
const path = require('node:path');
const { createHarness } = require('./helpers/harness');

const ROOT = path.join(__dirname, '..');
const size = name => fs.statSync(path.join(ROOT, name + '.html')).size;
const FILES = ['Utils.gs', 'Cache.gs', 'Database.gs', 'Validation.gs', 'Security.gs', 'AdminAudit.gs', 'CommercialPolicy.gs', 'Reputation.gs', 'Payments.gs',
  'ProfileService.gs', 'ServiceAudience.gs', 'Rules.gs', 'Schedule.gs', 'Users.gs', 'Availability.gs', 'Appointments.gs', 'TvBoard.gs', 'Code.gs'];
const POLL_S = 30, HOURS = 8;
const KEY = 'f'.repeat(128);

// Corpo da consulta anterior (apiGetTvBoard), reproduzido apenas para medição comparativa.
const OLD = `
this.oldBoard = function (slug, tvKey) {
  const user = Users.verifyTvAccess(slug, tvKey);
  const tz = Utils.getTimezone(), today = Utils.todayStr(tz);
  const allRows = DB.readColumns('APPOINTMENTS', ['user_id','customer_name','appointment_date','start_time','end_time','status']);
  const items = [];
  for (const r of allRows) if (r.user_id === user.user_id && r.appointment_date === today && ['scheduled','confirmed','completed'].includes(r.status)) items.push({customer_display: r.customer_name, start_time: r.start_time, end_time: r.end_time, status: r.status});
  const services = Rules.services(user.user_id, false);
  const timeline = services.length ? Availability.computeDayTimeline(user.user_id, today, false, services[0].id) : { slots: [] };
  return { professional: { name: user.name }, today, nowTime: Utils.nowTimeStr(tz), appointments: items, nextFreeSlots: timeline.slots.filter(s => s.status === 'available').slice(0, 6).map(s => s.time) };
};`;

function world(appointments) {
  const h = createHarness({ files: FILES });
  h.run('this.api = {DB, Utils, Security, AppCache, TvBoard, Users, apiGetTvDashboardData};' + OLD);
  const api = h.context.api, { DB, Utils, Security } = api; api.oldBoard = h.context.oldBoard;
  DB.ensureInitialized(true);
  const stamp = { created_at: Utils.nowIso(), updated_at: Utils.nowIso() };
  DB.appendRows('USERS', [{ user_id: 'pro_1', name: 'Rafael Barber', email: 'r@x.com', role: 'professional', status: 'active', slug: 'rafael', tv_key_hash: Security.digest(KEY), ...stamp }]);
  DB.appendRows('BUSINESS_HOURS', [0, 1, 2, 3, 4, 5, 6].map(w => ({ id: 'bh' + w, user_id: 'pro_1', weekday: String(w), start_time: '08:00', end_time: '19:00', break_start: '12:00', break_end: '13:00', appointment_duration: '30', buffer_minutes: '0', enabled: 'true' })));
  const today = Utils.todayStr(), rows = [];
  for (let i = 0; i < appointments; i++) {
    const day = Utils.addDays(today, -(i % 200)); // histórico distribuído: a planilha cresce, o dia de hoje continua pequeno
    const m = 8 * 60 + (i % 20) * 30;
    rows.push({ appointment_id: 'a' + i, user_id: 'pro_1', customer_name: 'Cliente ' + i + ' Sobrenome', customer_phone: '+55849' + String(10000000 + i), appointment_date: day,
      start_time: Utils.minutesToTime(m), end_time: Utils.minutesToTime(m + 30), status: i % 5 ? 'completed' : 'scheduled', service_name: 'Corte', ...stamp });
  }
  if (rows.length) DB.appendRows('APPOINTMENTS', rows);
  return { h, api };
}

const reads = (api, fn) => { const before = api.DB.readCount(); const t0 = process.hrtime.bigint(); const out = fn(); return { reads: api.DB.readCount() - before, ms: Number(process.hrtime.bigint() - t0) / 1e6, out }; };
const kb = bytes => Math.round(bytes / 102.4) / 10;

const out = { ambiente: 'sintético local (Node, planilha simulada em memória). Leituras de planilha são a métrica confiável; milissegundos NÃO representam o Apps Script.', cenarios: {} };
for (const n of [200, 5000]) {
  const { api } = world(n);
  api.apiGetTvDashboardData('rafael', KEY, ''); // aquece caches de regras/horários que ambas as versões usam
  api.AppCache.invalidateUserSchedule('pro_1'); // esvazia o cache da TV (chave com a versão da agenda)
  const old = reads(api, () => api.oldBoard('rafael', KEY));
  const cold = reads(api, () => api.apiGetTvDashboardData('rafael', KEY, ''));
  const warm = reads(api, () => api.apiGetTvDashboardData('rafael', KEY, ''));
  const unchanged = reads(api, () => api.apiGetTvDashboardData('rafael', KEY, cold.out.data.version));
  // Entrega anterior (relatorio_tv_e_painel.md): cada consulta verificava a chave direto na planilha (sem cache) e depois lia o snapshot em cache.
  const prevKeyCheck = reads(api, () => api.Users.verifyTvAccess('rafael', KEY));
  out.cenarios[n + ' agendamentos na planilha'] = {
    consulta_anterior: { leituras_de_planilha: old.reads, payload_kb: kb(JSON.stringify(old.out).length) },
    consulta_nova_cache_frio: { leituras_de_planilha: cold.reads, payload_kb: kb(JSON.stringify(cold.out.data).length) },
    consulta_nova_cache_aquecido: { leituras_de_planilha: warm.reads, payload_kb: kb(JSON.stringify(warm.out.data).length) },
    consulta_nova_sem_alteracao: { leituras_de_planilha: unchanged.reads, payload_bytes: JSON.stringify(unchanged.out.data).length },
    entrega_anterior_consulta_aquecida_aprox: { leituras_de_planilha: prevKeyCheck.reads, observacao: 'verificação de chave sem cache; o snapshot em cache não lia a planilha' },
    leituras_por_TV_em_8h_30s: { entrega_anterior_aprox: prevKeyCheck.reads * (HOURS * 3600 / POLL_S), agora_cache_aquecido: warm.reads * (HOURS * 3600 / POLL_S), requisicoes_por_TV: HOURS * 3600 / POLL_S }
  };
}
const bundle = ['Styles', 'Intro', 'ClientServices', 'MarkdownVendor', 'MarkdownRenderer', 'Analytic', 'ProfileUI', 'Components', 'ProPanel', 'Scripts', 'Index'].reduce((s, n) => s + size(n), 0);
const tv = ['TvStyles', 'TvQr', 'TvView', 'TvClient', 'TvIndex'].reduce((s, n) => s + size(n), 0);
out.peso_da_pagina_kb = { antes_TV_carregava_o_pacote_completo_do_app: kb(bundle), agora_pagina_propria_da_TV_com_QR_e_visao_compartilhada: kb(tv), detalhe_kb: Object.fromEntries(['TvStyles', 'TvQr', 'TvView', 'TvClient', 'TvIndex'].map(n => [n, kb(size(n))])), reducao_pct: Math.round((1 - tv / bundle) * 100) };
console.log(JSON.stringify(out, null, 1));
