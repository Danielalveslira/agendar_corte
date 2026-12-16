/**
 * EmailTemplates.gs — modelos HTML responsivos e versões em texto simples de TODOS os e-mails da plataforma (autenticação, agendamentos,
 * avaliação, conta profissional, assinatura e avisos de vencimento). Uma única estrutura institucional (layout) com cartões reutilizáveis.
 *
 * Funções puras: recebem um modelo já resolvido pelo servidor e devolvem {subject, preheader, html, text}. Nenhuma chamada ao
 * banco, ao Apps Script ou à rede. Todo conteúdo dinâmico é escapado; URLs só entram se forem https e sem caracteres perigosos.
 * Layout em tabelas com CSS inline (compatibilidade com clientes de e-mail), largura fluida de até 600 px, sem JavaScript,
 * SVG, fontes externas, imagens remotas nem pixels de rastreamento. Campos opcionais ausentes são omitidos, nunca inventados.
 */
const EmailTemplates = (() => {
  const BRAND = 'Agenda de Cortes';
  const C = { outer: '#F1F5F9', card: '#FFFFFF', head: '#111827', border: '#E2E8F0', panel: '#F8FAFC', text: '#1E293B', muted: '#475569', faint: '#64748B',
    action: '#2563EB', actionSoft: '#EFF6FF', ok: '#047857', okBg: '#ECFDF5', okBorder: '#A7F3D0', warn: '#B45309', warnAccent: '#D97706', warnBg: '#FFFBEB', warnBorder: '#FDE68A',
    bad: '#B91C1C', badBg: '#FEF2F2', badBorder: '#FECACA', info: '#1D4ED8', infoBg: '#EFF6FF', infoBorder: '#BFDBFE' };
  const FONT = "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
  const WEEKDAYS = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
  const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const QUEUE_TYPES = ['confirmed', 'rescheduled', 'cancelled', 'review', 'pro_welcome', 'pro_approved', 'promo_granted', 'trial_started', 'payment_confirmed', 'waitlist_slot', 'loyalty_reward'];
  /** Envio imediato (sem fila): código de conta e avisos da rotina diária. Mesma identidade visual dos demais. */
  const ACCOUNT_TYPES = ['verify_email', 'verify_resend', 'password_reset', 'register_exists', 'contract_expiring', 'contract_expired'];
  const TYPES = QUEUE_TYPES.concat(ACCOUNT_TYPES);

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  /** Texto livre vindo do banco: sem caracteres de controle e com tamanho limitado (o escape HTML é aplicado depois). */
  function clean(value, max) {
    return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 120);
  }
  function safeUrl(value) {
    const url = String(value == null ? '' : value).trim();
    if (!url || url.length > 2000 || /[\s"'<>\\`\u0000-\u001f\u007f]/.test(url)) return '';
    return /^https:\/\/[^\/?#@]+(?:[\/?#]|$)/i.test(url) ? url : '';
  }
  function validDate(date) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
    if (!m) return null;
    const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return dt.getUTCFullYear() === Number(m[1]) && dt.getUTCMonth() === Number(m[2]) - 1 && dt.getUTCDate() === Number(m[3]) ? dt : null;
  }
  function validTime(time) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(time || '')) ? String(time) : ''; }
  /** "Sexta-feira, 18 de dezembro" (o ano só aparece quando o parâmetro `withYear` é pedido). */
  function dateLong(date, withYear) {
    const dt = validDate(date);
    if (!dt) return '';
    return WEEKDAYS[dt.getUTCDay()] + ', ' + dt.getUTCDate() + ' de ' + MONTHS[dt.getUTCMonth()] + (withYear ? ' de ' + dt.getUTCFullYear() : '');
  }
  function dateShort(date) {
    const dt = validDate(date);
    return dt ? String(dt.getUTCDate()).padStart(2, '0') + '/' + String(dt.getUTCMonth() + 1).padStart(2, '0') + '/' + dt.getUTCFullYear() : '';
  }
  function minutes(time) { const t = validTime(time); return t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : null; }
  function durationMinutes(start, end) {
    const a = minutes(start), b = minutes(end);
    return a !== null && b !== null && b > a ? b - a : null;
  }
  /** R$ 1.234,50. Preço ausente ou inválido não vira "R$ 0,00": devolve ''. */
  function money(value) {
    if (value === null || value === undefined || value === '') return '';
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return '';
    const fixed = n.toFixed(2), parts = fixed.split('.');
    return 'R$ ' + parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + parts[1];
  }
  function firstName(name) { return clean(String(name || '').split(/\s+/)[0], 40); }
  function range(start, end) {
    const s = validTime(start), e = validTime(end);
    return s && e ? s + ' – ' + e : (s || '');
  }

  const STYLE = '<style>@media only screen and (max-width:620px){.wrap{padding:0!important}.pad{padding:22px 18px!important}.ttl{font-size:22px!important}.code{font-size:32px!important;letter-spacing:4px!important}.amount{font-size:32px!important}}@media only screen and (max-width:480px){.kcell{display:block!important;width:100%!important;padding-bottom:0!important}}' +
    '@media (prefers-color-scheme:dark){.bg-outer{background:#0B1220!important}.bg-card{background:#111827!important;border-color:#1F2937!important}' +
    '.tx{color:#F1F5F9!important}.mut{color:#CBD5E1!important}.faint{color:#94A3B8!important}.bg-panel{background:#1E293B!important;border-color:#334155!important}.hr{border-color:#334155!important}.acc{color:#93C5FD!important}' +
    '.tonebox{background:#1E293B!important;border-color:#334155!important}.tl{color:#93C5FD!important}.code{color:#93C5FD!important}.amount{color:#6EE7B7!important}.foot{background:#0F172A!important}}</style>';

  const TONES = {
    info: { fg: C.info, bg: C.infoBg, bd: C.infoBorder }, ok: { fg: C.ok, bg: C.okBg, bd: C.okBorder }, warn: { fg: C.warn, bg: C.warnBg, bd: C.warnBorder },
    bad: { fg: C.bad, bg: C.badBg, bd: C.badBorder }, neutral: { fg: C.muted, bg: C.panel, bd: C.border }
  };
  const tone_ = name => TONES[name] || TONES.info;

  /** Círculo com o ícone do assunto (texto, não imagem: continua visível com imagens bloqueadas). */
  function iconCircle(glyph, fg, bg) {
    return '<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto 12px"><tr><td align="center" valign="middle" width="56" height="56" ' +
      'style="width:56px;height:56px;border-radius:28px;background:' + bg + ';color:' + fg + ';font-size:26px;line-height:56px;font-weight:700;font-family:' + FONT + '" aria-hidden="true">' + glyph + '</td></tr></table>';
  }
  const P_STYLE = 'margin:0;font-family:' + FONT + ';font-size:16px;line-height:24px;';
  function para(text, cls) { return '<p class="' + (cls || 'mut') + '" style="' + P_STYLE + 'margin-top:14px;color:' + C.muted + '">' + esc(text) + '</p>'; }

  /** Cartão de informações: rótulo de contexto + pares nome/valor (pares sem valor são omitidos, nunca inventados). */
  function kvCard(label, pairs, toneName) {
    const t = tone_(toneName);
    const rows = pairs.filter(pair => pair && pair[1]).map(pair =>
      '<tr><td class="mut kcell" valign="top" width="36%" style="padding:5px 10px 5px 0;font-family:' + FONT + ';font-size:14px;line-height:20px;color:' + C.muted + '">' + esc(pair[0]) + '</td>' +
      '<td class="tx kcell" valign="top" style="padding:5px 0;font-family:' + FONT + ';font-size:15px;line-height:20px;font-weight:' + (pair[2] ? '700' : '600') + ';color:' + C.text + '">' + esc(pair[1]) + '</td></tr>').join('');
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="tonebox" style="background:' + t.bg + ';border:1px solid ' + t.bd + ';border-radius:12px;margin:20px 0 0">' +
      '<tr><td style="padding:16px 18px"><p class="tl" style="margin:0 0 6px;font-family:' + FONT + ';font-size:12px;line-height:16px;font-weight:700;letter-spacing:1px;color:' + t.fg + '">' + esc(String(label).toUpperCase()) + '</p>' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">' + rows + '</table></td></tr></table>';
  }
  /** Lista de passos/itens em cartão neutro (cada item: [título, descrição?]). */
  function itemsCard(label, items, numbered, toneName) {
    const t = tone_(toneName || 'neutral');
    const rows = items.map((item, index) =>
      '<tr><td valign="top" width="28" style="width:28px;padding:6px 0;font-family:' + FONT + ';font-size:15px;line-height:20px;font-weight:700;color:' + C.action + '" class="acc">' + (numbered ? (index + 1) + '.' : '•') + '</td>' +
      '<td valign="top" style="padding:6px 0;font-family:' + FONT + ';font-size:15px;line-height:20px;color:' + C.text + '" class="tx"><strong>' + esc(item[0]) + '</strong>' +
      (item[1] ? '<br><span class="mut" style="font-size:14px;color:' + C.muted + '">' + esc(item[1]) + '</span>' : '') + '</td></tr>').join('');
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="tonebox" style="background:' + t.bg + ';border:1px solid ' + t.bd + ';border-radius:12px;margin:20px 0 0">' +
      '<tr><td style="padding:14px 18px"><p class="tl" style="margin:0 0 4px;font-family:' + FONT + ';font-size:12px;line-height:16px;font-weight:700;letter-spacing:1px;color:' + t.fg + '">' + esc(String(label).toUpperCase()) + '</p>' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">' + rows + '</table></td></tr></table>';
  }
  /** Código de segurança: texto real (selecionável), um único nó de texto, zeros à esquerda preservados. */
  function codeCard(code, note) {
    const t = tone_('info');
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="tonebox" style="background:' + t.bg + ';border:1px solid ' + t.bd + ';border-radius:12px;margin:20px 0 0">' +
      '<tr><td align="center" style="padding:20px 12px;font-family:' + FONT + '"><p class="tl" style="margin:0;font-size:12px;line-height:16px;font-weight:700;letter-spacing:1px;color:' + C.muted + '">CÓDIGO DE VERIFICAÇÃO</p>' +
      '<p class="code" style="margin:10px 0 8px;font-family:' + FONT + ';font-size:36px;line-height:44px;font-weight:700;letter-spacing:8px;color:' + C.action + '">' + esc(code) + '</p>' +
      '<p class="mut" style="margin:0;font-size:13px;line-height:18px;color:' + C.muted + '">' + esc(note) + '</p></td></tr></table>';
  }
  function amountCard(label, amountText, pairs) {
    const t = tone_('ok');
    const rows = pairs.filter(pair => pair && pair[1]).map(pair =>
      '<tr><td class="mut" style="padding:3px 0;font-family:' + FONT + ';font-size:14px;line-height:20px;color:' + C.muted + ';text-align:center">' + esc(pair[0]) + ': <strong class="tx" style="color:' + C.text + '">' + esc(pair[1]) + '</strong></td></tr>').join('');
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="tonebox" style="background:' + t.bg + ';border:1px solid ' + t.bd + ';border-radius:12px;margin:20px 0 0">' +
      '<tr><td align="center" style="padding:18px 12px"><p class="tl" style="margin:0;font-family:' + FONT + ';font-size:12px;line-height:16px;font-weight:700;letter-spacing:1px;color:' + t.fg + '">' + esc(String(label).toUpperCase()) + '</p>' +
      '<p class="amount" style="margin:8px 0 6px;font-family:' + FONT + ';font-size:36px;line-height:44px;font-weight:700;color:' + t.fg + '">' + esc(amountText) + '</p>' +
      '<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0">' + rows + '</table></td></tr></table>';
  }
  /** Aviso de segurança/orientação: título curto + texto. */
  function noticeBox(title, text) {
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg-panel" style="background:' + C.panel + ';border:1px solid ' + C.border + ';border-radius:12px;margin:20px 0 0">' +
      '<tr><td style="padding:14px 18px;font-family:' + FONT + '"><p class="tx" style="margin:0;font-size:14px;line-height:20px;font-weight:700;color:' + C.text + '">' + esc(title) + '</p>' +
      '<p class="mut" style="margin:4px 0 0;font-size:14px;line-height:21px;color:' + C.muted + '">' + esc(text) + '</p></td></tr></table>';
  }
  function pill(text, fg, bg) {
    return '<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:14px auto 0"><tr><td style="background:' + bg + ';color:' + fg +
      ';font-family:' + FONT + ';font-size:14px;line-height:20px;font-weight:700;padding:6px 14px;border-radius:999px">' + esc(text) + '</td></tr></table>';
  }
  function stars() {
    return '<p style="margin:20px 0 0;text-align:center;font-family:' + FONT + ';font-size:30px;line-height:36px;letter-spacing:8px;color:' + C.warnAccent + '" aria-hidden="true">☆☆☆☆☆</p>' +
      '<p class="faint" style="margin:4px 0 0;text-align:center;font-family:' + FONT + ';font-size:12px;line-height:16px;color:' + C.faint + '">Ilustração: a nota é registrada somente no formulário.</p>';
  }
  function button(label, url) {
    return '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0"><tr><td align="center" bgcolor="' + C.action + '" style="background:' + C.action + ';border-radius:10px">' +
      '<a href="' + esc(url) + '" target="_blank" rel="noopener" style="display:block;padding:15px 24px;font-family:' + FONT + ';font-size:16px;line-height:20px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:10px">' + esc(label) + '</a></td></tr></table>';
  }
  function textLink(label, url) {
    return '<p style="margin:16px 0 0;text-align:center;font-family:' + FONT + ';font-size:14px;line-height:20px"><a class="acc" href="' + esc(url) + '" target="_blank" rel="noopener" style="color:' + C.action + ';text-decoration:underline">' + esc(label) + '</a></p>';
  }

  const TAGLINE = 'Sua agenda, mais inteligente.';
  const FOOTER_AUTO = 'Esta é uma mensagem automática.';

  /**
   * Estrutura institucional ÚNICA de todos os e-mails: pré-cabeçalho oculto, cabeçalho da marca, ícone, título, subtítulo, saudação,
   * mensagem, cartões, ação opcional, orientações, assinatura e rodapé. Cada tipo só informa o conteúdo.
   * spec: { subject, preheader, icon:{glyph,fg,bg}, title, subtitle, first_name, message[], body, cta?, secondary?, after?, footer?, example? }
   */
  function layout(spec) {
    const hello = spec.first_name ? 'Olá, ' + spec.first_name + '!' : 'Olá!';
    const year = String(spec.year || new Date().getFullYear());
    const example = spec.example ? '<p style="margin:0 0 16px;text-align:center;font-family:' + FONT + ';font-size:12px;line-height:16px;color:' + C.warn + ';background:' + C.warnBg + ';border-radius:6px;padding:6px 8px">EXEMPLO com dados fictícios — não enviado a clientes.</p>' : '';
    const messages = (spec.message || []).map(text => para(text)).join('');
    return '<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>' + esc(spec.subject) + '</title>' + STYLE + '</head>' +
      '<body class="bg-outer" style="margin:0;padding:0;background:' + C.outer + ';-webkit-text-size-adjust:100%">' +
      '<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;font-size:1px;line-height:1px">' + esc(spec.preheader) + '</div>' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg-outer" style="background:' + C.outer + '"><tr><td align="center" class="wrap" style="padding:24px 12px">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg-card" style="max-width:600px;width:100%;background:' + C.card + ';border:1px solid ' + C.border + ';border-radius:16px">' +
      '<tr><td align="center" bgcolor="' + C.head + '" style="background:' + C.head + ';border-radius:15px 15px 0 0;padding:22px 24px;font-family:' + FONT + '">' +
      '<p style="margin:0;font-size:20px;line-height:26px;font-weight:700;color:#FFFFFF"><span style="color:#93C5FD" aria-hidden="true">✂</span> ' + esc(BRAND) + '</p>' +
      '<p style="margin:4px 0 0;font-size:12px;line-height:16px;color:#CBD5E1">' + esc(TAGLINE) + '</p></td></tr>' +
      '<tr><td class="pad" style="padding:28px 32px 24px">' + example +
      iconCircle(spec.icon.glyph, spec.icon.fg, spec.icon.bg) +
      '<h1 class="tx ttl" style="margin:0;text-align:center;font-family:' + FONT + ';font-size:24px;line-height:30px;font-weight:700;color:' + C.text + '">' + esc(spec.title) + '</h1>' +
      (spec.subtitle ? '<p class="mut" style="margin:6px 0 0;text-align:center;font-family:' + FONT + ';font-size:15px;line-height:22px;color:' + C.muted + '">' + esc(spec.subtitle) + '</p>' : '') +
      (spec.badge || '') +
      '<p class="tx" style="' + P_STYLE + 'margin-top:24px;color:' + C.text + '">' + esc(hello) + '</p>' + messages + (spec.body || '') +
      (spec.stars || '') + (spec.cta ? button(spec.cta.label, spec.cta.url) : '') + (spec.secondary ? textLink(spec.secondary.label, spec.secondary.url) : '') + (spec.after || '') +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0"><tr><td class="hr" style="border-top:1px solid ' + C.border + ';padding-top:16px;font-family:' + FONT + ';font-size:14px;line-height:22px;color:' + C.muted + '">' +
      '<span class="mut">Atenciosamente,</span><br><strong class="tx" style="color:' + C.text + '">Equipe ' + esc(BRAND) + '</strong></td></tr></table>' +
      '</td></tr>' +
      '<tr><td align="center" class="foot" bgcolor="' + C.panel + '" style="background:' + C.panel + ';border-top:1px solid ' + C.border + ';border-radius:0 0 15px 15px;padding:16px 24px;font-family:' + FONT + ';font-size:12px;line-height:18px;color:' + C.faint + '">' +
      '<span class="faint">' + esc(spec.footer || FOOTER_AUTO) + '</span><br><span class="faint">© ' + esc(year) + ' ' + esc(BRAND) + '</span></td></tr>' +
      '</table></td></tr></table></body></html>';
  }

  /** Corpo em texto simples: mesma informação do HTML, sem marcação. */
  function plain(first, lines, tail) {
    return [first ? 'Olá, ' + first + '!' : 'Olá!'].concat(lines, tail || [], ['', 'Atenciosamente,', 'Equipe ' + BRAND, 'Esta é uma mensagem automática.']).join('\n');
  }

  function common_(model) {
    const m = model || {};
    return {
      first: firstName(m.first_name), pro: clean(m.professional_name, 80) || 'seu profissional', service: clean(m.service_name, 80),
      date: validDate(m.date) ? String(m.date) : '', start: validTime(m.start), end: validTime(m.end),
      prevDate: validDate(m.prev_date) ? String(m.prev_date) : '', prevStart: validTime(m.prev_start), prevEnd: validTime(m.prev_end),
      price: money(m.price), cta: safeUrl(m.cta_url), maps: safeUrl(m.maps_url), address: clean(m.address, 160), example: m.example === true,
      awaiting: m.awaiting_confirmation === true
    };
  }
  function duration(d) {
    const mins = durationMinutes(d.start, d.end);
    return mins ? mins + ' minutos' : '';
  }
  const dayText = d => (d.date ? dateLong(d.date, true) : '');
  const timeText = d => (d.start ? range(d.start, d.end) : '');

  function confirmed_(model) {
    const d = common_(model), subject = 'Agendamento confirmado — Agenda de Cortes', pre = 'Seu horário com ' + d.pro + ' foi confirmado.';
    const pairs = [['Serviço', d.service], ['Profissional', d.pro], ['Data', d.date ? dateLong(d.date) : ''], ['Horário', d.start ? range(d.start, d.end) : ''], ['Duração', duration(d)],
      ['Valor', d.price, true], ['Local', d.address]];
    const html = layout({ subject, preheader: pre, first_name: d.first, title: 'Seu agendamento está confirmado!', subtitle: 'O profissional confirmou seu atendimento.', example: d.example,
      icon: { glyph: '✓', fg: C.ok, bg: C.okBg }, message: ['O profissional confirmou seu atendimento. Confira os detalhes abaixo.'], body: kvCard('Agendamento confirmado', pairs, 'ok'),
      cta: d.cta ? { label: 'Ver meu agendamento', url: d.cta } : null, secondary: d.maps ? { label: 'Como chegar', url: d.maps } : null,
      after: para('Caso precise cancelar ou remarcar, consulte as opções disponíveis na plataforma.') + para('Esperamos você!', 'tx') });
    const lines = ['O profissional confirmou seu atendimento.', 'Profissional: ' + d.pro + '.'];
    if (d.service) lines.push('Serviço: ' + d.service + '.');
    if (d.date) lines.push('Data: ' + dateLong(d.date, true) + '.');
    if (d.start) lines.push('Horário: ' + range(d.start, d.end) + '.');
    if (duration(d)) lines.push('Duração: ' + duration(d) + '.');
    if (d.price) lines.push('Valor: ' + d.price + '.');
    if (d.address) lines.push('Local: ' + d.address + '.');
    if (d.cta) lines.push('Ver meu agendamento: ' + d.cta);
    if (d.maps) lines.push('Como chegar: ' + d.maps);
    lines.push('Caso precise cancelar ou remarcar, consulte as opções disponíveis na plataforma.', 'Esperamos você!');
    return { subject, preheader: pre, html, text: plain(d.first, lines) };
  }

  function rescheduled_(model) {
    const d = common_(model), subject = 'Seu agendamento foi remarcado — Agenda de Cortes';
    const state = d.awaiting ? 'Aguardando confirmação do profissional' : 'Horário confirmado pelo profissional';
    const pre = 'Novo horário: ' + (d.date ? dateShort(d.date) : '') + (d.start ? ' às ' + d.start : '') + '. ' + state + '.';
    const hasPrev = d.prevDate && d.prevStart;
    const previous = hasPrev ? kvCard('Horário anterior (não vale mais)', [['Data', dateLong(d.prevDate)], ['Horário', d.prevStart]], 'neutral') : '';
    const next = kvCard('Novo horário', [['Data', d.date ? dateLong(d.date) : '', true], ['Horário', d.start ? d.start : '', true], ['Profissional', d.pro], ['Serviço', d.service], ['Valor', d.price]], d.awaiting ? 'warn' : 'ok');
    const html = layout({ subject, preheader: pre, first_name: d.first, title: 'Seu atendimento foi remarcado', subtitle: 'O horário do seu atendimento foi atualizado.', example: d.example,
      icon: { glyph: '↻', fg: C.info, bg: C.infoBg }, badge: pill(state, d.awaiting ? C.warn : C.ok, d.awaiting ? C.warnBg : C.okBg),
      message: ['O horário do seu atendimento com ' + d.pro + ' foi atualizado.'], body: previous + next, cta: d.cta ? { label: 'Consultar agendamento', url: d.cta } : null });
    const lines = ['O horário do seu atendimento com ' + d.pro + ' foi atualizado.'];
    if (hasPrev) lines.push('Horário anterior (não vale mais): ' + dateLong(d.prevDate) + ', ' + d.prevStart + '.');
    if (d.date) lines.push('Novo horário: ' + dayText(d) + (d.start ? ', ' + timeText(d) : '') + '.');
    if (d.service) lines.push('Serviço: ' + d.service + '.');
    if (d.price) lines.push('Valor: ' + d.price + '.');
    lines.push('Situação: ' + state + '.');
    if (d.cta) lines.push('Consultar agendamento: ' + d.cta);
    return { subject, preheader: 'Novo horário e situação do seu agendamento.', html, text: plain(d.first, lines) };
  }

  function cancelled_(model) {
    const d = common_(model), subject = 'Agendamento cancelado — Agenda de Cortes', pre = 'O horário com ' + d.pro + ' foi cancelado.';
    const html = layout({ subject, preheader: pre, first_name: d.first, title: 'Seu agendamento foi cancelado', subtitle: 'Confira o atendimento cancelado.', example: d.example,
      icon: { glyph: '×', fg: C.bad, bg: C.badBg }, message: ['O atendimento abaixo foi cancelado:'],
      body: kvCard('Atendimento cancelado', [['Serviço', d.service], ['Profissional', d.pro], ['Data', d.date ? dateLong(d.date) : ''], ['Horário', d.start ? d.start : '']], 'bad'),
      cta: d.cta ? { label: 'Agendar novo horário', url: d.cta } : null, after: para('Você poderá consultar novos horários disponíveis na plataforma.') });
    const lines = ['O atendimento abaixo foi cancelado:'];
    if (d.service) lines.push('Serviço: ' + d.service + '.');
    lines.push('Profissional: ' + d.pro + '.');
    if (d.date) lines.push('Data: ' + dateLong(d.date, true) + '.');
    if (d.start) lines.push('Horário: ' + d.start + '.');
    lines.push('Você poderá consultar novos horários disponíveis na plataforma.');
    if (d.cta) lines.push('Agendar novo horário: ' + d.cta);
    return { subject, preheader: pre, html, text: plain(d.first, lines) };
  }

  function review_(model) {
    const d = common_(model), subject = 'Como foi seu atendimento? — Agenda de Cortes', pre = 'Conte como foi seu atendimento com ' + d.pro + '. A avaliação é voluntária.';
    const done = 'Seu atendimento com ' + d.pro + (d.service ? ' (' + d.service + ')' : '') + ' foi concluído.';
    const html = layout({ subject, preheader: pre, first_name: d.first, title: 'Sua opinião faz a diferença!', subtitle: 'Como foi seu atendimento?', example: d.example,
      icon: { glyph: '★', fg: C.warn, bg: C.warnBg }, message: [done, 'Queremos saber como foi sua experiência. Sua avaliação ajuda o profissional a melhorar seus serviços e auxilia outros clientes na escolha.'],
      stars: stars(), cta: d.cta ? { label: 'Avaliar atendimento', url: d.cta } : null,
      after: para('Você poderá avaliar diferentes aspectos do atendimento e escolher se deseja compartilhar seu comentário publicamente ou mantê-lo privado.') +
        para('A avaliação é voluntária e pode ser enviada uma única vez por atendimento.', 'faint') + para('Obrigado por utilizar a Agenda de Cortes!', 'tx') });
    const lines = [done, 'Queremos saber como foi sua experiência' + (d.cta ? ': ' + d.cta : '.'),
      'Você poderá avaliar diferentes aspectos do atendimento e escolher se deseja compartilhar seu comentário publicamente ou mantê-lo privado.',
      'A avaliação é voluntária e pode ser enviada uma única vez por atendimento.', 'Obrigado por utilizar a Agenda de Cortes!'];
    return { subject, preheader: pre, html, text: plain(d.first, lines) };
  }

  /* ---------------------------------------------------------------- autenticação (envio imediato; o código NUNCA vai ao assunto nem ao pré-cabeçalho) */

  function codeOf_(m) {
    const code = String(m && m.code != null ? m.code : '');
    if (!/^[0-9]{4,10}$/.test(code)) throw new Error('TEMPLATE_CODE');
    return code;
  }
  function validity_(m) {
    const minutes = Math.floor(Number(m && m.valid_minutes));
    return minutes >= 1 && minutes <= 120 ? minutes : 0;
  }
  const ACCOUNT_COPY = {
    verify_email: { subject: 'Confirme seu e-mail — Agenda de Cortes', title: 'Confirme seu e-mail', subtitle: 'Falta pouco para concluir seu cadastro!', glyph: '✉',
      message: 'Utilize o código abaixo na Agenda de Cortes para confirmar seu endereço de e-mail.', pre: 'Use o código para concluir seu cadastro na Agenda de Cortes.',
      warn: 'Se você não solicitou este cadastro, ignore este e-mail.' },
    verify_resend: { subject: 'Seu código de verificação — Agenda de Cortes', title: 'Seu novo código de verificação', subtitle: 'Use-o para confirmar seu e-mail.', glyph: '✉',
      message: 'Você pediu um novo código. Utilize-o na Agenda de Cortes para confirmar seu endereço de e-mail.', pre: 'Seu código para confirmar o e-mail na Agenda de Cortes.',
      warn: 'Se você não fez este pedido, ignore este e-mail.' },
    password_reset: { subject: 'Código de recuperação de senha — Agenda de Cortes', title: 'Recuperação de senha', subtitle: 'Use o código para criar uma nova senha.', glyph: '🔑',
      message: 'Recebemos um pedido para redefinir a senha da sua conta. Utilize o código abaixo na Agenda de Cortes.', pre: 'Use o código para redefinir sua senha na Agenda de Cortes.',
      warn: 'Se você não pediu a redefinição, ignore este e-mail: sua senha continua a mesma.' }
  };
  function account_(type, model) {
    const m = model || {}, copy = ACCOUNT_COPY[type], first = firstName(m.first_name), code = codeOf_(m), minutes = validity_(m);
    const validText = minutes ? 'Este código vale por pelo menos ' + minutes + ' minutos e só pode ser usado uma vez.' : 'Este código é temporário e só pode ser usado uma vez.';
    const html = layout({ subject: copy.subject, preheader: copy.pre, first_name: first, title: copy.title, subtitle: copy.subtitle, example: m.example === true,
      icon: { glyph: copy.glyph, fg: C.action, bg: C.actionSoft }, message: [copy.message], body: codeCard(code, 'Código temporário e de uso único') +
        '<p class="mut" style="' + P_STYLE + 'margin-top:12px;font-size:14px;line-height:21px;text-align:center;color:' + C.muted + '">' + esc(validText) + '</p>' +
        noticeBox('Sua segurança é importante', 'Nunca compartilhe este código com outras pessoas. ' + copy.warn), footer: 'Esta é uma mensagem automática de segurança.' });
    const text = plain(first, [copy.message, '', 'Código de verificação: ' + code, validText, '', 'Nunca compartilhe este código com outras pessoas. ' + copy.warn]).replace('Esta é uma mensagem automática.', 'Esta é uma mensagem automática de segurança.');
    return { subject: copy.subject, preheader: copy.pre, html, text };
  }
  function registerExists_(model) {
    const m = model || {}, first = firstName(m.first_name), subject = 'Tentativa de cadastro com seu e-mail — Agenda de Cortes';
    const pre = 'Alguém tentou criar uma conta com o seu e-mail. Nada foi alterado.';
    const html = layout({ subject, preheader: pre, first_name: first, title: 'Tentativa de cadastro', subtitle: 'Seu e-mail já possui uma conta.', example: m.example === true,
      icon: { glyph: '!', fg: C.warn, bg: C.warnBg }, message: ['Recebemos uma tentativa de criar uma conta com este e-mail, que já possui cadastro.', 'Se foi você, entre na sua conta ou use "Esqueci minha senha".'],
      body: noticeBox('Sua segurança é importante', 'Se não foi você, ignore esta mensagem. Nada foi alterado na sua conta.'), footer: 'Esta é uma mensagem automática de segurança.' });
    const text = plain(first, ['Recebemos uma tentativa de criar uma conta com este e-mail, que já possui cadastro.', 'Se foi você, entre na sua conta ou use "Esqueci minha senha".',
      'Se não foi você, ignore esta mensagem. Nada foi alterado na sua conta.']).replace('Esta é uma mensagem automática.', 'Esta é uma mensagem automática de segurança.');
    return { subject, preheader: pre, html, text };
  }

  /* ---------------------------------------------------------------- avisos de vencimento da contratação (rotina diária) */

  function contractNotice_(kind, model) {
    const m = model || {}, expired = kind === 'contract_expired', first = firstName(m.first_name), end = dateShort(m.end_date), cta = safeUrl(m.cta_url);
    const subject = expired ? 'Contratação vencida — Agenda de Cortes' : 'Contratação próxima do vencimento — Agenda de Cortes';
    const pre = expired ? 'Sua contratação venceu. Veja como regularizar.' : 'Sua contratação está perto do vencimento.';
    const rules = clean(m.rules, 600), instructions = clean(m.instructions, 600);
    const lead = expired ? 'Sua contratação venceu' + (end ? ' em ' + end : '') + '.' : 'Sua contratação vence' + (end ? ' em ' + end : ' em breve') + '.';
    const html = layout({ subject, preheader: pre, first_name: first, title: expired ? 'Contratação vencida' : 'Contratação próxima do vencimento', subtitle: expired ? 'Regularize para continuar.' : 'Renove para não interromper o serviço.',
      icon: { glyph: expired ? '!' : '◷', fg: expired ? C.bad : C.warn, bg: expired ? C.badBg : C.warnBg }, example: m.example === true, message: [lead].concat(rules ? [rules] : [], instructions ? [instructions] : []),
      body: kvCard('Contratação', [[expired ? 'Venceu em' : 'Vencimento', end, true]], expired ? 'bad' : 'warn'), cta: cta ? { label: 'Minha assinatura', url: cta } : null });
    return { subject, preheader: pre, html, text: plain(first, [lead].concat(rules ? [rules] : [], instructions ? [instructions] : [], cta ? ['Minha assinatura: ' + cta] : [])) };
  }

  /**
   * E-mails comerciais do profissional. Texto sempre derivado dos dados recebidos (valores em centavos, datas oficiais): nada de preço,
   * prazo ou quantidade fixos aqui; campo ausente/inválido some em vez de virar "R$ 0,00". Não prometem publicação nem prazo de aprovação.
   */
  const COMMERCIAL_COPY = {
    pro_welcome: { subject: 'Bem-vindo à Agenda de Cortes!', title: 'Bem-vindo à Agenda de Cortes!', subtitle: 'Sua conta profissional foi criada.', lead: 'Agora você pode preparar seu negócio para receber seus primeiros clientes.',
      glyph: '✂', fg: C.action, bg: C.actionSoft, cta: 'Acessar meu painel', pre: 'Sua conta profissional foi criada.' },
    pro_approved: { subject: 'Seu cadastro foi aprovado — Agenda de Cortes', title: 'Cadastro aprovado!', subtitle: 'Seu cadastro profissional foi aprovado.', lead: 'Seu cadastro profissional foi aprovado pela nossa equipe.',
      glyph: '✓', fg: C.ok, bg: C.okBg, cta: 'Abrir meu painel', pre: 'Seu cadastro profissional foi aprovado.' },
    promo_granted: { subject: 'Sua condição promocional foi concedida!', title: 'Condição promocional concedida', subtitle: 'Uma condição especial para a sua conta.', lead: 'Reservamos para a sua conta a condição promocional de lançamento.',
      glyph: '★', fg: C.warn, bg: C.warnBg, cta: 'Ver minha assinatura', pre: 'Sua condição promocional foi concedida.' },
    trial_started: { subject: 'Seu período gratuito começou — Agenda de Cortes', title: 'Seu período gratuito começou', subtitle: 'Aproveite a plataforma sem cobrança.', lead: 'Você pode usar a plataforma sem cobrança durante este período.',
      glyph: '◷', fg: C.info, bg: C.infoBg, cta: 'Ver minha assinatura', pre: 'Seu período gratuito começou.' },
    payment_confirmed: { subject: 'Pagamento confirmado — Agenda de Cortes', title: 'Pagamento confirmado!', subtitle: 'Recebemos o pagamento da sua assinatura.', lead: 'O pagamento da sua assinatura foi registrado com sucesso.',
      glyph: '✓', fg: C.ok, bg: C.okBg, cta: 'Minha assinatura', pre: 'Pagamento da assinatura confirmado.' }
  };
  function commercial_(kind, model) {
    const m = model || {}, copy = COMMERCIAL_COPY[kind], first = firstName(m.first_name), cta = safeUrl(m.cta_url), example = m.example === true;
    const reais = cents => Number.isFinite(Number(cents)) && Number(cents) > 0 ? money(Number(cents) / 100) : '';
    let body = '', lines = [];
    if (kind === 'pro_welcome') {
      const steps = [['Configure seu perfil'], ['Cadastre seus serviços'], ['Organize seus horários'], ['Acompanhe a ativação da assinatura']];
      body = itemsCard('Próximos passos', steps, true, 'info');
      lines = steps.map((step, index) => (index + 1) + '. ' + step[0] + '.');
    } else if (kind === 'pro_approved') {
      const items = [];
      if (m.paid === true) items.push(['Pagamento da assinatura confirmado', 'registrado junto com a aprovação']);
      items.push(['Próximos passos', 'a publicação do perfil também depende da configuração do negócio e da situação da assinatura']);
      body = itemsCard('Aprovação', items, false, 'ok');
      lines = items.map(item => item[0] + ' — ' + item[1] + '.');
    } else if (kind === 'promo_granted') {
      const promo = reais(m.promo_cents), months = Number(m.promo_months) || 0, regular = reais(m.regular_cents);
      const pairs = [['Valor promocional', promo && months ? promo + '/mês' : (promo ? promo + '/mês' : ''), true], ['Mensalidades promocionais', months ? String(months) : ''], ['Depois, valor regular', regular ? regular + '/mês' : '']];
      body = kvCard('Condição concedida', pairs, 'warn') + para('Cada mensalidade promocional conta quando o pagamento é confirmado.');
      lines = [];
      if (promo && months) lines.push(promo + '/mês — nos primeiros ' + months + (months === 1 ? ' mês' : ' meses') + ' de mensalidades confirmadas.');
      else if (promo) lines.push(promo + '/mês.');
      if (regular) lines.push('Depois: ' + regular + '/mês — mensalidade regular.');
      lines.push('Cada mensalidade promocional conta quando o pagamento é confirmado.');
    } else if (kind === 'trial_started') {
      const pairs = [['Início', dateShort(m.trial_start)], ['Término', dateShort(m.trial_end), true], ['Condições', 'Sem cobrança durante o período gratuito']];
      body = kvCard('Período gratuito', pairs, 'info');
      lines = pairs.filter(pair => pair[1]).map(pair => pair[0] + ': ' + pair[1] + '.');
    } else if (kind === 'payment_confirmed') {
      const amount = reais(m.amount_cents), paid = dateShort(m.paid_date), until = dateShort(m.valid_until), ref = clean(m.reference, 60);
      const pairs = [['Pago em', paid], ['Vigência até', until], ['Referência', ref]];
      body = amount ? amountCard('Valor recebido', amount, pairs) : kvCard('Pagamento', pairs, 'ok');
      lines = [];
      if (amount) lines.push('Valor recebido: ' + amount + '.');
      if (paid) lines.push('Pago em ' + paid + '.');
      if (until) lines.push('Vigência até ' + until + '.');
      if (ref) lines.push('Referência: ' + ref + '.');
    }
    const html = layout({ subject: copy.subject, preheader: copy.pre, first_name: first, title: copy.title, subtitle: copy.subtitle, example, icon: { glyph: copy.glyph, fg: copy.fg, bg: copy.bg },
      message: [copy.lead], body, cta: cta ? { label: copy.cta, url: cta } : null });
    const text = plain(first, [copy.lead].concat(lines, cta ? [copy.cta + ': ' + cta] : []));
    return { subject: copy.subject, preheader: copy.pre, html, text };
  }

  /**
   * Lista de espera: aviso de vaga. Não reserva nada e não promete nada: diz expressamente que o horário pode ser ocupado antes da confirmação.
   * Sem dados de outras pessoas. O botão leva ao fluxo normal de agendamento (GET sem escrita, sem token).
   */
  function waitlistSlot_(model) {
    const d = common_(model), subject = 'Surgiu um horário disponível — Agenda de Cortes', pre = 'Surgiu um horário com ' + d.pro + (d.date ? ' em ' + dateShort(d.date) : '') + (d.start ? ' às ' + d.start : '') + '.';
    const lead = 'Surgiu um horário' + (d.service ? ' para ' + d.service : '') + ' com ' + d.pro + (d.date ? ' em ' + dateLong(d.date) : '') + (d.start ? ', às ' + d.start : '') + '.';
    const warning = 'O horário ainda NÃO está reservado para você e pode ser ocupado por outra pessoa antes da sua confirmação.';
    const html = layout({ subject, preheader: pre, first_name: d.first, title: 'Surgiu um horário para você', subtitle: 'Você pediu para ser avisado quando uma vaga aparecesse.', example: d.example,
      icon: { glyph: '◔', fg: C.info, bg: C.infoBg }, message: [lead, 'Consulte a disponibilidade e confirme pelo aplicativo.'],
      body: kvCard('Horário disponível agora', [['Serviço', d.service], ['Profissional', d.pro], ['Data', d.date ? dateLong(d.date) : ''], ['Horário', d.start ? range(d.start, d.end) : '', true]], 'info') + noticeBox('Sem reserva automática', warning),
      cta: d.cta ? { label: 'Ver horários', url: d.cta } : null, after: para('Você pode sair da lista de espera a qualquer momento em Perfil > Minhas listas de espera.', 'faint') });
    const lines = [lead, 'Consulte a disponibilidade e confirme pelo aplicativo.', warning];
    if (d.cta) lines.push('Ver horários: ' + d.cta);
    lines.push('Você pode sair da lista de espera a qualquer momento em Perfil > Minhas listas de espera.');
    return { subject, preheader: pre, html, text: plain(d.first, lines) };
  }
  /** Fidelidade: recompensa conquistada. Não é publicidade recorrente; descreve o benefício, a validade e como usar (no atendimento, com o profissional). */
  function loyaltyReward_(model) {
    const m = model || {}, first = firstName(m.first_name), pro = clean(m.professional_name, 80) || 'seu profissional', cta = safeUrl(m.cta_url), example = m.example === true;
    const percent = Number.isFinite(Number(m.discount_percent)) && Number(m.discount_percent) > 0 && Number(m.discount_percent) <= 100 ? Number(m.discount_percent) : 0;
    const until = validDate(m.valid_until) ? dateLong(m.valid_until, true) : '';
    const subject = 'Você conquistou uma recompensa — Agenda de Cortes', pre = 'Recompensa de fidelidade com ' + pro + (percent ? ': ' + percent + '% de desconto' : '') + '.';
    const lead = 'Parabéns! Você completou seu cartão de fidelidade com ' + pro + '.';
    const how = 'O desconto é aplicado pelo profissional em um próximo atendimento elegível, antes da cobrança. Ele não é automático nem transferível.';
    const html = layout({ subject, preheader: pre, first_name: first, title: 'Recompensa conquistada!', subtitle: 'Seu cartão de fidelidade foi completado.', example,
      icon: { glyph: '★', fg: C.warn, bg: C.warnBg }, message: [lead],
      body: kvCard('Sua recompensa', [['Benefício', percent ? percent + '% de desconto em serviço elegível' : '', true], ['Profissional', pro], ['Válida até', until]], 'warn') + noticeBox('Como usar', how),
      cta: cta ? { label: 'Ver minha fidelidade', url: cta } : null });
    const lines = [lead];
    if (percent) lines.push('Benefício: ' + percent + '% de desconto em serviço elegível.');
    lines.push('Profissional: ' + pro + '.');
    if (until) lines.push('Válida até ' + until + '.');
    lines.push(how);
    if (cta) lines.push('Ver minha fidelidade: ' + cta);
    return { subject, preheader: pre, html, text: plain(first, lines) };
  }

  function render(type, model) {
    if (TYPES.indexOf(type) === -1) throw new Error('TEMPLATE_UNKNOWN');
    if (type === 'waitlist_slot') return waitlistSlot_(model);
    if (type === 'loyalty_reward') return loyaltyReward_(model);
    if (COMMERCIAL_COPY[type]) return commercial_(type, model);
    if (ACCOUNT_COPY[type]) return account_(type, model);
    if (type === 'register_exists') return registerExists_(model);
    if (type === 'contract_expiring' || type === 'contract_expired') return contractNotice_(type, model);
    return ({ confirmed: confirmed_, rescheduled: rescheduled_, cancelled: cancelled_, review: review_ })[type](model);
  }

  /** Dados sintéticos identificados como exemplo: prévia do superadmin e e-mail de teste. Nunca persistidos; o código é FICTÍCIO. */
  function sampleModel(type) {
    const base = { first_name: 'Wellington', professional_name: 'Pedro Pessoa de Lira', service_name: 'Corte masculino', price: 50, date: '2026-12-18', start: '09:00', end: '09:40',
      cta_url: 'https://agenda.exemplo.invalid/?view=booking&appointment=apt_exemplo', maps_url: 'https://www.google.com/maps/search/?api=1&query=Natal',
      address: 'Rua Exemplo, 100 — Centro, Natal/RN', example: true };
    if (type === 'rescheduled') return Object.assign({}, base, { prev_date: '2026-12-17', prev_start: '14:00', prev_end: '14:40', awaiting_confirmation: true, address: '' });
    if (type === 'cancelled') return Object.assign({}, base, { cta_url: 'https://agenda.exemplo.invalid/?p=exemplo', price: null, maps_url: '', address: '' });
    if (type === 'review') return Object.assign({}, base, { price: null, maps_url: '', address: '', cta_url: 'https://agenda.exemplo.invalid/?view=review&appointment=apt_exemplo' });
    const home = 'https://agenda.exemplo.invalid/';
    if (ACCOUNT_COPY[type]) return { first_name: 'Wellington', code: '123456', valid_minutes: 10, example: true };
    if (type === 'register_exists') return { example: true };
    if (type === 'contract_expiring') return { first_name: 'Wellington', end_date: '2026-12-24', rules: 'A renovação é confirmada após o registro do pagamento.', instructions: 'Consulte as condições em Minha assinatura.', cta_url: home, example: true };
    if (type === 'contract_expired') return { first_name: 'Wellington', end_date: '2026-12-10', rules: 'A renovação é confirmada após o registro do pagamento.', instructions: 'Consulte as condições em Minha assinatura.', cta_url: home, example: true };
    if (type === 'pro_approved') return { first_name: 'Wellington', paid: true, cta_url: home, example: true };
    if (type === 'promo_granted') return { first_name: 'Wellington', promo_cents: 3999, promo_months: 3, regular_cents: 5990, cta_url: home, example: true };
    if (type === 'trial_started') return { first_name: 'Wellington', trial_start: '2026-12-18', trial_end: '2026-12-24', cta_url: home, example: true };
    if (type === 'payment_confirmed') return { first_name: 'Wellington', amount_cents: 5990, paid_date: '2026-12-18', valid_until: '2027-01-17', reference: 'ASSIN-ABC123-1', cta_url: home, example: true };
    if (type === 'pro_welcome') return { first_name: 'Wellington', cta_url: home, example: true };
    if (type === 'waitlist_slot') return Object.assign({}, base, { price: null, maps_url: '', address: '', cta_url: 'https://agenda.exemplo.invalid/?p=exemplo&date=2026-12-18' });
    if (type === 'loyalty_reward') return { first_name: 'Wellington', professional_name: 'Pedro Pessoa de Lira', discount_percent: 10, valid_until: '2027-01-17', cta_url: home, example: true };
    return base;
  }

  return { render, sampleModel, TYPES, QUEUE_TYPES, ACCOUNT_TYPES, esc, safeUrl, money, dateLong, dateShort };
})();
