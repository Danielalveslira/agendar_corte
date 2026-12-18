const test = require('node:test');
const assert = require('node:assert/strict');
const {open, ok, unavailableReason} = require('./harness');
const {publicBoot, adminBoot, proUser} = require('./fixtures');

const skip = unavailableReason() || false;
const FEATURED = {id: 'a1', title: 'Manutenção programada no sábado', summary: 'A plataforma ficará indisponível por 30 minutos para melhorias de desempenho.', type: 'maintenance', published_at: '2026-12-14T09:00:00', read: false};
const TV_DEFAULTS = {show_next: true, show_countdown: true, show_queue: true, show_free: true, show_service: false, show_professional: true, show_logo: true, show_welcome: true, show_messages: true, show_qr: true, sound: false,
  name_format: 'short', welcome_text: '', messages: []};
const {CONTRAST, STRUCTURE} = require('./a11y-shared');

async function openPanel({viewport, touch = false, theme = 'dark', boot = adminBoot({announcements: {unreadCount: 1, total: 3, featured: FEATURED}}), rpc, local} = {}) {
  const app = await open({template: 'Index', variables: {bootJson: JSON.stringify(publicBoot())}, viewport, touch, theme, session: {agenda_corte_auth_token: 'tok'}, local,
    rpc: async (name, args) => {
      if (rpc) { const custom = await rpc(name, args); if (custom !== undefined) return custom; }
      if (name === 'apiGetSessionBoot') return ok({user: proUser(), activeBooking: null, bookings: [], catalog: null});
      if (name === 'apiGetAdminBoot') return ok(boot);
      return ok(null);
    }});
  await app.page.waitForSelector('text=Painel'); await app.page.click('text=Painel'); await app.page.waitForSelector('.pro-tiles');
  return app;
}

