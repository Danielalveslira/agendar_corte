# Lista de espera, gestão de clientes e fidelidade

Este documento descreve as três funções entregues em conjunto, as regras de negócio, o desenho técnico, as medições, os testes e o plano de homologação/publicação/reversão.

> **Estado da entrega.** Tudo está commitado na branch `limpeza-cloudflare`. **Nada foi publicado**: nenhum push, merge, deploy do Worker ou colagem no Apps Script. Nenhuma planilha real, e-mail real ou credencial foi usada. As validações foram feitas por testes automáticos (simulações em memória e Chromium local), build, ensaio de publicação (`--dry-run`) e geração do pacote. **Não houve** validação em produção, em aparelhos reais, no Safari/iOS nem em Smart TV.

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
- **Idempotência da drenagem (corrigida na rodada de escala):** o cooldown também vale entre duas vagas liberadas **no mesmo ciclo** (antes, duas vagas no mesmo ciclo podiam avisar os mesmos 3 clientes duas vezes), e uma **nova tentativa após falha parcial** (fila gravada, diário ainda não esvaziado) reconhece os avisos já gravados daquela vaga (chave do evento) e **não abre um segundo lote**; contadores perdidos na falha são recuperados.
- Cancelar/consultar as próprias solicitações é permitido mesmo com o módulo desligado.
- O aviso depende do tipo de notificação `waitlist_slot` (desligado por padrão, opt-in) **e** do módulo global de notificações.

### 2.2 Gestão de clientes
- Escopo: **o profissional** (`user_id`), não o estabelecimento. “Cliente” = usuário com ao menos um agendamento (`client_user_id`) na agenda do profissional. Agendamentos legados sem `client_user_id` não viram cliente.
- Classificação (calculada no servidor, janela escolhida entre 7, 15, 30, 60, 90, 180 e 365 dias; padrão 30): **Recorrente** = 2 ou mais atendimentos concluídos; **Sem retorno recente** = ao menos 1 concluído e o último foi antes do início da janela; **Novo** = primeiro atendimento concluído dentro da janela. Filtros: todos, novos, recorrentes, sem retorno, sem concluído, com próximo atendimento.
- Paginação no servidor (20 ou 50), busca por nome com atraso de 300 ms, filtros que sobrevivem à navegação detalhe → lista. Fotos não são expostas. Sem exportação e sem ações de marketing.

### 2.3 Fidelidade
- Programa por profissional: `target` (2–30 atendimentos), `discount_percent` (1–100), `validity_days` (1–365), serviços participantes (≤ 50), status ativo/pausado. Cada alteração cria uma nova revisão.
- **Um crédito por atendimento concluído**, determinístico: o id do crédito é `lye_<digest>` do atendimento (repetir o processamento não duplica). **Sem crédito retroativo:** só contam atendimentos concluídos depois da ativação.
- **Modelo de saldo de créditos (substitui o “fecha o ciclo” da rodada anterior).** Os créditos válidos do cliente com um profissional formam um **saldo** derivado do livro de eventos (`LOYALTY_EVENTS`), nunca de um contador editável. Cada recompensa **consome os `target` créditos válidos mais antigos** ainda livres (o id da recompensa é `lyr_<digest>` dos ids desses créditos e a linha guarda `credit_ids`). O “cartão” atual é `recompensas não revogadas + 1`; o progresso é o saldo restante. A recompensa usa as regras (percentual, serviços, validade) da revisão do crédito mais antigo que a formou; um crédito novo herda a revisão do cartão aberto.
- **Estorno compensatório (`apiAdminLoyaltyCorrect`).** O Superadmin estorna **um** crédito (evento `reversal`; nada é apagado). O efeito depende do estado:

  | Situação do crédito estornado | Efeito |
  |---|---|
  | Livre no saldo | Sai do saldo; progresso diminui em 1. |
  | Faz parte de uma recompensa **disponível** | A recompensa é **revogada** (`revoked`, nota `revoked_by_correction`, evento `reward_revoked`); **os demais créditos dela voltam ao saldo** (não se perdem) e, se o saldo ainda alcançar a meta, uma nova recompensa é emitida com as regras da revisão desses créditos. Os créditos nunca são reaproveitados por duas recompensas. |
  | Faz parte de uma recompensa **já resgatada** | A recompensa é **preservada** e marcada `needs_review` (evento `reward_review`). **Nenhuma cobrança automática**, saldo nunca negativo; a decisão do administrador fica na auditoria. |
  | Faz parte de uma recompensa **vencida** | Sem mudança na recompensa (histórico preservado); o crédito é estornado. |
  | Já estornado | Idempotente: devolve `already_reversed`/`replayed`, sem novo evento. |

  Há vários ciclos e várias recompensas no mesmo cliente: só a recompensa **ligada** ao crédito é afetada. Um novo cartão já iniciado continua válido.
