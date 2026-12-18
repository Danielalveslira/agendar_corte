/**
 * EditorTools.gs — pontos de entrada para o EDITOR do Apps Script (lista "Executar").
 *
 * Por que existe: as funções de instalação e de diagnóstico do projeto terminam em "_" (privadas: o cliente HTML não pode chamá-las)
 * e o editor não as oferece na lista de funções para executar. Estas funções, SEM "_", são o caminho documentado para o proprietário
 * instalar o gatilho de e-mails, conferir o estado e pausar/retomar o envio.
 *
 * Segurança: funções sem "_" também podem ser chamadas por google.script.run a partir de qualquer página da implantação. Por isso
 * TODAS começam por editorOwnerOnly_(), que NÃO confia na identidade efetiva isoladamente (num Web App "Executar como: Eu" ela é SEMPRE o
 * proprietário, inclusive para visitantes anônimos). A trava compara duas identidades: a de QUEM ESTÁ EXECUTANDO (ativa) e a da conta sob a
 * qual o código roda (efetiva). Só são iguais e não vazias quando o proprietário executa no editor (ou por gatilho dele). Visitantes
 * (anônimos, de outro domínio ou de outras contas) têm identidade ativa vazia ou diferente e recebem EDITOR_ONLY antes de qualquer efeito.
 * Reforço opcional recomendado: a propriedade EDITOR_OWNER_EMAIL fixa o e-mail do proprietário e cobre uma implantação mal configurada
 * como "Executar como: o usuário que acessa" (onde ativa = efetiva para todos). A API HTTP (doPost) só executa operações api* listadas em
 * ApiOperations: estas funções nunca estão nessa lista. Nenhuma devolve dados pessoais, códigos, tokens ou segredos: apenas contagens e estados.
 */

/** Recusa qualquer execução que não seja do proprietário no editor (ou de gatilho dele). Terminada em "_" = privada. */
function editorOwnerOnly_() {
  const read = fn => { try { return String(fn() || '').trim().toLowerCase(); } catch (_) { return ''; } };
  const active = read(() => Session.getActiveUser().getEmail());
  const effective = read(() => Session.getEffectiveUser().getEmail());
  if (!active || !effective || active !== effective) throw new Error('EDITOR_ONLY');
  const pinned = read(() => PropertiesService.getScriptProperties().getProperty('EDITOR_OWNER_EMAIL'));
  if (pinned && pinned !== effective) throw new Error('EDITOR_ONLY');
}
/** Só informa se o reforço está configurado (nunca o e-mail). */
function editorOwnerPinned_() {
  try { return !!String(PropertiesService.getScriptProperties().getProperty('EDITOR_OWNER_EMAIL') || '').trim(); } catch (_) { return false; }
}

/** Lista legível a partir do resultado (vai para o log de execução do editor e é devolvida ao chamador). */
function editorReport_(title, lines) {
  const text = [title].concat(lines).join('\n');
  Logger.log(text);
  return text;
}

/**
 * Interpreta o diagnóstico e as lacunas e devolve causas prováveis em linguagem simples, da mais provável para a menos. Função pura:
 * recebe só contagens/estados (testável sem Apps Script).
 */