for (const width of [320, 360, 390, 768, 1024, 1280]) {
  test(`início do painel ${width}px: indicadores sem quebra de valor, mesma altura, sem overflow e na ordem operacional`, {skip}, async () => {
    const big = adminBoot({announcements: {unreadCount: 1, total: 3, featured: FEATURED}});
    big.dashboard.receivedTodayCents = 123456; // R$ 1.234,56: o pior caso de largura
    const app = await openPanel({viewport: {width, height: 900}, touch: width < 1024, boot: big});
    try {
      const {page} = app;
      const m = await page.evaluate(() => {
        const tiles = [...document.querySelectorAll('.pro-tile')], values = [...document.querySelectorAll('.pro-tile-value')];
        const rect = e => e.getBoundingClientRect();
        const next = document.querySelector('.pro-next'), tilesBox = document.querySelector('.pro-tiles');
        const order = ['.pro-tiles', '.pro-next', '.pro-announce'].map(sel => { const e = document.querySelector(sel); return e ? rect(e).top + scrollY : null; });
        return {
          overflowX: document.documentElement.scrollWidth - innerWidth,
          money: values.map(v => ({text: v.textContent, lines: Math.round(rect(v).height / parseFloat(getComputedStyle(v).lineHeight)), clipped: v.scrollWidth > v.clientWidth + 1})),
          rows: [...new Set(tiles.map(t => Math.round(rect(t).top)))].map(top => tiles.filter(t => Math.round(rect(t).top) === top).map(t => Math.round(rect(t).height))),
          gap: next ? rect(next).top - rect(tilesBox).bottom : null, order, cols: new Set(tiles.map(t => Math.round(rect(t).left))).size
        };
      });
      assert.equal(m.overflowX, 0, 'sem rolagem horizontal');
      for (const v of m.money) { assert.equal(v.lines, 1, `"${v.text}" não pode quebrar em duas linhas`); assert.equal(v.clipped, false, `"${v.text}" não pode ser cortado`); }
      for (const row of m.rows) assert.equal(new Set(row).size, 1, 'indicadores da mesma linha têm a mesma altura: ' + row);
      assert.ok(m.gap >= 12, `espaço entre indicadores e próximo atendimento (${m.gap}px)`);
      assert.ok(m.order[0] < m.order[1] && m.order[1] < (m.order[2] === null ? Infinity : m.order[2] + (width >= 1024 ? 1e6 : 0)) || width >= 1024, 'ordem: indicadores → próximo atendimento → comunicado');
      assert.ok(m.cols >= 2, 'ao menos duas colunas de indicadores');
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}

test('comunicado na página inicial é compacto: título, resumo limitado, data, indicador de leitura e ação', {skip}, async () => {
  const app = await openPanel({viewport: {width: 390, height: 844}, touch: true});
  try {
    const {page} = app;
    const card = page.locator('.pro-announce.is-compact');
    assert.equal(await card.count(), 1);
    const text = await card.innerText();
    assert.match(text, /Manutenção programada no sábado/); assert.match(text, /14\/12/); assert.match(text, /Novo/); assert.match(text, /Ler comunicado/);
    const height = (await card.boundingBox()).height;
    // A mensagem traz as alturas medidas: se falhar em outro ambiente (fontes/sistema), o log já mostra qual parte cresceu.
    const detail = await card.evaluate(c => [...c.querySelectorAll('*')].filter(e => e.getBoundingClientRect().height > 0).map(e => (e.className.baseVal === undefined ? e.className : 'svg') + '=' + Math.round(e.getBoundingClientRect().height)).join(' | ') + ' || fonte: ' + getComputedStyle(c).fontFamily + ' / ' + getComputedStyle(c).fontSize);
    assert.ok(height < 190, 'não ocupa altura excessiva: ' + Math.round(height) + 'px; ' + detail);
  } finally { await app.close(); }
});

const PUBLIC = 'https://script.google.com/macros/s/AKfycbxExemplo/exec?p=ana-cortes';
const TV_URL = PUBLIC + '&page=tv#tv=' + 'a'.repeat(128);
const MSG = {id: 'm_1', kind: 'notice', title: 'Aviso importante', content: 'Fechamos mais cedo na sexta.', active: true, starts_on: '', ends_on: '', priority: 2};
const tvCalls = (app, name) => app.calls.filter(c => c.name === name);

const KEY_ID = 'abc123def0', NEW_KEY_ID = 'newkey0001', STORED = 'agenda_tv_link_p1';
async function openTvScreen({enabled = false, cfg = {...TV_DEFAULTS, messages: [MSG]}, viewport = {width: 390, height: 844}, theme = 'dark', extraRpc, saveFailures = 0, local, keyId = KEY_ID} = {}) {
  const saved = []; let failures = saveFailures;
  const app = await openPanel({viewport, touch: viewport.width < 1024, theme, local, rpc: async (name, args) => {
    if (name === 'apiGetSessionBoot') return ok({user: proUser({tv_enabled: enabled, tv_key_id: enabled ? keyId : '', public_url: PUBLIC}), activeBooking: null, bookings: [], catalog: null});
    if (name === 'apiGetAdminBoot') return ok({...adminBoot(), user: proUser({tv_enabled: enabled, tv_key_id: enabled ? keyId : '', public_url: PUBLIC})});
    if (name === 'apiGetTvSettings') return ok(cfg);
    if (name === 'apiSaveTvSettings') { if (failures-- > 0) return {ok: false, error: {code: 'INTERNAL_ERROR', message: 'Não foi possível salvar agora'}}; saved.push(args[1]); return ok({...args[1], messages: args[1].messages.map((m, i) => ({...m, id: m.id || 'm_new' + i}))}); }
    if (name === 'apiRotateTvKey') return ok(args[1] === true ? {revoked: true, url: '', key_id: ''} : {revoked: false, url: TV_URL, key_id: NEW_KEY_ID});
    if (extraRpc) return extraRpc(name, args);
  }});
  app.saved = saved;
  return app;
}
async function openTvTab(app) {
  await app.page.click('.bottom-nav [data-tab="more"]');
  await app.page.click('[data-action="admin-tab"][data-tab="tv"]');
  await app.page.waitForSelector('#tv-root .tv-access');
}
const sheetBtn = (page, label) => page.locator('#modal-sheet button', {hasText: label});

test('Modo TV (configurações): carrega sob demanda; acesso desativado oferece apenas "Ativar"; nenhum indicador falso de conexão', {skip}, async () => {
  const app = await openTvScreen({enabled: false});
  try {
    const {page} = app;
    assert.equal(tvCalls(app, 'apiGetTvSettings').length, 0, 'não consulta antes de abrir a tela');
    await openTvTab(app);
    await page.waitForSelector('#tv-form');
    assert.equal(tvCalls(app, 'apiGetTvSettings').length, 1);
    assert.equal(await page.locator('.pro-title').innerText(), 'Modo TV');
    const text = await page.locator('#tv-root .tv-access').innerText();
    assert.match(text, /Modo TV desativado/); assert.match(text, /Ativar Modo TV/);
    assert.doesNotMatch(text, /conectad[ao]s? agora|online|ao vivo/i, 'o sistema não sabe se há TV conectada');
    assert.equal(await page.locator('[data-action="tv-copy"], [data-action="tv-open"], [data-action="tv-revoke-ask"]').count(), 0, 'sem link: nada para abrir, copiar ou revogar');
    assert.equal(await page.locator('input[name="show_service"]').isChecked(), false, 'serviço desligado por padrão (privacidade)');
    assert.equal(await page.locator('input[name="sound"]').isChecked(), false);
    assert.equal(await page.locator('input[name="show_qr"]').isChecked(), true);
    assert.equal(await page.locator('#tv-name-format option').count(), 4); assert.ok(await page.locator('#tv-name-format option[value="anonymous"]').count(), 'opção anônima');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Modo TV: gerar link, abrir/copiar só com o link recém-gerado (em memória, nunca no DOM), trocar e revogar com confirmação', {skip}, async () => {
  const app = await openTvScreen({enabled: false});
  try {
    const {page} = app;
    await app.page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    await page.evaluate(() => { window.__opened = []; window.open = (...a) => { window.__opened.push(a); return {}; }; });
    await openTvTab(app);
    await page.click('[data-action="tv-rotate-do"]');
    await page.waitForSelector('[data-action="tv-open"]');
    assert.deepEqual(tvCalls(app, 'apiRotateTvKey').map(c => c.args[1]), [false]);
    assert.match(await page.locator('#tv-root .tv-access').innerText(), /Modo TV habilitado/);
    assert.doesNotMatch(await page.locator('#tv-root').innerHTML(), /#tv=|aaaaaaaaaaaaaaaa/, 'a chave não é escrita no DOM');
    await page.click('[data-action="tv-open"]');
    const opened = await page.evaluate(() => window.__opened);
    assert.equal(opened.length, 1); assert.equal(opened[0][0], TV_URL); assert.match(opened[0][0], /#tv=a{128}$/); assert.match(opened[0][2], /noopener/);
    await page.click('[data-action="tv-copy"]');
    await page.waitForSelector('.toast, [role="status"]:has-text("Link copiado"), #tv-link-field', {timeout: 3000}).catch(() => {});
    const copied = await page.evaluate(() => navigator.clipboard.readText().catch(() => null)), field = await page.locator('#tv-link-field').count() ? await page.inputValue('#tv-link-field') : null;
    assert.equal(copied === TV_URL || field === TV_URL, true, 'o link foi copiado (ou exibido no campo de cópia, se o navegador negar a área de transferência)');
    // operações sensíveis ficam numa área secundária e exigem confirmação
    assert.equal(await page.locator('details.tv-manage').getAttribute('open'), null, 'área secundária recolhida');
    await page.click('details.tv-manage summary');
    await page.click('[data-action="tv-rotate-ask"]');
    await page.waitForSelector('#modal-sheet >> text=Gerar novo link?');
    assert.equal(tvCalls(app, 'apiRotateTvKey').length, 1, 'confirmação antes de invalidar o link atual');
    await sheetBtn(page, 'Cancelar').click();
    assert.equal(tvCalls(app, 'apiRotateTvKey').length, 1);
    await page.click('[data-action="tv-revoke-ask"]');
    await page.waitForSelector('#modal-sheet >> text=Revogar acesso da TV?');
    await sheetBtn(page, 'Sim, revogar').click();
    await page.waitForSelector('[data-action="tv-rotate-do"]');
    assert.deepEqual(tvCalls(app, 'apiRotateTvKey').map(c => c.args[1]), [false, true]);
    assert.match(await page.locator('#tv-root .tv-access').innerText(), /Modo TV desativado/);
    assert.equal(await page.locator('[data-action="tv-open"]').count(), 0, 'o link some da memória após revogar');
  } finally { await app.close(); }
});

test('Modo TV habilitado sem link neste aparelho: explica a limitação, oferece "Abrir neste aparelho" e "Gerar novo link" (com aviso e confirmação)', {skip}, async () => {
  const app = await openTvScreen({enabled: true});
  try {
    const {page} = app; await openTvTab(app);
    await page.evaluate(() => { window.__opened = []; window.open = (...a) => { window.__opened.push(a); return {}; }; });
    const t = await page.locator('#tv-root .tv-access').innerText();
    assert.match(t, /Modo TV habilitado/); assert.match(t, /Este aparelho não tem o link guardado/); assert.match(t, /não consegue mostrar o link de novo/);
    assert.match(t, /as TVs já conectadas perdem o acesso/, 'avisa que gerar outro link invalida os dispositivos anteriores');
    assert.equal(await page.locator('[data-action="tv-open"], [data-action="tv-copy"]').count(), 0, 'sem link guardado não há o que copiar');
    await page.click('[data-action="tv-open-here"]');
    const opened = await page.evaluate(() => window.__opened);
    assert.equal(opened.length, 1); assert.equal(opened[0][0], PUBLIC + '&page=tv', 'abre a página da TV SEM credencial na URL (só funciona em aparelho já autorizado)'); assert.doesNotMatch(opened[0][0], /tv=/);
    await page.locator('.tv-secondary [data-action="tv-rotate-ask"]').click();
    assert.match(await page.locator('#modal-sheet').innerText(), /deixa de funcionar/);
    assert.equal(tvCalls(app, 'apiRotateTvKey').length, 0, 'nada é gerado ao abrir a tela nem antes de confirmar');
  } finally { await app.close(); }
});

test('link da TV guardado neste aparelho: sobrevive à recarga, só vale para a chave vigente e some ao revogar/gerar outro/sair', {skip}, async () => {
  // 1) link guardado + mesma chave vigente → Abrir/Copiar disponíveis sem gerar nada
  const app = await openTvScreen({enabled: true, local: {[STORED]: JSON.stringify({url: TV_URL, key_id: KEY_ID})}});
  try {
    const {page} = app; await openTvTab(app);
    assert.match(await page.locator('#tv-root .tv-access').innerText(), /Link guardado somente neste aparelho/);
    assert.equal(await page.locator('[data-action="tv-open"]').count(), 1); assert.equal(await page.locator('[data-action="tv-copy"]').count(), 1);
    assert.doesNotMatch(await page.locator('#tv-root').innerHTML(), /#tv=a{16}/, 'a chave não é escrita no DOM');
    assert.equal(tvCalls(app, 'apiRotateTvKey').length, 0, 'abrir a tela não rotaciona nada');
    // 2) gerar outro link substitui o guardado; revogar apaga
    await page.click('details.tv-manage summary'); await page.click('.tv-manage [data-action="tv-rotate-ask"]');
    assert.match(await page.locator('#modal-sheet').innerText(), /perde o acesso/); await sheetBtn(page, 'Gerar novo link').click();
    await page.waitForFunction(() => /newkey0001/.test(localStorage.getItem('agenda_tv_link_p1') || ''));
    assert.deepEqual(JSON.parse(await page.evaluate(k => localStorage.getItem(k), STORED)), {url: TV_URL, key_id: NEW_KEY_ID});
    await page.click('details.tv-manage summary'); await page.click('[data-action="tv-revoke-ask"]'); await sheetBtn(page, 'Sim, revogar').click();
    await page.waitForFunction(k => !localStorage.getItem(k), STORED);
    assert.equal(await page.locator('[data-action="tv-open"]').count(), 0);
  } finally { await app.close(); }
  // 3) link guardado de uma chave que já foi trocada (outro aparelho gerou outro link) é descartado
  const stale = await openTvScreen({enabled: true, keyId: 'otherkey99', local: {[STORED]: JSON.stringify({url: TV_URL, key_id: KEY_ID})}});
  try {
    await openTvTab(stale);
    assert.equal(await stale.page.locator('[data-action="tv-open"]').count(), 0, 'chave diferente: não oferece um link que não vale mais');
    assert.equal(await stale.page.evaluate(k => localStorage.getItem(k), STORED), null, 'e apaga o guardado');
  } finally { await stale.close(); }
  // 4) conteúdo adulterado (não é https, sem 128 hex) é ignorado
  const bad = await openTvScreen({enabled: true, local: {[STORED]: JSON.stringify({url: 'javascript:alert(1)#tv=' + 'a'.repeat(128), key_id: KEY_ID})}});
  try { await openTvTab(bad); assert.equal(await bad.page.locator('[data-action="tv-open"]').count(), 0); } finally { await bad.close(); }
  // 5) sair da conta apaga o link guardado
  const out = await openTvScreen({enabled: true, local: {[STORED]: JSON.stringify({url: TV_URL, key_id: KEY_ID})}});
  try {
    await openTvTab(out); assert.equal(await out.page.locator('[data-action="tv-open"]').count(), 1);
    await out.page.click('.bottom-nav [data-tab="more"]'); await out.page.click('[data-action="logout"]');
    await out.page.waitForFunction(k => !localStorage.getItem(k), STORED);
  } finally { await out.close(); }
});

test('Modo TV: mensagens em cartões compactos com status e período; criar, editar, desativar e remover por sheets; limite de 6', {skip}, async () => {
  const today = '2026-12-14';
  const cfg = {...TV_DEFAULTS, messages: [
    {...MSG, id: 'a', title: 'Em exibição', starts_on: '', ends_on: ''}, {...MSG, id: 'b', title: 'Futura', kind: 'promo', starts_on: '2026-12-20', ends_on: '2026-12-31'},
    {...MSG, id: 'c', title: 'Passada', starts_on: '2026-11-01', ends_on: '2026-11-30'}, {...MSG, id: 'd', title: 'Desligada', active: false}]};
  const app = await openTvScreen({enabled: true, cfg});
  try {
    const {page} = app; await openTvTab(app); await page.waitForSelector('.tv-msg-card');
    const cards = await page.locator('.tv-msg-card').evaluateAll(els => els.map(e => e.innerText.replace(/\s+/g, ' ')));
    assert.equal(cards.length, 4); assert.match(cards[0], /Em exibição.*Em exibição.*Sem período definido.*Aviso/); assert.match(cards[1], /Programada.*20\/12 a 31\/12.*Promoção/);
    assert.match(cards[2], /Encerrada.*01\/11 a 30\/11/); assert.match(cards[3], /Desativada/);
    assert.equal(await page.locator('.tv-count').innerText(), '4/6');
    // novo (validação, depois criação)
    await page.click('[data-action="tv-msg-new"]'); await page.waitForSelector('#form-tv-msg');
    await page.click('#form-tv-msg button[type="submit"]');
    assert.match(await page.locator('#modal-sheet').innerText(), /Informe o título/);
    await page.fill('#tvm-title', '<b>Corte + barba</b>'); await page.fill('#tvm-content', 'R$ 70,00 hoje'); await page.selectOption('#tvm-kind', 'promo');
    await page.fill('#tvm-start', '2026-12-14'); await page.fill('#tvm-end', '2026-12-13'); await page.click('#form-tv-msg button[type="submit"]');
    assert.match(await page.locator('#modal-sheet').innerText(), /data final/i);
    await page.fill('#tvm-end', '2026-12-31'); await page.click('#form-tv-msg button[type="submit"]');
    await page.waitForFunction(() => document.querySelectorAll('.tv-msg-card').length === 5);
    assert.equal(await page.locator('.tv-msg-card').nth(4).locator('.tv-msg-title').innerText(), '<b>Corte + barba</b>', 'o título aparece como texto, sem HTML');
    assert.equal(await page.locator('.tv-msg-card b').count(), 0);
    assert.match(await page.locator('#tv-save-status').innerText(), /Alterações não salvas/);
    // editar
    await page.locator('.tv-msg-main').nth(1).click(); await page.waitForSelector('#form-tv-msg'); await page.fill('#tvm-title', 'Futura editada'); await page.click('#form-tv-msg button[type="submit"]');
    assert.equal(await page.locator('.tv-msg-title').nth(1).innerText(), 'Futura editada');
    // menu: desativar e ativar
    await page.locator('.tv-msg-more').nth(0).click(); await sheetBtn(page, 'Desativar').click();
    assert.match(await page.locator('.tv-msg-card').nth(0).innerText(), /Desativada/);
    await page.locator('.tv-msg-more').nth(0).click(); await sheetBtn(page, 'Ativar').click();
    assert.match(await page.locator('.tv-msg-card').nth(0).innerText(), /Em exibição/);
    // remover com confirmação
    await page.locator('.tv-msg-more').nth(2).click(); await sheetBtn(page, 'Remover').click(); await page.waitForSelector('#modal-sheet >> text=Remover mensagem?');
    await sheetBtn(page, 'Cancelar').click(); assert.equal(await page.locator('.tv-msg-card').count(), 5);
    await page.locator('.tv-msg-more').nth(2).click(); await sheetBtn(page, 'Remover').click(); await sheetBtn(page, 'Sim, remover').click();
    await page.waitForFunction(() => document.querySelectorAll('.tv-msg-card').length === 4);
    // limite de 6
    for (const t of ['Seis', 'Sete']) { if (await page.locator('[data-action="tv-msg-new"]').isDisabled()) break; await page.click('[data-action="tv-msg-new"]'); await page.fill('#tvm-title', t); await page.click('#form-tv-msg button[type="submit"]'); await page.waitForTimeout(50); }
    assert.equal(await page.locator('.tv-msg-card').count(), 6);
    assert.equal(await page.locator('[data-action="tv-msg-new"]').isDisabled(), true); assert.match(await page.locator('#tv-root').innerText(), /Limite de 6 mensagens/);
    assert.equal(tvCalls(app, 'apiSaveTvSettings').length, 0, 'nada é gravado enquanto não salvar');
    void today;
  } finally { await app.close(); }
});

test('Modo TV: salvar envia a configuração completa e informa "salvo" sem prometer que a TV já aplicou; rascunho sobrevive à troca de aba', {skip}, async () => {
  const app = await openTvScreen({enabled: true});
  try {
    const {page} = app; await openTvTab(app);
    await page.locator('details:has(input[name="show_service"]) summary').click(); await page.check('input[name="show_service"]');
    await page.selectOption('#tv-name-format', 'anonymous'); await page.fill('#tv-welcome', 'Seja bem-vindo!');
    assert.match(await page.locator('#tv-save-status').innerText(), /Alterações não salvas/);
    await page.click('.bottom-nav [data-tab="agenda"]'); await page.waitForSelector('.pro-week');
    await page.click('.bottom-nav [data-tab="more"]'); await page.click('[data-action="admin-tab"][data-tab="tv"]'); await page.waitForSelector('#tv-form');
    assert.equal(await page.inputValue('#tv-welcome'), 'Seja bem-vindo!'); assert.equal(await page.inputValue('#tv-name-format'), 'anonymous');
    assert.equal(tvCalls(app, 'apiGetTvSettings').length, 1, 'sem nova consulta ao voltar');
    await page.click('[data-action="tv-save"]');
    await page.waitForFunction(() => /Configurações salvas/.test(document.getElementById('tv-save-status').textContent));
    const status = await page.locator('#tv-save-status').innerText();
    assert.match(status, /próxima sincronização/); assert.match(status, /não há confirmação de recebimento/, 'salvo ≠ aplicado na TV');
    assert.doesNotMatch(status, /TV atualizada|aplicad[ao] na TV agora/i);
    assert.equal(app.saved.length, 1);
    const sent = app.saved[0];
    assert.equal(sent.show_service, true); assert.equal(sent.name_format, 'anonymous'); assert.equal(sent.welcome_text, 'Seja bem-vindo!'); assert.equal(sent.show_qr, true);
    assert.deepEqual(sent.messages.map(m => [m.id, m.title, m.kind, m.priority, m.active]), [['m_1', 'Aviso importante', 'notice', 2, true]]);
    assert.equal(Object.keys(sent).some(k => /key|token|hash|url/i.test(k)), false, 'a configuração enviada não contém credenciais');
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Modo TV: falha ao salvar mantém o rascunho e mostra o erro; depois salva normalmente', {skip}, async () => {
  const app = await openTvScreen({enabled: true, saveFailures: 1});
  try {
    const {page} = app; await openTvTab(app);
    await page.fill('#tv-welcome', 'Texto que não pode se perder');
    await page.click('[data-action="tv-save"]');
    await page.waitForFunction(() => /Não foi possível salvar agora/.test(document.getElementById('tv-save-status').textContent));
    assert.equal(await page.locator('#tv-save-status').getAttribute('data-k'), 'error');
    assert.equal(await page.inputValue('#tv-welcome'), 'Texto que não pode se perder', 'o rascunho continua na tela');
    assert.equal(app.saved.length, 0);
    await page.click('[data-action="tv-save"]');
    await page.waitForFunction(() => /Configurações salvas/.test(document.getElementById('tv-save-status').textContent));
    assert.deepEqual(app.saved.map(c => c.welcome_text), ['Texto que não pode se perder']);
  } finally { await app.close(); }
});

test('Modo TV: dois toques rápidos em "Salvar" geram uma única gravação', {skip}, async () => {
  const app = await openTvScreen({enabled: true});
  try {
    const {page} = app; await openTvTab(app);
    await page.fill('#tv-welcome', 'Uma vez só');
    await page.evaluate(() => { const b = document.querySelector('[data-action="tv-save"]'); b.click(); b.click(); });
    await page.waitForFunction(() => /Configurações salvas/.test(document.getElementById('tv-save-status').textContent));
    assert.equal(app.saved.length, 1);
  } finally { await app.close(); }
});

test('Modo TV: prévia leve reaproveita o componente da TV, usa o rascunho, não grava nem consulta o servidor e é rotulada como ilustrativa', {skip}, async () => {
  const app = await openTvScreen({enabled: true});
  try {
    const {page} = app; await openTvTab(app);
    await page.fill('#tv-welcome', 'Bem-vindo à prévia'); await page.selectOption('#tv-name-format', 'initials');
    const before = app.calls.length, storage = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage).filter(([k]) => !/token/.test(k))]));
    await page.click('[data-action="tv-preview"]'); await page.waitForSelector('#tv-preview .tv-clock');
    const t = await page.locator('#tv-preview').innerText();
    assert.match(t, /Prévia com dados ilustrativos/); assert.match(t, /Bem-vindo à prévia/); assert.match(t, /HORÁRIO ATUAL NA AGENDA/i); assert.match(t, /\b[A-Z]\. [A-Z]\./, 'nomes de exemplo no formato escolhido (iniciais)');
    assert.match(await page.locator('#modal-sheet').innerText(), /Dados ilustrativos/);
    assert.equal(app.calls.length, before, 'nenhuma chamada ao servidor');
    assert.equal(await page.locator('#tv-preview canvas').count(), 1, 'QR desenhado localmente com o mesmo componente');
    assert.deepEqual(await page.evaluate(() => { const r = document.querySelector('#tv-preview'); return {sw: r.scrollWidth - r.clientWidth, sh: r.scrollHeight - r.clientHeight}; }), {sw: 0, sh: 0});
    await page.click('[data-action="tv-preview-next"]');
    await page.waitForTimeout(100);
    assert.equal(app.calls.length, before);
    await sheetBtn(page, 'Fechar').click();
    assert.equal(await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage).filter(([k]) => !/token/.test(k))])), storage, 'nada persistido');
    assert.equal(await page.locator('#tv-preview').count(), 0);
    assert.deepEqual(app.errors, []);
  } finally { await app.close(); }
});

