# Configuração das notificações por e-mail

Guia para colocar para funcionar, no **Apps Script publicado**, os e-mails de **confirmação de agendamento** e de **solicitação de avaliação** (e os demais e-mails automáticos). Tudo aqui usa os nomes reais do código. Nada depende do Cloudflare.

> **Resumo em uma frase:** por padrão o módulo de e-mails de agendamento vem **DESATIVADO** e o **gatilho do processador não vem instalado**. Enquanto isso for assim, *nenhum* e-mail de confirmação/avaliação é sequer gerado. Os e-mails de **verificação de cadastro e recuperação de senha** não passam por esse módulo (saem na hora), por isso eles chegavam e os outros não.

## 0. Quem faz o quê

| Etapa | Quem executa | Onde |
|---|---|---|
| Colar os arquivos | Proprietário do projeto Apps Script | Editor do Apps Script |
| Autorizar permissões | Proprietário (a conta que vai **enviar** os e-mails) | Editor, primeira execução |
| `prepararNotificacoesEmail` | Proprietário | Editor › Executar |
| Ativar o módulo | Superadmin | Aplicação › Configurações › Notificações por e-mail (pede reautenticação) |

O gatilho pertence à conta que o criou e **usa a cota de e-mail dessa conta** (consumidor: ~100/dia; Workspace: ~1500/dia). Use a mesma conta dona da implantação ("Executar como: Eu").

## 1. Quais arquivos atualizar

Use **sempre** os arquivos de `pacotes\apps-script\` (carregam o carimbo de versão) ou, se você já está na versão anterior, os de `pacotes\atualizacao-incremental\`, conforme `pacotes\INSTRUCOES_DE_ATUALIZACAO.txt`. O passo a passo no editor e a conferência com `diagnosticarInstalacao` estão em `docs/ATUALIZACAO_APPS_SCRIPT.md`. Os módulos de e-mail são: `EmailTemplates.gs` (identidade visual única, 15 modelos), `EmailService.gs` (transporte), `NotificationQueue.gs`, `Notifications.gs` (fila, regras, diagnóstico), `EditorTools.gs` (atalhos do editor) e `SuperadminClient.html` (tela do superadmin).

Depois de colar tudo, **Implantar › Gerenciar implantações › ✏ editar › Versão: Nova versão › Implantar** (mantém a mesma URL).

## 2. Manifesto (`appsscript.json`)

O manifesto **não é versionado neste projeto**. No editor: ⚙ *Configurações do projeto* › marque **"Mostrar arquivo de manifesto appsscript.json"**.

* **Se não existir a chave `oauthScopes`** (o normal): nada a fazer; o Google detecta os escopos pelo código.
* **Se existir `oauthScopes`**: ele precisa conter, no mínimo,
  `https://www.googleapis.com/auth/script.send_mail`, `https://www.googleapis.com/auth/script.scriptapp`,
  `https://www.googleapis.com/auth/spreadsheets`, `https://www.googleapis.com/auth/userinfo.email` (este último é **novo**: a trava do proprietário em `EditorTools.gs` lê a identidade que executa) e os que o projeto já usava (por exemplo `script.external_request` se houver chamadas externas).
* `webapp.executeAs` deve continuar `USER_DEPLOYING` ("Executar como: Eu") e `access` `ANYONE_ANONYMOUS`.

## 3. Propriedades do script (Configurações do projeto › Propriedades do script)