- **Correção segura:** `apiAdminLoyaltyPreview` (somente leitura) calcula o impacto e devolve um `state_token`; `apiAdminLoyaltyCorrect` exige reautenticação, `operationId`, motivo (5–300 caracteres) e o `state_token` — o servidor **recalcula** na confirmação e responde `STALE_ACTION` se algo mudou desde a prévia. Reenvio da mesma operação devolve o mesmo resultado (`replayed`) e **conclui efeitos interrompidos**; reutilizar o `operationId` para outro atendimento dá `REQUEST_USED`. A auditoria (`ADMIN_AUDIT`) guarda responsável, motivo, data, antes/depois e identificador da operação. Não existe criação arbitrária de crédito: só estorno.
- **Resgate** = registro separado e auditável (valores em centavos: original, desconto, final), exige atendimento concluído do mesmo cliente e escopo, um benefício por atendimento, feito **antes** do pagamento. `Payments.record` rejeita valor divergente (`BENEFIT_AMOUNT_MISMATCH`) e benefício repetido (`BENEFIT_ALREADY_APPLIED`).
- Vencimento por `validity_days`; recompensas vencidas ficam registradas, não são apagadas. O desconto é um **registro** no recebimento do profissional; **não altera** pagamentos de assinatura da plataforma.

### 2.4 Data civil e fuso horário
- O dia do sistema é o **dia civil no fuso configurado** (`America/Sao_Paulo`, via `Utils.getTimezone()`), nunca UTC nem “−3 h” manual. `Utils.todayStr()`/`nowIso()` usam `Utilities.formatDate(..., fuso)`. Instante (UTC) e data civil são tratados separadamente.
- **Causa dos 4 testes que falhavam entre 21h e 0h (confirmada):** `tests/browser/activation-center.browser.js` calculava “hoje” com `new Date().toISOString().slice(0,10)` (data **UTC**), e o app usa a data de São Paulo; das 21h à meia-noite locais as duas diferem. Reproduzido em cópia limpa do `HEAD` antes da correção.
- Correção: o teste agora usa o dia civil de São Paulo; os simuladores de `formatDate` dos testes usam `Intl` com o fuso pedido (sem deslocamento fixo); o cliente ganhou o helper central `AgendaDate` (`today(tz)`, `addDays`) e as 11 ocorrências de “hoje” em UTC foram substituídas. `tests/civil-time.test.js` (T01–T09) usa relógio controlado: 20h59/21h00/23h59/00h00, virada de mês e de ano, ano bissexto, horário de verão histórico, janelas de Clientes, expiração de lista de espera e validade de recompensa; um teste-guarda proíbe `toISOString().slice(0,10)` nas fontes do cliente.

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
- Novas abas: `WAITLIST`, `LOYALTY_PROGRAMS`, `LOYALTY_EVENTS`, `LOYALTY_REWARDS` (colunas em `Database.gs`). Ajustes aditivos desta rodada, ainda dentro de `db_init_v28` (que **nunca foi implantado**; a produção está em `v27`): `LOYALTY_REWARDS.credit_ids` (última coluna) e `WAITLIST` com `id, client_user_id, status` nas três primeiras colunas (permite a leitura seletiva).
- A inicialização é idempotente (`ensureInitialized`, chave `db_init_v28`): cria abas/colunas que faltam e não toca em dados existentes. **Sem migração de dados reais.**
- Configuração global: ScriptProperties `ENGAGEMENT_CONFIG_V1` (padrão desligado; dado corrompido cai em desligado), com revisão otimista, `operationId` idempotente e trilha em `AdminAudit`.

### 4.2 Módulos de backend
`Engagement.gs` (config global, features, métricas, diagnóstico), `Waitlist.gs`, `Loyalty.gs`, `ProClients.gs`. Ganchos no ciclo de vida do agendamento protegidos por `typeof X !== 'undefined'`. Notificações pelo padrão outbox já existente (`recordIntent` → `reconcile` → `runWorker`); `Waitlist.drain()` e `Loyalty.drain()` rodam a cada ciclo do worker e na manutenção diária. **Nenhum gatilho (trigger) novo.**

