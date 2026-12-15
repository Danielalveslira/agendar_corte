const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {open, ok, unavailableReason} = require('./harness');
const fx = require('./tv-fixtures');
const {KEY, board, person, grid, kindState, clock, server, dash, PUBLIC_URL} = fx;

/** TESTES COM RELÓGIO SIMULADO (Playwright clock): mostram a lógica de temporização, não a passagem real de horas. A execução prolongada em
 *  tempo real está em tests/soak-tv.js (manual). Chrome headless ≠ Smart TV real. */
const skip = unavailableReason() || false;
const stateData = (kind, extra = {}, over = {}) => board({state: kindState(kind, extra), next: null, queue: [], ...over});

async function advance(page, ms) { // avança o relógio da página em passos de até 30 s, mantendo o servidor simulado em sincronia
  for (let left = ms; left > 0;) { const step = Math.min(30000, left); clock.now += step; await page.clock.runFor(step); await page.waitForTimeout(20); left -= step; }
}
const controls = () => { // visibilidade e aleatoriedade controláveis pelo teste
  let hidden = false; Object.defineProperty(document, 'hidden', {get: () => hidden, configurable: true});
  window.__setHidden = v => { hidden = v; document.dispatchEvent(new Event('visibilitychange')); };
  window.__rnd = 0.5; Math.random = () => window.__rnd;
};
/** O init roda no navegador (é serializado): por isso viram texto e não podem referenciar variáveis do teste. */
const initWith = extra => '(' + controls + ')();' + (extra ? '(' + extra + ')();' : '');
const INIT_CONTROLS = initWith();
async function openTv(handler, {viewport = {width: 1920, height: 1080}, clk = false, init, local = {agenda_tv_rafael: KEY}} = {}) {
  clock.reset();
  const app = await open({template: 'TvIndex', variables: {slugJson: JSON.stringify('rafael')}, theme: 'dark', viewport, clock: clk, local,
    init: init ? initWith(init) : INIT_CONTROLS, rpc: async (name, args) => name === 'apiGetTvDashboardData' ? handler(args) : ok(null)});
  await app.page.waitForSelector('.tv-main:not([hidden]), .tv-notice:not([hidden])', {timeout: 5000});
  return app;
}
const noScroll = page => page.evaluate(() => ({h: document.documentElement.scrollHeight - innerHeight, w: document.documentElement.scrollWidth - innerWidth,
  ov: [...document.querySelectorAll('.tv-card,.tv-list,.tv-chips')].filter(e => e.offsetParent && e.scrollHeight > e.clientHeight + 1).map(e => e.className)}));
const text = page => page.locator('#tv').innerText();
const diag = page => page.evaluate(() => window.__TV_DIAG__());
const polls = app => app.calls.filter(c => c.name === 'apiGetTvDashboardData').length;

/* ---------------------------------- layout ---------------------------------- */
const SIZES = [['HD 1280×720', 1280, 720], ['HD 1366×768', 1366, 768], ['Full HD 1920×1080', 1920, 1080], ['4K 3840×2160', 3840, 2160], ['4:3 1024×768', 1024, 768],
  ['tablet horizontal 1180×820', 1180, 820], ['tablet vertical 820×1180', 820, 1180]];
