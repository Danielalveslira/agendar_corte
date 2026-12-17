# Lista de espera, gestão de clientes e fidelidade

Este documento descreve as três funções entregues em conjunto, as regras de negócio, o desenho técnico, as medições, os testes e o plano de homologação/publicação/reversão.

> **Estado da entrega.** Tudo está commitado na branch `limpeza-cloudflare`. **Nada foi publicado**: nenhum push, merge, deploy do Worker ou colagem no Apps Script. Nenhuma planilha real, e-mail real ou credencial foi usada. As validações foram feitas por testes automáticos, build, ensaio de publicação (`--dry-run`) e geração do pacote. **Não houve** validação em produção, em aparelhos reais, no Safari/iOS nem em Smart TV.

## 1. Visão geral

| Função | Para quem | Resumo |
|---|---|---|
| Lista de espera inteligente | Cliente | “Avise-me quando surgir uma vaga”. Nunca reserva horário: apenas avisa (e-mail pela fila de notificações já existente). O cliente decide e agenda normalmente. |
| Gestão de clientes | Profissional | Painel somente leitura com os clientes do próprio profissional: cartões Total / Recorrentes / Sem retorno recente, filtros, busca, paginação no servidor, detalhe (Resumo, Histórico, Próximo atendimento, Fidelidade). |
| Programa de fidelidade | Profissional e cliente | Cartão por profissional; a cada N atendimentos concluídos o cliente ganha um desconto percentual (recompensa), usado no recebimento de um atendimento futuro. |

Módulos **Lista de espera** e **Fidelidade** vêm **desligados** (configuração global do superadmin). A **Gestão de clientes** é sempre ativa e somente leitura.

## 2. Regras de negócio

### 2.1 Lista de espera
- Só usuários com papel `client` pedem aviso. Janela: até `horizon_days` à frente (padrão 7, máx. 14), por serviço, intervalo de datas e período (manhã/tarde/noite/qualquer).
- Máximo de solicitações ativas por cliente: 5 (ajustável 1–10). Duplicada (mesmo profissional/serviço/janela/período) → `WAITLIST_EXISTS`. Acima do limite → `WAITLIST_LIMIT`.
- Se já existe horário compatível no momento do pedido, **não cria** a solicitação: devolve os horários (`created:false, available`).
- **Detecção de vaga:** o cancelamento/remarcação grava, **na mesma escrita da linha do agendamento**, uma entrada na coluna `waitlist_journal`. O drenador (`Waitlist.drain()`, chamado pelo worker de notificações e pela manutenção diária) lê essas entradas, **revalida** a disponibilidade no momento do envio e só então enfileira o aviso. Eventos com mais de 24 h são descartados.
- Controles contra excesso de aviso: lote de 3 clientes por vaga liberada (1–10), intervalo (cooldown) de 60 min entre avisos da mesma solicitação (15–1440), no máximo 3 avisos por solicitação (1–10). Quando o cliente agenda um horário compatível, a solicitação é fechada (`onBooked`).
- Cancelar/consultar as próprias solicitações é permitido mesmo com o módulo desligado.
- O aviso depende do tipo de notificação `waitlist_slot` (desligado por padrão, opt-in) **e** do módulo global de notificações.

### 2.2 Gestão de clientes
- Escopo: **o profissional** (`user_id`), não o estabelecimento. “Cliente” = usuário com ao menos um agendamento (`client_user_id`) na agenda do profissional. Agendamentos legados sem `client_user_id` não viram cliente.
- Classificação (calculada no servidor, janela escolhida entre 7, 15, 30, 60, 90, 180 e 365 dias; padrão 30): **Recorrente** = 2 ou mais atendimentos concluídos; **Sem retorno recente** = ao menos 1 concluído e o último foi antes do início da janela; **Novo** = primeiro atendimento concluído dentro da janela. Filtros: todos, novos, recorrentes, sem retorno, sem concluído, com próximo atendimento.
- Paginação no servidor (20 ou 50), busca por nome com atraso de 300 ms, filtros que sobrevivem à navegação detalhe → lista. Fotos não são expostas. Sem exportação e sem ações de marketing.