### 4.3 Endpoints (21 novas operações; total 133)
Leitura: `apiGetEngagementFeatures`, `apiGetMyWaitlist`, `apiGetMyLoyalty`, `apiGetProWaitlist`, `apiGetProClients`, `apiGetProClientDetail`, `apiGetProClientHistory`, `apiGetLoyaltyProgram`, `apiGetLoyaltyClients`, `apiGetLoyaltyRewardsForAppointment`, `apiAdminEngagementOverview`, `apiAdminEngagementDiagnostics`.
Leitura do Superadmin (novas): `apiAdminLoyaltyPreview` (prévia de impacto, somente leitura) e `apiAdminLoyaltyDetail` (Central Individual, paginada no servidor).
Escrita: `apiCreateWaitlist`, `apiUpdateWaitlist`, `apiCancelWaitlist`, `apiSaveLoyaltyProgram`, `apiRedeemLoyaltyReward`, `apiAdminEngagementSave`, `apiAdminLoyaltyCorrect(token, adminToken, operationId, appointmentId, reason, expectedState)`.
O manifesto (`scripts/api-manifest.mjs`) gera `worker/operations.generated.mjs` e `ApiOperations.gs`; `--check` está em dia.

### 4.4 Frontend (carregamento sob demanda)
- Cliente: chunk `engage` (lista de espera e cartões de fidelidade) — **só** ao abrir; `waitCta` na agenda quando o dia está cheio e o recurso está ligado; entradas em Perfil. A tela inicial **não** faz requisições novas; `getEngagementFeatures` (cache 5 min) só é lida em Agenda/Perfil.
- Profissional: chunk `proeng` (Clientes, Fidelidade, Lista de espera, bloco de recompensa na conclusão). Rotas locais, sem cache administrativo. “Clientes” em Mais (sempre); “Fidelidade” só com módulo ligado; “Lista de espera” no rodapé da Agenda só com módulo ligado.
- Superadmin: tela “Lista de espera e fidelidade” (módulos, limites, indicadores, diagnóstico), aba “Espera e fidelidade” na Central Individual **com o bloco Fidelidade** (escolha do profissional/estabelecimento; programa e versão; créditos válidos; progresso; recompensas disponíveis/resgatadas/vencidas/revogadas; ajustes administrativos; tabelas Créditos/Recompensas/Ajustes **compactas e paginadas no servidor**, 10 por página, sem e-mail/telefone; no celular cada linha vira um cartão com rótulos) e o **painel de correção** (atendimento, cliente/profissional, crédito original, situação atual, impacto, motivo obrigatório, confirmação explícita; em `STALE_ACTION` recarrega a prévia e exige nova confirmação), bloco em Insights, tipos de e-mail novos em Notificações, categoria “engagement” na Auditoria.

## 5. Arquivos alterados

- Backend (commit `ad425cb`): `Engagement.gs`, `Waitlist.gs`, `Loyalty.gs`, `ProClients.gs` (novos); `Database.gs`, `Cache.gs`, `Appointments.gs`, `Payments.gs`, `Notifications.gs`, `EmailTemplates.gs`, `AdminAudit.gs`, `PlatformAdmin.gs`, `Code.gs`, `ApiOperations.gs`, `scripts/api-manifest.mjs`, `worker/operations.generated.mjs`.
- Interface (commits `c3da7ea`, `ef1cad0`, `91e736e`): `ComponentsEngage.html`, `StylesEngage.html`, `ProEngage.html`, `StylesProEngage.html`, `Components.html`, `ClientServices.html`, `Scripts.html`, `Index.html`, `ProPanel.html`, `ProController.html`, `SuperadminClient.html`, `SuperadminPeople.html`, `scripts/build.mjs`, `scripts/medir-pacote.mjs`.
- **Rodada de finalização** (commits sobre `c1b80db`):
  - `b832d4d` — datas: `tests/helpers/civil-time.js`, `tests/civil-time.test.js`, ajustes em `harness.js`/`backend-world.js`, `tests/browser/activation-center.browser.js`, helper `AgendaDate` em `ClientServices.html` e substituição das datas UTC em `Scripts.html`, `Components*.html`, `ProController.html`, `ProPanel.html`.
  - `096c5bb` — fidelidade como saldo de créditos: `Loyalty.gs`, `Database.gs` (`credit_ids`), `Code.gs`, manifesto; `tests/loyalty-compensation.test.js`, ajustes em `loyalty.test.js` e `engagement-admin.test.js`.
  - `04ea5a5` — Superadmin: `SuperadminPeople.html`, `SuperadminClient.html`, `tests/superadmin-loyalty-ui.test.js`.
  - `fe191b5` — lista de espera em escala: `Waitlist.gs`, `Database.gs` (`readWhere`, colunas de `WAITLIST`), `tests/waitlist-scale.test.js`.
  - `4c77973`/`0595705` — revisão visual: correções em `ComponentsEngage.html`, `SuperadminClient.html`, `SuperadminPeople.html`, `StylesProEngage.html`; testes `tests/browser/engagement-visual.browser.js` e `engagement-superadmin.browser.js`.
  - `117c921` — manifesto: prévia e detalhe do Superadmin como leituras.
  - `5aa247c` — endurecimento pós-auditoria: `Loyalty.gs`, `Payments.gs`, `Waitlist.gs`, `Engagement.gs`, `tests/engagement-hardening.test.js`.