| Propriedade | Situação | Para quê |
|---|---|---|
| `AUTH_HMAC_SECRET` | **obrigatória** (já existe) | identifica o destinatário nas notificações |
| `APP_PUBLIC_BASE_URL` | **obrigatória em modo PWA (fonte única dos links)** | Endereço da PWA na Cloudflare. **Quando existe, vence** `NOTIFICATIONS_BASE_URL`: todos os links dos e-mails, da TV e do perfil apontam para a Cloudflare. Em modo PWA, sem ela os links de e-mail **não são gerados** (itens ficam `adiados` — `LINK_BASE_UNAVAILABLE` — e nada é perdido); `NOTIFICATIONS_BASE_URL` deixa de valer como alternativa. |
| `NOTIFICATIONS_BASE_URL` | recomendada **até a migração** | URL `https://script.google.com/macros/s/…/exec` da **implantação** (sem `?`). Só é usada enquanto `APP_PUBLIC_BASE_URL` não estiver definida (depois disso o diagnóstico avisa que ela é ignorada; pode apagá-la). Ordem completa: `APP_PUBLIC_BASE_URL` → `NOTIFICATIONS_BASE_URL` → `/exec` detectada → `/exec` memorizada. Sem ela os links podem ficar indisponíveis num gatilho e os itens ficam "adiados". Endereços de teste (`…/dev`) são **rejeitados** e nunca viram link. Se a URL memorizada automaticamente (ou esta) diferir da implantação atual, o diagnóstico mostra `LINK_BASE_MISMATCH`: **nada é trocado sozinho**, você corrige a propriedade |
| `EDITOR_OWNER_EMAIL` | **recomendada** | seu e-mail de proprietário. Reforça a trava das funções do editor (seção 16). Se definida com outro e-mail, até você é recusado (falha segura) |
| `APP_ENVIRONMENT` | **não deve existir** em produção | qualquer valor diferente de vazio/`producao` coloca o envio em **simulação** (dry-run) |
| `NOTIFICATIONS_TRIGGER_MINUTES` | opcional | 1 (padrão), 5, 10, 15 ou 30 |
| `NOTIFICATIONS_PAUSED` | gerenciada | `true` = processamento pausado |

## 4. Autorizar as permissões (uma vez)

1. No editor, selecione a função `prepararNotificacoesEmail` e clique **Executar**.
2. O Google mostra *"Autorização necessária"* › **Revisar permissões** › escolha **a conta dona do projeto** › **Avançado** › *Acessar … (não seguro)* › **Permitir**.
3. Permissões pedidas: planilhas, **enviar e-mail em seu nome**, **gerenciar acionadores**, ver seu endereço de e-mail.
4. **Como confirmar:** o *Registro de execução* mostra `Preparação das notificações por e-mail` e a execução termina como "Concluída". Se aparecer erro de autorização, repita o passo 1.

## 5. Instalar/reparar o gatilho (e validar a instalação)

Execute, nesta ordem, no editor:

1. `diagnosticarInstalacao` — confere se todos os arquivos colados são do pacote. Esperado: `Instalação coerente: … arquivos .gs e … .html do conjunto …`.
2. `prepararNotificacoesEmail` — **idempotente** (pode repetir sem medo): instala **um** gatilho `processarNotificacoesEmail_` (ou confirma que existe; remove duplicatas; não toca nos outros gatilhos), roda o processador **uma vez** para registrar a "última execução" (exigida para ativar) e confere URL pública, cota, ambiente e estado do módulo. **Não ativa o módulo, não envia e-mails e não cria notificações.** Cada linha sai como `[OK]` ou `[ATENÇÃO]` com o motivo.

> Por que funções novas? As funções de instalação antigas terminam em `_` (privadas) e **não aparecem na lista "Executar"** do editor. As novas não têm `_`, mas **recusam qualquer execução que não seja do proprietário** (visitantes recebem `EDITOR_ONLY`).

## 6. Conferir o gatilho no editor

Menu esquerdo ⏰ **Acionadores**: deve haver **um** acionador — função `processarNotificacoesEmail_`, origem *Baseado em tempo*, *Timer de minutos*, a cada 1 minuto (ou o valor de `NOTIFICATIONS_TRIGGER_MINUTES`), proprietário = sua conta. Duplicado ou ausente? Rode `prepararNotificacoesEmail` de novo.

## 7. Histórico de execuções

Menu esquerdo ▶ **Execuções**: filtre por `processarNotificacoesEmail_`. Cada linha deve estar *Concluída*. *Falha* com "Authorization" = refazer o passo 4. Logs `notification_worker` trazem `sent/suppressed/failed/uncertain` por execução (sem dados pessoais).