### 2.3 Fidelidade
- Programa por profissional: `target` (2–30 atendimentos), `discount_percent` (1–100), `validity_days` (1–365), serviços participantes (≤ 50), status ativo/pausado. Cada alteração cria uma nova revisão.
- **Um crédito por atendimento concluído**, determinístico: o id do crédito é `lye_<digest>` do atendimento (repetir o processamento não duplica). O progresso do cartão é **derivado do livro de eventos**, nunca de um contador editável.
- **Sem crédito retroativo:** só contam atendimentos concluídos depois da ativação (intervalos ativos vêm das revisões do programa).
- **Uma recompensa por ciclo**, com **snapshot** das regras (percentual, serviços, validade) no início do ciclo. Id `lyr_<digest>`.
- **Resgate** = registro separado e auditável (valores em centavos: original, desconto, final), exige atendimento concluído do mesmo cliente e escopo, um benefício por atendimento, feito **antes** do pagamento. `Payments.record` rejeita valor divergente (`BENEFIT_AMOUNT_MISMATCH`) e benefício repetido (`BENEFIT_ALREADY_APPLIED`).
- Vencimento por `validity_days`; recompensas vencidas ficam registradas, não são apagadas.
- **Correção/estorno:** `apiAdminLoyaltyCorrect` (superadmin, com reautenticação e operationId) cria evento **compensatório** (nunca apaga). Resgate corrigido fica `needs_review` — **não há cobrança automática**.
- O desconto é um **registro** no recebimento do profissional; **não altera** pagamentos de assinatura da plataforma.

## 3. Definições das métricas (Superadmin → Configurações → Lista de espera e fidelidade; Insights)

Calculadas no servidor, sem dados pessoais.

| Métrica | Definição |
|---|---|
| Solicitações criadas | Pedidos de lista de espera criados no período. |
| Ativas agora | Abertas e dentro da janela. |
| Atendidas | Solicitações cujo cliente agendou horário compatível. |
| Atendidas após aviso | Atendidas em que ao menos um aviso foi gerado **antes** do agendamento (`fulfilled_after_notice`). Correlação, não causalidade. |
| Avisos gerados / enviados / falhas / não enviados | Itens da fila do tipo `waitlist_slot`; “enviado” = aceito pelo provedor, sem garantia de chegada. |
| Vagas aguardando processamento | Entradas de `waitlist_journal` ainda não drenadas; deve voltar a zero em minutos. |
| Programas ativos / total | Programas de fidelidade (última revisão) ativos / configurados. |
| Créditos concedidos | Eventos de crédito no período. |
| Recompensas emitidas / usadas / disponíveis / vencidas | Por data do evento; “disponíveis” = agora e ainda válidas; “vencidas” = acumulado. |
| Desconto registrado | Soma de `discount_cents` dos resgates no período (registro, não cobrança). |

Diagnóstico (somente leitura): vagas pendentes, créditos/recompensas/resgates sem evento e falhas de aviso — para conferência com a reconciliação diária.

## 4. Desenho técnico

### 4.1 Esquema (aditivo; `db_init_v28`)
- `APPOINTMENTS`: nova **última** coluna `waitlist_journal` (a coluna `notify_journal` passou a penúltima).
- Novas abas: `WAITLIST`, `LOYALTY_PROGRAMS`, `LOYALTY_EVENTS`, `LOYALTY_REWARDS` (colunas em `Database.gs`).
- A inicialização é idempotente (`ensureInitialized`, chave `db_init_v28`): cria abas/colunas que faltam e não toca em dados existentes. **Sem migração de dados reais.**
- Configuração global: ScriptProperties `ENGAGEMENT_CONFIG_V1` (padrão desligado; dado corrompido cai em desligado), com revisão otimista, `operationId` idempotente e trilha em `AdminAudit`.

### 4.2 Módulos de backend
`Engagement.gs` (config global, features, métricas, diagnóstico), `Waitlist.gs`, `Loyalty.gs`, `ProClients.gs`. Ganchos no ciclo de vida do agendamento protegidos por `typeof X !== 'undefined'`. Notificações pelo padrão outbox já existente (`recordIntent` → `reconcile` → `runWorker`); `Waitlist.drain()` e `Loyalty.drain()` rodam a cada ciclo do worker e na manutenção diária. **Nenhum gatilho (trigger) novo.**

### 4.3 Endpoints (19 novas operações; total 131)
Leitura: `apiGetEngagementFeatures`, `apiGetMyWaitlist`, `apiGetMyLoyalty`, `apiGetProWaitlist`, `apiGetProClients`, `apiGetProClientDetail`, `apiGetProClientHistory`, `apiGetLoyaltyProgram`, `apiGetLoyaltyClients`, `apiGetLoyaltyRewardsForAppointment`, `apiAdminEngagementOverview`, `apiAdminEngagementDiagnostics`.
Escrita: `apiCreateWaitlist`, `apiUpdateWaitlist`, `apiCancelWaitlist`, `apiSaveLoyaltyProgram`, `apiRedeemLoyaltyReward`, `apiAdminEngagementSave`, `apiAdminLoyaltyCorrect`.
O manifesto (`scripts/api-manifest.mjs`) gera `worker/operations.generated.mjs` e `ApiOperations.gs`; `--check` está em dia.