## 6. Resultados exatos de validação

Executados nesta máquina (Windows, Node local, Chromium local). **Resultados de laboratório e simulações em memória; nada foi validado em produção.**

| Verificação | Resultado |
|---|---|
| `npm test` | **877 testes, 877 aprovados, 0 falhas.** |
| `npm run test:browser` | **419 testes: **418 aprovados, 1 falha** — `PERF: Início móvel` (`mobile-performance`), teste de **tempo** com CPU 4× e rede 4G simulados. Ver 6.1.** |
| `node scripts/api-manifest.mjs --check` | Em dia (133 operações). |
| `npm run build` | OK (esbuild; cliente inicial 222,8 KB brutos). |
| `npm run deploy:dry-run` | OK, `--dry-run` sem publicar (45,84 KiB, gzip 9,22 KiB). |
| `npm run pacote:apps-script` | OK: 91 arquivos (57 `.gs` + 34 `.html`); `pacotes/` não é versionado. |
| `node scripts/medir-pacote.mjs` | Ver seção 7. |

O número total de testes muda a cada alteração — rode o comando e leia a saída.

### 6.1 A única falha do navegador
O teste mede a troca de abas com CPU estrangulada 4× e falhou em execuções isoladas repetidas (e passou em outras, com o mesmo código): a pior troca de aba oscilou entre 209 e 704 ms e a mediana do JavaScript entre 51 e 157 ms (limites 400 e 100 ms), enquanto a Início continua com uma única chamada (`bootstrap`). O mesmo teste, rodado **no commit anterior às três funções** (`3f16db9`) nas mesmas condições, também falhou de forma intermitente (mediana 122 ms em uma de três execuções). Conclusão: sensibilidade do teste à carga desta máquina, **não** regressão comprovada; o limite não foi alterado e o teste não foi desativado. **Deve ser reexecutado numa máquina ociosa** antes de qualquer publicação.

### 6.2 Natureza de cada evidência
- **Testes de Node:** `.gs` reais executados em `vm` com planilha, propriedades, locks, relógio e `MailApp` **simulados em memória**. Medem lógica e custo de CPU/dados; **não** medem latência da API do Google Sheets nem cotas reais.
- **Testes de navegador:** templates reais em Chromium local, com `google.script.run` simulado (nas telas novas, responde com o backend real em memória e dados fictícios). Não são Apps Script implantado, Safari/iOS, aparelhos reais nem Smart TV.
- **Infraestrutura real:** nenhuma foi usada.

## 7. Desempenho — antes × depois

Base: commit `3f16db9` (antes das funções) × estado atual, ambos construídos e minificados com o mesmo esbuild; `node scripts/medir-pacote.mjs`. **Tamanhos de pacote (laboratório)**, não métricas de usuários reais.