function notificacoesHints_(diag, gap, cfg, extra) {
  const hints = [];
  const info = extra || {};
  if (!cfg.enabled) hints.push('O módulo está DESATIVADO (é o padrão de fábrica). Enquanto estiver assim, NENHUM e-mail de agendamento é gerado: nem confirmação, nem avaliação, nem cancelamento. Ative em Superadmin › Configurações › Notificações por e-mail.');
  if (diag.trigger && diag.trigger.status === 'none') hints.push('O gatilho do processador NÃO está instalado nesta conta. Execute prepararNotificacoesEmail.');
  if (diag.trigger && diag.trigger.status === 'duplicated') hints.push('Há mais de um gatilho do processador. Execute prepararNotificacoesEmail (remove as duplicatas).');
  if (diag.trigger && diag.trigger.status === 'unverifiable') hints.push('Não foi possível ler os gatilhos desta conta (autorização pendente). Execute prepararNotificacoesEmail e conceda as permissões.');
  if (info.environment && info.environment.production === false) hints.push('APP_ENVIRONMENT está definido como "' + info.environment.name + '": fora de produção o envio é SIMULADO (dry-run), salvo para a lista de teste. Remova a propriedade para enviar de verdade.');
  if (cfg.enabled && !diag.link_base_configured) hints.push('Não há URL pública válida (…/exec) para os links: os itens ficam adiados. Defina APP_PUBLIC_BASE_URL (endereço público da Cloudflare) ou, no modo legado, NOTIFICATIONS_BASE_URL.');
  if (diag.paused) hints.push('O processamento está PAUSADO (NOTIFICATIONS_PAUSED). Execute retomarNotificacoes.');
  if (cfg.enabled && diag.state === 'silent') hints.push('O processador não executa há mais de 10 minutos: confira Gatilhos no editor e o histórico de execuções.');
  if (diag.quota && diag.quota.known === false) hints.push('A cota de envio não pôde ser lida: por segurança nada é enviado até que seja possível ler. Execute prepararNotificacoesEmail e conceda as permissões.');
  const scopes = (gap && gap.scopes) || {};
  Object.keys(scopes).forEach(key => {
    const tally = scopes[key], label = key === 'review' ? 'solicitações de avaliação' : 'confirmações';
    const off = (tally.no_trace && tally.no_trace.MODULE_OFF_AT_EVENT) || 0;
    if (off) hints.push(off + ' ' + label + ' recentes aconteceram com o módulo desligado/antes da ativação. Não existe e-mail retroativo (por segurança); só eventos novos geram e-mail.');
    const unverified = (tally.suppressed && tally.suppressed.EMAIL_NOT_VERIFIED) || 0;
    if (unverified) hints.push(unverified + ' ' + label + ' foram suprimidas porque o e-mail do cliente não está verificado (contas antigas ou pendentes).');
    if (tally.no_trace && tally.no_trace.NO_CLIENT_ACCOUNT) hints.push(tally.no_trace.NO_CLIENT_ACCOUNT + ' ' + label + ' sem conta de cliente associada (sem destinatário).');
    if (tally.failed || tally.uncertain) hints.push((tally.failed + tally.uncertain) + ' ' + label + ' falharam ou ficaram incertas: veja o histórico em Notificações por e-mail.');
  });
  if (!hints.length) hints.push('Nenhuma causa de bloqueio encontrada. Se um e-mail ainda assim não chegou, confira o histórico de execuções do gatilho e a caixa de spam do destinatário.');
  return hints;
}

/**
 * Passo único e idempotente para deixar o processador pronto (executar UMA vez, pelo proprietário, no editor):
 *   1) instala o gatilho temporal (ou confirma que já existe; remove duplicatas); 2) se o módulo ainda estiver desativado, roda o
 *   processador uma vez para registrar a "última execução" (exigida para ativar no superadmin); 3) confere URL pública, cota,
 *   ambiente e estado do módulo. NÃO ativa o módulo, NÃO envia e-mails e NÃO cria notificações.
 */
