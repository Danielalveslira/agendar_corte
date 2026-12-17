/**
 * Code.gs — Roteamento Web App e endpoints públicos, de cliente autenticado, IA e painel profissional.
 */

/**
 * Acesso web LEGADO (o app servido pelo próprio Apps Script). Propriedade do script LEGACY_WEB_ACCESS:
 *   ausente ou "on"  → comportamento original (padrão: permite voltar atrás);
 *   "off"            → doGet devolve só uma página estática com o link do novo endereço (APP_PUBLIC_BASE_URL). Nenhum dado, nenhum
 *                      script e nenhum google.script.run: quem abrir a URL /exec antiga não alcança o app nem as funções api*.
 * doPost (gateway assinado, usado pelo Worker) NÃO é afetado. Desativação controlada: docs/GUIA_PUBLICACAO_PRODUCAO.md.
 */
function legacyWebClosed_() {
  return String(PropertiesService.getScriptProperties().getProperty('LEGACY_WEB_ACCESS') || '').trim().toLowerCase() === 'off';
}
function legacyClosedPage_(e) {
  const params = (e && e.parameter) ? e.parameter : {};
  let base = '';
  try { base = Utils.publicBaseUrl(); } catch (_) { base = ''; }
  const slug = String(params.p || '').trim().toLowerCase();
  const page = String(params.page || '').trim().toLowerCase();
  let target = base;
  if (base) {
    if (page === 'superadmin') target = base + 'superadmin/';
    else if (page === 'tv' || params.tv) target = base + 'tv/' + (/^[a-z0-9-]{1,60}$/.test(slug) ? '?p=' + slug : '');
    else if (/^[a-z0-9-]{1,60}$/.test(slug)) target = base + '?p=' + slug;
  }
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const body = '<!DOCTYPE html><html lang="pt-BR"><head><base target="_top"><meta charset="utf-8"><title>Agenda de Cortes</title></head>' +
    '<body style="font-family:system-ui,sans-serif;max-width:460px;margin:15vh auto;padding:0 20px;text-align:center">' +
    '<h1 style="font-size:1.3rem">A Agenda de Cortes mudou de endereço</h1>' +
    (target ? '<p><a href="' + esc(target) + '" target="_top" style="display:inline-block;padding:12px 22px;border:1px solid currentColor;border-radius:10px;text-decoration:none;color:inherit;font-weight:600">Abrir o novo endereço</a></p>'
            : '<p>Este endereço não está mais em uso. Procure o novo link de acesso.</p>') +
    '</body></html>';
  return HtmlService.createHtmlOutput(body).setTitle('Agenda de Cortes')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function doGet(e) {
  if (legacyWebClosed_()) return legacyClosedPage_(e);   // antes de qualquer leitura da planilha
  DB.ensureInitialized();

  const params = (e && e.parameter) ? e.parameter : {};
  const path = String((e && e.pathInfo) || '').replace(/^\/+|\/+$/g, '').toLowerCase();
  if(String(params.page || '').trim().toLowerCase()==='superadmin' || path==='superadmin'){
    const adminTemplate=HtmlService.createTemplateFromFile('SuperadminIndex');
    adminTemplate.identityJson=JSON.stringify(PlatformDiagnostics.identity()).replace(/</g,'\\u003c');
    return adminTemplate.evaluate()
      .setTitle('Gestão da plataforma')
      .addMetaTag('viewport','width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content');
  }
  if (String(params.page || '').trim().toLowerCase() === 'tv' || path === 'tv' || params.tv) {
    // Página própria da TV: sem o pacote do painel/cliente (menos memória e tempo de carga em Smart TVs). Chave lida no navegador.
    const tvTemplate = HtmlService.createTemplateFromFile('TvIndex');
    tvTemplate.slugJson = JSON.stringify(String(params.p || '').trim().toLowerCase()).replace(/</g, '\\u003c');
    return tvTemplate.evaluate()
      .setTitle('Modo TV')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  const bootData = buildPublicBoot_(params);
  const pageTitle = (bootData.publicData && bootData.publicData.professional)
    ? bootData.publicData.professional.name + ' — Agendamento'
    : 'Agenda de Cortes';

  const template = HtmlService.createTemplateFromFile('Index');
  template.bootJson = JSON.stringify(bootData).replace(/</g, '\\u003c');

  return template.evaluate()
    .setTitle(pageTitle)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content');
}

/** Dados de abertura da página pública. Compartilhado por doGet (versão legada) e por apiGetBootstrap (PWA): uma só regra. */
function buildPublicBoot_(params) {
  params = params || {};
  const tz = Utils.getTimezone();
  const slugParam = params.p ? String(params.p).trim().toLowerCase() : '';
  const codeParam = params.code ? String(params.code).trim().toUpperCase() : '';
  const dateParam = params.date ? String(params.date).trim() : '';
  const baseUrl = Utils.appBaseUrl();

  // Deep link de e-mail (?view=booking|review&appointment=<id>): o id é só um seletor, nunca uma credencial. Aqui apenas se valida o
  // formato; a autorização (dono do atendimento) é do servidor nas chamadas autenticadas. Nenhuma escrita acontece por GET.
  const viewParam = String(params.view || '').trim().toLowerCase(), appointmentParam = String(params.appointment || '').trim();
  const deepLink = (viewParam === 'booking' || viewParam === 'review') && /^[A-Za-z0-9_-]{3,80}$/.test(appointmentParam) ? { view: viewParam, appointment: appointmentParam } : null;

  const bootData = {
    deepLink: deepLink,
    baseUrl: baseUrl,
    timezone: tz,
    today: Utils.todayStr(tz),
    platformVersion: AppCache.platformVersion(),
    domainVersions: AppCache.domainVersions(),
    appIdentity: PlatformDiagnostics.identity(baseUrl),
    initialSlug: slugParam,
    initialCode: codeParam,
    publicData: null,
    publicError: null,
    lookupBooking: null,
    lookupError: null
  };

  if (!codeParam) {
    try {
      bootData.publicData = DB.withReadMemo(()=>Availability.getPublicScheduleBoot(slugParam || null, dateParam || null, null, false, slugParam));
    } catch (err) {
      bootData.publicError = (err && err.isAppError) ? err.message : 'Agenda indisponível no momento.';
    }
  }

  if (codeParam) {
    try {
      bootData.lookupBooking = Appointments.getByConfirmationToken(codeParam);
    } catch (err) {
      bootData.lookupError = (err && err.isAppError) ? err.message : 'Agendamento não localizado.';
    }
  }

  return bootData;
}

/** Abertura da PWA: mesmo conteúdo que o doGet injeta no HTML, agora por API (uma chamada, sem escrita). */
function apiGetBootstrap(query) {
  return executeApi_(function () {
    query = query && typeof query === 'object' ? query : {};
    if (String(query.page || '').toLowerCase() === 'superadmin') return { page: 'superadmin', identity: PlatformDiagnostics.identity() };
    return { page: 'client', boot: buildPublicBoot_(query) };
  }, true, 'apiGetBootstrap');
}

function include_(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function executeApi_(handler, readOnly, operation) {
  const start=Date.now(), readsBefore=DB.readCount(), writesBefore=DB.writeCount();
  let initMs=0, handlerMs=0, handlerStart=0, outcome='success', errorCode='';
  const correlationId=Utils.generateId('req');
  try {
    DB.ensureInitialized();
    initMs=Date.now()-start;
    handlerStart=Date.now();
    const data = readOnly ? DB.withReadMemo(handler) : handler();
    handlerMs=Date.now()-handlerStart;
    return { ok: true, data: data, correlation_id: correlationId };
  } catch (err) {
    if(handlerStart&&!handlerMs)handlerMs=Date.now()-handlerStart;
    outcome='error';errorCode=err&&err.isAppError?(err.code||'VALIDATION_ERROR'):'INTERNAL_ERROR';
    if (err && err.isAppError) {
      return {
        ok: false,
        error: {
          message: err.message,
          code: err.code || 'VALIDATION_ERROR',
          correlation_id: correlationId
        }
      };
    }
    console.error(JSON.stringify({event:'api_error',correlation_id:correlationId,operation:operation||'unspecified',
      code:'INTERNAL_ERROR',error_type:err&&err.name||'Error',
      stack_frames:String(err&&err.stack||'').split('\n').slice(1,8).join('\n').slice(0,1200)}));
    return {
      ok: false,
      error: {
        message: 'Ocorreu um erro inesperado. Tente novamente em instantes.',
        code: 'INTERNAL_ERROR',
        correlation_id: correlationId
      }
    };
  } finally {console.info(JSON.stringify({event:'api_duration',correlation_id:correlationId,operation:operation||'unspecified',outcome,error_code:errorCode,
    elapsed_ms:Date.now()-start,init_ms:initMs,handler_ms:handlerMs,read_only:!!readOnly,
    sheet_reads:DB.readCount()-readsBefore,sheet_writes:DB.writeCount()-writesBefore}));}
}

/* ==========================================
 * Endpoints Públicos e do Cliente Autenticado
 * ========================================== */

function sessionBoot_(authToken, preloadedUser, originSlug, visitorKey) {
  const user=preloadedUser!==undefined?preloadedUser:Auth.tryGetAuthUser(authToken);
  const bookings=user?Appointments.getUpcomingForUser(user):[];
  const reviewSummary=user&&user.role==='client'&&typeof Reviews!=='undefined'&&typeof Reviews.summaryForUser==='function'
    ?Reviews.summaryForUser(user.user_id)
    :null;
  let catalog=null;
  if(originSlug!==undefined||visitorKey){
    const pros=Users.publicProfessionals(originSlug||'');
    const reputations=Reputation.summaries(pros.map(p=>p.user_id));
    catalog=Advertising.decorateCatalog(pros,reputations,user,visitorKey||'');
  }
  return {
    user:user?(user.role==='professional'?Users.toOwnerView(user):Users.toClientView(user)):null,
    activeBooking:bookings[0]||null,
    bookings,
    reviewSummary,
    catalog
  };
}

function apiGetSessionBoot(authToken, originSlug, visitorKey) {
  return executeApi_(()=>sessionBoot_(authToken, undefined, originSlug, visitorKey),true,'apiGetSessionBoot');
}

function apiGetAppBoot(authToken, slug, dateStr, serviceId, includeCalendar, originSlug, visitorKey) {
  return executeApi_(function () {
    const authUser=authToken?Auth.tryGetAuthUser(authToken):null;
    const schedule=Availability.getPublicScheduleBoot(slug||null,dateStr||null,serviceId,includeCalendar===true,originSlug,authUser,visitorKey||'');
    return Object.assign({schedule},sessionBoot_(authToken,authUser));
  },true,'apiGetAppBoot');
}

function apiGetMonthAvailability(slug, monthKey, serviceId) {
  return executeApi_(function () {
    return Availability.getMonthAvailability(slug || null, monthKey, serviceId);
  }, true,'apiGetMonthAvailability');
}

function apiGetPublicDaySlots(slug, dateStr, serviceId) {
  return executeApi_(function () {
    return Availability.getPublicDaySlots(slug || null, dateStr, serviceId);
  }, true, 'apiGetPublicDaySlots');
}
function apiGetNextAvailable(slug,serviceId){return executeApi_(()=>Availability.nextAvailable(slug,serviceId),true,'apiGetNextAvailable');}

function apiCreateAppointment(authToken, payload) {
  return executeApi_(function () {
    return Appointments.createAppointment(authToken, payload);
  },false,'apiCreateAppointment');
}

function apiGetMyActiveAppointment(authToken) {
  return executeApi_(function () {
    return Appointments.getMyActiveAppointment(authToken);
  }, true, 'apiGetMyActiveAppointment');
}

function apiCancelMyAppointment(authToken, appointmentId, payload) {
  return executeApi_(function () {
    return Appointments.cancelMyAppointment(authToken, appointmentId, payload);
  }, false, 'apiCancelMyAppointment');
}

function apiRescheduleMyAppointment(authToken, appointmentId, payload) {
  return executeApi_(function () {
    return Appointments.reschedule(authToken, appointmentId, payload);
  }, false, 'apiRescheduleMyAppointment');
}

function apiGetRescheduleMonth(authToken, appointmentId, monthKey) {
  return executeApi_(function () {
    return Appointments.rescheduleMonth(authToken, appointmentId, monthKey);
  }, true, 'apiGetRescheduleMonth');
}

function apiGetRescheduleDaySlots(authToken, appointmentId, dateStr) {
  return executeApi_(function () {
    return Appointments.rescheduleDay(authToken, appointmentId, dateStr);
  }, true, 'apiGetRescheduleDaySlots');
}

function apiGetPublicCatalog(originSlug, authToken, visitorKey) {
  return executeApi_(()=>{const users=Users.publicProfessionals(originSlug),reputations=Reputation.summaries(users.map(user=>user.user_id)),
    viewer=authToken?Auth.tryGetAuthUser(authToken):null;
    return Advertising.decorateCatalog(users,reputations,viewer,visitorKey);},true,'apiGetPublicCatalog');
}

function apiGetPlatformRevisions(){return executeApi_(()=>({domains:AppCache.domainVersions(),
  identity:PlatformDiagnostics.identity()}),true,'apiGetPlatformRevisions');}

function apiSelectProfessional(authToken,payload) {
  return executeApi_(()=>Conversation.selectProfessional(authToken,payload),false,'apiSelectProfessional');
}

function apiAskAiAssistant(authToken, payload) {
  return executeApi_(function () {
    return Conversation.handle(authToken, payload);
  },false,'apiAskAiAssistant');
}

function apiEndConversation(authToken, id) {
  return executeApi_(()=>ConversationState.abandon(id,authToken),false,'apiEndConversation');
}

/* ============================
 * Endpoint Modo TV / Tablet
 * ============================ */

function apiGetTvDashboardData(slug, tvKey, knownVersion) {
  // Somente leitura e sem token de sessão: a TV autoriza-se apenas pela chave exclusiva e revogável do estabelecimento.
  return executeApi_(function () {
    return TvBoard.dashboard(slug, tvKey, knownVersion);
  }, true, 'apiGetTvDashboardData');
}
function apiGetTvSettings(authToken) {return executeApi_(()=>TvBoard.settingsFor(Auth.requireProfessional(authToken)),true,'apiGetTvSettings');}
function apiSaveTvSettings(authToken, input) {return executeApi_(()=>TvBoard.saveSettings(authToken,input),false,'apiSaveTvSettings');}
function apiRotateTvKey(authToken,revoke){return executeApi_(()=>Users.rotateTvAccess(authToken,revoke===true),false,'apiRotateTvKey');}

/* ============================
 * Endpoints de Autenticação
 * ============================ */

function apiRegister(payload) {
  return executeApi_(function () {
    return Auth.register(payload);
  }, false, 'apiRegister');
}

function apiVerifyEmail(payload) {
  return executeApi_(function () {
    const result = Auth.verifyEmail(payload);
    // Boas-vindas do profissional (e-mail comercial): enfileira DEPOIS de a verificação estar concluída. Auth.gs continua independente do
    // módulo de notificações; qualquer falha aqui é engolida e nunca afeta o acesso recém-confirmado.
    try {
      if (result && result.user && result.user.role === 'professional' && typeof Notifications !== 'undefined')
        Notifications.enqueueCommercial('pro_welcome', result.user.user_id, result.user.user_id, {});
    } catch (_) { /* nunca interrompe a verificação */ }
    return result;
  }, false, 'apiVerifyEmail');
}

function apiResendVerification(email) {
  return executeApi_(function () {
    return Auth.resendVerification(email);
  }, false, 'apiResendVerification');
}

function apiLogin(payload) {
  return executeApi_(function () {
    return Auth.login(payload);
  }, false, 'apiLogin');
}

function apiLogout(authToken) {
  return executeApi_(function () {
    return Auth.logout(authToken);
  }, false, 'apiLogout');
}

function apiRequestPasswordReset(email) {
  return executeApi_(function () {
    return Auth.requestPasswordReset(email);
  }, false, 'apiRequestPasswordReset');
}

function apiConfirmPasswordReset(payload) {
  return executeApi_(function () {
    return Auth.confirmPasswordReset(payload);
  }, false, 'apiConfirmPasswordReset');
}

/* =======================================
 * Endpoints Administrativos (Profissional)
 * ======================================= */

/** One failing section must not take the whole panel down: it becomes null plus a localized error message. */
function bootSection_(errors, name, produce) {
  try {
    return produce();
  } catch (err) {
    errors[name] = err && err.isAppError ? err.message : 'Não foi possível carregar esta seção.';
    if (!(err && err.isAppError)) console.error(JSON.stringify({event:'boot_section_error',section:name,error_type:err&&err.name||'Error'}));
    return null;
  }
}

function apiGetAdminBoot(authToken) {
  return executeApi_(function () {
    const user = Auth.requireProfessional(authToken);
    const today = Utils.todayStr();
    const sectionErrors = {};
    const dashboard = bootSection_(sectionErrors, 'dashboard', function () { return Appointments.buildDashboardForUser(user); });
    const todayAgenda = bootSection_(sectionErrors, 'todayAgenda', function () {
      return typeof Appointments.buildDayAgendaForUser === 'function' ? Appointments.buildDayAgendaForUser(user, today) : null;
    });
    const scheduleConfig = bootSection_(sectionErrors, 'scheduleConfig', function () {
      return {
        businessHours: Schedule.getBusinessHours(user.user_id, false),
        exceptions: Schedule.listUpcomingExceptionsForUser(user.user_id),
        rules: Rules.config(user.user_id, false),
        services: Rules.adminServices(user.user_id)
      };
    });
    const advertising = bootSection_(sectionErrors, 'advertising', function () {
      return typeof Advertising !== 'undefined' && typeof Advertising.professionalSummary === 'function' ? Advertising.professionalSummary(user) : null;
    });
    const commercial = bootSection_(sectionErrors, 'commercial', function () { return PlatformAdmin.noticeForUser(user); });
    // Summary only (featured + unread count): the full list is fetched on demand.
    const announcements = bootSection_(sectionErrors, 'announcements', function () {
      return typeof Announcements !== 'undefined' && typeof Announcements.summaryForUser === 'function' ? Announcements.summaryForUser(user) : null;
    });
    const support = bootSection_(sectionErrors, 'support', function () {
      return typeof Advertising !== 'undefined' && typeof Advertising.supportInfo === 'function' ? Advertising.supportInfo(user) : null;
    });
    return {
      user: Users.toOwnerView(user),
      dashboard: dashboard,
      commercial: commercial,
      todayAgenda: todayAgenda,
      scheduleConfig: scheduleConfig,
      advertising: advertising,
      announcements: announcements,
      support: support,
      sectionErrors: sectionErrors
    };
  }, true,'apiGetAdminBoot');
}

function apiGetAdminDayAgenda(authToken, dateStr) {
  return executeApi_(function () {
    return Appointments.getAdminDayAgenda(authToken, dateStr);
  }, true, 'apiGetAdminDayAgenda');
}

function apiUpdateAppointmentStatus(authToken, appointmentId, newStatus) {
  return executeApi_(function () {
    return Appointments.updateStatusAdmin(authToken, appointmentId, newStatus);
  }, false, 'apiUpdateAppointmentStatus');
}

function apiGetAppointmentHistory(token,filter,page) {return executeApi_(()=>Appointments.getHistory(token,filter,page),true,'apiGetAppointmentHistory');}
function apiGetPaymentsToRecord(token,page) {return executeApi_(()=>Appointments.getToRecord(token,page),true,'apiGetPaymentsToRecord');}

function apiGetExpiredAppointments(token,page) {
  return executeApi_(()=>Appointments.getExpired(token,page),true,'apiGetExpiredAppointments');
}

function apiGetScheduleConfig(authToken) {
  return executeApi_(function () {
    const user = Auth.requireProfessional(authToken);
    return {
      businessHours: Schedule.getBusinessHours(user.user_id, false),
      exceptions: Schedule.listUpcomingExceptionsForUser(user.user_id),
      rules: Rules.config(user.user_id,false),
      services: Rules.adminServices(user.user_id)
    };
  }, true, 'apiGetScheduleConfig');
}

function apiSaveBusinessHours(authToken, hoursList) {
  return executeApi_(function () {
    return Schedule.saveBusinessHours(authToken, hoursList);
  },false,'apiSaveBusinessHours');
}

function apiSaveBusinessDays(authToken, days) {
  return executeApi_(function () {
    return Schedule.saveBusinessDays(authToken, days);
  },false,'apiSaveBusinessDays');
}

function apiAddScheduleException(authToken, payload) {
  return executeApi_(function () {
    return Schedule.addException(authToken, payload);
  }, false, 'apiAddScheduleException');
}

function apiDeleteScheduleException(authToken, exceptionId) {
  return executeApi_(function () {
    return Schedule.deleteException(authToken, exceptionId);
  }, false, 'apiDeleteScheduleException');
}

function apiUpdateProfile(authToken, payload) {
  return executeApi_(function () {
    return ProfileService.save(authToken, payload);
  },false,'apiUpdateProfile');
}

function apiUpdateClientProfile(authToken, payload) {
  return executeApi_(function () {
    return ProfileService.saveClient(authToken, payload);
  },false,'apiUpdateClientProfile');
}

function apiSaveRules(token,payload) {return executeApi_(()=>Rules.save(token,payload),false,'apiSaveRules');}
// DEPRECATED (no front-end consumer; the panel uses apiSaveService/apiArchiveService/apiMoveService). Kept only so a page loaded before
// the deploy keeps working; it stays authenticated, owner-scoped and validated. Remove after the compatibility window (see docs).
function apiSaveServices(token,list) {return executeApi_(()=>Rules.saveServices(token,list),false,'apiSaveServices');}
// Individual catalog mutations: each touches only the service it names.
function apiSaveService(token,service) {return executeApi_(()=>Rules.saveService(token,service),false,'apiSaveService');}
function apiArchiveService(token,id,expectedUpdatedAt) {return executeApi_(()=>Rules.archiveService(token,id,expectedUpdatedAt),false,'apiArchiveService');}
function apiMoveService(token,id,direction) {return executeApi_(()=>Rules.moveService(token,id,direction),false,'apiMoveService');}

function apiGetEstablishment(token) {return executeApi_(()=>Establishments.get(token),true,'apiGetEstablishment');}
function apiInviteProfessional(token,email) {return executeApi_(()=>Establishments.invite(token,email),false,'apiInviteProfessional');}
function apiJoinEstablishment(token,code) {return executeApi_(()=>Establishments.join(token,code),false,'apiJoinEstablishment');}
function apiSetBookingVisibility(token,visible) {return executeApi_(()=>Establishments.setVisibility(token,visible),false,'apiSetBookingVisibility');}

// Analytics endpoints never accept a target professional ID.
function apiGetAnalytics(token,filters){return executeApi_(()=>Analytics.get(token,filters),true,'apiGetAnalytics');}
function apiAskAnalytics(token,payload){return executeApi_(()=>AnalyticsAI.ask(token,payload),true,'apiAskAnalytics');}
function apiRecordPayment(token,payload){return executeApi_(()=>Payments.record(token,payload),false,'apiRecordPayment');}

/* Lista de espera, gestão de clientes e fidelidade. Toda operação valida sessão, papel e escopo no servidor; nenhuma aceita id de cliente/profissional de terceiros
 * fora do vínculo legítimo, e nenhuma depende de IA. Os módulos de espera e fidelidade nascem desligados (Engagement). */
function apiGetEngagementFeatures() {return executeApi_(()=>Engagement.features(),true,'apiGetEngagementFeatures');}
function apiCreateWaitlist(token,payload) {return executeApi_(()=>Waitlist.create(token,payload),false,'apiCreateWaitlist');}
function apiUpdateWaitlist(token,id,payload) {return executeApi_(()=>Waitlist.update(token,id,payload),false,'apiUpdateWaitlist');}
function apiCancelWaitlist(token,id) {return executeApi_(()=>Waitlist.cancel(token,id),false,'apiCancelWaitlist');}
function apiGetMyWaitlist(token) {return executeApi_(()=>Waitlist.mine(token),true,'apiGetMyWaitlist');}
function apiGetMyLoyalty(token) {return executeApi_(()=>Loyalty.myCards(token),true,'apiGetMyLoyalty');}
function apiGetProWaitlist(token,filters) {return executeApi_(()=>Waitlist.forProfessional(token,filters),true,'apiGetProWaitlist');}
function apiGetProClients(token,filters) {return executeApi_(()=>ProClients.list(token,filters),true,'apiGetProClients');}
function apiGetProClientDetail(token,clientId) {return executeApi_(()=>ProClients.detail(token,clientId),true,'apiGetProClientDetail');}
function apiGetProClientHistory(token,clientId,page,limit) {return executeApi_(()=>ProClients.history(token,clientId,page,limit),true,'apiGetProClientHistory');}
function apiGetLoyaltyProgram(token) {return executeApi_(()=>Loyalty.program(token),true,'apiGetLoyaltyProgram');}
function apiSaveLoyaltyProgram(token,payload) {return executeApi_(()=>Loyalty.saveProgram(token,payload),false,'apiSaveLoyaltyProgram');}
function apiGetLoyaltyClients(token,filters) {return executeApi_(()=>Loyalty.clients(token,filters),true,'apiGetLoyaltyClients');}
function apiGetLoyaltyRewardsForAppointment(token,appointmentId) {return executeApi_(()=>Loyalty.rewardsForAppointment(token,appointmentId),true,'apiGetLoyaltyRewardsForAppointment');}
function apiRedeemLoyaltyReward(token,payload) {return executeApi_(()=>Loyalty.redeem(token,payload),false,'apiRedeemLoyaltyReward');}

function apiLookupCep(token,cep){return executeApi_(()=>AddressService.lookup(token,cep),true,'apiLookupCep');}
function apiImproveProfileBio(token,text){return executeApi_(()=>ProfileService.improve(token,text),false,'apiImproveProfileBio');}

/* Every administration endpoint validates the current binding and admin session. */
function apiAdminLogin(token,code){return executeApi_(()=>AdminAuth.login(token,code),false,'apiAdminLogin');}
function apiAdminReauth(token,adminToken,password){return executeApi_(()=>AdminAuth.reauth(token,adminToken,password),false,'apiAdminReauth');}
function apiAdminLogout(adminToken){return executeApi_(()=>AdminAuth.logout(adminToken),false,'apiAdminLogout');}
function apiAdminOverview(token,adminToken){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return PlatformAdmin.overview();},true,'apiAdminOverview');}
function apiAdminAccounts(token,adminToken,filters){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return PlatformAdmin.people(filters);},true,'apiAdminAccounts');}
function apiAdminUserSummary(token,adminToken,id){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return PlatformAdmin.userSummary(id);},true,'apiAdminUserSummary');}
function apiAdminUserSection(token,adminToken,id,section,filters){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return PlatformAdmin.userSection(id,section,filters);},true,'apiAdminUserSection');}
function apiAdminDetail(token,adminToken,id){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return PlatformAdmin.detail(id);},true,'apiAdminDetail');}
function apiAdminFinancial(token,adminToken,filters){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return PlatformAdmin.finance(filters);},true,'apiAdminFinancial');}
function apiAdminAudit(token,adminToken,filters){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return AdminAudit.list(filters,filters&&Number(filters.limit)===50?50:20);},true,'apiAdminAudit');}
function apiAdminInsights(token,adminToken,filters){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return PlatformAnalytics.get(filters);},true,'apiAdminInsights');}
function apiAdminAskAI(token,adminToken,filters,question){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return PlatformAI.ask(filters,question);},true,'apiAdminAskAI');}
function apiAdminSettings(token,adminToken){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);
  return {...PlatformCommerce.settings(),promotion_slots:PlatformAdmin.promotionSlots(),commercial_active:CommercialPolicy.active(),advertising_active:Advertising.active(),
    ai_operations:AiOperations.config(),app_identity:PlatformDiagnostics.identity()};},true,'apiAdminSettings');}
