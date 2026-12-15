'use strict';
/**
 * Reformulação dos e-mails (identidade única) e correção dos envios ausentes. Nenhum e-mail real: MailApp é simulado.
 *  A) templates institucionais de TODOS os tipos (autenticação, agendamento, avaliação, conta, assinatura, avisos);
 *  B) cadeia completa evento → intenção → fila → worker → MailApp (confirmação e avaliação), e as causas de "e-mail não chegou";
 *  C) pontos de entrada do editor (instalação do gatilho, diagnóstico) e a trava do proprietário.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createNotificationsWorld } = require('./helpers/notifications-world');
const { loadAuthWorld } = require('./helpers/world');
const { mailbox } = require('./helpers/auth');

const ROOT = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(ROOT, name), 'utf8');
const world = options => createNotificationsWorld(options);
const T = w => w.api.EmailTemplates;
const model = (w, type) => T(w).sampleModel(type);

/* ------------------------------------------------------------------ A) templates */

test('E01 todos os tipos usam a MESMA estrutura institucional, com texto simples e sem recursos proibidos', () => {
  const w = world();
  assert.equal(T(w).TYPES.length, 15);
  for (const type of T(w).TYPES) {
    const out = T(w).render(type, model(w, type));
    assert.match(out.html, /^<!DOCTYPE html>/, type);
    assert.ok(out.html.includes('Sua agenda, mais inteligente.'), type + ' cabeçalho com a marca');
    assert.ok(out.html.includes('Atenciosamente,') && out.html.includes('Equipe Agenda de Cortes'), type + ' assinatura');
    assert.match(out.html, /© \d{4} Agenda de Cortes/, type);
    assert.match(out.html, /<h1[^>]*>[^<]+<\/h1>/, type);
    assert.match(out.html, /display:none;max-height:0/, type + ' pré-cabeçalho oculto');
    assert.match(out.html, /max-width:600px/); assert.match(out.html, /prefers-color-scheme:\s*dark/); assert.match(out.html, /<table/);
    assert.doesNotMatch(out.html, /<script|<svg|<img|<iframe|<form|url\(|@import|<link |display:\s*flex|display:\s*grid/i, type);
    assert.doesNotMatch(out.html, /http:\/\//, type);
    assert.doesNotMatch(out.html + out.text, /undefined|null|NaN|\[object/, type);
    assert.ok(out.text.length > 60 && !/<[a-z]/i.test(out.text), type + ' texto simples completo');
    assert.ok(out.text.includes('Equipe Agenda de Cortes'), type);
    assert.doesNotMatch(out.subject, /[\r\n<>]/); assert.ok(out.subject.length < 90, type);
    assert.ok(out.preheader && out.preheader.length < 130, type);
  }
});

test('E02 código de verificação: texto real, 36px, zeros à esquerda, fora do assunto e do pré-cabeçalho, validade real', () => {
  const w = world();
  for (const type of ['verify_email', 'verify_resend', 'password_reset']) {
    const out = T(w).render(type, { first_name: 'Michel Souza', code: '012345', valid_minutes: 10 });
    assert.match(out.html, />012345<\/p>/, 'um único nó de texto: fácil de selecionar e copiar');
    assert.match(out.html, /font-size:36px[^"]*letter-spacing:8px/);
    assert.ok(out.html.includes('CÓDIGO DE VERIFICAÇÃO') && out.html.includes('Olá, Michel!'));
    assert.ok(!out.subject.includes('012345') && !out.preheader.includes('012345'), 'nada de código no assunto/pré-cabeçalho');
    assert.ok(out.html.split('012345').length === 2, 'o código aparece uma vez no HTML (e uma vez no texto)');
    assert.ok(out.text.includes('012345') && out.text.includes('pelo menos 10 minutos'));
    assert.ok(out.html.includes('Nunca compartilhe este código'));
  }
  assert.match(T(w).render('verify_email', { code: '123456' }).text, /temporário e só pode ser usado uma vez/, 'sem validade informada: não inventa minutos');
  for (const bad of ['', '12', 'abcdef', '12 3456', '<b>1</b>', '1234567890123']) assert.throws(() => T(w).render('verify_email', { code: bad }), /TEMPLATE_CODE/, String(bad));
});

test('E03 valores dinâmicos são escapados em todos os tipos e links inseguros são descartados', () => {
  const w = world();
  const evil = '<script>alert(1)</script><img src=x onerror=1>';
  for (const type of T(w).TYPES) {
    const m = Object.assign(model(w, type), { first_name: evil, professional_name: evil, service_name: evil, address: evil, rules: evil, instructions: evil, reference: evil,
      cta_url: 'javascript:alert(1)', maps_url: 'http://evil.test' });
    const out = T(w).render(type, m);
    assert.doesNotMatch(out.html, /<script|<img src=x|onerror=1>|javascript:|http:\/\/evil/i, type);
    assert.doesNotMatch(out.subject, /[\r\n<>]/);
  }
  const html = T(w).render('confirmed', Object.assign(model(w, 'confirmed'), { service_name: evil })).html;
  assert.ok(html.includes('&lt;script&gt;'));
});

test('E04 confirmação: dados reais, preço do atendimento (não o do serviço), duração, local só quando informado e orientações', () => {
  const w = world();
  const out = T(w).render('confirmed', Object.assign(model(w, 'confirmed'), { price: '35', address: 'Rua das Flores, 10, Centro' }));
  for (const needle of ['AGENDAMENTO CONFIRMADO', 'Corte masculino', 'Pedro Pessoa de Lira', 'Sexta-feira, 18 de dezembro', '09:00 – 09:40', '40 minutos', 'R$ 35,00', 'Rua das Flores, 10, Centro',
    'Ver meu agendamento', 'Caso precise cancelar ou remarcar', 'Esperamos você!']) assert.ok(out.html.includes(needle), needle);
  assert.doesNotMatch(out.html + out.text, /pago|pagamento/i, 'confirmar não significa pagar');
  const bare = T(w).render('confirmed', { first_name: 'Ana', professional_name: 'Pedro', date: '2026-12-18', start: '09:00', end: '09:40', cta_url: 'https://script.google.com/macros/s/X/exec' });
  assert.doesNotMatch(bare.html, /R\$|Local|Valor/, 'sem preço e sem endereço: campos omitidos, nunca inventados');
});

test('E05 remarcação mostra horário anterior e novo; cancelamento não promete reembolso; avaliação é voluntária e não registra nota por clique', () => {
  const w = world();
  const re = T(w).render('rescheduled', model(w, 'rescheduled'));
  assert.match(re.html, /HORÁRIO ANTERIOR/); assert.match(re.html, /NOVO HORÁRIO/); assert.ok(re.html.includes('Quinta-feira, 17 de dezembro') && re.html.includes('Sexta-feira, 18 de dezembro'));
  const ca = T(w).render('cancelled', model(w, 'cancelled'));
  assert.doesNotMatch(ca.html + ca.text, /reembolso|estorno|devolu/i);
  assert.ok(ca.html.includes('Agendar novo horário'));
  const rv = T(w).render('review', model(w, 'review'));
  assert.ok(rv.html.includes('Sua opinião faz a diferença!') && rv.html.includes('Avaliar atendimento') && rv.html.includes('mantê-lo privado'));
  assert.equal((rv.html.match(/<a /g) || []).length, 1, 'um único link: as estrelas são ilustrativas e não registram nota');
  assert.match(rv.html, /aria-hidden="true">☆☆☆☆☆/);
  assert.ok(rv.text.includes('uma única vez por atendimento'));
});

test('E06 comerciais: valores reais em reais, cartão de valor, sem R$ 0,00 e sem promessas', () => {
  const w = world();
  const pay = T(w).render('payment_confirmed', model(w, 'payment_confirmed'));
  assert.ok(pay.html.includes('VALOR RECEBIDO') && pay.html.includes('R$ 59,90') && pay.html.includes('Referência'));
  assert.ok(pay.text.includes('Vigência até 17/01/2027') && pay.text.includes('Pago em 18/12/2026'));
  assert.equal(T(w).render('payment_confirmed', { first_name: 'Ana' }).html.includes('R$'), false);
  const promo = T(w).render('promo_granted', model(w, 'promo_granted'));
  assert.ok(promo.html.includes('R$ 39,99/mês') && promo.html.includes('R$ 59,90/mês') && promo.html.includes('Mensalidades promocionais'));
  const welcome = T(w).render('pro_welcome', model(w, 'pro_welcome'));
  for (const step of ['Configure seu perfil', 'Cadastre seus serviços', 'Organize seus horários', 'Acompanhe a ativação da assinatura', 'Acessar meu painel']) assert.ok(welcome.html.includes(step), step);
  assert.doesNotMatch(welcome.html, /aprovad/i, 'não afirma aprovação enquanto está em análise');
  const notice = T(w).render('contract_expiring', model(w, 'contract_expiring'));
  assert.ok(notice.html.includes('24/12/2026') && notice.subject === 'Contratação próxima do vencimento — Agenda de Cortes');
});

test('E07 contraste: textos do corpo e do rodapé atendem WCAG AA sobre seus fundos', () => {
  const lum = hex => { const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const [fg, bg, label] of [['#1E293B', '#FFFFFF', 'texto/card'], ['#475569', '#FFFFFF', 'secundário/card'], ['#64748B', '#F8FAFC', 'rodapé'], ['#FFFFFF', '#2563EB', 'botão'], ['#FFFFFF', '#111827', 'cabeçalho'],
    ['#2563EB', '#EFF6FF', 'código'], ['#047857', '#ECFDF5', 'sucesso'], ['#B45309', '#FFFBEB', 'atenção'], ['#B91C1C', '#FEF2F2', 'erro'], ['#CBD5E1', '#111827', 'tagline']]) {
    assert.ok(ratio(fg, bg) >= 4.5, label + ' ' + ratio(fg, bg).toFixed(2));
  }
  const src = read('EmailTemplates.gs');
  for (const hex of ['#1E293B', '#475569', '#64748B', '#2563EB', '#111827', '#F1F5F9', '#E2E8F0']) assert.ok(src.includes(hex), 'paleta institucional: ' + hex);
});

/* ------------------------------------------------------------------ A2) e-mails de autenticação (envio imediato) */

function payload(email) {
  return { role: 'client', name: 'Maria Teste', email, phone: '(84) 99888-7766', birth_date: '1998-06-15', state: 'RN', city: 'Natal', ibge_city_code: '2408102', password: 'senhasegura123' };
}

test('E08 cadastro: código por e-mail institucional (HTML + texto), remetente "Agenda de Cortes", código ainda válido e fora do assunto', () => {
  const w = loadAuthWorld(); const { Auth } = w.context;
  const before = mailbox.length;
  Auth.register(payload('novo@example.com'));
  assert.equal(mailbox.length, before + 1);
  const mail = mailbox[mailbox.length - 1];
  const code = /Código de verificação: (\d{6})/.exec(mail.body)[1];
  assert.equal(mail.name, 'Agenda de Cortes'); assert.equal(mail.subject, 'Confirme seu e-mail — Agenda de Cortes');
  assert.ok(mail.htmlBody.includes('>' + code + '</p>') && mail.htmlBody.includes('Sua agenda, mais inteligente.') && mail.htmlBody.includes('pelo menos 10 minutos'));
  assert.ok(!mail.subject.includes(code));
  const verified = Auth.verifyEmail({ email: 'novo@example.com', code });
  assert.ok(verified && verified.authToken, 'o código do e-mail novo continua sendo aceito');
});

test('E09 reenvio, recuperação de senha e aviso de e-mail existente usam o mesmo padrão; resposta continua genérica', () => {
  const w = loadAuthWorld(); const { Auth } = w.context;
  Auth.register(payload('a@example.com'));
  const resend = () => mailbox[mailbox.length - 1];
  Auth.resendVerification('a@example.com');
  assert.equal(resend().subject, 'Seu código de verificação — Agenda de Cortes'); assert.equal(resend().name, 'Agenda de Cortes'); assert.ok(resend().htmlBody.includes('Seu novo código'));
  const code = /(\d{6})/.exec(resend().body)[1];
  Auth.verifyEmail({ email: 'a@example.com', code });
  const generic = Auth.requestPasswordReset('a@example.com');
  const reset = mailbox[mailbox.length - 1];
  assert.equal(reset.subject, 'Código de recuperação de senha — Agenda de Cortes'); assert.ok(reset.htmlBody.includes('Recuperação de senha') && reset.htmlBody.includes('Nunca compartilhe este código'));
  assert.equal(JSON.stringify(Auth.requestPasswordReset('inexistente@example.com')), JSON.stringify(generic), 'sem enumeração de contas');
  const count = mailbox.length;
  Auth.register(payload('a@example.com'));
  const exists = mailbox[mailbox.length - 1];
  assert.equal(mailbox.length, count + 1); assert.equal(exists.subject, 'Tentativa de cadastro com seu e-mail — Agenda de Cortes');
  assert.doesNotMatch(exists.body, /\b\d{6}\b/, 'o aviso nunca carrega código'); assert.doesNotMatch(exists.htmlBody, />\d{6}</);
});

test('E10 se o template falhar, o código AINDA é enviado em texto simples (autenticação não depende da apresentação)', () => {
  const w = loadAuthWorld(); const { Auth } = w.context;
  require('node:vm').runInContext("EmailTemplates.render = function () { throw new Error('boom'); };", w.context);
  const before = mailbox.length;
  Auth.register(payload('fallback@example.com'));
  assert.equal(mailbox.length, before + 1);
  const mail = mailbox[mailbox.length - 1];
  assert.match(mail.body, /\b\d{6}\b/); assert.equal(mail.htmlBody, undefined); assert.equal(mail.name, 'Agenda de Cortes');
});

test('E11 Auth.gs e PlatformMaintenance.gs não chamam MailApp diretamente: o envio é centralizado no EmailService', () => {
  for (const file of ['Auth.gs', 'PlatformMaintenance.gs']) assert.doesNotMatch(read(file).replace(/const NOTICE_MAIL_RESERVE.*/, ''), /MailApp\.sendEmail/, file);
  const users = fs.readdirSync(ROOT).filter(name => name.endsWith('.gs')).filter(name => /MailApp\.sendEmail|GmailApp\./.test(read(name)));
  assert.deepEqual(users, ['EmailService.gs'], 'único arquivo que fala com o MailApp');
});

/* ------------------------------------------------------------------ B) cadeia completa e causas de "não chegou" */

const enabledWorld = options => { const w = world(options); w.enable(); return w; };

test('E12 CENÁRIO A: cliente agenda, profissional confirma, fila, worker, MailApp recebe HTML+texto com o remetente institucional', () => {
  const w = enabledWorld(); const b = w.book(); w.confirm(b.appointment_id);
  assert.equal(w.journal(b.appointment_id).length, 1, 'intenção gravada na mesma escrita da confirmação');
  const report = w.run();
  assert.equal(report.sent, 1);
  const mail = w.mail.sent[0];
  assert.equal(w.mail.sent.length, 1); assert.equal(mail.name, 'Agenda de Cortes'); assert.equal(mail.to, 'cliente.um@example.test');
  assert.ok(mail.htmlBody.includes('Seu agendamento está confirmado!') && mail.body.includes('Corte masculino'));
  assert.match(mail.htmlBody, /view=booking&(amp;)?appointment=/);
  assert.equal(w.queueOf(b.appointment_id)[0].status, 'sent'); assert.ok(w.queueOf(b.appointment_id)[0].sent_at);
  w.confirm(b.appointment_id); w.run();
  assert.equal(w.mail.sent.length, 1, 'repetir a confirmação não duplica');
});

test('E13 CENÁRIO B: concluir o atendimento SEM pagamento registrado gera o convite de avaliação (separado do recebimento)', () => {
  const w = enabledWorld(); w.past('apt_rev_1');
  w.setStatus('apt_rev_1', 'completed');
  assert.equal(w.apt('apt_rev_1').status, 'completed');
  assert.equal(w.api.DB.readAll('PAYMENTS').filter(row => row.appointment_id === 'apt_rev_1').length, 0, 'sem pagamento registrado');
  w.run();
  assert.equal(w.mail.sent.length, 1);
  const mail = w.mail.sent[0];
  assert.equal(mail.name, 'Agenda de Cortes'); assert.match(mail.subject, /Como foi seu atendimento/);
  assert.match(mail.htmlBody, /view=review&(amp;)?appointment=apt_rev_1/);
  assert.equal(w.queueOf('apt_rev_1')[0].status, 'sent');
  w.run(); assert.equal(w.mail.sent.length, 1, 'sem duplicidade');
});

test('E14 CAUSA 1 (padrão de fábrica): com o módulo DESATIVADO nenhum e-mail de agendamento é gerado — e o diagnóstico diz isso', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id);
  w.past('apt_rev_2'); w.setStatus('apt_rev_2', 'completed');
  assert.equal(w.journal(b.appointment_id).length, 0); assert.equal(w.queue().length, 0);
  assert.equal(w.run().state, 'disabled'); assert.equal(w.mail.sent.length, 0);
  const gap = w.api.Notifications.gapReport(14);
  assert.equal(gap.module_enabled, false);
  assert.equal(gap.scopes.confirmed.no_trace.MODULE_OFF_AT_EVENT, 1); assert.equal(gap.scopes.review.no_trace.MODULE_OFF_AT_EVENT, 1);
  const hints = w.api.notificacoesHints_(w.api.Notifications.diagnostics(), gap, w.api.Notifications.config(), { environment: { production: true } });
  assert.ok(hints.some(text => /DESATIVADO/.test(text)) && hints.some(text => /retroativo/.test(text)));
});

test('E15 CAUSA 2: módulo ativo mas SEM gatilho/execução — nada sai, o alerta aparece e a fila guarda a intenção sem perdê-la', () => {
  const w = enabledWorld(); const b = w.book(); w.confirm(b.appointment_id);
  assert.equal(w.mail.sent.length, 0, 'nenhum envio sem o processador');
  const d = w.api.Notifications.diagnostics();
  assert.ok(d.alerts.includes('TRIGGER_MISSING')); assert.equal(d.state, 'never_ran');
  assert.equal(w.journal(b.appointment_id).length, 1, 'intenção preservada no atendimento');
  w.run(); assert.equal(w.mail.sent.length, 1, 'ao rodar o processador, o e-mail sai (evento não se perde)');
});

test('E16 CAUSA 3: ambiente fora de produção (APP_ENVIRONMENT) simula o envio — alerta explícito e nenhum e-mail real', () => {
  const w = enabledWorld(); w.props.set('APP_ENVIRONMENT', 'teste');
  const b = w.book(); w.confirm(b.appointment_id); const report = w.run();
  assert.equal(w.mail.sent.length, 0); assert.equal(report.simulated, 1);
  assert.equal(w.queueOf(b.appointment_id)[0].last_error, 'DRY_RUN');
  assert.ok(w.api.Notifications.diagnostics().alerts.includes('DRY_RUN_ENVIRONMENT'));
});

test('E17 CAUSA 4: e-mail do cliente não verificado (conta antiga) suprime com motivo seguro — a exigência de segurança permanece', () => {
  const w = enabledWorld();
  w.appointment('apt_legacy', { client_user_id: 'cli_legacy', customer_name: 'Conta Legada' });
  w.confirm('apt_legacy'); w.run();
  assert.equal(w.mail.sent.length, 0);
  assert.equal(w.queueOf('apt_legacy')[0].last_error, 'EMAIL_NOT_VERIFIED');
  assert.equal(w.api.Notifications.gapReport(14).scopes.confirmed.suppressed.EMAIL_NOT_VERIFIED, 1);
  assert.ok(w.api.Notifications.gapReport(14).accounts_email_not_verified >= 2);
});

test('E18 relatório de lacunas: somente leitura, sem dados pessoais, sem criar fila e sem enviar', () => {
  const w = enabledWorld(); const b = w.book(); w.confirm(b.appointment_id);
  const queue = JSON.stringify(w.queue()), journal = JSON.stringify(w.journal(b.appointment_id));
  const gap = w.api.Notifications.gapReport(14);
  assert.equal(gap.scopes.confirmed.in_journal, 1);
  assert.equal(JSON.stringify(w.queue()), queue); assert.equal(JSON.stringify(w.journal(b.appointment_id)), journal); assert.equal(w.mail.calls, 0);
  const text = JSON.stringify(gap);
  assert.doesNotMatch(text, /example\.test|Wellington|Lira|cli_|pro_1|apt_/);
  assert.equal(w.api.Notifications.gapReport(9999).days, 90, 'janela limitada');
});

test('E19 e-mail de teste e prévia: dados fictícios, só para a própria conta admin, todos os modelos pré-visualizáveis sem gerar código real', () => {
  const w = world();
  const overview = w.api.Notifications.overview('adm', 'reauth');
  assert.equal(overview.preview_events.length, 15);
  for (const item of overview.preview_events) {
    const p = w.api.Notifications.preview('adm', 'reauth', item.key);
    assert.equal(p.example, true); assert.ok(p.html.includes('EXEMPLO com dados fictícios'));
    if (/^(verify|password)/.test(item.key)) assert.ok(p.html.includes('>123456<'), 'código FICTÍCIO');
  }
  assert.throws(() => w.api.Notifications.preview('adm', 'reauth', 'inexistente'), e => e.code === 'INVALID_INPUT');
  assert.equal(w.mail.calls, 0, 'prévia não envia nem consome cota'); assert.equal(w.queue().length, 0);
  assert.throws(() => w.api.Notifications.sendTest('adm', 'reauth', 'op_test_00000000001', 'verify_email'), e => e.code === 'INVALID_INPUT', 'envio de teste só dos tipos da fila');
});

/* ------------------------------------------------------------------ C) pontos de entrada do editor */

test('E20 trava do proprietário: visitante (anônimo ou outra conta) não executa nenhuma função do editor', () => {
  for (const activeUser of ['', 'outra.pessoa@example.test']) {
    const w = world({ activeUser });
    for (const fn of ['prepararNotificacoesEmail', 'diagnosticarNotificacoesEmail', 'pausarNotificacoes', 'retomarNotificacoes', 'removerGatilhoNotificacoes']) {
      assert.throws(() => w.api[fn](), /EDITOR_ONLY/, fn + ' / ' + (activeUser || 'anônimo'));
    }
    assert.equal(w.triggers.length, 0); assert.equal(w.props.get('NOTIFICATIONS_PAUSED'), undefined);
  }
});

test('E21 toda função PÚBLICA (sem "_") de EditorTools.gs começa pela trava; a superfície pública do projeto é conhecida', () => {
  const tools = read('EditorTools.gs');
  const names = [...tools.matchAll(/^function ([A-Za-z0-9]+)\(/gm)].map(m => m[1]);
  assert.ok(names.length >= 7);
  for (const name of names) {
    const body = new RegExp('^function ' + name + '\\([^)]*\\) \\{\\s*(?:\\n\\s*)?([^\\n]*)', 'm').exec(tools)[1];
    assert.match(body, /^editorOwnerOnly_\(\);/, name);
  }
  const allowed = new Set(['doGet', 'doPost', 'homologacaoFormulas', 'homologacaoMigracao', 'homologacaoLimpar'].concat(names));
  const surface = [];
  for (const file of fs.readdirSync(ROOT).filter(name => name.endsWith('.gs'))) {
    for (const m of read(file).matchAll(/^function ([A-Za-z0-9]+)\(/gm)) if (!/^api[A-Z]/.test(m[1])) surface.push(m[1]);
  }
  assert.deepEqual(surface.filter(name => !allowed.has(name)), [], 'nenhuma função pública nova sem trava');
});

test('E22 prepararNotificacoesEmail: instala UM gatilho (idempotente), registra a execução de verificação e NÃO ativa, NÃO envia e NÃO cria fila', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id);
  const first = w.api.prepararNotificacoesEmail();
  assert.equal(w.triggers.filter(t => t === 'processarNotificacoesEmail_').length, 1);
  assert.equal(first.steps.find(s => s.id === 'gatilho').ok, true); assert.equal(first.ready, true);
  assert.match(first.text, /Preparação das notificações por e-mail/);
  const second = w.api.prepararNotificacoesEmail();
  assert.equal(w.triggers.filter(t => t === 'processarNotificacoesEmail_').length, 1, 'idempotente'); assert.match(second.steps.find(s => s.id === 'gatilho').detail, /já existia/);
  assert.equal(w.api.Notifications.config().enabled, false, 'não ativa o módulo');
  assert.equal(w.mail.calls, 0); assert.equal(w.queue().length, 0);
  assert.equal(w.api.Notifications.overview('adm', 'reauth').can_enable, true, 'agora o superadmin consegue ativar');
  w.triggers.push('processarNotificacoesEmail_', 'processarNotificacoesEmail_', 'outroGatilho_');
  w.api.prepararNotificacoesEmail();
  assert.equal(w.triggers.filter(t => t === 'processarNotificacoesEmail_').length, 1, 'duplicatas removidas'); assert.ok(w.triggers.includes('outroGatilho_'), 'gatilhos alheios preservados');
});

test('E23 com o módulo já ativo, preparar não roda o worker (não dispara envios): só confere e relata', () => {
  const w = enabledWorld(); const b = w.book(); w.confirm(b.appointment_id);
  const out = w.api.prepararNotificacoesEmail();
  assert.equal(w.mail.calls, 0); assert.equal(out.steps.find(s => s.id === 'modulo').ok, true);
  assert.match(out.steps.find(s => s.id === 'processador').detail, /não envia e-mails/);
});

test('E24 diagnosticar: causas prováveis em linguagem simples, sem dados pessoais, sem efeitos colaterais', () => {
  const w = world(); const b = w.book(); w.confirm(b.appointment_id);
  const out = w.api.diagnosticarNotificacoesEmail();
  assert.ok(out.hints[0].includes('DESATIVADO')); assert.ok(out.hints.some(text => text.includes('prepararNotificacoesEmail')));
  assert.doesNotMatch(out.text, /example\.test|Wellington|cli_|apt_/);
  assert.equal(w.mail.calls, 0); assert.equal(w.triggers.length, 0); assert.equal(w.queue().length, 0);
  const prod = enabledWorld(); prod.props.set('APP_ENVIRONMENT', 'teste'); prod.api.prepararNotificacoesEmail();
  assert.ok(prod.api.diagnosticarNotificacoesEmail().hints.some(text => /SIMULADO \(dry-run\)/.test(text)));
});

test('E25 pausar/retomar do editor são reversíveis e nada é apagado', () => {
  const w = enabledWorld(); const b = w.book(); w.confirm(b.appointment_id);
  w.api.pausarNotificacoes(); assert.equal(w.run().state, 'paused'); assert.equal(w.mail.sent.length, 0);
  w.api.retomarNotificacoes(); assert.equal(w.run().sent, 1);
});

/* ------------------------------------------------------------------ URL pública para o gatilho */

const EXEC = 'https://script.google.com/macros/s/AKtest123/exec', DEV = 'https://script.google.com/macros/s/AKtest123/dev';

test('E26 a URL /exec vista pelo superadmin é memorizada (pelo servidor) e o gatilho, que não a enxerga, passa a usá-la', () => {
  const options = {}; const w = world(options);
  w.api.Notifications.overview('adm', 'reauth');
  assert.equal(w.props.get('NOTIFICATIONS_BASE_URL_LEARNED'), EXEC);
  options.serviceUrl = DEV;   // contexto do gatilho: sem /exec ao vivo
  assert.equal(w.api.Notifications.baseUrl(), EXEC); assert.equal(w.api.Notifications.diagnostics().link_base_source, 'learned');
  w.enable(); const b = w.book(); w.confirm(b.appointment_id); w.run();
  assert.equal(w.mail.sent.length, 1); assert.match(w.mail.sent[0].htmlBody, /macros\/s\/AKtest123\/exec\?view=booking/);
  assert.doesNotMatch(w.mail.sent[0].htmlBody + w.mail.sent[0].body, /\/dev/);
});

test('E27 sem URL /exec (nem explícita, nem memorizada) o link NUNCA cai no /dev: item adiado, alerta e dica de correção', () => {
  const w = world({ serviceUrl: DEV }); w.enable(); const b = w.book(); w.confirm(b.appointment_id); w.run();
  assert.equal(w.mail.sent.length, 0);
  const row = w.queueOf(b.appointment_id)[0];
  assert.equal(row.status, 'pending'); assert.equal(row.last_error, 'LINK_BASE_UNAVAILABLE');
  const diag = w.api.Notifications.diagnostics();
  assert.ok(diag.alerts.includes('LINK_BASE_MISSING')); assert.equal(diag.link_base_source, 'none');
  assert.ok(w.api.notificacoesHints_(diag, w.api.Notifications.gapReport(14), w.api.Notifications.config(), { environment: { production: true } }).some(text => /URL pública/.test(text)));
  w.props.set('NOTIFICATIONS_BASE_URL', EXEC); w.advance(20); w.run();
  assert.equal(w.mail.sent.length, 1, 'definida a URL, o item adiado é enviado (nada se perdeu)');
});

test('E28 a URL explícita tem prioridade e não é sobrescrita pela memorizada; valores inválidos são rejeitados', () => {
  const w = world(); w.props.set('NOTIFICATIONS_BASE_URL', 'https://script.google.com/macros/s/EXPLICITA/exec');
  w.api.Notifications.overview('adm', 'reauth');
  assert.equal(w.props.get('NOTIFICATIONS_BASE_URL_LEARNED'), undefined); assert.equal(w.api.Notifications.diagnostics().link_base_source, 'explicit');
  for (const bad of ['http://script.google.com/macros/s/X/exec', 'https://evil.example/exec', 'javascript:alert(1)']) {
    w.props.set('NOTIFICATIONS_BASE_URL', bad); assert.equal(w.api.Notifications.baseUrl(), '', bad);
  }
  const options = { serviceUrl: 'https://evil.example/macros/s/X/exec' }; const forged = world(options); forged.api.Notifications.overview('adm', 'reauth');
  assert.equal(forged.props.get('NOTIFICATIONS_BASE_URL_LEARNED'), undefined, 'host fora da lista não é memorizado');
});