## 8. Ativar no superadmin

Aplicação › Configurações › **Notificações por e-mail**. O estado deve estar **Ativo/Desativado** (não "Nunca executou"). Ligue **Envio automático de e-mails**, deixe ligados *Confirmação de agendamento* e *Solicitação de avaliação* e **Salvar** (reautenticação exigida).

* A ativação vale **para frente**: agendamentos confirmados/concluídos **antes** da ativação **não** geram e-mail retroativo (por segurança).
* Se o botão estiver bloqueado, a tela diz o motivo (processador não verificado, URL pública ausente, ambiente bloqueado).

## 9. Testar uma confirmação de agendamento

1. Conta de **cliente com e-mail verificado** (receba o código no cadastro) agenda com o profissional.
2. No painel do profissional, **Confirmar** o agendamento.
3. Em até ~1–2 min chega **"Agendamento confirmado — Agenda de Cortes"** (confira também o spam). Repetir "Confirmar" não envia de novo.
4. No superadmin › *Histórico de notificações*: situação **Aceito pelo provedor**.

## 10. Testar a solicitação de avaliação

1. Use um agendamento **de horário já passado** e confirmado (concluir um atendimento futuro é bloqueado pelo sistema).
2. No painel do profissional, **Concluir** o atendimento (não precisa registrar pagamento).
3. Em até ~1–2 min chega **"Como foi seu atendimento?"** com o botão *Avaliar atendimento*. O link abre o formulário correto; se o cliente não estiver logado, o login preserva o destino. Só o cliente dono do atendimento consegue avaliar.

## 11. Planilha: onde olhar

* Aba **`NOTIFICATION_QUEUE`**: uma linha por e-mail. Colunas úteis: `type`, `status`, `attempts`, `last_error`, `created_at`, `sent_at`.
* Coluna **`notify_journal`** da aba `APPOINTMENTS`: intenção gravada junto com a mudança de status; esvazia quando a fila é gravada.
* Itens com `status = sent` significam **"aceito pelo MailApp"** — **não** garantem chegada na caixa de entrada.

## 12. Entender falhas

Rode `diagnosticarNotificacoesEmail` (somente leitura; sem dados pessoais). Ele imprime o estado e uma lista de **causas prováveis**. Mapa rápido:

| Sintoma | Causa | Correção |
|---|---|---|
| Nada na fila, nada enviado | módulo desativado, ou evento anterior à ativação | passo 8 (só eventos novos) |
| Item parado `pending`/sem execuções | gatilho ausente/pausado | passos 5 e 6; `retomarNotificacoes` |
| `suppressed` + `DRY_RUN` | `APP_ENVIRONMENT` ≠ produção | remover a propriedade |
| `suppressed` + `EMAIL_NOT_VERIFIED` | e-mail do cliente não verificado (contas antigas) | o cliente verifica o e-mail; **a regra de segurança não é removida** |
| `pending` + `LINK_BASE_UNAVAILABLE` | sem URL pública (em modo PWA: `APP_PUBLIC_BASE_URL` ausente/inválida; no modo legado: sem `/exec`) | definir `APP_PUBLIC_BASE_URL` (modo legado: `NOTIFICATIONS_BASE_URL`) |
| `suppressed` + `SUPERSEDED…`/`EXPIRED` | o atendimento mudou/expirou antes do envio | esperado |
| `failed` / `uncertain` | falha do provedor | superadmin › *Consultar falhas* (reprocessar um a um, com decisão explícita) |

Um e-mail "aceito" que não chega: verifique spam e a cota da conta; o MailApp não oferece recibo de entrega.

## 13. Cota de envio

* `prepararNotificacoesEmail` e `diagnosticarNotificacoesEmail` mostram a **cota restante da conta que executa**.
* O processador **nunca consome** os últimos **30** envios do dia: eles ficam reservados para código de cadastro/recuperação de senha. Sem cota, os itens ficam adiados (não são descartados) e retomam no dia seguinte, até expirarem (confirmação: início do atendimento; avaliação: 7 dias).
* Cota ilegível = nada é enviado (falha segura): refaça o passo 4.