/* Módulos de lista de espera e fidelidade (Superadmin → Configurações / Insights / Central Individual). */
function apiAdminEngagementOverview(token,adminToken,filters){return executeApi_(()=>Engagement.overview(token,adminToken,filters),true,'apiAdminEngagementOverview');}
function apiAdminEngagementDiagnostics(token,adminToken){return executeApi_(()=>Engagement.diagnostics(token,adminToken),true,'apiAdminEngagementDiagnostics');}
function apiAdminEngagementSave(token,adminToken,operationId,payload){return executeApi_(()=>Engagement.saveConfig(token,adminToken,operationId,payload),false,'apiAdminEngagementSave');}
function apiAdminLoyaltyPreview(token,adminToken,appointmentId){return executeApi_(()=>Loyalty.adminPreview(token,adminToken,appointmentId),true,'apiAdminLoyaltyPreview');}
function apiAdminLoyaltyDetail(token,adminToken,userId,filters){return executeApi_(()=>Loyalty.adminDetail(token,adminToken,userId,filters),true,'apiAdminLoyaltyDetail');}
function apiAdminLoyaltyCorrect(token,adminToken,operationId,appointmentId,reason,expectedState){return executeApi_(()=>Loyalty.adminCorrect(token,adminToken,operationId,appointmentId,reason,expectedState),false,'apiAdminLoyaltyCorrect');}
function apiAdminDiagnostics(token,adminToken){return executeApi_(()=>{
  AdminAuth.requireAdmin(token,adminToken);return PlatformDiagnostics.inspect();
},true,'apiAdminDiagnostics');}
/* Notificações por e-mail (Superadmin → Configurações). Toda função valida a sessão administrativa; operações que alteram estado exigem reautenticação e auditoria. */
function apiAdminNotificationsOverview(token,adminToken){return executeApi_(()=>Notifications.overview(token,adminToken),true,'apiAdminNotificationsOverview');}
function apiAdminNotificationsSave(token,adminToken,operationId,payload){return executeApi_(()=>Notifications.saveConfig(token,adminToken,operationId,payload),false,'apiAdminNotificationsSave');}
function apiAdminNotificationsHistory(token,adminToken,filters){return executeApi_(()=>Notifications.history(token,adminToken,filters),true,'apiAdminNotificationsHistory');}
function apiAdminNotificationsIssues(token,adminToken,filters){return executeApi_(()=>Notifications.issues(token,adminToken,filters),true,'apiAdminNotificationsIssues');}
function apiAdminNotificationsReprocess(token,adminToken,operationId,notificationId,payload){return executeApi_(()=>Notifications.reprocess(token,adminToken,operationId,notificationId,payload),false,'apiAdminNotificationsReprocess');}
function apiAdminNotificationsPreview(token,adminToken,type){return executeApi_(()=>Notifications.preview(token,adminToken,type),true,'apiAdminNotificationsPreview');}
function apiAdminNotificationsTest(token,adminToken,operationId,type){return executeApi_(()=>Notifications.sendTest(token,adminToken,operationId,type),false,'apiAdminNotificationsTest');}
function apiAdminRunMaintenance(token,adminToken){return executeApi_(
  ()=>runAdminMaintenanceConsolidation_(token,adminToken),false,'apiAdminRunMaintenance');}