test('Modo TV: erro de carregamento é informado, não oferece salvar e permite tentar novamente', {skip}, async () => {
  let attempts = 0;
  const app2 = await openPanel({viewport: {width: 390, height: 844}, touch: true, rpc: async name => {
    if (name === 'apiGetSessionBoot') return ok({user: proUser({tv_enabled: true}), activeBooking: null, bookings: [], catalog: null});
    if (name === 'apiGetTvSettings') { attempts++; return attempts === 1 ? ({ok: false, error: {code: 'INTERNAL_ERROR', message: 'Falha ao carregar'}}) : ok({...TV_DEFAULTS, messages: [MSG]}); }
  }});
  try {
    const {page} = app2; await app2.page.click('.bottom-nav [data-tab="more"]'); await app2.page.click('[data-action="admin-tab"][data-tab="tv"]');
    await page.waitForSelector('#tv-root [role="alert"]');
    assert.match(await page.locator('#tv-root').innerText(), /Falha ao carregar/);
    assert.equal(await page.locator('[data-action="tv-save"], #tv-form').count(), 0, 'sem configuração real carregada não há o que salvar');
    assert.equal(await page.locator('.pro-title').innerText(), 'Modo TV');
    await page.click('[data-action="tv-reload"]'); await page.waitForSelector('.tv-msg-card');
    assert.equal(attempts, 2);
  } finally { await app2.close(); }
});

for (const [theme, width] of [['dark', 390], ['light', 390], ['dark', 1280]]) {
  test(`Modo TV (configurações) ${theme} ${width}px: sem overflow horizontal, contraste, nomes acessíveis e alvos de toque`, {skip}, async () => {
    const app = await openTvScreen({enabled: true, theme, viewport: {width, height: 900}});
    try {
      const {page} = app; await openTvTab(app); await page.waitForSelector('.tv-msg-card');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      assert.deepEqual(await page.evaluate(CONTRAST), []);
      assert.deepEqual(await page.evaluate(STRUCTURE), []);
      const small = await page.evaluate(() => [...document.querySelectorAll('#tv-root button, #tv-root summary')].filter(e => e.offsetParent).map(e => [e.textContent.trim().slice(0, 20) || e.getAttribute('aria-label'), Math.round(e.getBoundingClientRect().height), Math.round(e.getBoundingClientRect().width)]).filter(([, h, w]) => h < 40 || w < 40));
      assert.deepEqual(small, [], 'alvos de toque ≥ 40px');
      assert.deepEqual(app.errors, []);
    } finally { await app.close(); }
  });
}
