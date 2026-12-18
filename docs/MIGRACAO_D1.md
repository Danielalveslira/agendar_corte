# Migração Cloudflare D1 — inventário e estado

> Estado: **incompleta; não publicar**. Gerado a partir do manifesto e de `Database.gs`.

## Autenticação D1 — investigação de compatibilidade

`migrations/0003_identity.sql` adicionou campos de perfil, bloqueio e papel, desafios de conta e material MFA. Foi aplicada somente ao D1 local. `worker/d1/crypto.mjs` implementa PBKDF2-HMAC-SHA256 com 600.000 iterações e salt individual, além de digest para tokens. Nenhuma rota de autenticação foi ligada ao D1.

Medição local em Node 24: 186 ms para derivar e 121 ms para verificar uma senha. São tempos de parede, não CPU de produção. O Workers Free permite 10 ms de CPU por requisição; falta medir a implementação Web Crypto no runtime e demonstrar que a autenticação segura cabe no limite. Não se reduziu o custo da derivação para mascarar esse risco. O restante da autenticação, inclusive e-mail, sessão, Superadmin e TOTP, permanece bloqueado para publicação.

Branch auditada: limpeza-cloudflare; base: 229127b. 133 operações RPC e 29 abas.

## Arquitetura

Atual: PWA → Worker BFF → Apps Script → Sheets. Alvo: PWA → Worker → D1. O Worker publicado continua no fluxo atual. O modo `DATA_BACKEND=d1` é local e recusa operações ainda não portadas; não faz fallback para Sheets.

## Abas persistentes

USERS, BUSINESS_HOURS, SCHEDULE_EXCEPTIONS, APPOINTMENTS, SERVICES, SERVICE_CATEGORIES, PAYMENTS, PLATFORM_CONTRACTS, PLATFORM_PAYMENTS, ADMIN_AUDIT, ADMIN_OPERATIONS, PLATFORM_SNAPSHOTS, REVIEWS, REVIEW_CHANGES, AD_PLANS, AD_CAMPAIGNS, AD_EVENTS, AI_USAGE_BATCHES, CAPACITY_HISTORY, PROFESSIONAL_SETTINGS, ANNOUNCEMENTS, ANNOUNCEMENT_TARGETS, ANNOUNCEMENT_READS, NOTIFICATION_QUEUE, WAITLIST, LOYALTY_PROGRAMS, LOYALTY_EVENTS, LOYALTY_REWARDS, SETTINGS.

Colunas completas e sua ordem estão em `Database.gs:SCHEMA`; esta lista é extraída automaticamente e não inventaria fórmulas externas à aplicação.

## Matriz de operações

| Operação | Área | Tipo | Responsável atual | D1 |
|---|---|---|---|---|
| apiGetBootstrap | public | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetSessionBoot | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetAppBoot | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetMonthAvailability | public | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetPublicDaySlots | public | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetNextAvailable | public | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiCreateAppointment | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetMyActiveAppointment | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiCancelMyAppointment | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiRescheduleMyAppointment | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetRescheduleMonth | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetRescheduleDaySlots | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetPublicCatalog | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetPlatformRevisions | public | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiSelectProfessional | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAskAiAssistant | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiEndConversation | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetTvDashboardData | public | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetTvSettings | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiSaveTvSettings | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiRotateTvKey | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiRegister | public | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiVerifyEmail | public | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiResendVerification | public | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiLogin | public | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiLogout | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiRequestPasswordReset | public | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiConfirmPasswordReset | public | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetAdminBoot | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetAdminDayAgenda | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiUpdateAppointmentStatus | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetAppointmentHistory | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetPaymentsToRecord | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetExpiredAppointments | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetScheduleConfig | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiSaveBusinessHours | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiSaveBusinessDays | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAddScheduleException | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiDeleteScheduleException | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiUpdateProfile | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiUpdateClientProfile | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiSaveRules | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiSaveServices | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiSaveService | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiArchiveService | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiMoveService | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetEstablishment | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiInviteProfessional | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiJoinEstablishment | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiSetBookingVisibility | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetAnalytics | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAskAnalytics | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiRecordPayment | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetEngagementFeatures | public | leitura | Apps Script → Sheets | PARTIAL (D1 local) |
| apiCreateWaitlist | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiUpdateWaitlist | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiCancelWaitlist | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetMyWaitlist | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetMyLoyalty | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetProWaitlist | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetProClients | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetProClientDetail | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetProClientHistory | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetLoyaltyProgram | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiSaveLoyaltyProgram | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetLoyaltyClients | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetLoyaltyRewardsForAppointment | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiRedeemLoyaltyReward | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiLookupCep | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiImproveProfileBio | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminLogin | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminReauth | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminLogout | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminOverview | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminAccounts | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminUserSummary | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminUserSection | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminDetail | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminFinancial | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminAudit | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminInsights | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminAskAI | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminSettings | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminEngagementOverview | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminEngagementDiagnostics | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminEngagementSave | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminLoyaltyPreview | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminLoyaltyDetail | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminLoyaltyCorrect | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminDiagnostics | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminNotificationsOverview | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminNotificationsSave | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminNotificationsHistory | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminNotificationsIssues | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminNotificationsReprocess | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminNotificationsPreview | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminNotificationsTest | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminRunMaintenance | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminAiUsage | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminSaveAiConfig | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminMutate | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminGetOperation | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetCommercialStatus | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetSubscriptionHistory | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetCommercialOffer | public | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiResubmitProfessionalRegistration | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetProfessionalReviews | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetPublicReviews | public | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiWithdrawReviewConsent | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetMyReviewOverview | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetMyReviews | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetMyReviewDetail | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiSaveReview | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetPublicReputation | public | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminModerateReview | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminReviews | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiReportReview | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminReviewHistory | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetAdvertising | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminAdvertising | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminActivateAdvertising | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminSaveAdPlan | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiConfirmAdImpression | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiConfirmAdView | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiGetProfessionalAnnouncements | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiGetProfessionalAnnouncement | session | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiMarkAnnouncementRead | session | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminAnnouncements | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminAnnouncement | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminAnnouncementRecipients | admin | leitura | Apps Script → Sheets | LEGACY_GAS |
| apiAdminSaveAnnouncement | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminPublishAnnouncement | admin | escrita | Apps Script → Sheets | LEGACY_GAS |
| apiAdminCloseAnnouncement | admin | escrita | Apps Script → Sheets | LEGACY_GAS |

