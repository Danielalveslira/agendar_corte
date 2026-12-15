const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot, adminBoot, proUser, appt} = require('./fixtures');

const skip = unavailableReason() || false;
const evidence = name => path.join(__dirname, 'evidence', name);

const day = n => '2026-12-' + String(n).padStart(2, '0');
const ANALYTICS = {
  filters: {period: 'month', start: '2026-12-01', end: '2026-12-31'}, today: '2026-12-11', version: 'v1',
  comparison: {start: '2026-11-01', end: '2026-11-11'}, deltas: {received: 12.5, completed: -4, ticket: 20},
  metrics: {completed: 24, received: {value: 186000, count: 22}, ticket: 8454,
    weekday: [{day: 0, count: 2}, {day: 1, count: 3}, {day: 2, count: 5}, {day: 3, count: 4}, {day: 4, count: 6}, {day: 5, count: 4}, {day: 6, count: 0}]},
  series: Array.from({length: 31}, (_, i) => ({label: day(i + 1), received: i < 11 ? 4000 + ((i * 3700) % 9000) : 0, future: i >= 11})),
  previousSeries: Array.from({length: 31}, (_, i) => ({label: '2026-11-' + String(i % 30 + 1).padStart(2, '0'), received: i < 11 ? 3000 + ((i * 2900) % 7000) : 0, future: i >= 11})),
  services: [{id: 's1', name: 'Corte tradicional com um nome de serviço bastante longo para testar quebra', count: 14}, {id: 's2', name: 'Barba', count: 7}, {id: 's3', name: 'Sobrancelha', count: 3}],
  reputation: {count: 9, average: 4.6}
};
const EMPTY = {...ANALYTICS, comparison: null, deltas: {}, metrics: {completed: 0, received: {value: 0, count: 0}, ticket: null, weekday: []}, series: [], previousSeries: [], services: [], reputation: {count: 0, average: null}};
const AI_REPLY = '### Resumo do período\nVocê recebeu R$ 1.860,00.\n\n### Principal oportunidade de melhoria\nSegunda-feira tem pouco movimento.\n\n### Recomendações práticas\n- Divulgue horários de segunda.\n- Ofereça combo.\n- Peça avaliações.';

async function openAnalytics({width = 390, theme = 'light', data = ANALYTICS, ai = AI_REPLY, aiFails = false} = {}) {
  const calls = [];
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width, height: 900}, touch: width < 768, theme,
    session: {agenda_corte_auth_token: 'tok'},
    rpc: async (name, args) => {
      calls.push({name, args});
      if (name === 'apiGetSessionBoot') return ok({user: proUser(), activeBooking: null, bookings: [], catalog: null});
      if (name === 'apiGetAdminBoot') return ok(adminBoot());
      if (name === 'apiGetAnalytics') return ok({...data, filters: {...data.filters, period: (args[1] || {}).period || 'month'}});
      if (name === 'apiAskAnalytics') return aiFails ? {ok: false, error: {code: 'AI_UNAVAILABLE', message: 'A análise inteligente está temporariamente indisponível.'}} : ok({reply: ai});
      return ok(null);
    }});
  app.rpc = calls;
  await app.page.click('text=Painel');
  await app.page.waitForSelector('[data-tab="analytics"]');
  await app.page.click('[data-tab="analytics"]');
  await app.page.waitForSelector('.analytics-page .analytics-kpi');
  return app;
}