function prepararNotificacoesEmail() {
  editorOwnerOnly_();
  DB.ensureInitialized();
  const steps = [];
  const step = (id, ok, detail) => steps.push({ id: id, ok: ok, detail: detail });
  try {
    const trigger = instalarGatilhoNotificacoesEmail_();
    step('gatilho', true, trigger.installed ? 'Gatilho criado (a cada ' + trigger.every_minutes + ' min).' : 'O gatilho já existia (a cada ' + trigger.every_minutes + ' min).' +
      (trigger.removed_duplicates ? ' Duplicatas removidas: ' + trigger.removed_duplicates + '.' : ''));
  } catch (error) { step('gatilho', false, 'Não foi possível instalar o gatilho (' + String(error && error.message || error).slice(0, 80) + '). Conceda a autorização e execute de novo.'); }
  const cfg = Notifications.config();
  if (!cfg.enabled) {
    try {
      const run = Notifications.runWorker();
      step('processador', run.state === 'disabled' || run.state === 'ok', 'Execução de verificação registrada (estado: ' + run.state + '). Agora o superadmin consegue ativar o módulo.');
    } catch (error) { step('processador', false, 'O processador falhou na execução de verificação (' + String(error && error.name || 'erro') + ').'); }
  } else {
    step('processador', true, 'Módulo já ativado: o gatilho cuida das execuções (esta função não envia e-mails).');
  }
  const base = Notifications.baseUrl(), source = Notifications.baseUrlSource();
  step('url_publica', !!base, base ? 'URL pública válida para os links (origem: ' + source + (source === 'learned' ? ' — memorizada pelo superadmin; confira que é a implantação atual' : '') + ').'
    : 'URL pública (…/exec) indisponível. Defina APP_PUBLIC_BASE_URL com o endereço público da Cloudflare (no modo legado: NOTIFICATIONS_BASE_URL com a URL /exec da implantação, nunca /dev).');
  const quota = EmailService.quota();
  step('cota', quota.known, quota.known ? 'Cota diária restante nesta conta: ' + quota.remaining + ' (reserva para autenticação: ' + EmailService.reserve() + ').' : 'Cota ilegível: conceda a permissão de envio de e-mail quando o Google pedir.');
  const env = EmailService.environment();
  step('ambiente', env.production, env.production ? 'Ambiente de produção: envio real.' : 'APP_ENVIRONMENT="' + env.name + '": envio simulado fora da lista de teste.');
  step('modulo', cfg.enabled, cfg.enabled ? 'Módulo ATIVADO.' : 'Módulo DESATIVADO. Ative em Superadmin › Configurações › Notificações por e-mail (reautenticação exigida).');
  const critical = steps.filter(item => ['gatilho', 'processador', 'cota'].indexOf(item.id) !== -1);
  const text = editorReport_('Preparação das notificações por e-mail', steps.map(item => (item.ok ? '[OK]  ' : '[ATENÇÃO] ') + item.id + ': ' + item.detail));
  return { ready: critical.every(item => item.ok), steps: steps, text: text };
}

/** Somente leitura: estado do processador, fila, cota, lacunas dos últimos dias e causas prováveis de e-mails ausentes. Sem dados pessoais. */
function diagnosticarNotificacoesEmail() {
  editorOwnerOnly_();
  DB.ensureInitialized();
  const cfg = Notifications.config(), diag = Notifications.diagnostics(), gap = Notifications.gapReport(14), env = EmailService.environment();
  const live = EmailService.quota();
  if (live.known) diag.quota = { known: true, remaining: live.remaining, reserve: EmailService.reserve(), at: live.at };
  const hints = notificacoesHints_(diag, gap, cfg, { environment: env });
  const lines = [
    'Módulo: ' + (cfg.enabled ? 'ATIVADO desde ' + cfg.activated_at : 'DESATIVADO'),
    'Processador: ' + diag.state + (diag.last_run ? ' · última execução ' + diag.last_run.finished_at + ' (' + diag.last_run.state + ')' : ' · nunca executou') + (diag.last_ok_at ? ' · última OK ' + diag.last_ok_at : ''),
    'Gatilho (nesta conta): ' + (diag.trigger ? diag.trigger.status : 'desconhecido') + ' · ambiente: ' + env.label + ' · URL pública: ' + (diag.link_base_configured ? 'ok' : 'ausente'),
    'Cota restante: ' + (diag.quota && diag.quota.known ? diag.quota.remaining + ' (reserva ' + diag.quota.reserve + ')' : 'desconhecida'),
    'Fila: ' + (diag.backlog ? JSON.stringify(diag.backlog) : 'indisponível'),
    'Últimos ' + gap.days + ' dias — confirmações: ' + JSON.stringify(gap.scopes.confirmed),
    'Últimos ' + gap.days + ' dias — avaliações: ' + JSON.stringify(gap.scopes.review),
    'Contas ativas com e-mail não verificado: ' + gap.accounts_email_not_verified,
    'Trava do proprietário: ativa · reforço EDITOR_OWNER_EMAIL: ' + (editorOwnerPinned_() ? 'configurado' : 'NÃO configurado (recomendado definir o seu e-mail)'),
    'Origem da URL dos links: ' + (diag.link_base_source || 'desconhecida') + (diag.link_base_matches_deployment === false ? ' · DIFERE da implantação atual' : ''),
    'CAUSAS PROVÁVEIS:'
  ].concat(hints.map((item, index) => ' ' + (index + 1) + '. ' + item));
  const text = editorReport_('Diagnóstico das notificações por e-mail', lines);
  return { module_enabled: cfg.enabled, state: diag.state, trigger: diag.trigger, quota: diag.quota, backlog: diag.backlog, gap: gap, hints: hints, text: text };
}

