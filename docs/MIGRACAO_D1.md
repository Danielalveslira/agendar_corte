# Migração Cloudflare D1 — inventário e estado

> Estado: **incompleta; não publicar**. Gerado a partir do manifesto e de `Database.gs`.

Branch auditada: limpeza-cloudflare; base: 229127b. 133 operações RPC e 29 abas.

## Arquitetura

Atual: PWA → Worker BFF → Apps Script → Sheets. Alvo: PWA → Worker → D1. O Worker publicado continua no fluxo atual.

## Abas persistentes

USERS, BUSINESS_HOURS, SCHEDULE_EXCEPTIONS, APPOINTMENTS, SERVICES, SERVICE_CATEGORIES, PAYMENTS, PLATFORM_CONTRACTS, PLATFORM_PAYMENTS, ADMIN_AUDIT, ADMIN_OPERATIONS, PLATFORM_SNAPSHOTS, REVIEWS, REVIEW_CHANGES, AD_PLANS, AD_CAMPAIGNS, AD_EVENTS, AI_USAGE_BATCHES, CAPACITY_HISTORY, PROFESSIONAL_SETTINGS, ANNOUNCEMENTS, ANNOUNCEMENT_TARGETS, ANNOUNCEMENT_READS, NOTIFICATION_QUEUE, WAITLIST, LOYALTY_PROGRAMS, LOYALTY_EVENTS, LOYALTY_REWARDS, SETTINGS.

Colunas completas e sua ordem estão em `Database.gs:SCHEMA`; esta lista é extraída automaticamente e não inventaria fórmulas externas à aplicação.

## Matriz de operações