| Grupo | Antes (bruto / gzip / brotli) | Depois (bruto / gzip / brotli) | Variação bruta |
|---|---|---|---|
| Cliente (inicial) | 216,4 / 64,9 / 56,8 KB | 222,8 / 66,7 / 58,4 KB | **+6,4 KB (+3,0 %)**; gzip +1,8 KB |
| Cliente adiado: painel profissional | 229,9 / 68,8 / 60,8 KB | 232,2 / 69,5 / 61,5 KB | +2,3 KB |
| Cliente adiado: lista de espera e fidelidade (novo) | — | 9,9 / 3,6 / 3,2 KB | só ao abrir |
| Cliente adiado: Clientes e Fidelidade do painel (novo) | — | 32,1 / 10,0 / 8,9 KB | só ao abrir |
| Superadmin (antes do login) | 17,3 / 7,4 / 6,2 KB | 17,5 / 7,4 / 6,2 KB | +0,2 KB |
| Superadmin adiado: painel após o login | 153,4 / 46,3 / 39,5 KB | 162,0 / 48,8 / 41,5 KB | +8,6 KB |
| Superadmin adiado: Usuários e Avaliações | 32,2 / 10,1 / 8,9 KB | 45,7 / 14,3 / 12,3 KB | +13,5 KB (só ao abrir Usuários; inclui a Central de Fidelidade) |
| TV | 43,3 / 17,3 / 15,3 KB | 43,5 / 17,3 / 15,4 KB | +0,2 KB |

Leitura honesta: o pacote inicial do cliente cresceu 6,4 KB (gancho na Agenda, entradas do Perfil, controlador mínimo e o helper `AgendaDate`). O grosso do código fica em módulos adiados (lista de espera/fidelidade do cliente 9,9 KB; painel do profissional 32,1 KB; Central de Fidelidade do Superadmin dentro de “Usuários e Avaliações”). A tela inicial **não** ganhou requisições (teste de navegador `lazy-modules` e `mobile-performance`). O Perfil (“Sair da conta”) foi revalidado (P14, `client-mobile`). Não houve medição de LCP/INP de usuários reais.

Servidor (simulado): o cancelamento acrescenta uma coluna na mesma escrita da linha do agendamento; “features” é cacheada por 60 s apenas para a interface (as decisões leem a propriedade, nunca o cache).

## 8. Testes de escala (simulações em memória, `MEASURE=1`)

Não equivalem a uma planilha real (latência de API não é simulada); mostram o custo de CPU/dados dos algoritmos. “Leituras” = chamadas de leitura à planilha; a leitura seletiva troca **uma leitura de todas as colunas de todas as linhas** por **uma coluna de filtro + as poucas linhas do cliente** (o número de chamadas sobe de 2 para 3, o volume de células lidas cai ordens de grandeza).

### 8.1 Lista de espera (`tests/waitlist-scale.test.js`, 22 testes)
Composição sintética: 45 % de outros profissionais, 15 % canceladas, 10 % com janela vencida, 10 % já atendidas, 15 % do mesmo profissional em outras datas, 5 % compatíveis que chegaram depois; 12 clientes reais na frente (uns elegíveis, outros em cooldown, com limite de avisos, período diferente, cancelado, vencido, com reserva ativa) e 20 fantasmas compatíveis ainda mais à frente. Verifica: elegibilidade, ordem de adesão, lote de 3, cooldown (inclusive no mesmo ciclo), vencidas/canceladas, profissional ou serviço indisponível, deduplicação, recuperação de falha parcial (duas variantes), cancelamento e remarcação simultâneos, dois clientes disputando a mesma vaga (um reserva, o outro recebe `SLOT_TAKEN` e continua na lista), resposta limitada (~5 KB por página; ~410 bytes para o cliente) sem e-mail/telefone, e que o aviso é revalidado no envio (nunca pelo cache).

| Operação | 1.000: antes → depois | 10.000: antes → depois | 50.000: antes → depois |
|---|---|---|---|
| Drenagem de 1 vaga liberada (3 avisos) | 98 → 32 ms | 274 → 77 ms | 1.047 → 312 ms |
| Segunda vaga (cooldown) | 81 → 26 ms | 236 → 95 ms | 1.034 → 356 ms |
| Reserva que fecha a solicitação (`onBooked`, **toda reserva**) | 27 → 7 ms | 171 → 21 ms | 855 → 116 ms |
| “Minhas listas” (cliente) | 30 → 3 ms | 165 → 17 ms | 885 → 50 ms |
| Entrar na lista | 28 → 6 ms | 173 → 19 ms | 883 → 63 ms |
| Sair da lista | 21 → 4 ms | 178 → 14 ms | 888 → 63 ms |
| Painel do profissional (página de 20) | 30 → 9 ms | 220 → 76 ms | 1.154 → 354 ms |