/** Pausa o processamento sem apagar fila nem configuração. Reversível com retomarNotificacoes. */
function pausarNotificacoes() { editorOwnerOnly_(); return pausarNotificacoesEmail_(); }
function retomarNotificacoes() { editorOwnerOnly_(); return retomarNotificacoesEmail_(); }
/** Remove o gatilho do processador (os e-mails deixam de sair; nada é apagado). Para reinstalar: prepararNotificacoesEmail. */
function removerGatilhoNotificacoes() { editorOwnerOnly_(); return desinstalarGatilhoNotificacoesEmail_(); }

/**
 * Diagnóstico completo e SOMENTE LEITURA da instalação (nenhum valor secreto, e-mail ou dado pessoal é lido ou devolvido; só presença/estado):
 *  1) arquivos: os colados no editor × os do pacote (Diagnostico.gs, gerado), nomeando o que falta ou está defasado;
 *  2) contrato: cada operação de ApiOperations aponta para uma função que existe (cobre um ApiOperations novo com um Code.gs antigo);
 *  3) configuração: propriedades obrigatórias/recomendadas (presentes ou não) e ambiente;
 *  4) gatilhos esperados × instalados e estado do módulo de e-mails.
 * Limite: o Apps Script não deixa o código listar os arquivos do próprio projeto sem ampliar permissões; arquivos EXTRAS/obsoletos no editor
 * não são detectáveis aqui (compare a lista do editor com pacotes/apps-script.sha256.txt).
 */
/** Consulta segura a Utils (pode não estar colado ainda numa instalação incompleta): sem Utils, pwaMode = false e publicBaseUrl = válido (só a presença da propriedade conta). */
function utilsFlag_(name) {
  try { if (typeof Utils === 'undefined') return name === 'publicBaseUrl'; return !!Utils[name](); } catch (error) { return name === 'publicBaseUrl'; }
}