| Operação | Área | Tipo | Responsável atual | D1 |
|---|---|---|---|---|
| apiGetBootstrap | public | leitura | Apps Script → Sheets | Pendente |
| apiGetSessionBoot | session | leitura | Apps Script → Sheets | Pendente |
| apiGetAppBoot | session | leitura | Apps Script → Sheets | Pendente |
| apiGetMonthAvailability | public | leitura | Apps Script → Sheets | Pendente |
| apiGetPublicDaySlots | public | leitura | Apps Script → Sheets | Pendente |
| apiGetNextAvailable | public | leitura | Apps Script → Sheets | Pendente |
| apiCreateAppointment | session | escrita | Apps Script → Sheets | Pendente |
| apiGetMyActiveAppointment | session | leitura | Apps Script → Sheets | Pendente |
| apiCancelMyAppointment | session | escrita | Apps Script → Sheets | Pendente |
| apiRescheduleMyAppointment | session | escrita | Apps Script → Sheets | Pendente |
| apiGetRescheduleMonth | session | leitura | Apps Script → Sheets | Pendente |
| apiGetRescheduleDaySlots | session | leitura | Apps Script → Sheets | Pendente |
| apiGetPublicCatalog | session | leitura | Apps Script → Sheets | Pendente |
| apiGetPlatformRevisions | public | leitura | Apps Script → Sheets | Pendente |
| apiSelectProfessional | session | escrita | Apps Script → Sheets | Pendente |
| apiAskAiAssistant | session | escrita | Apps Script → Sheets | Pendente |
| apiEndConversation | session | escrita | Apps Script → Sheets | Pendente |
| apiGetTvDashboardData | public | leitura | Apps Script → Sheets | Pendente |
| apiGetTvSettings | session | leitura | Apps Script → Sheets | Pendente |
| apiSaveTvSettings | session | escrita | Apps Script → Sheets | Pendente |
| apiRotateTvKey | session | escrita | Apps Script → Sheets | Pendente |
| apiRegister | public | escrita | Apps Script → Sheets | Pendente |
| apiVerifyEmail | public | escrita | Apps Script → Sheets | Pendente |
| apiResendVerification | public | escrita | Apps Script → Sheets | Pendente |
| apiLogin | public | escrita | Apps Script → Sheets | Pendente |
| apiLogout | session | escrita | Apps Script → Sheets | Pendente |
| apiRequestPasswordReset | public | escrita | Apps Script → Sheets | Pendente |
| apiConfirmPasswordReset | public | escrita | Apps Script → Sheets | Pendente |
| apiGetAdminBoot | session | leitura | Apps Script → Sheets | Pendente |
| apiGetAdminDayAgenda | session | leitura | Apps Script → Sheets | Pendente |
| apiUpdateAppointmentStatus | session | escrita | Apps Script → Sheets | Pendente |
| apiGetAppointmentHistory | session | leitura | Apps Script → Sheets | Pendente |
| apiGetPaymentsToRecord | session | leitura | Apps Script → Sheets | Pendente |
| apiGetExpiredAppointments | session | leitura | Apps Script → Sheets | Pendente |
| apiGetScheduleConfig | session | leitura | Apps Script → Sheets | Pendente |
| apiSaveBusinessHours | session | escrita | Apps Script → Sheets | Pendente |
| apiSaveBusinessDays | session | escrita | Apps Script → Sheets | Pendente |
| apiAddScheduleException | session | escrita | Apps Script → Sheets | Pendente |
| apiDeleteScheduleException | session | escrita | Apps Script → Sheets | Pendente |
| apiUpdateProfile | session | escrita | Apps Script → Sheets | Pendente |
| apiUpdateClientProfile | session | escrita | Apps Script → Sheets | Pendente |
| apiSaveRules | session | escrita | Apps Script → Sheets | Pendente |
| apiSaveServices | session | escrita | Apps Script → Sheets | Pendente |
| apiSaveService | session | escrita | Apps Script → Sheets | Pendente |
| apiArchiveService | session | escrita | Apps Script → Sheets | Pendente |
| apiMoveService | session | escrita | Apps Script → Sheets | Pendente |
| apiGetEstablishment | session | leitura | Apps Script → Sheets | Pendente |
| apiInviteProfessional | session | escrita | Apps Script → Sheets | Pendente |
| apiJoinEstablishment | session | escrita | Apps Script → Sheets | Pendente |
| apiSetBookingVisibility | session | escrita | Apps Script → Sheets | Pendente |
| apiGetAnalytics | session | leitura | Apps Script → Sheets | Pendente |
| apiAskAnalytics | session | escrita | Apps Script → Sheets | Pendente |
| apiRecordPayment | session | escrita | Apps Script → Sheets | Pendente |
| apiGetEngagementFeatures | public | leitura | Apps Script → Sheets | Pendente |
| apiCreateWaitlist | session | escrita | Apps Script → Sheets | Pendente |
| apiUpdateWaitlist | session | escrita | Apps Script → Sheets | Pendente |
| apiCancelWaitlist | session | escrita | Apps Script → Sheets | Pendente |
| apiGetMyWaitlist | session | leitura | Apps Script → Sheets | Pendente |
| apiGetMyLoyalty | session | leitura | Apps Script → Sheets | Pendente |
| apiGetProWaitlist | session | leitura | Apps Script → Sheets | Pendente |
| apiGetProClients | session | leitura | Apps Script → Sheets | Pendente |
| apiGetProClientDetail | session | leitura | Apps Script → Sheets | Pendente |
| apiGetProClientHistory | session | leitura | Apps Script → Sheets | Pendente |
| apiGetLoyaltyProgram | session | leitura | Apps Script → Sheets | Pendente |
| apiSaveLoyaltyProgram | session | escrita | Apps Script → Sheets | Pendente |
| apiGetLoyaltyClients | session | leitura | Apps Script → Sheets | Pendente |
| apiGetLoyaltyRewardsForAppointment | session | leitura | Apps Script → Sheets | Pendente |
| apiRedeemLoyaltyReward | session | escrita | Apps Script → Sheets | Pendente |
| apiLookupCep | session | leitura | Apps Script → Sheets | Pendente |
| apiImproveProfileBio | session | escrita | Apps Script → Sheets | Pendente |
| apiAdminLogin | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminReauth | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminLogout | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminOverview | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminAccounts | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminUserSummary | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminUserSection | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminDetail | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminFinancial | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminAudit | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminInsights | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminAskAI | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminSettings | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminEngagementOverview | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminEngagementDiagnostics | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminEngagementSave | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminLoyaltyPreview | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminLoyaltyDetail | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminLoyaltyCorrect | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminDiagnostics | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminNotificationsOverview | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminNotificationsSave | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminNotificationsHistory | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminNotificationsIssues | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminNotificationsReprocess | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminNotificationsPreview | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminNotificationsTest | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminRunMaintenance | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminAiUsage | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminSaveAiConfig | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminMutate | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminGetOperation | admin | leitura | Apps Script → Sheets | Pendente |
| apiGetCommercialStatus | session | leitura | Apps Script → Sheets | Pendente |
| apiGetSubscriptionHistory | session | leitura | Apps Script → Sheets | Pendente |
| apiGetCommercialOffer | public | leitura | Apps Script → Sheets | Pendente |
| apiResubmitProfessionalRegistration | session | escrita | Apps Script → Sheets | Pendente |
| apiGetProfessionalReviews | session | leitura | Apps Script → Sheets | Pendente |
| apiGetPublicReviews | public | leitura | Apps Script → Sheets | Pendente |
| apiWithdrawReviewConsent | session | escrita | Apps Script → Sheets | Pendente |
| apiGetMyReviewOverview | session | leitura | Apps Script → Sheets | Pendente |
| apiGetMyReviews | session | leitura | Apps Script → Sheets | Pendente |
| apiGetMyReviewDetail | session | leitura | Apps Script → Sheets | Pendente |
| apiSaveReview | session | escrita | Apps Script → Sheets | Pendente |
| apiGetPublicReputation | public | leitura | Apps Script → Sheets | Pendente |
| apiAdminModerateReview | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminReviews | admin | leitura | Apps Script → Sheets | Pendente |
| apiReportReview | session | escrita | Apps Script → Sheets | Pendente |
| apiAdminReviewHistory | admin | leitura | Apps Script → Sheets | Pendente |
| apiGetAdvertising | session | leitura | Apps Script → Sheets | Pendente |
| apiAdminAdvertising | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminActivateAdvertising | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminSaveAdPlan | admin | escrita | Apps Script → Sheets | Pendente |
| apiConfirmAdImpression | session | escrita | Apps Script → Sheets | Pendente |
| apiConfirmAdView | session | escrita | Apps Script → Sheets | Pendente |
| apiGetProfessionalAnnouncements | session | leitura | Apps Script → Sheets | Pendente |
| apiGetProfessionalAnnouncement | session | leitura | Apps Script → Sheets | Pendente |
| apiMarkAnnouncementRead | session | escrita | Apps Script → Sheets | Pendente |
| apiAdminAnnouncements | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminAnnouncement | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminAnnouncementRecipients | admin | leitura | Apps Script → Sheets | Pendente |
| apiAdminSaveAnnouncement | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminPublishAnnouncement | admin | escrita | Apps Script → Sheets | Pendente |
| apiAdminCloseAnnouncement | admin | escrita | Apps Script → Sheets | Pendente |