function apiAdminAiUsage(token,adminToken,filters){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);
  const today=Utils.todayStr(),start=Validation.validateDateStr(filters?.start||today.slice(0,7)+'-01','Início'),
    end=Validation.validateDateStr(filters?.end||today,'Fim');
  if(start>end||Date.parse(end)-Date.parse(start)>366*86400000)Utils.throwError('Período inválido.','INVALID_INPUT');
  return AiOperations.summary(start,end);},true,'apiAdminAiUsage');}
function apiAdminSaveAiConfig(token,adminToken,input){return executeApi_(()=>AiOperations.saveConfig(token,adminToken,input),false,'apiAdminSaveAiConfig');}
function apiAdminMutate(token,adminToken,operationId,action,targetId,payload){return executeApi_(
  ()=>PlatformCommerce.run(token,adminToken,operationId,action,targetId,payload),false,'apiAdminMutate');}
function apiAdminGetOperation(token,adminToken,operationId){return executeApi_(
  ()=>PlatformCommerce.operationStatus(token,adminToken,operationId),true,'apiAdminGetOperation');}
function apiGetCommercialStatus(token){return executeApi_(()=>PlatformAdmin.professionalNotice(token),true,'apiGetCommercialStatus');}
function apiGetSubscriptionHistory(token,page){return executeApi_(()=>PlatformAdmin.subscriptionHistory(token,page),true,'apiGetSubscriptionHistory');}
function apiGetCommercialOffer(){return executeApi_(()=>PlatformAdmin.publicOffer(),true,'apiGetCommercialOffer');}
function apiResubmitProfessionalRegistration(token){return executeApi_(()=>PlatformAdmin.resubmitRegistration(token),false,'apiResubmitProfessionalRegistration');}
function apiGetProfessionalReviews(token,page,filter,sort){return executeApi_(()=>Reviews.forProfessional(token,page,filter,sort),true,'apiGetProfessionalReviews');}
function apiGetPublicReviews(slug,sort,page){return executeApi_(()=>Reviews.publicPage(slug,sort,page),true,'apiGetPublicReviews');}
function apiWithdrawReviewConsent(token,appointmentId){return executeApi_(()=>Reviews.withdrawPublic(token,appointmentId),false,'apiWithdrawReviewConsent');}
function apiGetMyReviewOverview(token){return executeApi_(()=>Reviews.overview(token),true,'apiGetMyReviewOverview');}
function apiGetMyReviews(token,kind,page){return executeApi_(()=>Reviews.mine(token,kind,page),true,'apiGetMyReviews');}
function apiGetMyReviewDetail(token,appointmentId){return executeApi_(()=>Reviews.detail(token,appointmentId),true,'apiGetMyReviewDetail');}
function apiSaveReview(token,appointmentId,payload){return executeApi_(()=>Reviews.save(token,appointmentId,payload),false,'apiSaveReview');}
function apiGetPublicReputation(slug){return executeApi_(()=>{
  const user=Users.resolvePublicProfessional(slug);if(!user)Utils.throwError('Profissional indisponível.','NOT_FOUND');
  return Reputation.publicView(Reputation.summary(user.user_id));
},true,'apiGetPublicReputation');}
function apiAdminModerateReview(token,adminToken,operationId,id,action,reason){return executeApi_(
  ()=>Reviews.moderate(token,adminToken,operationId,id,action,reason),false,'apiAdminModerateReview');}