function diagnosticarInstalacao() {
  editorOwnerOnly_();
  const problems = [], warnings = [], lines = [];
  let files = { ok: false, problems: [] };
  try { files = diagnosticoInstalacao_() || files; } catch (error) { files = { ok: false, problems: ['Diagnostico.gs ausente ou inválido: cole o Diagnostico.gs do pacote.'] }; }
  (files.problems || []).forEach(function (item) { problems.push(item); });
  const missingOps = [];
  try {
    Object.keys(ApiOperations).forEach(function (name) { if ((0, eval)('typeof ' + name) !== 'function') missingOps.push(name); });
    if (missingOps.length) problems.push('CONTRATO: ' + missingOps.length + ' operação(ões) da API apontam para funções ausentes (Code.gs desatualizado?): ' + missingOps.slice(0, 5).join(', ') + (missingOps.length > 5 ? '…' : ''));
  } catch (error) { problems.push('CONTRATO: ApiOperations.gs ausente ou inválido.'); }
  const props = PropertiesService.getScriptProperties();
  const has = function (key) { try { return String(props.getProperty(key) || '').trim() !== ''; } catch (error) { return false; } };
  const secret = String(props.getProperty('GAS_API_SIGNING_SECRET') || '');
  const config = [
    { name: 'AUTH_HMAC_SECRET', level: 'obrigatória', ok: has('AUTH_HMAC_SECRET') },
    { name: 'GAS_API_KEY_ID', level: 'obrigatória para a PWA', ok: has('GAS_API_KEY_ID') },
    { name: 'GAS_API_SIGNING_SECRET', level: 'obrigatória para a PWA (≥ 32 caracteres)', ok: secret.length >= 32 },
    { name: 'APP_PUBLIC_BASE_URL', level: utilsFlag_('pwaMode') ? 'obrigatória para a PWA (perfil, TV, QR Code e e-mails; https://…, sem caminho)' : 'recomendada (links, TV, redirecionamentos)', ok: has('APP_PUBLIC_BASE_URL') && utilsFlag_('publicBaseUrl') },
    { name: 'NOTIFICATIONS_BASE_URL', level: 'recomendada (links dos e-mails)', ok: has('NOTIFICATIONS_BASE_URL') },
    { name: 'EDITOR_OWNER_EMAIL', level: 'recomendada (trava das funções do editor)', ok: has('EDITOR_OWNER_EMAIL') }
  ];
  config.forEach(function (item) {
    if (item.ok) return;
    const text = item.name + ' ausente/inválida — ' + item.level;
    (/^obrigatória\b/.test(item.level) && item.level.indexOf('PWA') < 0 ? problems : warnings).push(text);
  });
  if (has('APP_PUBLIC_BASE_URL') && has('NOTIFICATIONS_BASE_URL')) warnings.push('NOTIFICATIONS_BASE_URL está definida, mas é IGNORADA enquanto APP_PUBLIC_BASE_URL existir (os links dos e-mails seguem a Cloudflare). Pode apagá-la.');
  const environment = String(props.getProperty('APP_ENVIRONMENT') || '').trim().toLowerCase();
  if (environment && environment !== 'producao') warnings.push('APP_ENVIRONMENT = "' + environment + '": e-mails simulados e a API recusa o Worker de produção. Em produção a propriedade não deve existir.');
  let triggers = [];
  try {
    triggers = auditarGatilhos_();
    triggers.forEach(function (item) {
      if (item.installed === false) (item.critical === false ? warnings : problems).push('GATILHO ausente: ' + item.handler + ' (instalador: ' + item.installer + ')');
    });
  } catch (error) { warnings.push('Gatilhos não puderam ser lidos (autorização?).'); }
  let notifications = null;
  try {
    const cfg = Notifications.config();
    notifications = { enabled: !!cfg.enabled, base_url: Notifications.baseUrlSource() };
    if (!cfg.enabled) warnings.push('Notificações por e-mail DESATIVADAS (padrão de fábrica): nenhum e-mail de agendamento é gerado. Rode prepararNotificacoesEmail e ative no superadmin.');
  } catch (error) { problems.push('Módulo de notificações ausente (Notifications.gs).'); }
  lines.push(problems.length ? 'PROBLEMAS (corrigir antes de usar):' : 'Sem problemas bloqueantes.');
  problems.forEach(function (item) { lines.push(' - ' + item); });
  if (warnings.length) { lines.push('AVISOS:'); warnings.forEach(function (item) { lines.push(' - ' + item); }); }
  lines.push('Limite: arquivos extras/obsoletos no editor não são detectáveis; compare com pacotes/apps-script.sha256.txt.');
  editorReport_('Diagnóstico da instalação', lines);
  return { ok: problems.length === 0, release: files.release || '', problems: problems, warnings: warnings, files: files.ok === true, contract: missingOps.length === 0, config: config, triggers: triggers, notifications: notifications };
}
/**
 * Instala os gatilhos DIÁRIOS que faltam (rotina de agendamentos, manutenção comercial e métricas de IA). Idempotente: cada instalador só cria o gatilho se ele
 * ainda não existe; nada é removido nem duplicado. Não envia e-mails (o gatilho de e-mails continua sendo o de prepararNotificacoesEmail). Falha de uma etapa
 * não impede as demais; o motivo vem no resultado. Os instaladores originais terminam em "_" e não aparecem na lista de execução do editor.
 */
