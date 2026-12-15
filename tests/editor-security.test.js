'use strict';
/*
 * Revisão técnica final — segurança do EditorTools.gs, bloqueio pela API HTTP e diagnóstico operacional das notificações.
 * Nada aqui envia e-mail real, executa CLASP ou toca em planilha de produção: tudo roda em memória (vm).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createNotificationsWorld } = require('./helpers/notifications-world');
const { loadGatewayWorld, SECRET } = require('./helpers/gateway-world');

const ROOT = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const EXEC = 'https://script.google.com/macros/s/AKtest123/exec', DEV = 'https://script.google.com/macros/s/AKtest123/dev';
const editorNames = [...read('EditorTools.gs').matchAll(/^function ([A-Za-z0-9]+)\(/gm)].map(m => m[1]);

/* ---------------------------------------------------------------- trava do proprietário (unidade) */

/** Carrega SÓ o EditorTools.gs com identidades configuráveis; as dependências viram espiãs que registram qualquer efeito. */
function guardWorld({ active, effective, pinned, activeThrows, effectiveThrows }) {
  const calls = [];
  const spy = name => () => { calls.push(name); return { ok: true }; };
  const ctx = vm.createContext({
    Session: {
      getActiveUser: () => ({ getEmail: () => { if (activeThrows) throw new Error('no scope'); return active; } }),
      getEffectiveUser: () => ({ getEmail: () => { if (effectiveThrows) throw new Error('no scope'); return effective; } })
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: key => (key === 'EDITOR_OWNER_EMAIL' ? (pinned === undefined ? null : pinned) : null), setProperty() { calls.push('setProperty'); }, deleteProperty() { calls.push('deleteProperty'); } }) },
    diagnosticoInstalacao_: spy('diagnosticoInstalacao_'), auditarGatilhos_: spy('auditarGatilhos_'), inventarioConfiguracaoBackup_: spy('inventarioConfiguracaoBackup_'),
    instalarGatilhoNotificacoesEmail_: spy('instalar'), removerGatilhoNotificacoesEmail_: spy('remover'),
    Notifications: new Proxy({}, { get: (_, key) => () => { calls.push('Notifications.' + String(key)); return {}; } }),
    NotificationQueue: new Proxy({}, { get: (_, key) => () => { calls.push('NotificationQueue.' + String(key)); return {}; } }),
    EmailService: new Proxy({}, { get: (_, key) => () => { calls.push('EmailService.' + String(key)); return {}; } }),
    ScriptApp: { newTrigger() { calls.push('newTrigger'); throw new Error('não deveria instalar gatilho'); }, getProjectTriggers() { calls.push('getProjectTriggers'); return []; }, deleteTrigger() { calls.push('deleteTrigger'); } },
    MailApp: { sendEmail() { calls.push('MailApp.sendEmail'); }, getRemainingDailyQuota() { calls.push('quota'); return 100; } },
    Logger: { log() {} }, console: { log() {}, info() {}, warn() {}, error() {}, debug() {} }
  });
  vm.runInContext(read('EditorTools.gs'), ctx, { filename: 'EditorTools.gs' });
  return { ctx, calls, call: name => vm.runInContext(name + '()', ctx) };
}

const OWNER = 'dono@example.test';

test('ES01 visitante anônimo (identidade ativa vazia) é recusado antes de qualquer efeito, em TODAS as funções públicas', () => {
  assert.ok(editorNames.length >= 7, 'as funções públicas do editor foram encontradas');
  for (const name of editorNames) {
    const w = guardWorld({ active: '', effective: OWNER });
    assert.throws(() => w.call(name), /EDITOR_ONLY/, name);
    assert.deepEqual(w.calls, [], name + ' não pode causar nenhum efeito nem consulta');
  }
});