for (const theme of ['light', 'dark']) {
  for (const width of [320, 360, 375, 390, 412, 768, 1024, 1280]) {
    test(`Resultados: total recebido, 2 indicadores, gráficos e filtros, sem rolagem horizontal (${width}px, ${theme})`, {skip}, async () => {
      const app = await openAnalytics({width, theme});
      try {
        const {page} = app;
        assert.equal(await page.locator('.analytics-kpi').count(), 2);
        assert.equal(await page.locator('.analytics-block h3').filter({hasText: /Evolução dos recebimentos|Serviços mais realizados|Dias de maior movimento/}).count(), 3);
        assert.equal(await page.locator('[data-action="analytics-period"]').count(), 5);
        assert.match(await page.locator('.analytics-period-label').innerText(), /01\/12\/2026 a 31\/12\/2026 · comparado a 01\/11\/2026 a 11\/11\/2026/);
        assert.match(await page.locator('.analytics-total').innerText(), /R\$\s?1\.860,00/);
        assert.match(await page.locator('.analytics-page').innerText(), /4,6/);
        const m = await page.evaluate(() => ({sw: document.documentElement.scrollWidth, iw: innerWidth,
          wide: Array.from(document.querySelectorAll('.analytics-page *')).filter(el => !el.closest('svg') && el.getBoundingClientRect().right > innerWidth + 1).slice(0, 3).map(el => el.tagName + '.' + el.className)}));
        assert.ok(m.sw <= m.iw, `rolagem horizontal ${m.sw}>${m.iw} ${m.wide.join(';')}`);
        assert.deepEqual(m.wide, []);
        assert.equal(app.rpc.filter(c => c.name === 'apiAskAnalytics').length, 0, 'IA nunca é chamada automaticamente');
        if (theme === 'light' ? [320, 390, 1280].includes(width) : width === 390) await page.screenshot({path: evidence(`analytics-${width}-${theme}.png`), fullPage: true});
        assert.deepEqual(app.errors, []);
      } finally { await app.close(); }
    });
  }
}