function instalarGatilhosAgenda() {
  editorOwnerOnly_();
  const steps = [
    ['encerrarAgendamentosPassados_', 'instalarRotinaAgendamentos_'],
    ['platformDailyMaintenance_', 'instalarGatilhoComercial_'],
    ['manutencaoMetricasIa_', 'instalarGatilhoMetricasIa_']
  ];
  const results = steps.map(function (step) {
    try { return { handler: step[0], result: (0, eval)(step[1])() }; }
    catch (error) { return { handler: step[0], error: String((error && error.code) || (error && error.message) || error).slice(0, 120) }; }
  });
  editorReport_('Gatilhos diários', results.map(function (item) { return item.handler + ': ' + (item.error ? 'não instalado (' + item.error + ')' : (item.result && item.result.installed === false ? 'já existia' : 'instalado')); }));
  return results;
}
/** Lista os gatilhos esperados × instalados (somente leitura). */
function auditarGatilhosAgenda() { editorOwnerOnly_(); const rows = auditarGatilhos_(); editorReport_('Gatilhos da Agenda de Cortes', rows.map(item => (item.installed ? '[instalado] ' : '[AUSENTE]   ') + item.handler + ' — instalador: ' + item.installer)); return rows; }
/** Inventário somente leitura de propriedades (nomes e tamanhos, nunca valores) e gatilhos, para backup da configuração. */
function inventariarConfiguracao() { editorOwnerOnly_(); return inventarioConfiguracaoBackup_(); }

/**
 * Comentários antigos que ficaram "aguardando aprovação" antes da publicação automática (ver Reviews.reconcileLegacy).
 * Duas funções, sem parâmetros (padrão deste arquivo): Simular (DRY-RUN: só conta elegíveis e excluídos por motivo, nada é gravado) e
 * Aplicar (lotes de 50; repita até "restantes: 0"). Idempotente e auditado. Só o proprietário, no editor. Devolve apenas contagens.
 */
function reconciliarComentariosAntigosSimular() {
  editorOwnerOnly_();
  return reconciliarComentarios_(false);
}
function reconciliarComentariosAntigosAplicar() {
  editorOwnerOnly_();
  return reconciliarComentarios_(true);
}
function reconciliarComentarios_(apply) {
  editorOwnerOnly_();
  const r = Reviews.reconcileLegacy({ apply: apply, limit: 50, actor_id: 'editor' });
  const ex = Object.keys(r.excluded).map(k => '  excluídos (' + k + '): ' + r.excluded[k]);
  return editorReport_(r.dry_run ? 'Reconciliação de comentários antigos — DRY-RUN (nada foi gravado)' : 'Reconciliação de comentários antigos — APLICADA',
    ['elegíveis: ' + r.eligible, 'aplicados neste lote: ' + r.applied, 'restantes: ' + r.remaining].concat(ex));
}

/** Desfaz a reconciliação apenas onde nada mudou depois (Simular = DRY-RUN). */
function reverterReconciliacaoComentariosSimular() {
  editorOwnerOnly_();
  return reverterReconciliacao_(false);
}
function reverterReconciliacaoComentariosAplicar() {
  editorOwnerOnly_();
  return reverterReconciliacao_(true);
}
function reverterReconciliacao_(apply) {
  editorOwnerOnly_();
  const r = Reviews.rollbackReconciliation({ apply: apply, actor_id: 'editor' });
  return editorReport_(r.dry_run ? 'Reversão da reconciliação — DRY-RUN' : 'Reversão da reconciliação — APLICADA',
    ['reversíveis: ' + r.revertable, 'revertidos: ' + r.reverted, 'ignorados (mudaram depois): ' + r.skipped_changed_later]);
}