function apiAdminReviews(token,adminToken,filters){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return Reviews.adminList(filters);},true,'apiAdminReviews');}
function apiReportReview(token,id,reason){return executeApi_(()=>Reviews.report(token,id,reason),false,'apiReportReview');}
function apiAdminReviewHistory(token,adminToken,id){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return Reviews.history(id);},true,'apiAdminReviewHistory');}
function apiGetAdvertising(token){return executeApi_(()=>Advertising.mine(token),true,'apiGetAdvertising');}
function apiAdminAdvertising(token,adminToken,filters){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return Advertising.adminList(filters);},true,'apiAdminAdvertising');}
function apiAdminActivateAdvertising(token,adminToken){return executeApi_(()=>Advertising.activate(token,adminToken),false,'apiAdminActivateAdvertising');}
function apiAdminSaveAdPlan(token,adminToken,operationId,payload){return executeApi_(
  ()=>Advertising.savePlan(token,adminToken,operationId,payload),false,'apiAdminSaveAdPlan');}
function apiConfirmAdImpression(exposureToken,authToken){return executeApi_(()=>AdEvents.confirm(exposureToken,'impression',authToken),false,'apiConfirmAdImpression');}
function apiConfirmAdView(exposureToken,authToken){return executeApi_(()=>AdEvents.confirm(exposureToken,'profile_view',authToken),false,'apiConfirmAdView');}