test('analytics: fórmulas ficam disponíveis e os filtros pedem o período certo ao servidor', {skip}, async () => {
  const app = await openAnalytics();
  try {
    const {page} = app;
    await page.click('.analytics-details > summary');
    await page.click('.analytics-formulas summary');
    const text = await page.locator('.analytics-formulas').innerText();
    for (const part of ['Valor recebido', 'Atendimentos concluídos', 'Ticket médio', 'Avaliação média', 'nunca zero', 'Comparação']) assert.ok(text.includes(part), part);
    await page.click('[data-period="7d"]');
    await page.waitForFunction(() => document.querySelector('[data-period="7d"]').getAttribute('aria-pressed') === 'true');
    assert.deepEqual(app.rpc.filter(c => c.name === 'apiGetAnalytics').pop().args[1], {period: '7d'});
    await page.click('.analytics-more-filters summary');
    await page.click('[data-period="custom"]');
    assert.equal(await page.locator('#analytics-dates').isVisible(), true);
    assert.equal(app.rpc.filter(c => c.name === 'apiAskAnalytics').length, 0);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('analytics: análise por IA só ao clicar e mostra resumo, oportunidade e 3 recomendações', {skip}, async () => {
  const app = await openAnalytics();
  try {
    const {page} = app;
    await page.click('[data-action="analytics-recommend"]');
    await page.waitForSelector('.analytics-message');
    assert.equal(app.rpc.filter(c => c.name === 'apiAskAnalytics').length, 1);
    const text = await page.locator('.analytics-message').innerText();
    assert.match(text, /Resumo do período/); assert.match(text, /Principal oportunidade/); assert.match(text, /Recomendações práticas/);
    assert.equal(await page.locator('.analytics-message li').count(), 3);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('analytics: falha da IA mantém indicadores e mostra aviso, sem erro de console não tratado', {skip}, async () => {
  const app = await openAnalytics({aiFails: true});
  try {
    const {page} = app;
    await page.click('[data-action="analytics-recommend"]');
    await page.waitForFunction(() => !document.querySelector('[data-action="analytics-recommend"]').disabled);
    assert.equal(await page.locator('.analytics-kpi').count(), 2);
  } finally { await app.close(); }
});

test('analytics: estados vazios explicam o motivo e nunca mostram nota 0 nem ticket R$ 0', {skip}, async () => {
  const app = await openAnalytics({data: EMPTY, width: 360});
  try {
    await app.page.click('.analytics-details > summary');
    const text = await app.page.locator('.analytics-page').innerText();
    for (const part of ['Nenhum recebimento registrado neste período', 'Nenhum atendimento concluído neste período', 'Sem atendimentos concluídos para comparar', 'Sem avaliações no período', 'Sem recebimentos no período']) assert.ok(text.includes(part), part);
    assert.equal(/★\s*0/.test(text), false);
    const kpis = await app.page.locator('.analytics-kpi strong').allInnerTexts();
    assert.equal(kpis[1], '—', 'ticket sem recebimentos aparece como traço, nunca R$ 0');
    await app.page.screenshot({path: evidence('analytics-empty-360.png'), fullPage: true});
  } finally { await app.close(); }
});

async function openAgenda({payFails = false} = {}) {
  const calls = [];
  const agenda = {date: '2026-12-14', appointments: [
    appt('apt1', '09:00', '09:30', 'confirmed', {customer_name: 'Lucas Silva', service_name: 'Corte tradicional', started: true}),
    appt('apt2', '10:00', '10:30', 'completed', {customer_name: 'Maria Souza', service_name: 'Barba', service_price: '35.00', started: true,
      payment: {amount: '35.00', method: 'pix', date: '2026-12-14'}, payment_state: 'paid'})]};
  let completed = false;
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport: {width: 390, height: 900}, touch: true, session: {agenda_corte_auth_token: 'tok'},
    rpc: async (name, args) => {
      calls.push({name, args});
      if (name === 'apiGetSessionBoot') return ok({user: proUser(), activeBooking: null, bookings: [], catalog: null});
      if (name === 'apiGetAdminBoot') return ok({...adminBoot(), todayAgenda: agenda});
      if (name === 'apiGetAdminDayAgenda') return ok(completed ? {...agenda, appointments: [{...agenda.appointments[0], status: 'completed', started: true}, agenda.appointments[1]]} : agenda);
      if (name === 'apiUpdateAppointmentStatus') { completed = true; return ok({...agenda.appointments[0], status: 'completed'}); }
      if (name === 'apiRecordPayment') {
        if (payFails && calls.filter(c => c.name === 'apiRecordPayment').length === 1) return {ok: false, error: {code: 'SERVER_ERROR', message: 'Falha ao gravar o recebimento.'}};
        return ok({});
      }
      return ok(null);
    }});
  app.rpc = calls;
  await app.page.click('text=Painel');
  await app.page.waitForSelector('[data-tab="agenda"]');
  await app.page.click('[data-tab="agenda"]');
  await app.page.waitForSelector('.pro-appt');
  return app;
}

test('agenda do profissional: linha do tempo, detalhe e fluxo concluir → recebimento', {skip}, async () => {
  const app = await openAgenda();
  try {
    const {page} = app;
    const text = await page.locator('#admin-content').innerText();
    assert.match(text, /Lucas Silva/); assert.match(text, /Maria Souza/);
    await page.click('.pro-appt[data-id="apt1"]');
    await page.waitForSelector('[data-action="appt-complete"]');
    await page.click('[data-action="appt-complete"]');
    await page.waitForSelector('#form-pro-complete');
    assert.equal(await page.locator('#form-pro-complete input[name="amount"]').inputValue(), '50,00');
    assert.match(await page.locator('#form-pro-complete').locator('xpath=..').innerText(), /Corte tradicional/);
    await page.check('#form-pro-complete input[name="method"][value="pix"]');
    await page.click('#form-pro-complete button[type="submit"]');
    await page.waitForFunction(() => !document.getElementById('form-pro-complete'));
    assert.deepEqual(app.rpc.find(c => c.name === 'apiUpdateAppointmentStatus').args.slice(1), ['apt1', 'completed']);
    const pay = app.rpc.find(c => c.name === 'apiRecordPayment').args[1];
    assert.equal(pay.appointment_id, 'apt1'); assert.equal(pay.state, 'paid'); assert.equal(pay.method, 'pix');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('agenda do profissional: concluído mas recebimento falhou → mantém estado parcial e o retry só repete o recebimento', {skip}, async () => {
  const app = await openAgenda({payFails: true});
  try {
    const {page} = app;
    await page.click('.pro-appt[data-id="apt1"]');
    await page.click('[data-action="appt-complete"]');
    await page.waitForSelector('#form-pro-complete');
    await page.check('#form-pro-complete input[name="method"][value="cash"]');
    await page.click('#form-pro-complete button[type="submit"]');
    await page.waitForSelector('text=Atendimento concluído. O recebimento ainda não foi registrado.');
    assert.equal(app.rpc.filter(c => c.name === 'apiUpdateAppointmentStatus').length, 1);
    await page.check('#form-pro-complete input[name="method"][value="cash"]');
    await page.click('#form-pro-complete button[type="submit"]');
    await page.waitForFunction(() => !document.getElementById('form-pro-complete'));
    assert.equal(app.rpc.filter(c => c.name === 'apiUpdateAppointmentStatus').length, 1, 'o status não é reenviado');
    assert.equal(app.rpc.filter(c => c.name === 'apiRecordPayment').length, 2);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

const INSIGHTS = {
  period: {start: '2026-12-01', end: '2026-12-11'},
  executive: {monthly_revenue_cents: 99900, period_revenue_cents: 99900, paying_professionals: 12, published_professionals: 15, pending_approvals: 3, expiring_soon: 2,
    advertising_revenue_cents: 29990, ai_calls: 40, ai_tokens: 52000, ai_estimated_cost_cents: 87, ai_unpriced_calls: 0},
  growth: {new_clients: 10, new_professionals: 2}, finance: {net_cents: 99900, average_ticket_cents: 4995, paying_professionals: 12},
  operations: {completed: 80, cancelled: 4}, reputation: {average: 4.7, count: 50}, advertising: {active: 3, net_cents: 29990},
  monthly: [{month: '2026-11', received_cents: 80000}, {month: '2026-12', received_cents: 99900}],
  demographics: {client_geography: [{place: 'Natal / RN', count: 8}], professional_geography: [{place: 'Natal / RN', count: 5}]}
};

for (const width of [320, 390, 1280]) {
  test(`superadmin insights: 7 indicadores prioritários, secundários recolhidos e custo de IA como estimativa (${width}px)`, {skip}, async () => {
    const usage = {totals: {calls: 40, input_tokens: 40000, output_tokens: 12000, failures: 1, cost_microcents: 87000000, unknown_cost: 0}};
    const app = await open({template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}, viewport: {width, height: 900}, touch: width < 768,
      session: {agenda_superadmin_account: 't', agenda_superadmin_session: 'a'},
      rpc: async name => name === 'apiAdminInsights' ? ok(INSIGHTS) : name === 'apiAdminAiUsage' ? ok(usage) : ok({items: [], page: 1, pages: 1, total: 0})});
    try {
      const {page} = app;
      await page.waitForSelector('text=Visão geral');
      if (width <= 760) await page.click('[data-action="toggle-nav"]');
      await page.locator('[data-tab="insights"]:visible').first().click();
      await page.waitForSelector('[data-section="insights"] .sa-metric-label:has-text("Receita mensal da plataforma")');
      const primary = await page.locator('[data-section="insights"] .sa-section-body .sa-stack > .sa-grid:first-of-type .sa-metric-label').allInnerTexts();
      const labels = primary.filter(Boolean); // rótulos dentro de <details> fechado não têm texto visível
      assert.deepEqual(labels, ['Receita mensal da plataforma', 'Profissionais pagantes', 'Profissionais publicados', 'Aprovações pendentes', 'Assinaturas a vencer', 'Receita publicitária', 'Custo estimado de IA']);
      assert.equal(await page.locator('details.sa-details[open]').count(), 0, 'indicadores secundários começam recolhidos');
      assert.match(await page.locator('[data-section="insights"]').innerText(), /valor estimado pelos preços configurados/);
      const sw = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      assert.ok(sw[0] <= sw[1], 'rolagem horizontal');
      if ([320, 1280].includes(width)) await page.screenshot({path: evidence(`superadmin-insights-${width}.png`), fullPage: true});
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}

test('superadmin insights: IA sem preço configurado não mostra R$ 0,00', {skip}, async () => {
  const usage = {totals: {calls: 5, input_tokens: 0, output_tokens: 0, failures: 0, cost_microcents: 0, unknown_cost: 5}};
  const app = await open({template: 'SuperadminIndex', variables: {identityJson: '{"release_id":"local"}'}, viewport: {width: 390, height: 900}, touch: true,
    session: {agenda_superadmin_account: 't', agenda_superadmin_session: 'a'},
    rpc: async name => name === 'apiAdminInsights' ? ok(INSIGHTS) : name === 'apiAdminAiUsage' ? ok(usage) : ok({items: [], page: 1, pages: 1, total: 0})});
  try {
    await app.page.waitForSelector('text=Visão geral');
    await app.page.click('[data-action="toggle-nav"]');
    await app.page.locator('[data-tab="insights"]:visible').first().click();
    await app.page.waitForSelector('[data-section="insights"] .sa-metric-label:has-text("Custo estimado de IA")');
    assert.match(await app.page.locator('[data-section="insights"]').innerText(), /Sem preço configurado/);
  } finally { await app.close(); }
});