Além das RPCs, `/api/v1/bootstrap` chama `apiGetBootstrap`; `/api/v1/session` e `/api/v1/health` são locais ao Worker.

## Implementado localmente

- `migrations/0001_core.sql` e `0002_appointment_states.sql`: base inicial para identidade, sessões, profissionais, serviços, horário, exceções, agendamentos, idempotência, outbox e configurações. Não cobre todas as 29 abas.
- `wrangler.d1.local.jsonc`: D1 isolado para desenvolvimento local, com ID fictício. Não vincula a produção.
- Defaults: fuso America/Sao_Paulo, 45 dias de antecedência, nome Agenda de Cortes; lista de espera e fidelidade desligadas.
- `apiGetEngagementFeatures` possui handler D1 local ligado ao roteador. O smoke HTTP com Wrangler local passou, mas a cobertura de regressão e a integração com os demais módulos ainda faltam; classificação PARTIAL.
- Nenhuma conta ou histórico da planilha foi importado.

## Bloqueios para a migração completa

- Portar e testar as 133 operações, autenticação, TOTP, autorização, limites compartilhados, todos os domínios, jobs e integrações externas.
- Completar schema, contratos, índices, fixtures e testes de concorrência com D1 real; mapear cada operação a tabelas, cache e efeitos externos.
- Trocar o roteador apenas depois da cobertura integral. Fallback automático ao Sheets após o corte é proibido.
- Medir carga, custos e quotas reais; nenhuma métrica de produção foi coletada.

## Verificação e comandos

- Local: `npx wrangler d1 migrations apply agenda-d1-local --local --config wrangler.d1.local.jsonc`.
- Local: iniciar `wrangler dev` com `wrangler.d1.local.jsonc` e um segredo CSRF sintético; executar `node scripts/d1-smoke.mjs`. Esse teste exige o Worker local na porta 8791.
- Local: `npx wrangler d1 execute agenda-d1-local --local --config wrangler.d1.local.jsonc --command "SELECT name FROM sqlite_master ORDER BY name"`.
- `PRAGMA quick_check` retornou `ok` no Wrangler local. `PRAGMA integrity_check` foi recusado com `SQLITE_AUTH`; usar `quick_check` e `foreign_key_check`.
- Não executar `--remote`, criar D1 remoto ou publicar antes da conclusão e autorização expressa.

## Publicação e reversão

Na publicação autorizada: criar banco vazio; aplicar migrações; configurar binding e segredos por canal protegido; provisionar o primeiro Superadmin sem senha fixa e com TOTP; validar todos os módulos; publicar Worker e PWA compatíveis; desligar triggers legados; monitorar D1. Contas de teste antigas não existirão. Antes de dados novos, reversão de código pode ser avaliada; depois de escritas no D1, manter o D1 como fonte e corrigir o código, sem retornar ao Sheets desatualizado.

Backup: exportar D1 para armazenamento privado e testar restauração em banco separado antes do corte. Nunca versionar exportações com dados pessoais.

## Quotas de referência

Cloudflare Free: 5 milhões de linhas lidas/dia, 100 mil escritas/dia, 500 MB/banco e 50 consultas por invocação. Confirmar novamente antes da publicação. Sem telemetria remota, alertas de 70/85/95% e projeções de 100–5.000 usuários/dia permanecem pendentes.