### 4.4 Frontend (carregamento sob demanda)
- Cliente: chunk `engage` (lista de espera e cartões de fidelidade) — **só** ao abrir; `waitCta` na agenda quando o dia está cheio e o recurso está ligado; entradas em Perfil. A tela inicial **não** faz requisições novas; `getEngagementFeatures` (cache 5 min) só é lida em Agenda/Perfil.
- Profissional: chunk `proeng` (Clientes, Fidelidade, Lista de espera, bloco de recompensa na conclusão). Rotas locais, sem cache administrativo. “Clientes” em Mais (sempre); “Fidelidade” só com módulo ligado; “Lista de espera” no rodapé da Agenda só com módulo ligado.
- Superadmin: tela “Lista de espera e fidelidade” (módulos, limites, indicadores, diagnóstico), aba “Espera e fidelidade” na Central Individual, bloco em Insights, tipos de e-mail novos em Notificações, categoria “engagement” na Auditoria.

## 5. Arquivos alterados

- Backend (commit `ad425cb`): `Engagement.gs`, `Waitlist.gs`, `Loyalty.gs`, `ProClients.gs` (novos); `Database.gs`, `Cache.gs`, `Appointments.gs`, `Payments.gs`, `Notifications.gs`, `EmailTemplates.gs`, `AdminAudit.gs`, `PlatformAdmin.gs`, `Code.gs`, `ApiOperations.gs`, `scripts/api-manifest.mjs`, `worker/operations.generated.mjs`.
- Testes (commit `96495ce`): `tests/waitlist.test.js`, `tests/pro-clients.test.js`, `tests/loyalty.test.js`, `tests/engagement-admin.test.js`, `tests/helpers/engagement-world.js`, ajustes de expectativa em `announcements-*`, `email-redesign`, `notifications-security-ops`.
- Frontend/interface (commits seguintes): `ComponentsEngage.html`, `StylesEngage.html`, `ProEngage.html`, `StylesProEngage.html`, `Components.html`, `ClientServices.html`, `Scripts.html`, `Index.html`, `ProPanel.html`, `ProController.html`, `SuperadminClient.html`, `SuperadminPeople.html`, `scripts/build.mjs`, `scripts/medir-pacote.mjs`; testes `tests/engage-client.test.js`, `tests/pro-engage-ui.test.js`, `tests/engagement-superadmin-client.test.js`, `tests/notifications-superadmin-client.test.js` (expectativas).

## 6. Resultados exatos de validação

Executados nesta máquina (Windows, Node local):

| Verificação | Resultado |
|---|---|
| `npm test` | **819 testes, 819 aprovados, 0 falhas** (execução final, já com `engagement-superadmin-client.test.js`). |
| `node --test tests/engagement-superadmin-client.test.js` | 6 aprovados, 0 falhas (EU01–EU06). |
| Testes novos por arquivo | waitlist 29, pro-clients 14, loyalty 27, engagement-admin 10, engage-client 7, pro-engage-ui 12 — todos aprovados. |
| `node scripts/api-manifest.mjs --check` | Em dia (131 operações). |
| `npm run build` | OK (minificado com esbuild). |
| `npm run deploy:dry-run` | OK: 60 arquivos de assets, 45,54 KiB (gzip 9,21 KiB), `--dry-run` sem publicar. |
| `npm run pacote:apps-script` | OK: 91 arquivos (57 `.gs` + 34 `.html`), versão `69a73e7236`; `pacotes/` não é versionado. |
| `npm run test:browser` | Ver seção 6.1. |

O número total muda a cada alteração — rode o comando e leia a saída.

### 6.1 Testes de navegador
Veja a seção 11.

## 7. Desempenho — antes × depois

Base: commit `3f16db9` (antes das funções) × estado atual, ambos construídos e minificados com o mesmo esbuild; medido por `node scripts/medir-pacote.mjs`. São **tamanhos de pacote (laboratório)**, não métricas de usuários reais.