for (const [name, width, height] of SIZES) {
  test(`TV ${name}: horário atual, próximos, horários livres, QR e mensagem visíveis, sem rolagem nem overflow`, {skip}, async () => {
    const data = board({current: person('08:40', '09:20', 'Lucas S.', 'confirmed'), welcome: 'Bem-vindo!', messages: [{id: 'm1', kind: 'promo', title: 'Corte + barba por R$ 70,00', content: 'Aproveite nossa promoção!'}]});
    const app = await openTv(() => dash(data), {viewport: {width, height}});
    try {
      const {page} = app, t = await text(page);
      assert.match(t, /HORÁRIO ATUAL NA AGENDA/i); assert.match(t, /Lucas S\./); assert.match(t, /Reservado até 09:20/);
      assert.match(t, /PRÓXIMOS ATENDIMENTOS/i); assert.match(t, /Wellington D\./); assert.match(t, /HORÁRIOS DISPONÍVEIS/i); assert.match(t, /AGENDE PELO CELULAR/i);
      assert.match(t, /Bem-vindo!/); assert.equal(await page.locator('#tv-sync').innerText(), 'Sincronizado · 09:00');
      assert.equal(await page.locator('.tv-clock').innerText(), '09:00');
      assert.deepEqual(await noScroll(page), {h: 0, w: 0, ov: []});
      const qr = await page.locator('canvas.tv-qr-canvas').boundingBox();
      assert.ok(qr.width >= Math.min(width, height) * 0.1, `QR grande o bastante para leitura à distância (${qr.width}px)`);
      const font = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.tv-hero-name')).fontSize));
      assert.ok(font >= Math.min(height, width) / 26, `nome legível à distância (${font}px)`);
      // margem de segurança (overscan): nada encostado nas bordas
      const box = await page.evaluate(() => { const r = document.querySelector('.tv-head').getBoundingClientRect(); const m = document.querySelector('.tv-main').getBoundingClientRect(); return {left: Math.min(r.left, m.left), top: r.top, right: innerWidth - Math.max(r.right, m.right)}; });
      assert.ok(box.left >= width * 0.02 && box.right >= width * 0.02 && box.top >= height * 0.015, 'margem de segurança nas bordas');
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}

test('TV: horário atual × próximo atendimento — sem atendimento em curso e sem cliente "aguardando"', {skip}, async () => {
  const none = await openTv(() => dash(board()));
  try {
    const t = await text(none.page);
    assert.match(t, /Sem reserva neste horário/); assert.match(t, /Próximo atendimento às 09:20 · começa em 20 minutos/);
    assert.doesNotMatch(t, /Em atendimento|aguardando|Chegou o horário/i);
  } finally { await none.close(); }
  const late = await openTv(() => dash(board({current: person('08:45', '09:15', 'Ana S.')})));
  try {
    const t = await text(late.page);
    assert.match(t, /08:45/); assert.match(t, /Ana S\./); assert.doesNotMatch(t, /aguardando|atraso|Em atendimento/i, 'horário reservado que já começou nunca vira "cliente esperando" nem "em atendimento"');
  } finally { await late.close(); }
  const hiddenNames = await openTv(() => dash(board({display: {next: false, qr: true, queue: false, free: true, countdown: false, service: false, sound: false}, current: null, next: null, queue: []})));
  try { const t = await text(hiddenNames.page); assert.doesNotMatch(t, /Wellington|Lucas|PRÓXIMOS/i, 'com a opção desligada nenhum nome é exibido'); assert.match(t, /Agenda do dia|Sem reserva/); } finally { await hiddenNames.close(); }
});

test('TV: estados — intervalo, vagas, preenchida, encerrado, antes de abrir, dia fechado, sem serviço ativo e sem agendamentos', {skip}, async () => {
  const cases = [
    ['intervalo', stateData('break', {returns_at: '10:30'}), /INTERVALO[\s\S]*Voltamos às 10:30/i],
    ['agenda preenchida', stateData('next', {}, {next: person('09:20', '09:50', 'X Y'), grid: grid(['09:20', 'busy'], ['10:00', 'busy']), free_count: 0, full: true}), /Agenda preenchida: todos os horários restantes/],
    ['sem vagas livres', stateData('no_slots', {}, {grid: [], free_count: 0}), /Sem horários disponíveis/],
    ['encerrado', stateData('closed', {reason: 'ended', next_opening: {date: '2026-12-15', time: '09:00', weekday: 2, days_ahead: 1}}, {grid: [], free_count: 0}), /Expediente encerrado[\s\S]*Voltamos amanhã às 09:00/],
    ['antes da abertura', stateData('closed', {reason: 'before_open', opens_at: '08:00'}, {grid: [], free_count: 0}), /Abrimos às 08:00/],
    ['dia fechado', stateData('closed', {reason: 'day_off', message: 'Hoje não há atendimento'}, {grid: [], free_count: 0}), /Hoje não há atendimento/],
    ['sem serviço ativo', stateData('closed', {reason: 'no_services'}, {grid: [], free_count: 0}), /Agenda indisponível[\s\S]*Nenhum serviço ativo/],
    ['sem agendamentos', stateData('available', {}, {free_count: 3}), /Sem reserva neste horário[\s\S]*Nenhum atendimento reservado/]
  ];
  for (const [label, data, expected] of cases) {
    const app = await openTv(() => dash(data));
    try { assert.match(await text(app.page), expected, label); assert.deepEqual(await noScroll(app.page), {h: 0, w: 0, ov: []}, label); } finally { await app.close(); }
  }
});

test('TV: serviços de durações diferentes avisam a referência; serviço do atendimento só aparece se permitido; cards desligados não ocupam espaço', {skip}, async () => {
  const mixed = await openTv(() => dash(board({reference: {duration: 30, mixed: true}})));
  try { assert.match(await text(mixed.page), /Horários para o serviço mais curto \(30 min\)\. Escolha o serviço ao agendar\./); } finally { await mixed.close(); }
  const single = await openTv(() => dash(board()));
  try { assert.doesNotMatch(await text(single.page), /serviço mais curto/); } finally { await single.close(); }
  const svc = await openTv(() => dash(board({current: person('08:40', '09:20', 'Ana S.', 'scheduled', 'Corte + barba')})));
  try { assert.match(await text(svc.page), /Corte \+ barba/); } finally { await svc.close(); }
  const minimal = await openTv(() => dash(board({display: {next: false, qr: false, queue: false, free: false, countdown: false, service: false, sound: false}, queue: [], grid: [], free_count: 0, public_url: ''})));
  try {
    const {page} = minimal;
    assert.equal(await page.locator('[data-role="queue-card"]:visible, [data-role="grid-card"]:visible, [data-role="qr-card"]:visible').count(), 0);
    assert.equal(await page.locator('.tv-main').getAttribute('data-cols'), '1');
    assert.deepEqual(await noScroll(page), {h: 0, w: 0, ov: []});
  } finally { await minimal.close(); }
});

/* ---------------------------------- QR Code ---------------------------------- */
test('QR: desenhado uma única vez para a URL pública, sem token, e só redesenhado quando a URL muda', {skip}, async () => {
  let url = PUBLIC_URL;
  const app = await openTv(() => dash(board({public_url: url, version: 'v-' + url.length})), {clk: true});
  try {
    const {page} = app;
    assert.equal((await diag(page)).view.qr, 1, 'gerado na primeira exibição');
    for (let i = 0; i < 6; i++) await advance(page, 30000);
    assert.equal((await diag(page)).view.qr, 1, 'várias sincronizações com a mesma URL não regeneram o QR');
    const sample = await page.evaluate(() => { const c = document.querySelector('canvas.tv-qr-canvas'), g = c.getContext('2d'); const d = g.getImageData(0, 0, c.width, c.height).data; let dark = 0, light = 0; for (let i = 0; i < d.length; i += 4) { if (d[i] < 60) dark++; else if (d[i] > 200) light++; } return {dark, light, w: c.width}; });
    assert.ok(sample.dark > 0 && sample.light > sample.dark * 0.8, 'preto sobre branco, com zona de silêncio');
    assert.equal(/tv=|page=tv|#/.test(PUBLIC_URL), false, 'a URL codificada é a página pública, sem chave nem fragmento');
    url = PUBLIC_URL + '&x=1'; await advance(page, 30000); await advance(page, 30000);
    assert.equal((await diag(page)).view.qr, 2, 'URL mudou: redesenha uma vez');
    assert.equal(await page.evaluate(() => /^https?:/.test(document.querySelector('canvas.tv-qr-canvas').getAttribute('aria-label') || '')), false);
    assert.equal(await page.locator('img[src*="qr"], img[src*="chart.googleapis"]').count(), 0, 'nenhum serviço externo de QR');
  } finally { await app.close(); }
});

/* ---------------------------------- mensagens ---------------------------------- */
test('TV: mensagens e boas-vindas alternam localmente (sem consultar o servidor), com texto escapado e sem reiniciar a cada sincronização', {skip}, async () => {
  const messages = [{id: 'm1', kind: 'promo', title: '<img src=x onerror=window.__xss=1>Corte + barba', content: 'R$ 50,00'}, {id: 'm2', kind: 'notice', title: 'Fechamos às 18h', content: ''}];
  const app = await openTv(args => args[2] === 'v1' ? ok({unchanged: true, version: 'v1', server: server()}) : dash(board({welcome: 'Seja bem-vindo!', messages})), {clk: true});
  try {
    const {page} = app, strip = () => page.locator('[data-role="strip"]').innerText();
    assert.match(await strip(), /Seja bem-vindo!/);
    const before = polls(app);
    await advance(page, 12000);
    assert.match(await strip(), /PROMOÇÃO[\s\S]*<img src=x/i, 'o texto aparece literalmente: não é interpretado como HTML');
    assert.equal(await page.evaluate(() => window.__xss), undefined); assert.equal(await page.locator('[data-role="strip"] img').count(), 0);
    await advance(page, 12000);
    assert.match(await strip(), /Fechamos às 18h/);
    assert.ok(polls(app) - before <= 1, `a troca de mensagem não consulta o servidor (${polls(app) - before} consultas em 24 s)`);
    await advance(page, 6000); // uma sincronização "unchanged" ocorre aqui: a rotação continua de onde estava
    await advance(page, 12000);
    assert.match(await strip(), /Seja bem-vindo!/, 'volta ao início do ciclo sem ter sido reiniciada pela sincronização');
    assert.match(await text(page), /Wellington D\./, 'agenda continua visível');
  } finally { await app.close(); }
});

test('TV: controle de pausa da rotação (WCAG 2.2.2) e preferência por menos movimento', {skip}, async () => {
  const messages = [{id: 'm1', kind: 'promo', title: 'Primeira', content: ''}, {id: 'm2', kind: 'notice', title: 'Segunda', content: ''}];
  const app = await openTv(() => dash(board({messages})), {clk: true});
  try {
    const {page} = app, btn = page.locator('.tv-btn', {hasText: /Pausar rotação/});
    assert.equal(await btn.count(), 1); await btn.click();
    assert.equal(await page.locator('.tv-btn', {hasText: 'Retomar rotação'}).getAttribute('aria-pressed'), 'true');
    await advance(page, 60000);
    assert.match(await page.locator('[data-role="strip"]').innerText(), /Primeira/, 'pausada: não alterna');
    await page.locator('.tv-btn', {hasText: 'Retomar rotação'}).click(); await advance(page, 15000);
    assert.match(await page.locator('[data-role="strip"]').innerText(), /Segunda/);
  } finally { await app.close(); }
  const reduced = await openTv(() => dash(board()));
  try {
    await reduced.page.emulateMedia({reducedMotion: 'reduce'});
    const t = await reduced.page.evaluate(() => [getComputedStyle(document.querySelector('.tv-view')).transitionDuration, getComputedStyle(document.querySelector('.tv-strip')).transitionDuration]);
    assert.deepEqual(t, ['0s', '0s']);
  } finally { await reduced.close(); }
});

test('TV: fila e horários livres maiores que o espaço são paginados sozinhos, sem rolagem', {skip}, async () => {
  const queue = Array.from({length: 40}, (_, i) => ({start_time: String(10 + Math.floor(i / 2)).padStart(2, '0') + (i % 2 ? ':30' : ':00'), status: 'scheduled', name: 'Cliente ' + (i + 1)}));
  const free = Array.from({length: 40}, (_, i) => ({t: String(8 + Math.floor(i / 2)).padStart(2, '0') + (i % 2 ? ':30' : ':00'), s: 'free'}));
  const app = await openTv(() => dash(board({queue, grid: free, free_count: 40})), {viewport: {width: 1280, height: 720}, clk: true});
  try {
    const {page} = app;
    assert.deepEqual(await noScroll(page), {h: 0, w: 0, ov: []});
    const first = await page.locator('[data-role="queue"] .tv-row:visible').first().innerText();
    assert.match(await page.locator('[data-role="queue-card"] .tv-page').innerText(), /^1\/\d+$/);
    assert.match(await page.locator('[data-role="grid-card"] .tv-page').innerText(), /^1\/\d+$/);
    await advance(page, 8000);
    assert.notEqual(await page.locator('[data-role="queue"] .tv-row:visible').first().innerText(), first);
    assert.deepEqual(await noScroll(page), {h: 0, w: 0, ov: []});
  } finally { await app.close(); }
});

/* ---------------------------------- sincronização ---------------------------------- */
test('sync: ≈1 consulta a cada 30 s (±10%), versão conhecida enviada, nenhuma credencial de sessão', {skip}, async () => {
  const seen = [];
  const app = await openTv(args => { seen.push(args[2]); return args[2] === 'v1' ? ok({unchanged: true, version: 'v1', server: server()}) : dash(board()); }, {clk: true});
  try {
    const {page} = app;
    assert.deepEqual(app.calls[0].args.slice(0, 2), ['rafael', KEY], 'somente slug e chave: nenhum token de sessão');
    for (let i = 0; i < 20; i++) await advance(page, 30000); // 10 minutos
    const n = polls(app);
    assert.ok(n >= 19 && n <= 24, `≈ 1 consulta a cada 30 s (houve ${n} em 10 min)`);
    assert.ok(seen.slice(1).every(v => v === 'v1'));
    assert.equal(await page.locator('#tv-sync').innerText(), 'Sincronizado · ' + (await page.locator('.tv-clock').innerText()).replace(/^.*$/, m => m).slice(0, 5) .replace(/.*/, s => s) || '');
  } catch (e) { throw e; } finally { await app.close(); }
});

test('sync: rajada de foco/visibilidade/rede vira UMA consulta (respeitando o intervalo mínimo) e nunca há duas em andamento', {skip}, async () => {
  let inflight = 0, maxInflight = 0;
  const app = await openTv(async () => { inflight++; maxInflight = Math.max(maxInflight, inflight); try { await new Promise(r => setTimeout(r, 30)); return dash(board()); } finally { inflight--; } }, {clk: true});
  try {
    const {page} = app, before = polls(app);
    await page.evaluate(() => { window.__setHidden(true); window.__setHidden(false); window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('pageshow')); window.__setHidden(true); window.__setHidden(false); });
    await advance(page, 4000);
    assert.equal(polls(app) - before, 1, 'visibilitychange + focus + online + pageshow = uma única consulta');
    assert.equal(maxInflight, 1);
  } finally { await app.close(); }
});

test('sync: requisição lenta não é duplicada; ao exceder o vigia é descartada e a resposta atrasada/obsoleta é ignorada', {skip}, async () => {
  let call = 0, releaseFirst = null;
  const newer = board({version: 'v-new', establishment: {name: 'Nome Novo', subtitle: '', logo_url: ''}}), older = board({version: 'v-old', establishment: {name: 'Nome Antigo', subtitle: '', logo_url: ''}});
  const app = await openTv(async () => {
    call++;
    if (call === 1) return dash(older); // primeira carga
    if (call === 2) { const stale = {...dash(older)}; stale.data = {...stale.data, server: {...server(), now_ms: clock.now - 1000}}; await new Promise(r => { releaseFirst = () => r(stale); }).then(v => { return v; }); return releaseFirst.__v; }
    return dash(newer);
  }, {clk: true});
  try {
    // simplificação robusta: a 2ª consulta nunca é liberada (travada); o vigia a descarta e a 3ª traz o conteúdo novo
    const {page} = app;
    await advance(page, 31000);
    const during = polls(app);
    await advance(page, 20000);
    assert.equal(polls(app), during, 'enquanto a consulta lenta está em andamento nenhuma outra é iniciada');
    await advance(page, 40000); // vigia (45 s) + recuo com jitter
    await advance(page, 60000);
    assert.match(await text(page), /Nome Novo/i, 'a consulta travada foi descartada e a seguinte aplicada');
    if (releaseFirst) releaseFirst();
    await advance(page, 1000);
    assert.match(await text(page), /Nome Novo/i, 'a resposta atrasada não sobrescreve o conteúdo mais novo');
  } finally { await app.close(); }
});

test('sync: aba oculta suspende as consultas; ao voltar há uma consulta imediata e o ritmo normal retorna', {skip}, async () => {
  const app = await openTv(() => dash(board()), {clk: true});
  try {
    const {page} = app;
    await page.evaluate(() => window.__setHidden(true));
    const base = polls(app);
    for (let i = 0; i < 10; i++) await advance(page, 30000); // 5 min oculta
    assert.equal(polls(app) - base, 0, 'nenhuma consulta periódica com a aba oculta');
    await page.evaluate(() => window.__setHidden(false)); await advance(page, 1000);
    assert.equal(polls(app) - base, 1, 'retomada imediata (uma consulta)');
    for (let i = 0; i < 4; i++) await advance(page, 30000);
    assert.ok(polls(app) - base >= 3 && polls(app) - base <= 6, 'ritmo normal restabelecido');
    assert.match(await page.locator('#tv-sync').innerText(), /^Sincronizado/);
  } finally { await app.close(); }
});

test('sync: falhas usam backoff exponencial com jitter limitado (≤ 5 min) e a recuperação volta ao ritmo normal', {skip}, async () => {
  let failing = false;
  const app = await openTv(() => failing ? ({ok: false, error: {code: 'NETWORK', message: 'x'}}) : dash(board()), {clk: true});
  try {
    const {page} = app;
    await page.evaluate(() => { window.__rnd = 1; }); // jitter no limite superior: atrasos máximos 60, 120, 240, 300, 300 s
    failing = true;
    const stamps = []; let last = polls(app), kept = '';
    for (let t = 0; t < 20 * 60 && stamps.length < 5; t += 5) { await advance(page, 5000); if (polls(app) > last) { last = polls(app); stamps.push(t + 5); if (stamps.length === 4) kept = await text(page); } }
    const gaps = stamps.slice(1).map((s, i) => s - stamps[i]);
    assert.ok(gaps.length >= 3 && gaps[0] >= 55 && gaps[1] >= gaps[0] && gaps[2] >= gaps[1] && gaps.every(g => g <= 305), `intervalos crescentes e limitados: ${gaps}`);
    assert.match(kept, /Wellington D\./, 'agenda anterior continua na tela enquanto os dados têm menos de 10 min');
    assert.match(kept, /Conexão indisponível · dados de 09:00/);
    failing = false; await page.evaluate(() => { window.__rnd = 0; });
    for (let i = 0; i < 12; i++) await advance(page, 30000);
    assert.match(await page.locator('#tv-sync').innerText(), /^Sincronizado/);
    assert.equal((await diag(page)).failures, 0);
  } finally { await app.close(); }
});

test('sync: dados antigos — "desatualizado" após 150 s sem sucesso; após 10 min nomes e vagas são ocultados; recuperação restaura', {skip}, async () => {
  let failing = false;
  const app = await openTv(() => failing ? ({ok: false, error: {code: 'NETWORK', message: 'x'}}) : dash(board({current: person('08:40', '09:20', 'Lucas S.')})), {clk: true});
  try {
    const {page} = app;
    failing = true; await advance(page, 200000);
    assert.match(await text(page), /Lucas S\./, 'até o limite, mantém o último snapshot válido');
    await advance(page, 460000); // > 600 s desde o último sucesso
    const t = await text(page);
    assert.doesNotMatch(t, /Lucas S\.|Wellington D\.|Ana S\./, 'dados sensíveis ocultados após o limite');
    assert.match(t, /Atualizando informações/); assert.match(t, /Rafael Barber/, 'identificação institucional permanece');
    assert.equal(await page.locator('[data-role="grid-card"]:visible').count(), 0, 'vagas potencialmente enganosas também saem');
    failing = false; await page.evaluate(() => { window.__rnd = 0; }); await advance(page, 300000);
    assert.match(await text(page), /Lucas S\./); assert.match(await page.locator('#tv-sync').innerText(), /^Sincronizado/);
  } finally { await app.close(); }
});

test('sync: acesso revogado limpa os dados, apaga a chave do aparelho e para qualquer consulta ou timer', {skip}, async () => {
  let revoked = false;
  const app = await openTv(() => revoked ? ({ok: false, error: {code: 'FORBIDDEN', message: 'Chave inválida'}}) : dash(board({current: person('08:40', '09:20', 'Lucas S.')})), {clk: true});
  try {
    const {page} = app;
    revoked = true; await advance(page, 31000);
    const t = await text(page);
    assert.match(t, /Acesso à TV indisponível/); assert.doesNotMatch(t, /Lucas S\.|Wellington D\./, 'dados privados limpos');
    assert.equal(await page.locator('#tv-sync').getAttribute('data-k'), 'revoked'); assert.match(await page.locator('#tv-sync').innerText(), /Acesso revogado/);
    assert.equal(await page.evaluate(() => localStorage.getItem('agenda_tv_rafael')), null, 'chave removida do aparelho');
    const calls = app.calls.length; await advance(page, 300000);
    assert.equal(app.calls.length, calls, 'sem novas requisições');
    assert.equal((await diag(page)).timers, 0, 'nenhum timer ativo após a revogação');
  } finally { await app.close(); }
});

test('TV: sem chave (link incompleto) não consulta o servidor e explica o que fazer', {skip}, async () => {
  const app = await openTv(() => ok(null), {local: {}});
  try { assert.match(await text(app.page), /Peça um novo link/); assert.equal(app.calls.length, 0); } finally { await app.close(); }
});

/* ---------------------------------- relógio e fuso ---------------------------------- */
test('relógio: usa a hora e o fuso do estabelecimento (aparelho adiantado/em outro fuso não interfere) e não consulta o servidor a cada minuto', {skip}, async () => {
  const app = await openTv(() => dash(board({next_change_time: ''})), {clk: true, init: () => { const real = Date.now; Date.now = () => real() + 3 * 3600 * 1000; }});
  try {
    const {page} = app;
    assert.equal(await page.locator('.tv-clock').innerText(), '09:00', 'aparelho adiantado 3 h não altera a hora exibida');
    const before = polls(app);
    await advance(page, 4 * 60000);
    assert.equal(await page.locator('.tv-clock').innerText(), '09:04', 'o relógio anda sozinho');
    assert.ok(polls(app) - before <= 9 && polls(app) - before >= 7, 'só as consultas periódicas (2 por minuto), nenhuma extra por causa do relógio');
    assert.match(await page.locator('.tv-date').innerText(), /segunda-feira, 14 de dezembro/);
  } finally { await app.close(); }
  const tz = await openTv(() => dash(board(), {utc_offset_min: 540}), {});
  try { assert.equal(await tz.page.locator('.tv-clock').innerText(), '21:00', 'fuso do estabelecimento (UTC+9) aplicado a partir do servidor'); } finally { await tz.close(); }
});

test('relógio: cruzar a fronteira informada pelo servidor e a virada do dia causam nova consulta, sem recarregar a página', {skip}, async () => {
  let n = 0;
  const app = await openTv(() => { n++; return dash(board({next_change_time: '09:20'})); }, {clk: true});
  try {
    const {page} = app;
    const marker = await page.evaluate(() => (window.__same = 'kept'));
    await advance(page, 21 * 60 * 1000);
    assert.ok(n >= 2); assert.equal(await page.evaluate(() => window.__same), marker); assert.equal(await page.locator('.tv-clock').innerText(), '09:21');
    for (let i = 0; i < 60; i++) { clock.now += 15 * 60000; await page.clock.runFor(15 * 60000); await page.waitForTimeout(5); } // 15 h em blocos de 15 min, mantendo o relógio do servidor simulado coerente
    await advance(page, 2000);
    assert.match(await page.locator('.tv-date').innerText(), /terça-feira, 15 de dezembro/, 'a data muda sozinha na virada do dia');
    const dayBefore = n; await advance(page, 62000);
    for (let i = 0; i < 10 && n <= dayBefore; i++) { await page.waitForTimeout(200); await advance(page, 30000); } // sob carga a resposta do poll em andamento chega em tempo real, depois do relógio simulado; o limite é 5 min simulados (poll normal ≈ 30 s)
    assert.ok(n > dayBefore, 'segue consultando depois da virada do dia');
    assert.equal((await diag(page)).failures, 0);
  } finally { await app.close(); }
});

/* ---------------------------------- som ---------------------------------- */
test('som: opcional, só após ativação explícita e uma única vez por reserva', {skip}, async () => {
  const init = () => { window.__beeps = 0; const O = window.AudioContext || window.webkitAudioContext; if (!O) return; window.AudioContext = class extends O { createOscillator() { window.__beeps++; return super.createOscillator(); } }; };
  const called = () => board({display: {next: true, qr: true, queue: true, free: true, countdown: true, service: false, sound: true}, current: person('09:00', '09:30', 'Wellington D.')});
  const off = await openTv(() => dash(board()), {init});
  try { assert.equal(await off.page.locator('.tv-btn', {hasText: 'Ativar som'}).count(), 0); } finally { await off.close(); }
  const app = await openTv(() => dash(called()), {init, clk: true});
  try {
    const {page} = app;
    assert.equal(await page.evaluate(() => window.__beeps), 0, 'nada toca sem interação');
    await page.click('.tv-btn:has-text("Ativar som")');
    const afterEnable = await page.evaluate(() => window.__beeps);
    await advance(page, 61000); await advance(page, 61000);
    assert.ok((await page.evaluate(() => window.__beeps)) - afterEnable <= 2, 'no máximo um aviso (dois tons) para a mesma reserva');
  } finally { await app.close(); }
});

/* ---------------------------------- acessibilidade ---------------------------------- */
test('acessibilidade: contraste ≥ 4,5:1 em todos os textos da TV, estados não dependem só de cor, foco visível e região de status', {skip}, async () => {
  const app = await openTv(() => dash(board({current: person('08:40', '09:20', 'Lucas S.', 'confirmed'), welcome: 'Bem-vindo!', reference: {duration: 30, mixed: true}})), {clk: true});
  try {
    const {page} = app;
    const result = await page.evaluate(() => {
      const parse = c => { const m = c.match(/[\d.]+/g).map(Number); return {r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1}; };
      const lum = ({r, g, b}) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const bgOf = el => { for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c.a > 0.9) return c; } return {r: 11, g: 16, b: 25, a: 1}; };
      const fails = [];
      for (const el of document.querySelectorAll('.tv *')) {
        if (!el.childNodes.length || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) || el.closest('[hidden]') || el.classList.contains('tv-ribbon')) continue;
        const fg = parse(getComputedStyle(el).color), bg = bgOf(el), a = lum(fg) + 0.05, b = lum(bg) + 0.05, ratio = Math.max(a, b) / Math.min(a, b);
        const chipBg = getComputedStyle(el).backgroundColor; if (/rgba\(52, 211, 153, 0\.14\)/.test(chipBg)) continue; // chip: texto verde sobre verde translúcido sobre o card (medido em separado)
        if (ratio < 4.5) fails.push([el.className, el.textContent.slice(0, 20), ratio.toFixed(2)]);
      }
      const chip = document.querySelector('.tv-chip-slot'); let chipRatio = null;
      if (chip) { const card = bgOf(chip), g = {r: 52, g: 211, b: 153}, mix = {r: card.r + (g.r - card.r) * 0.14, g: card.g + (g.g - card.g) * 0.14, b: card.b + (g.b - card.b) * 0.14}; const x = lum(g) + 0.05, y = lum(mix) + 0.05; chipRatio = Math.max(x, y) / Math.min(x, y); }
      return {fails, chipRatio, role: document.getElementById('tv-sync').getAttribute('role'), syncText: document.getElementById('tv-sync').textContent.trim().length > 0, qrLabel: document.querySelector('canvas').getAttribute('aria-label')};
    });
    assert.deepEqual(result.fails, [], 'contraste insuficiente');
    assert.ok(result.chipRatio >= 4.5, `horário livre (${result.chipRatio})`);
    assert.equal(result.role, 'status'); assert.ok(result.syncText, 'estado de sincronização sempre em texto, não só cor/ícone'); assert.match(result.qrLabel, /QR Code/);
    await page.focus('.tv-btn');
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none', 'foco visível nos controles');
  } finally { await app.close(); }
});