Além das RPCs, `/api/v1/bootstrap` chama `apiGetBootstrap`; `/api/v1/session` e `/api/v1/health` são locais ao Worker.

## Implementado localmente

- `migrations/0001_core.sql` e `0002_appointment_states.sql`: base inicial para identidade, sessões, profissionais, serviços, horário, exceções, agendamentos, idempotência, outbox e configurações. Não cobre todas as 29 abas.
- `wrangler.d1.local.jsonc`: D1 isolado para desenvolvimento local, com ID fictício. Não vincula a produção.
- Defaults: fuso America/Sao_Paulo, 45 dias de antecedência, nome Agenda de Cortes; lista de espera e fidelidade desligadas.
- Nenhuma conta ou histórico da planilha foi importado.

## Bloqueios para a migração completa

- Portar e testar as 133 operações, autenticação, TOTP, autorização, limites compartilhados, todos os domínios, jobs e integrações externas.
- Completar schema, contratos, índices, fixtures e testes de concorrência com D1 real; mapear cada operação a tabelas, cache e efeitos externos.
- Trocar o roteador apenas depois da cobertura integral. Fallback automático ao Sheets após o corte é proibido.
- Medir carga, custos e quotas reais; nenhuma métrica de produção foi coletada.

## Verificação e comandos

- Local: `npx wrangler d1 migrations apply agenda-d1-local --local --config wrangler.d1.local.jsonc`.
- Local: `npx wrangler d1 execute agenda-d1-local --local --config wrangler.d1.local.jsonc --command "SELECT name FROM sqlite_master ORDER BY name"`.
- Wrangler/D1 recusou `PRAGMA integrity_check` com `SQLITE_AUTH`; essa checagem não foi validada.
- Não executar `--remote`, criar D1 remoto ou publicar antes da conclusão e autorização expressa.

## Publicação e reversão

Na publicação autorizada: criar banco vazio; aplicar migrações; configurar binding e segredos por canal protegido; provisionar o primeiro Superadmin sem senha fixa e com TOTP; validar todos os módulos; publicar Worker e PWA compatíveis; desligar triggers legados; monitorar D1. Contas de teste antigas não existirão. Antes de dados novos, reversão de código pode ser avaliada; depois de escritas no D1, manter o D1 como fonte e corrigir o código, sem retornar ao Sheets desatualizado.

Backup: exportar D1 para armazenamento privado e testar restauração em banco separado antes do corte. Nunca versionar exportações com dados pessoais.

## Quotas de referência

Cloudflare Free: 5 milhões de linhas lidas/dia, 100 mil escritas/dia, 500 MB/banco e 50 consultas por invocação. Confirmar novamente antes da publicação. Sem telemetria remota, alertas de 70/85/95% e projeções de 100–5.000 usuários/dia permanecem pendentes.