test('ES02 outra conta (mesmo logada) é recusada; só o proprietário passa; comparação sem diferença de caixa/espaços', () => {
  for (const name of editorNames) {
    const w = guardWorld({ active: 'visitante@example.test', effective: OWNER });
    assert.throws(() => w.call(name), /EDITOR_ONLY/, name); assert.deepEqual(w.calls, [], name);
  }
  const ok = guardWorld({ active: '  DONO@Example.Test ', effective: OWNER });
  assert.doesNotThrow(() => ok.ctx.editorOwnerOnly_());
  assert.ok(ok.call('diagnosticarInstalacao') !== undefined); assert.ok(ok.calls.includes('diagnosticoInstalacao_'), 'o proprietário chega ao código protegido');
});

test('ES03 falha ao ler identidade (escopo ausente, exceção) FECHA o acesso: nunca libera por padrão', () => {
  for (const cfg of [{ activeThrows: true, effective: OWNER }, { active: OWNER, effectiveThrows: true }, { activeThrows: true, effectiveThrows: true },
    { active: OWNER, effective: '' }, { active: '', effective: '' }, { active: undefined, effective: undefined }, { active: null, effective: null }]) {
    const w = guardWorld(cfg);
    assert.throws(() => w.ctx.editorOwnerOnly_(), e => e.message === 'EDITOR_ONLY', JSON.stringify(cfg));
    assert.throws(() => w.call('pausarNotificacoes'), /EDITOR_ONLY/); assert.deepEqual(w.calls, []);
  }
});

test('ES04 implantação mal configurada ("executar como o usuário que acessa": ativa = efetiva = visitante) é barrada pelo e-mail fixado EDITOR_OWNER_EMAIL', () => {
  const misconfigured = { active: 'visitante@example.test', effective: 'visitante@example.test' };
  // Sem o reforço, a trava sozinha NÃO distingue esse caso — por isso o reforço é recomendado e o diagnóstico avisa quando falta.
  assert.doesNotThrow(() => guardWorld(misconfigured).ctx.editorOwnerOnly_(), 'documentado: o limite da comparação ativa×efetiva');
  for (const name of editorNames) {
    const w = guardWorld(Object.assign({ pinned: OWNER }, misconfigured));
    assert.throws(() => w.call(name), /EDITOR_ONLY/, name); assert.deepEqual(w.calls, [], name);
  }
  assert.doesNotThrow(() => guardWorld({ active: OWNER, effective: OWNER, pinned: 'DONO@example.test' }).ctx.editorOwnerOnly_(), 'proprietário com o e-mail fixado passa');
  const wrongPin = guardWorld({ active: OWNER, effective: OWNER, pinned: 'outro@example.test' });
  assert.throws(() => wrongPin.ctx.editorOwnerOnly_(), e => e.message === 'EDITOR_ONLY', 'e-mail fixado diferente nega até o proprietário (falha segura)');
});