/* Comunicados do superadmin. The professional is always derived from the session token (never from a browser-supplied id). */
function apiGetProfessionalAnnouncements(token,filters){return executeApi_(()=>Announcements.listForUser(token,filters),true,'apiGetProfessionalAnnouncements');}
function apiGetProfessionalAnnouncement(token,id){return executeApi_(()=>Announcements.detailForUser(token,id),true,'apiGetProfessionalAnnouncement');}
function apiMarkAnnouncementRead(token,id){return executeApi_(()=>Announcements.markRead(token,id),false,'apiMarkAnnouncementRead');}
function apiAdminAnnouncements(token,adminToken,filters){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return Announcements.adminList(filters);},true,'apiAdminAnnouncements');}
function apiAdminAnnouncement(token,adminToken,id){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return Announcements.adminDetail(id);},true,'apiAdminAnnouncement');}
function apiAdminAnnouncementRecipients(token,adminToken,filters){return executeApi_(()=>{AdminAuth.requireAdmin(token,adminToken);return Announcements.adminRecipients(filters);},true,'apiAdminAnnouncementRecipients');}
function apiAdminSaveAnnouncement(token,adminToken,operationId,payload){return executeApi_(()=>Announcements.saveDraft(token,adminToken,operationId,payload),false,'apiAdminSaveAnnouncement');}
function apiAdminPublishAnnouncement(token,adminToken,operationId,id){return executeApi_(()=>Announcements.publish(token,adminToken,operationId,id,''),false,'apiAdminPublishAnnouncement');}
function apiAdminCloseAnnouncement(token,adminToken,operationId,id,reason){return executeApi_(()=>Announcements.close(token,adminToken,operationId,id,reason),false,'apiAdminCloseAnnouncement');}