## 14. Pausar ou desligar em caso de problema

| Objetivo | Como |
|---|---|
| Pausar sem perder nada | editor: `pausarNotificacoes` (volta com `retomarNotificacoes`) |
| Parar de **gerar** e-mails novos | superadmin: desligar *Envio automático* (suprime pendências com motivo) |
| Remover o gatilho | editor: `removerGatilhoNotificacoes` (reinstala com `prepararNotificacoesEmail`) |

## 15. Como ler o diagnóstico (superadmin e `diagnosticarNotificacoesEmail`)

| Alerta | Significa | O que fazer |
|---|---|---|
| `MODULE_DISABLED` | o *Envio automático* está desligado (padrão de fábrica): **nenhum** e-mail de agendamento é gerado | ativar no superadmin depois do passo 5 |
| `TRIGGER_MISSING` | não há gatilho instalado | `prepararNotificacoesEmail` |
| `WORKER_SILENT` | há gatilho, mas nenhuma execução recente | conferir o histórico de execuções (seção 7) |
| `LINK_BASE_MISSING` / `LINK_BASE_MISMATCH` | sem URL `/exec` válida / URL dos links diferente da implantação atual | definir `NOTIFICATIONS_BASE_URL` |
| `DRY_RUN_ENVIRONMENT` | `APP_ENVIRONMENT` não é de produção: envio **simulado** | remover a propriedade em produção |

Os estados dos itens nunca se misturam: **aguardando / nova tentativa / processando** (em andamento), **enviados**, **ignorados** (suprimidos, com motivo — por exemplo e-mail não verificado) e **falhas / incertos** (precisam de decisão humana).

## 16. Segurança das funções do editor

As funções de `EditorTools.gs` e `homologacao*` não têm "_" no nome e, por isso, qualquer visitante da implantação poderia tentar chamá-las com `google.script.run`. Elas se protegem sozinhas:

* Todas começam por `editorOwnerOnly_()`: exige que a identidade **de quem executa** e a da conta **sob a qual o código roda** existam e sejam iguais. Num Web App "Executar como: **Eu**", a identidade efetiva é sempre a sua, mas a de um visitante é vazia ou diferente → recusa `EDITOR_ONLY` **antes de qualquer efeito** (nenhum gatilho, pausa, consulta ou envio).
* A API HTTP (`doPost`) só executa as operações `api*` listadas em `ApiOperations.gs`; nenhuma função do editor está nessa lista (coberto por testes com requisições assinadas válidas).
* **Reforço recomendado:** defina `EDITOR_OWNER_EMAIL` com o seu e-mail. Cobre o caso de a implantação ser configurada por engano como "Executar como: o usuário que acessa" (aí identidade ativa = efetiva para todos). O diagnóstico informa, sem mostrar o e-mail, se o reforço está configurado.
* Mantenha a implantação em **Executar como: Eu** / **Quem tem acesso: Qualquer pessoa** (necessário ao PWA e ao cliente). **Risco residual:** quem usar o navegador com a **sua** sessão do Google logada (ou tiver acesso de edição ao projeto) é, por definição, o proprietário.
* As funções `homologacao*` (`Homologacao.gs`) usam a mesma trava. `diagnosticarInstalacao` também é só leitura e só do proprietário.
* Modelo de segurança completo: `docs/SEGURANCA.md`.
* A primeira execução pode pedir a autorização do escopo `userinfo.email` (para identificar quem executa); sem ele, a trava **fecha** o acesso.

## 17. O que **não** é feito automaticamente

* Nenhum e-mail acumulado é reenviado ao corrigir o problema. Itens `failed`/`uncertain` só são reprocessados **um a um**, por um superadmin, com motivo.
* Nenhum gatilho é instalado sem você executar `prepararNotificacoesEmail`.
* Esta máquina não executa nada no Apps Script real: **a validação no ambiente publicado é sua** (passos 9 e 10).