test('ES05 a recusa não revela detalhes: mesma mensagem para todos os motivos; nenhuma função devolve e-mail, token ou segredo', () => {
  const messages = new Set();
  for (const cfg of [{ active: '', effective: OWNER }, { active: 'x@example.test', effective: OWNER }, { activeThrows: true, effective: OWNER }, { active: OWNER, effective: OWNER, pinned: 'z@example.test' }]) {
    try { guardWorld(cfg).ctx.editorOwnerOnly_(); } catch (e) { messages.add(e.message); }
  }
  assert.deepEqual([...messages], ['EDITOR_ONLY']);
  const src = read('EditorTools.gs');
  assert.doesNotMatch(src.replace(/\/\*[\s\S]*?\*\//g, ''), /getTemporaryActiveUserKey|getScriptProperties\(\)\.getProperties|getUserProperties|\.getProperties\(\)/, 'nunca despeja propriedades');
  assert.doesNotMatch(src, /return[^;\n]*getEmail/, 'nunca devolve e-mails de identidade');
});

test('ES06 funções com "_" não são públicas e as públicas do editor não aceitam parâmetros (nada para injetar)', () => {
  const src = read('EditorTools.gs');
  for (const name of editorNames) assert.match(src, new RegExp('^function ' + name + '\\(\\)', 'm'), name + ' sem parâmetros');
  assert.ok(editorNames.every(name => !name.endsWith('_')));
  assert.match(src, /^function editorOwnerOnly_\(\)/m); assert.match(src, /^function editorReport_\(/m);
});

test('ES07 homologacao* (também públicas) exigem a mesma trava, ANTES da verificação de ambiente', () => {
  const src = read('Homologacao.gs');
  for (const name of ['homologacaoFormulas', 'homologacaoMigracao', 'homologacaoLimpar']) assert.match(src, new RegExp('function ' + name + '\\(\\) \\{ editorOwnerOnly_\\(\\);'), name);
});

/* ---------------------------------------------------------------- integração: trava + módulo real */

test('ES08 com o módulo real: visitante não instala gatilho, não pausa, não retoma, não remove e não consulta diagnóstico', () => {
  for (const activeUser of ['', 'visitante@example.test']) {
    const w = createNotificationsWorld({ activeUser });
    const before = { triggers: w.triggers.slice(), props: JSON.stringify([...w.props.entries()]), queue: w.queue().length };
    for (const name of editorNames) {
      assert.equal(typeof w.api[name], 'function', name + ' está exposta no mundo de teste');
      assert.throws(() => w.api[name](), /EDITOR_ONLY/, name);
    }
    assert.deepEqual(w.triggers, before.triggers); assert.equal(JSON.stringify([...w.props.entries()]), before.props, 'nenhuma propriedade alterada');
    assert.equal(w.queue().length, before.queue); assert.equal(w.mail.calls, 0);
  }
});

test('ES09 o diagnóstico do proprietário informa (sem revelar o e-mail) se o reforço EDITOR_OWNER_EMAIL está configurado', () => {
  const w = createNotificationsWorld();
  const without = JSON.stringify(w.api.diagnosticarNotificacoesEmail());
  assert.match(without, /NÃO configurado/); assert.doesNotMatch(without, /dono@example\.test/);
  w.props.set('EDITOR_OWNER_EMAIL', 'dono@example.test');
  const withPin = JSON.stringify(w.api.diagnosticarNotificacoesEmail());
  assert.match(withPin, /configurado/); assert.doesNotMatch(withPin, /NÃO configurado/); assert.doesNotMatch(withPin, /dono@example\.test/);
  w.props.set('EDITOR_OWNER_EMAIL', 'outro@example.test');
  assert.throws(() => w.api.diagnosticarNotificacoesEmail(), /EDITOR_ONLY/, 'e-mail fixado diferente nega');
});

/* ---------------------------------------------------------------- API HTTP */

const rnd = () => crypto.randomBytes(18).toString('base64url');
const sha = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
function signed(op, args) {
  const e = { v: 1, env: 'producao', kid: 'k1', op, ts: Date.now(), nonce: rnd(), rid: rnd(), a: JSON.stringify(args || [{}]) };
  e.sig = crypto.createHmac('sha256', SECRET).update(['AC1', e.env, e.kid, e.op, e.ts, e.nonce, e.rid, sha(e.a)].join('\n'), 'utf8').digest('hex');
  return JSON.stringify(e);
}

test('ES10 API HTTP: com assinatura VÁLIDA, nenhuma função do editor/homologação/protótipo é executável (recusada pelo gateway) e nada muda', () => {
  const w = loadGatewayWorld();
  const names = editorNames.concat(['homologacaoFormulas', 'homologacaoMigracao', 'homologacaoLimpar', 'editorOwnerOnly_', 'editorReport_', 'notificacoesHints_', 'doGet', 'doPost',
    'processarNotificacoesEmail_', 'instalarGatilhoNotificacoesEmail_', 'removerGatilhoNotificacoesEmail_', 'diagnosticoInstalacao_', '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'prototype']);
  const snapshot = () => JSON.stringify(Object.keys(w.propsStore).sort().map(k => [k, k.startsWith('GAS_') ? '' : w.propsStore[k]]));
  const before = snapshot();
  for (const op of names) {
    const r = w.post(signed(op));
    assert.equal(r.ok, false, op); assert.ok(['UNKNOWN_OPERATION', 'BAD_REQUEST'].includes(r.error && r.error.code), op + ' recusada pelo gateway: ' + (r.error && r.error.code));
    assert.doesNotMatch(JSON.stringify(r), /EDITOR_ONLY|trigger|gatilho|quota|NOTIFICATIONS_/i, op + ' não vaza nada interno');
  }
  assert.equal(snapshot(), before, 'nenhuma propriedade/estado alterado');
});

test('ES11 o contrato da API não contém operações do editor: ApiOperations.gs, o manifesto e o Worker gerado', () => {
  const generated = read('ApiOperations.gs') + (fs.existsSync(path.join(ROOT, 'worker', 'operations.generated.mjs')) ? read('worker/operations.generated.mjs') : '');
  assert.ok(generated.length > 1000);
  for (const name of editorNames.concat(['homologacaoFormulas', 'homologacaoMigracao', 'homologacaoLimpar'])) assert.equal(generated.includes(name), false, name + ' não pode estar na lista da API');
  const ops = [...read('ApiOperations.gs').matchAll(/^\s*(api[A-Za-z0-9]+)\s*:/gm)].map(m => m[1]);
  assert.ok(ops.length >= 100); assert.ok(ops.every(op => /^api[A-Z]/.test(op)));
});

test('ES12 só funções "api*" são operações; as públicas do projeto fora disso são exatamente as conhecidas e protegidas', () => {
  const allowed = new Set(['doGet', 'doPost', 'homologacaoFormulas', 'homologacaoMigracao', 'homologacaoLimpar'].concat(editorNames));
  const stray = [];
  for (const file of fs.readdirSync(ROOT).filter(n => n.endsWith('.gs'))) {
    for (const m of read(file).matchAll(/^function ([A-Za-z0-9]+)\(/gm)) if (!/^api[A-Z]/.test(m[1]) && !allowed.has(m[1])) stray.push(file + ':' + m[1]);
  }
  assert.deepEqual(stray, []);
  // Toda api* pública do cliente vai pelo executeApi_ e não por EditorTools
  assert.doesNotMatch(read('ApiGateway.gs'), /EditorTools|editorOwnerOnly_/);
});

/* ---------------------------------------------------------------- diagnóstico operacional */

const world = o => createNotificationsWorld(o);

test('ES13 módulo desativado é dito com clareza (alerta + dica), nunca "tudo certo"', () => {
  const w = world(); const diag = w.api.Notifications.diagnostics();
  assert.equal(diag.enabled, false); assert.ok(diag.alerts.includes('MODULE_DISABLED'));
  const hints = w.api.notificacoesHints_(diag, w.api.Notifications.gapReport(14), w.api.Notifications.config(), { environment: { production: true } });
  assert.ok(hints.some(t => /desativad/i.test(t)), 'dica fala do módulo desativado');
  const ov = w.api.Notifications.overview('adm', 'reauth'); assert.ok(ov.diagnostics.alerts.includes('MODULE_DISABLED'));
});

test('ES14 gatilho ausente é SEMPRE sinalizado (mesmo desativado); instalado remove o alerta; execução parada é denunciada', () => {
  const w = world(); assert.ok(w.api.Notifications.diagnostics().alerts.includes('TRIGGER_MISSING'));
  w.api.prepararNotificacoesEmail();
  let alerts = w.api.Notifications.diagnostics().alerts;
  assert.ok(!alerts.includes('TRIGGER_MISSING')); assert.ok(!alerts.includes('WORKER_SILENT'), 'recém-executado: não está parado');
  w.advance(120); alerts = w.api.Notifications.diagnostics().alerts;
  assert.ok(alerts.includes('WORKER_SILENT'), 'gatilho instalado mas sem execuções recentes (desativado)');
  const en = world(); en.api.prepararNotificacoesEmail(); en.enable(); en.advance(120);
  assert.ok(en.api.Notifications.diagnostics().alerts.includes('WORKER_SILENT'), 'ativado e parado');
});

test('ES15 pendente / enviado / ignorado (suprimido) / falho são contados SEPARADAMENTE, sem misturar', () => {
  const w = world(); w.api.prepararNotificacoesEmail(); w.enable();
  const ok = w.book(); w.confirm(ok.appointment_id);                 // vai ser enviada
  w.run(); assert.equal(w.mail.sent.length, 1);
  w.appointment('apt_legacy', { client_user_id: 'cli_legacy', customer_name: 'Conta Legada' }); w.confirm('apt_legacy'); // e-mail não verificado → ignorada
  w.run();
  const gap = w.api.Notifications.gapReport(14).scopes.confirmed;
  assert.equal(gap.sent, 1);
  assert.equal(gap.suppressed.EMAIL_NOT_VERIFIED, 1);
  assert.equal(gap.failed, 0); assert.equal(gap.queued_waiting, 0);
  const ov = w.api.Notifications.overview('adm', 'reauth');
  assert.equal(ov.metrics.sent_today, 1); assert.equal(ov.metrics.suppressed, 1); assert.equal(ov.metrics.failed, 0); assert.equal(ov.metrics.queued, 0);
  const backlog = ov.diagnostics.backlog;
  for (const key of ['queued', 'pending', 'retry_wait', 'processing', 'failed', 'uncertain']) assert.ok(key in backlog, 'contador próprio: ' + key);
  const diag = JSON.stringify(w.api.diagnosticarNotificacoesEmail());
  assert.doesNotMatch(diag, /cliente\.um@example\.test|legado@example\.test/, 'sem dados pessoais');
});

test('ES16 URL dos links: fonte aparece no diagnóstico; divergência da implantação atual é acusada, SEM trocar a URL válida', () => {
  const o = {}; const w = world(o);
  w.props.set('NOTIFICATIONS_BASE_URL', 'https://script.google.com/macros/s/ANTIGA/exec');
  const diag = w.api.Notifications.diagnostics();
  assert.equal(diag.link_base_source, 'explicit'); assert.equal(diag.link_base_matches_deployment, false);
  assert.ok(diag.alerts.includes('LINK_BASE_MISMATCH'));
  assert.equal(w.api.Notifications.baseUrl(), 'https://script.google.com/macros/s/ANTIGA/exec', 'nada é sobrescrito automaticamente');
  assert.equal(w.props.get('NOTIFICATIONS_BASE_URL'), 'https://script.google.com/macros/s/ANTIGA/exec');
  w.props.set('NOTIFICATIONS_BASE_URL', EXEC); assert.ok(!w.api.Notifications.diagnostics().alerts.includes('LINK_BASE_MISMATCH'));
  const trig = world({ serviceUrl: DEV }); trig.props.set('NOTIFICATIONS_BASE_URL', EXEC);
  assert.ok(!trig.api.Notifications.diagnostics().alerts.includes('LINK_BASE_MISMATCH'), 'no gatilho o /exec ao vivo é invisível: sem falso alarme');
});

test('ES17 endereço de desenvolvimento (/dev) nunca vira link: nem explícito, nem aprendido, nem ao vivo', () => {
  const w = world({ serviceUrl: DEV }); w.props.set('NOTIFICATIONS_BASE_URL', DEV);
  assert.equal(w.api.Notifications.baseUrl(), ''); w.api.Notifications.overview('adm', 'reauth');
  assert.equal(w.props.get('NOTIFICATIONS_BASE_URL_LEARNED'), undefined);
  const l = world(); l.props.set('NOTIFICATIONS_BASE_URL_LEARNED', EXEC); const live = world({ serviceUrl: DEV }); live.props.set('NOTIFICATIONS_BASE_URL_LEARNED', EXEC);
  assert.equal(live.api.Notifications.baseUrl(), EXEC);
});

test('ES18 a URL memorizada válida NÃO é sobrescrita por outra (nem por endereço temporário) e não há reenvio retroativo', () => {
  const o = {}; const w = world(o);
  w.api.Notifications.overview('adm', 'reauth'); assert.equal(w.props.get('NOTIFICATIONS_BASE_URL_LEARNED'), EXEC);
  o.serviceUrl = 'https://script.google.com/macros/s/OUTRA/exec'; w.api.Notifications.overview('adm', 'reauth');
  assert.equal(w.props.get('NOTIFICATIONS_BASE_URL_LEARNED'), EXEC, 'continua a URL anterior');
  o.serviceUrl = DEV; w.api.Notifications.overview('adm', 'reauth'); assert.equal(w.props.get('NOTIFICATIONS_BASE_URL_LEARNED'), EXEC);
  assert.equal(w.queue().length, 0); assert.equal(w.mail.calls, 0);
});

test('ES19 preparar, diagnosticar, pausar/retomar e aprender URL NUNCA enfileiram nem enviam retroativamente', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id); const c = w.book('cli_2', undefined, '11:00'); w.confirm(c.appointment_id);  // eventos ANTES da ativação
  w.api.prepararNotificacoesEmail(); w.api.diagnosticarNotificacoesEmail(); w.api.Notifications.overview('adm', 'reauth');
  w.api.pausarNotificacoes(); w.api.retomarNotificacoes();
  assert.equal(w.queue().length, 0); assert.equal(w.mail.calls, 0);
  w.enable(); w.run(); w.advance(30); w.run();
  assert.equal(w.mail.sent.length, 0, 'agendamentos anteriores à ativação não geram e-mail retroativo');
  assert.equal(w.queue().length, 0);
});

/* ---------------------------------------------------------------- diagnosticarInstalacao (arquivos, contrato, configuração, gatilhos) */

function installWorld(activeUser) {
  const w = loadGatewayWorld();
  const ctx = w.context;
  ctx.Session = { getActiveUser: () => ({ getEmail: () => (activeUser === undefined ? 'dono@example.test' : activeUser) }), getEffectiveUser: () => ({ getEmail: () => 'dono@example.test' }) };
  ctx.Logger = { log() {} };
  return { w, ctx, call: () => vm.runInContext('diagnosticarInstalacao()', ctx) };
}

test('ES20 diagnosticarInstalacao: visitante é recusado; o proprietário recebe um relatório sem valores secretos nem dados pessoais', () => {
  assert.throws(() => installWorld('').call(), /EDITOR_ONLY/);
  assert.throws(() => installWorld('visitante@example.test').call(), /EDITOR_ONLY/);
  const { w, call } = installWorld();
  const out = JSON.parse(JSON.stringify(call()));
  const text = JSON.stringify(out);
  assert.doesNotMatch(text, new RegExp(SECRET.slice(0, 12)), 'nunca devolve o valor do segredo');
  assert.doesNotMatch(text, /dono@example\.test/);
  assert.ok(out.config.some(item => item.name === 'GAS_API_SIGNING_SECRET' && item.ok === true), 'o segredo é reportado só como presente/válido');
  assert.ok(Array.isArray(out.triggers) && out.triggers.length >= 3);
  assert.ok(w && out.contract === true, 'todas as operações da API apontam para funções existentes');
});

test('ES21 diagnosticarInstalacao nomeia: Diagnostico.gs ausente, contrato quebrado (Code.gs antigo) e propriedades que faltam', () => {
  const { ctx, call } = installWorld();
  let out = call();
  assert.ok(out.problems.some(p => /Diagnostico\.gs ausente/.test(p)), 'sem o verificador gerado, o relatório pede para colá-lo');
  vm.runInContext('diagnosticoInstalacao_ = function () { return { ok: true, release: "abc", problems: [] }; };', ctx);
  out = call();
  assert.equal(out.files, true); assert.ok(!out.problems.some(p => /Diagnostico/.test(p)));
  ctx.apiGetBootstrap = undefined;   // simula um Code.gs antigo diante de um ApiOperations novo
  out = call();
  assert.equal(out.contract, false); assert.ok(out.problems.some(p => /CONTRATO.*apiGetBootstrap/.test(p)));
  vm.runInContext('diagnosticoInstalacao_ = function () { return { ok: false, release: "abc", problems: ["DESATUALIZADO: Auth.gs (versão x, esperado y)"] }; };', ctx);
  assert.ok(call().problems.includes('DESATUALIZADO: Auth.gs (versão x, esperado y)'), 'repassa o arquivo defasado pelo nome');
  assert.ok(out.warnings.some(t => /EDITOR_OWNER_EMAIL/.test(t)) && out.warnings.some(t => /APP_PUBLIC_BASE_URL/.test(t)), 'recomendações aparecem como avisos, não como erro');
  assert.ok(out.warnings.some(t => /DESATIVADAS/.test(t)), 'módulo desativado é dito claramente');
});

test('ES22 o diagnóstico não amplia permissões: sem serviços avançados, sem UrlFetch e sem escrita', () => {
  const src = read('EditorTools.gs');
  const body = src.slice(src.indexOf('function diagnosticarInstalacao()'), src.indexOf('function auditarGatilhosAgenda()'));
  assert.doesNotMatch(body, /UrlFetchApp|DriveApp|Script\.|setProperty|deleteProperty|newTrigger|sendEmail|setValue|appendRow/);
});

test('ES23 instalarGatilhosAgenda: só o proprietário; idempotente; uma etapa que falha não impede as outras; nada é enviado', () => {
  const w = createNotificationsWorld({ activeUser: 'visitante@example.test' });
  assert.throws(() => vm.runInContext('instalarGatilhosAgenda()', w.h.context), /EDITOR_ONLY/);
  assert.equal(w.triggers.length, 0, 'visitante não instala nada');
  const owner = createNotificationsWorld({ commerce: true });
  const call = () => JSON.parse(JSON.stringify(owner.api.instalarGatilhosAgenda()));
  const first = call();
  assert.deepEqual(first.map(item => item.handler), ['encerrarAgendamentosPassados_', 'platformDailyMaintenance_', 'manutencaoMetricasIa_']);
  const afterFirst = owner.triggers.slice();
  assert.ok(afterFirst.includes('encerrarAgendamentosPassados_'), 'a rotina de agendamentos foi instalada');
  assert.ok(first.every(item => item.result || item.error), 'cada etapa informa resultado ou motivo');
  assert.equal(first[1].error, 'INVALID_STATE', 'com a política comercial desligada a manutenção comercial NÃO é instalada, e isso não impede as outras etapas');
  assert.ok(afterFirst.includes('manutencaoMetricasIa_'));
  const second = call();
  assert.deepEqual(owner.triggers.slice().sort(), afterFirst.slice().sort(), 'repetir não duplica gatilhos');
  assert.ok(second.some(item => item.result && item.result.installed === false), 'a segunda execução relata "já existia"');
  assert.equal(owner.mail.calls, 0); assert.equal(owner.queue().length, 0);
});

test('ES24 após a migração todo link vai para a Cloudflare: APP_PUBLIC_BASE_URL vence NOTIFICATIONS_BASE_URL; sem ela, a explícita vale; o diagnóstico avisa da sobra', () => {
  const PWA = 'https://agenda-de-cortes.exemplo.workers.dev/';
  const w = world({}); w.props.set('NOTIFICATIONS_BASE_URL', EXEC);
  assert.equal(w.api.Notifications.baseUrl(), EXEC, 'antes da migração: a URL /exec explícita');
  assert.equal(w.api.Notifications.diagnostics().link_base_source, 'explicit');
  w.props.set('APP_PUBLIC_BASE_URL', PWA);
  assert.equal(w.api.Notifications.baseUrl(), PWA, 'depois da migração: a Cloudflare, mesmo com a antiga ainda gravada');
  const diag = w.api.Notifications.diagnostics();
  assert.equal(diag.link_base_source, 'central');
  assert.ok(!diag.alerts.includes('LINK_BASE_MISMATCH'), 'a URL /exec antiga não gera falso alarme');
  const report = w.api.diagnosticarInstalacao();
  assert.ok(report.warnings.some(x => /NOTIFICATIONS_BASE_URL .*IGNORADA/.test(x)), 'avisa que a propriedade antiga sobrou');
  w.props.set('APP_PUBLIC_BASE_URL', 'http://inseguro.test/'); // inválida: cai para a explícita, nunca para http
  assert.equal(w.api.Notifications.baseUrl(), EXEC);
});