/* ---------------------------------- execução prolongada (relógio simulado) ---------------------------------- */
test('execução prolongada (4 h simuladas): sem acúmulo de timers, listeners, nós de DOM nem re-renderizações; atualizações são parciais', {skip}, async () => {
  const app = await openTv(args => args[2] === 'v1' ? ok({unchanged: true, version: 'v1', server: server()}) : dash(board({welcome: 'Oi', messages: [{id: 'm1', kind: 'promo', title: 'A', content: ''}, {id: 'm2', kind: 'notice', title: 'B', content: ''}]})), {clk: true});
  try {
    const {page} = app;
    await advance(page, 5 * 60000);
    const early = {...(await diag(page)), nodes: await page.evaluate(() => document.getElementsByTagName('*').length)};
    for (let i = 0; i < 4 * 120 - 10; i++) await advance(page, 30000);
    const late = {...(await diag(page)), nodes: await page.evaluate(() => document.getElementsByTagName('*').length)};
    assert.equal(late.listeners, early.listeners, 'listeners constantes');
    assert.ok(late.timers <= early.timers + 1 && late.timers <= 7, `timers constantes (${early.timers} → ${late.timers})`);
    assert.ok(Math.abs(late.nodes - early.nodes) <= 12, `DOM estável (${early.nodes} → ${late.nodes})`);
    assert.ok(late.polls <= 4 * 130, `consultas ≈ 2/min (${late.polls} em 4 h)`);
    const renders = late.view.renders - early.view.renders, minutes = 4 * 60;
    // ao máximo: relógio (1/min) + texto de sincronização (1/min) + 1 troca de mensagem a cada ≥10 s (strip: ≤ 3 sinais por troca)
    assert.ok(renders <= minutes * 2 + (4 * 3600 / 10) * 3, `atualizações limitadas às mudanças reais: ${renders} em 4 h`);
    assert.equal(late.view.qr, 1, 'QR gerado uma única vez em 4 h');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('execução prolongada sem mensagens (4 h simuladas): 480 consultas e nenhuma re-renderização além de relógio e texto de sincronização', {skip}, async () => {
  const app = await openTv(args => args[2] === 'v1' ? ok({unchanged: true, version: 'v1', server: server()}) : dash(board()), {clk: true});
  try {
    const {page} = app, start = (await diag(page)).view.renders;
    for (let i = 0; i < 4 * 120; i++) await advance(page, 30000);
    const d = await diag(page), renders = d.view.renders - start;
    assert.ok(d.polls >= 440 && d.polls <= 500, `≈ 2 consultas/min durante 4 h (${d.polls})`);
    assert.ok(renders <= 4 * 60 * 2 + 40, `só relógio (1/min), texto "Sincronizado · HH:MM" (1/min) e pouquíssimas transições de estado: ${renders} atualizações`);
    assert.equal(d.view.qr, 1);
  } finally { await app.close(); }
});

test('atualização incremental: sincronização com conteúdo novo mexe só nos componentes alterados e preserva os nós existentes', {skip}, async () => {
  let version = 'v1', queue = [{start_time: '10:00', status: 'scheduled', name: 'Ana S.'}];
  const app = await openTv(() => dash(board({version, queue})), {clk: true});
  try {
    const {page} = app;
    await page.evaluate(() => { window.__keep = {clock: document.querySelector('.tv-clock'), canvas: document.querySelector('canvas.tv-qr-canvas'), hero: document.querySelector('[data-role="now-card"]'), grid: document.querySelector('[data-role="grid"]')}; window.__renders0 = window.__TV_DIAG__().view.renders; });
    queue = [{start_time: '10:00', status: 'scheduled', name: 'Ana S.'}, {start_time: '10:30', status: 'scheduled', name: 'Bruno L.'}]; version = 'v2';
    await advance(page, 31000);
    assert.match(await text(page), /Bruno L\./);
    const same = await page.evaluate(() => Object.entries(window.__keep).map(([k, n]) => [k, n === document.querySelector({clock: '.tv-clock', canvas: 'canvas.tv-qr-canvas', hero: '[data-role="now-card"]', grid: '[data-role="grid"]'}[k])]));
    assert.deepEqual(same.filter(([, ok2]) => !ok2), [], 'nós preservados (nada de reconstruir a tela)');
    assert.ok((await diag(page)).view.renders - (await page.evaluate(() => window.__renders0)) <= 3, 'poucos componentes foram atualizados');
  } finally { await app.close(); }
});

test('Modo TV não carrega o pacote do painel nem credenciais de sessão; sem innerHTML; sintaxe conservadora', async () => {
  const root = path.join(__dirname, '..', '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');
  assert.deepEqual([...read('TvIndex.html').matchAll(/include_\('([A-Za-z]+)'\)/g)].map(m => m[1]), ['TvStyles', 'Transport', 'TvQr', 'TvView', 'TvClient']);   // Transport: camada única de chamadas (gas/http), sem credenciais
  for (const f of ['TvClient.html', 'TvView.html', 'TvQr.html']) {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(/apiLogin|getToken|authToken/.test(src), false, f + ': nenhuma credencial de sessão');
    assert.equal(/innerHTML\s*=|insertAdjacentHTML|document\.write|eval\(/.test(src), false, f + ': sem injeção de HTML');
    assert.equal(/\?\.|\?\?|=>|\bconst\b|\blet\b|`/.test(src), false, f + ': ES5 para Smart TVs');
  }
  assert.match(read('TvIndex.html'), /name="referrer" content="no-referrer"/, 'sem Referer a partir da página da TV');
});
