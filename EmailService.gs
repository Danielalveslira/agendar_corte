/**
 * EmailService.gs — transporte de e-mails transacionais (MailApp), cotas e classificação de falhas.
 *
 * Responsabilidade única: entregar UMA mensagem já pronta a UM destinatário já resolvido e validado pelo servidor.
 * Não conhece agendamentos, fila ou templates. Provedores são objetos com `send(message)`; o padrão é MailApp (sem escopo
 * de caixa de entrada) e existem adaptadores dry-run e fake para homologação e testes. Nenhum provedor externo é usado.
 *
 * Limites do MailApp (documentação oficial): não há chave de idempotência nem recibo de entrega. `sent` significa apenas
 * "a chamada retornou sem exceção". Exatamente-uma-vez não é possível; falhas ambíguas nunca são reenviadas às cegas.
 */
const EmailService = (() => {
  const SENDER_NAME = 'Agenda de Cortes';
  const RESERVE_DEFAULT = 30;          // usado apenas se PlatformMaintenance.gs não definir NOTICE_MAIL_RESERVE
  const PRODUCTION_NAMES = ['', 'producao', 'produção', 'production', 'prod'];
  let testProvider_ = null;

  /** Reserva de cota para verificação de e-mail, recuperação de senha e avisos críticos: política única do projeto. */
  function reserve() {
    return typeof NOTICE_MAIL_RESERVE === 'number' && NOTICE_MAIL_RESERVE >= 0 ? NOTICE_MAIL_RESERVE : RESERVE_DEFAULT;
  }

  function props_() { return PropertiesService.getScriptProperties(); }

  /** Ambiente efetivo: produção apenas sem APP_ENVIRONMENT (ou com um nome de produção). */
  function environment() {
    const raw = String(props_().getProperty('APP_ENVIRONMENT') || '').trim();
    const name = raw.toLowerCase();
    return { name: raw, production: PRODUCTION_NAMES.indexOf(name) !== -1, label: raw || 'Produção (padrão)' };
  }

  function allowlist_() {
    return String(props_().getProperty('NOTIFICATIONS_TEST_ALLOWLIST') || '')
      .split(/[,;\s]+/).map(item => item.trim().toLowerCase()).filter(item => isValidAddress(item)).slice(0, 20);
  }

  /** Um único endereço, sem espaços, vírgulas, ponto-e-vírgula, colchetes angulares ou caracteres de controle. */
  function isValidAddress(address) {
    const text = String(address == null ? '' : address);
    return text.length <= 120 && /^[^\s@,;<>()\[\]\\"'\u0000-\u001f\u007f]+@[^\s@,;<>()\[\]\\"'\u0000-\u001f\u007f]+\.[^\s@,;<>()\[\]\\"'\u0000-\u001f\u007f]{2,}$/.test(text);
  }

  /** Cota diária observada pela identidade que executa o código. Falha na consulta = desconhecida (nunca liberada). */
  function quota() {
    const at = Utils.nowIso();
    try {
      if (typeof MailApp === 'undefined' || typeof MailApp.getRemainingDailyQuota !== 'function') return { known: false, remaining: null, at };
      const remaining = Number(MailApp.getRemainingDailyQuota());
      if (!Number.isFinite(remaining) || remaining < 0) return { known: false, remaining: null, at };
      return { known: true, remaining: Math.floor(remaining), at };
    } catch (_) {
      return { known: false, remaining: null, at };
    }
  }
  /** Quantos envios não críticos ainda cabem acima da reserva. Cota desconhecida = 0. */
  function budget(q) {
    const observed = q || quota();
    return observed.known ? Math.max(0, observed.remaining - reserve()) : 0;
  }

  /**
   * Classificação conservadora. As mensagens do MailApp não são um contrato documentado: somente padrões observados em
   * execução e na documentação são tratados como conhecidos; todo o resto é ambíguo e NÃO sofre retry automático.
   *   quota     — o provedor recusou por cota (nenhum e-mail foi enviado); adiar sem consumir tentativa;
   *   permanent — destinatário/argumento inválido: reenviar não ajuda;
   *   ambiguous — pode ou não ter saído (timeout, indisponibilidade, desconhecido).
   */
  function classify(error) {
    const text = String(error && (error.message || error) || '').slice(0, 300);
    if (/too many times|quota|limit exceeded/i.test(text)) return { kind: 'quota', code: 'PROVIDER_QUOTA' };
    if (/^(?:exception: )?invalid email|no recipient|argument cannot be null: (?:recipient|to)/i.test(text)) return { kind: 'permanent', code: 'INVALID_RECIPIENT' };
    return { kind: 'ambiguous', code: 'PROVIDER_UNKNOWN' };
  }

  const mailAppProvider = {
    name: 'mailapp',
    send(message) {
      MailApp.sendEmail({ to: message.to, subject: message.subject, body: message.body, htmlBody: message.htmlBody, name: SENDER_NAME });
    }
  };
  const dryRunProvider = { name: 'dry_run', send() {} };

  /** Adaptador de testes: registra o que seria enviado; `failWith` simula exceções do provedor. */
  function createFakeProvider(options) {
    const opts = options || {};
    const provider = {
      name: 'fake', sent: [], calls: 0, failWith: opts.failWith || null,
      send(message) {
        provider.calls++;
        if (provider.failWith) throw (typeof provider.failWith === 'function' ? provider.failWith(message) : new Error(provider.failWith));
        provider.sent.push(message);
      }
    };
    return provider;
  }
  function useProviderForTests_(provider) { testProvider_ = provider || null; }

  /**
   * Decide o modo de envio. Produção: provedor real. Desenvolvimento/homologação: dry-run, exceto com autorização expressa
   * (NOTIFICATIONS_REAL_SEND_AUTHORIZED=true) E destinatário na allowlist de caixas de teste.
   */
  function route(recipient) {
    if (testProvider_) return { provider: testProvider_, mode: 'test_provider' };
    const env = environment();
    if (env.production) return { provider: mailAppProvider, mode: 'real' };
    const authorized = String(props_().getProperty('NOTIFICATIONS_REAL_SEND_AUTHORIZED') || '').trim() === 'true';
    if (authorized && allowlist_().indexOf(String(recipient || '').toLowerCase()) !== -1) return { provider: mailAppProvider, mode: 'real_allowlisted' };
    return { provider: dryRunProvider, mode: 'dry_run' };
  }

  /**
   * Envio IMEDIATO de e-mails de conta (código de verificação/recuperação, aviso de cadastro) e dos avisos da rotina diária.
   * Fica fora da fila de propósito: um código não pode esperar o gatilho. É o ÚNICO ponto, além do provedor da fila, que chama o
   * MailApp, então remetente ("Agenda de Cortes"), corpo em texto simples + HTML e nome institucional são os mesmos de todos os e-mails.
   * Preserva a política anterior: não usa o dry-run de ambiente e não consulta a cota (a reserva existe justamente para estes envios).
   * Nunca lança: devolve true quando o MailApp aceitou a mensagem (isto NÃO é entrega) e false em qualquer falha.
   */
  function sendAccount(message) {
    const m = message || {};
    if (!m.to || !m.subject || !m.body || /[\r\n]/.test(String(m.subject))) return false;
    try {
      mailAppProvider.send({ to: String(m.to), subject: String(m.subject), body: String(m.body), htmlBody: m.htmlBody ? String(m.htmlBody) : undefined });
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Envia uma mensagem. Nunca lança: devolve {ok:true, mode} ou {ok:false, kind, code}. `mode: 'dry_run'` não é envio.
   * Mensagens inválidas são recusadas antes de qualquer chamada ao provedor (kind 'invalid').
   */
  function send(message) {
    const m = message || {};
    if (!isValidAddress(m.to) || !m.subject || /[\r\n]/.test(String(m.subject)) || !m.body) return { ok: false, kind: 'invalid', code: 'INVALID_MESSAGE' };
    const decision = route(m.to);
    try {
      decision.provider.send({ to: String(m.to), subject: String(m.subject), body: String(m.body), htmlBody: m.htmlBody ? String(m.htmlBody) : undefined });
    } catch (error) {
      const verdict = classify(error);
      return { ok: false, kind: verdict.kind, code: verdict.code, mode: decision.mode };
    }
    return { ok: true, mode: decision.mode };
  }

  return { send, sendAccount, quota, budget, reserve, classify, environment, isValidAddress, route, createFakeProvider, useProviderForTests_, SENDER_NAME };
})();