“Antes” e “depois” foram medidos na mesma máquina em execuções distintas (variação de ±30 % entre execuções); o ganho vem de ler só as colunas e linhas necessárias (`DB.readWhere`) e de indexar as solicitações por profissional uma vez por ciclo. Heap medido: dezenas de MB no pior caso (50.000), sem crescimento sustentado. A drenagem continua lendo a aba inteira **uma vez por ciclo com trabalho** (limitada a 40 liberações; ciclo sem trabalho = 1 leitura de coluna).

**Defeitos reais encontrados pelo teste de escala e corrigidos:** (1) duas vagas liberadas no mesmo ciclo avisavam os **mesmos** clientes duas vezes (contadores só eram gravados no fim); (2) uma nova tentativa após falha parcial abria um **segundo lote** de avisos para a mesma vaga (o cooldown mudava o conjunto de candidatos). Agora o cooldown vale no ciclo, os avisos já gravados de cada vaga contam no lote e os contadores perdidos são recuperados.

### 8.2 Fidelidade e clientes (rodadas anteriores)
| Cenário | Resultado |
|---|---|
| Fidelidade, 1.000 / 10.000 / 50.000 eventos | lista 25 / 164 / 1.084 ms (≈ 7,9 KB); cartão 9 / 62 / 322 ms (534 bytes) |
| Clientes, 50.000 atendimentos → 10.000 clientes | 1.387 ms, 9.351 bytes (uma página) |

A resposta é paginada: o tamanho **não cresce** com o volume; o tempo cresce de forma aproximadamente linear.

## 9. Segurança e revisão visual

### 9.1 Auditoria de segurança (leitura independente do código + testes)
Escopo: criação/cancelamento da lista de espera, aviso de vaga, reservas concorrentes, consulta de clientes do profissional, configuração e geração de créditos, emissão/resgate de recompensa, correções do Superadmin, manifesto e Worker. **Sem falha de gravidade alta.** Verificado: isolamento cliente×cliente e profissional×profissional com autorização por objeto (id alheio = `NOT_FOUND`), resgate sob o mesmo lock de pagamentos com guarda atômica de estado, valores recalculados no servidor em centavos, correção compensatória sem saldo editável, operações do Superadmin com reautenticação recente, nenhuma operação nova pública além de `apiGetEngagementFeatures` (dois booleanos), `excludeId` inexistente nas assinaturas, argumentos extras recusados pelo Worker, cache nunca confirma reserva (a reserva e o aviso revalidam com `skipCache`), logs/auditoria só com identificadores.

Achados corrigidos (commit `5aa247c`, testes `tests/engagement-hardening.test.js`):
1. **Desconto de 100%** gerava um atendimento impossível de receber (`valor > 0` × `valor = final`). Agora o recebimento de `0,00` é aceito **somente** com o benefício que zerou o valor.
2. **Estorno interrompido** entre o evento de estorno e a revogação deixava a recompensa utilizável. Agora o resgate recusa recompensa com crédito estornado (`CREDIT_REVERSED`) e um novo pedido de correção completa os efeitos de forma idempotente.
3. **Crédito retroativo ao religar** o módulo (a varredura de 14 dias creditava o que foi concluído com ele desligado). Agora o instante de (re)ativação (`loyalty.enabled_since`) é piso da reconciliação.
4. Histórico de ajustes sem motivo/operação (colunas não lidas) — corrigido.
5. Expirações diárias (`expireDue`) agora rodam sob o lock da fila.
6. Limite de taxa em editar/sair da lista de espera; reenvio do mesmo `request_id` com outro conteúdo → `REQUEST_USED`.
7. Contador de avisos acumulado corretamente quando uma solicitação é “curada” e avisada de novo no mesmo ciclo.

Não verificado: comportamento real em planilha (tipos, formato, tempo de lock com milhares de linhas), renderização segura no navegador além dos testes existentes (todo texto do servidor passa por `esc()`), sessões/expiração por dentro, configuração real do Worker (segredos, origens), gatilhos instalados, política de descadastro de e-mail (LGPD) para os avisos. Risco de negócio registrado: o programa não impede que um profissional agende consigo mesmo para ganhar crédito.