/* Run only from the Apps Script editor. Private functions cannot be called by google.script.run. */
function configurarSuperadmin_(email,userId){
  const props=PropertiesService.getScriptProperties();
  return AdminAuth.setup(email||props.getProperty('SUPERADMIN_SETUP_EMAIL'),userId||props.getProperty('SUPERADMIN_SETUP_USER_ID'));
}
function confirmarSuperadmin_(code){
  const props=PropertiesService.getScriptProperties();
  const editorMode=arguments.length===0;
  const result=AdminAuth.confirmSetup(code||props.getProperty('SUPERADMIN_SETUP_CODE'));
  if(editorMode){
    props.deleteProperty('SUPERADMIN_SETUP_CODE');
    // Editor-only handoff: copy the codes to a safe place, then delete this property.
    props.setProperty('SUPERADMIN_RECOVERY_CODES_ONCE',JSON.stringify(result.recovery_codes));
    console.info('Copie SUPERADMIN_RECOVERY_CODES_ONCE para um local seguro e exclua a propriedade.');
    return {user_id:result.user_id};
  }
  return result;
}
function iniciarRecuperacaoSuperadmin_(email,userId){
  const props=PropertiesService.getScriptProperties();
  return AdminAuth.startRecovery(email||props.getProperty('SUPERADMIN_SETUP_EMAIL'),userId||props.getProperty('SUPERADMIN_SETUP_USER_ID'));
}
function limparCodigosRecuperacaoSuperadmin_(){
  PropertiesService.getScriptProperties().deleteProperty('SUPERADMIN_RECOVERY_CODES_ONCE');
}
function ativarPoliticaComercial_(){return PlatformAdmin.activate_();}
function ativarPublicidade_(){return Advertising.activate_();}
function recriarAbasPlanilha_(){return DB.rebuildSchema();}