| Grupo | Antes (bruto / gzip / brotli) | Depois (bruto / gzip / brotli) | Variação bruta |
|---|---|---|---|
| Cliente (inicial) | 216,4 / 64,9 / 56,8 KB | 222,4 / 66,5 / 58,2 KB | **+6,0 KB (+2,8 %)**; gzip +1,6 KB |
| Cliente adiado: painel profissional | 229,9 / 68,8 / 60,8 KB | 232,3 / 69,5 / 61,5 KB | +2,4 KB |
| Cliente adiado: lista de espera e fidelidade (novo) | — | 9,9 / 3,6 / 3,2 KB | só ao abrir |
| Cliente adiado: Clientes e Fidelidade do painel (novo) | — | 31,9 / 10,0 / 8,9 KB | só ao abrir |
| Superadmin (antes do login) | 17,3 / 7,4 / 6,2 KB | 17,5 / 7,4 / 6,2 KB | +0,2 KB |
| Superadmin adiado: painel após o login | 153,4 / 46,3 / 39,5 KB | 161,9 / 48,7 / 41,5 KB | +8,5 KB |
| Superadmin adiado: Usuários e Avaliações | 32,2 / 10,1 / 8,9 KB | 34,3 / 10,8 / 9,5 KB | +2,1 KB |
| TV | 43,3 / 17,3 / 15,3 KB | 43,5 / 17,3 / 15,4 KB | +0,2 KB |

Leitura honesta: o pacote **inicial do cliente cresceu 6 KB** (o gancho do botão na Agenda, as entradas do Perfil e o controlador mínimo precisam estar no pacote inicial); o grosso do código (≈ 42 KB) ficou em módulos adiados. A tela inicial não ganhou requisições. Não houve medição de LCP/INP de usuários reais.

Custo no servidor (simulado, sem planilha real): o cancelamento acrescenta **uma coluna na mesma escrita** da linha do agendamento (sem escrita extra); a leitura de “features” é cacheada por 5 min (`engagement_features_v1`).

## 8. Testes de escala (simulados em memória, `MEASURE=1`)

Não equivalem a uma planilha real do Google (latência de API não é simulada); mostram o custo de CPU/dados dos algoritmos.

| Cenário | Resultado |
|---|---|
| Fidelidade, 1.000 eventos | lista 25 ms (7.835 bytes), cartão 9 ms (534 bytes) |
| Fidelidade, 10.000 eventos | lista 164 ms (7.884 bytes), cartão 62 ms (534 bytes) |
| Fidelidade, 50.000 eventos | lista 1.084 ms (7.932 bytes), cartão 322 ms (534 bytes) |
| Clientes, 50.000 atendimentos → 10.000 clientes | 1.387 ms, resposta de 9.351 bytes (uma página) |

A resposta é paginada: o tamanho da resposta **não cresce** com o volume. O tempo cresce de forma aproximadamente linear. A lista de espera **não** tem teste de escala dedicado (a drenagem é limitada a 40 entradas por execução e 6 por linha de agendamento).

## 9. Riscos, decisões e limites

Decisões sem orientação explícita (escolhidas e documentadas):

1. Escopo é o **profissional**, não o estabelecimento.
2. Agendamentos legados sem `client_user_id` não entram em Clientes.
3. Módulos de lista de espera e fidelidade e os dois tipos de e-mail novos nascem **desligados**.
4. Cancelar/consultar lista de espera é permitido com o módulo desligado; Clientes é sempre ativo.
5. Estorno que revoga recompensa disponível **fecha o ciclo**: o próximo atendimento concluído abre o ciclo seguinte e o cliente perde os créditos restantes daquele ciclo.
6. Recompensa já resgatada e depois corrigida fica `needs_review`; **não há cobrança automática**.
7. Não há tela para `apiAdminLoyaltyCorrect`: é procedimento de dono/API (ver 10.4).
8. O aviso de recompensa é enfileirado por `Loyalty.drain()` a cada ciclo do worker (não apenas na manutenção diária).

Limites e riscos:
- Sem validação em planilha/Apps Script reais, produção, aparelhos, Safari/iOS ou Smart TV.
- Quotas: avisos usam a cota de e-mail do Apps Script já controlada pela fila; com lotes de 3 e cooldown de 60 min o consumo é limitado, mas um evento grande de cancelamentos pode atrasar avisos (a fila preserva a ordem e não perde itens).
- A lista de espera é “melhor esforço”: a vaga pode ser tomada por outra pessoa entre o aviso e o agendamento (o aviso não reserva).
- “Atendidas após aviso” é correlação.
- `LEGACY_WEB_ACCESS` permanece como estava; o bootstrap de administrador não deve ser reexecutado.

## 10. Plano de homologação, publicação e reversão

> **Ordem obrigatória: Apps Script primeiro, Worker depois.** Publicar a partir do computador pessoal (o computador da empresa é apenas espelho). A integração GitHub–Cloudflare pode publicar a `main`: **não faça merge** antes de concluir a homologação.