### 9.2 Revisão visual e de responsividade
`tests/browser/engagement-visual.browser.js` e `engagement-superadmin.browser.js` renderizam as telas reais (cliente, profissional e Superadmin) em **claro e escuro**, de **320 a 430 px** (Superadmin também em 1280 px), com **dados fictícios** e o backend real em memória; verificam ausência de rolagem horizontal, de conteúdo cortado, alvos de toque ≥ 44 px e ausência de e-mail, telefone e identificadores internos. Capturas em `tests/browser/evidence/engagement-*.png` (pasta gerada a cada execução e fora do Git; 43 arquivos: Perfil, Minhas listas, confirmação de saída, erro com “Tentar novamente”, Minha fidelidade, sem cartão, Clientes, detalhe, Fidelidade e Lista de espera do profissional, Central de Fidelidade do Superadmin com prévia e pós-correção).

**Defeitos reais encontrados pela revisão e corrigidos (commit `4c77973`):**
1. **Cliente:** ao abrir “Minhas listas de espera” ou “Minha fidelidade”, a primeira pintura lançava erro e mostrava “Algo deu errado” (a tela renderizava antes de o carregamento começar). Corrigido: estado “Carregando…”.
2. **Superadmin:** os botões “Corrigir” da fidelidade **não faziam nada** no app real (o despachante só encaminhava ações `u-`/`rv-` ao módulo; os testes unitários chamavam o módulo direto). Corrigido e coberto por teste de navegador.
3. **Profissional:** o selo “1 recompensa disponível” vazava do cartão em 390 px (escuro). Corrigido (quebra de linha) e coberto por verificação de conteúdo cortado.
4. **Superadmin (celular):** as tabelas de fidelidade viravam cartões sem rótulos. Adicionados rótulos.

Não houve validação em aparelhos reais, Safari/iOS ou Smart TV.

## 10. Riscos, decisões e limites

Decisões sem orientação explícita (escolhidas e documentadas):

1. Escopo é o **profissional**, não o estabelecimento.
2. Agendamentos legados sem `client_user_id` não entram em Clientes.
3. Módulos de lista de espera e fidelidade e os dois tipos de e-mail novos nascem **desligados**.
4. Cancelar/consultar lista de espera é permitido com o módulo desligado; Clientes é sempre ativo.
5. Estorno de crédito: revoga **apenas** a recompensa ligada ao crédito; os demais créditos voltam ao saldo (substitui a decisão anterior de “fechar o ciclo”).
6. Recompensa já resgatada e depois corrigida fica `needs_review`; **não há cobrança automática**.
7. A correção é só **estorno** pela Central Individual (prévia, motivo, confirmação e reautenticação); não há criação arbitrária de crédito.
8. O aviso de recompensa é enfileirado por `Loyalty.drain()` a cada ciclo do worker.
9. Desconto de 100% é permitido e gera recebimento de R$ 0,00 (registrado).

Limites e riscos remanescentes:
- Sem validação em planilha/Apps Script reais, produção, aparelhos, Safari/iOS ou Smart TV; latência real do Google Sheets não simulada.
- A drenagem e a reconciliação seguram o lock da fila durante a leitura de abas grandes; em volumes muito altos podem causar `BUSY` pontual em reservas (risco de disponibilidade, não de dados). Recomenda-se observar o tempo da primeira execução real.
- Cota de e-mail do Apps Script: lotes de 3 e cooldown de 60 min limitam o consumo, mas um evento grande de cancelamentos pode atrasar avisos (a fila preserva a ordem).
- A lista de espera é “melhor esforço”: a vaga pode ser tomada entre o aviso e o agendamento (o aviso não reserva).
- “Atendidas após aviso” é correlação.
- Um profissional pode agendar consigo mesmo e ganhar crédito (regra de negócio não coberta).
- `LEGACY_WEB_ACCESS` permanece como estava; o bootstrap de administrador não deve ser reexecutado.

## 11. Plano de homologação, publicação e reversão (**nada foi executado**)

> **Ordem obrigatória: Apps Script primeiro, Worker depois.** Publicar a partir do computador pessoal (este computador é apenas espelho). A integração GitHub–Cloudflare pode publicar a `main`: **não faça merge** antes de concluir a homologação. Não faça push/merge/deploy sem autorização.