### 10.1 Homologação (planilha de teste, nunca a real)
1. Gerar o pacote: `npm run pacote:apps-script`; colar/atualizar no projeto **de teste** do Apps Script, mantendo o mesmo ID de implantação do projeto real quando for a vez dele.
2. Rodar `diagnosticarInstalacao`; conferir que a chave `db_init_v28` criou abas `WAITLIST`, `LOYALTY_*` e a coluna `waitlist_journal`.
3. No Superadmin → Configurações → Lista de espera e fidelidade: ligar os módulos **só na homologação**; em Notificações ligar os tipos “Vaga disponível” e “Recompensa de fidelidade” apenas com destinatários de teste.
4. Roteiro: cliente pede aviso → profissional cancela horário → aviso chega → cliente agenda; profissional cria programa → conclui N atendimentos → recompensa → resgate no recebimento (valor com desconto); conferir Clientes (cartões, busca, paginação, detalhe); conferir Insights e Auditoria.
5. Executar “Executar diagnóstico” e confirmar zeros.

### 10.2 Publicação
1. Apps Script (mesmo ID de implantação; sem criar nova implantação).
2. `npm run verificar -- --dry-run` e, então, publicar o Worker conforme `docs/GUIA_PUBLICACAO_PRODUCAO.md`.
3. Módulos continuam **desligados**; ligar depois, gradualmente, pelo Superadmin.

### 10.3 Reversão
- **Imediata e sem perda de dados:** desligar os módulos no Superadmin (esconde os recursos; solicitações, créditos e recompensas são preservados). Desligar os tipos de e-mail novos interrompe os avisos.
- **Código:** reverter o Worker para a versão anterior (ver `docs/ROLLBACK.md`) e recolar o pacote anterior do Apps Script. As abas/colunas novas são aditivas: o código antigo as ignora (a coluna `waitlist_journal` é a última e não desloca as demais). **Não apague** as abas novas.
- Rollback de configuração: a revisão anterior fica na trilha de `AdminAudit`.

### 10.4 Procedimentos para execução posterior (autorizada)
- **Esquema:** automático e idempotente na primeira chamada após colar o pacote (`ensureInitialized`).
- **Gatilho:** nenhum novo; a lista de espera e a fidelidade usam o gatilho do worker de notificações já instalado.
- **Correção de fidelidade:** `apiAdminLoyaltyCorrect(token, adminToken, operationId, appointmentId, reason)` — exige superadmin com reautenticação; idempotente por `operationId`; cria evento compensatório.

## 11. Testes de navegador (registro)

`npm run test:browser` (Chrome/Edge local via playwright-core, 407 testes) foi executado duas vezes:

1. **Primeira execução:** 402 aprovados, 5 falhas.
   - `NB02` (notificações do Superadmin): esperava 10 interruptores e o payload sem os 2 tipos novos. Expectativa atualizada para 12 interruptores e os tipos `waitlist_slot`/`loyalty_reward` (consequência direta e esperada da feature; nada foi relaxado). Passa.
   - `P14` (logout do cliente): **regressão real introduzida por esta entrega e corrigida.** A primeira leitura de “recursos” no Perfil repintava a tela mesmo sem nenhum recurso ligado, e a troca do DOM fazia o clique em “Sair da conta” se perder. Corrigido em `Scripts.html` (só repinta se o conjunto de recursos mudou em relação a “nenhum ligado”). Passa.
   - `P16` e `superadmin sections fit the viewport (375/390px)`: estouraram o tempo por travamento do ambiente (durações de horas no relatório). Repetidos isoladamente: passam (16/16 e P16 ok).
2. **Segunda execução (após a correção):** 403 aprovados, **4 falhas**, todas em `tests/browser/activation-center.browser.js` (central de ativação do profissional).
   - **Não são causadas por esta entrega:** os mesmos 4 testes falham no commit anterior às mudanças de interface (verificado em uma cópia limpa do `HEAD`). A causa provável é dependente do horário: o teste calcula datas em UTC (`toISOString`) enquanto o app usa o fuso local (UTC-3), então ele diverge entre 21h e 0h locais (a execução foi feita às ~21h40). **Não foi reexecutado fora dessa faixa de horário**; deve ser reexecutado de manhã/tarde para confirmar. Os testes não foram alterados nem desativados.

**Não executado:** teste manual em aparelhos reais, Safari/iOS e Smart TV; verificação visual por captura de tela das novas telas (as verificações de overflow/contraste automáticas do Superadmin e do painel passaram, mas não há captura de evidência visual das telas novas).