### 11.1 Compatibilidade e ordem
- Esquema **aditivo** (`db_init_v28`, ainda não implantado; produção em `v27`): abas `WAITLIST`, `LOYALTY_*`, coluna final `APPOINTMENTS.waitlist_journal`. Código antigo ignora as abas/colunas novas. Sem migração de dados reais.
- Frontend novo × backend antigo: as telas só aparecem se `apiGetEngagementFeatures` existir e devolver módulos ligados (padrão desligado) — falha da chamada = recursos ocultos. Backend novo × frontend antigo: operações novas não são chamadas; nada muda para quem não as usa. Por isso **Apps Script primeiro**.
- Módulos **desligados por padrão**; desligar não apaga histórico.

### 11.2 Homologação (planilha de teste, nunca a real)
1. `npm run pacote:apps-script` e colar no projeto **de teste** do Apps Script (mesmo ID de implantação do projeto real quando for a vez dele, nunca criar nova implantação).
2. Rodar `diagnosticarInstalacao`; conferir `db_init_v28`, abas novas e a coluna `waitlist_journal`.
3. Superadmin → Configurações → Lista de espera e fidelidade: ligar **só na homologação**; em Notificações, ligar “Vaga disponível” e “Recompensa de fidelidade” apenas com destinatários de teste.
4. Roteiros por módulo (checklist abaixo). Executar “Executar diagnóstico” e confirmar zeros.

### 11.3 Checklist de validação por módulo (produção, só após autorização)
**Lista de espera:** dia cheio mostra “Avise-me”; criar (idempotente ao repetir); limite de listas; cancelar horário → aviso chega **uma vez** por cliente elegível (lote 3, ordem de adesão); aviso diz que não reserva; agendar fecha a solicitação; dois clientes na mesma vaga → só um reserva; “Minhas listas” e “Sair da lista”; painel do profissional sem dados pessoais; desligar o módulo oculta, histórico permanece.
**Gestão de clientes:** só clientes do próprio profissional; filtros, busca, paginação, detalhe; nenhum telefone/e-mail na listagem.
**Fidelidade:** criar programa (revisão); concluir N atendimentos → recompensa; resgate no recebimento com valor final correto (inclusive 100% → R$ 0,00); cartão do cliente; Superadmin: Central Individual → Fidelidade → prévia → estorno (motivo e confirmação) → conferir saldo, recompensa e auditoria; religar o módulo não gera crédito retroativo.
**Geral:** nenhuma requisição nova na tela inicial; Perfil e “Sair da conta” funcionam; claro/escuro; celular.

### 11.4 Publicação (quando autorizada)
1. Apps Script (mesmo ID de implantação).
2. `npm run verificar -- --dry-run`; depois o Worker conforme `docs/GUIA_PUBLICACAO_PRODUCAO.md`.
3. Módulos continuam **desligados**; ligar depois, gradualmente, pelo Superadmin (primeiro um módulo, observar fila e diagnóstico, só então o outro).

### 11.5 Reversão
- **Imediata e sem perda de dados:** desligar os módulos no Superadmin (esconde recursos; solicitações, créditos e recompensas ficam preservados) e desligar os tipos de e-mail novos (interrompe avisos).
- **Código:** reverter o Worker para a versão anterior (`docs/ROLLBACK.md`) e recolar o pacote anterior do Apps Script. **Não apague** as abas novas (o código antigo as ignora).
- Configuração: a revisão anterior fica na trilha de `ADMIN_AUDIT`.

### 11.6 Procedimentos para execução posterior (autorizada)
- **Esquema:** automático e idempotente na primeira chamada após colar o pacote (`ensureInitialized`). **Gatilho:** nenhum novo (usa o gatilho do worker de notificações já instalado).
- **Correção de fidelidade:** pela Central Individual do Superadmin (prévia → motivo → confirmação → reautenticação). Via API: `apiAdminLoyaltyPreview` e depois `apiAdminLoyaltyCorrect(token, adminToken, operationId, appointmentId, reason, expectedState)`.

## 12. Testes de navegador (registro)

Rodada anterior: 403/407, com 4 falhas em `activation-center` causadas por data UTC × dia civil (seção 2.4) e 2 expirações de tempo de ambiente repetidas isoladamente com sucesso; `P14` (Perfil/“Sair da conta”) foi uma regressão desta entrega, corrigida em `Scripts.html`.
Rodada final: 418 de 419 aprovados; a falha é o teste de tempo descrito em 6.1. **Não executado:** aparelhos reais, Safari/iOS, Smart TV.
