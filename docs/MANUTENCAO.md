# Manutenção do Apps Script

Guia do proprietário da implantação: gatilhos esperados, funções do editor, rotinas periódicas, propriedades do script, rotação de chaves, cotas, diagnósticos e como saber qual versão está instalada. Complementos:

- Colar e publicar arquivos novos: `docs/ATUALIZACAO_APPS_SCRIPT.md`.
- Publicar o Worker e reverter: `docs/GUIA_PUBLICACAO_PRODUCAO.md` e `docs/ROLLBACK.md`.
- Configurar e ativar os e-mails automáticos: `docs/CONFIGURACAO_NOTIFICACOES.md`.
- Segredos, trava do proprietário e modelo de ameaças: `docs/SEGURANCA.md`.
- Testes e validação manual: `docs/TESTES.md`.

Nenhum gatilho é instalado pelo código nem pelos testes. Instalação só pelo editor do Apps Script, pelo proprietário da implantação (a conta com "Executar como: Eu").

## 1. Gatilhos esperados

| Função (handler) | Instalador | Horário | Para quê | O que acontece sem ele |
|---|---|---|---|---|
| `platformDailyMaintenance_` | `instalarGatilhoComercial_` | Diário, 08h, no fuso configurado. Só instala se a política comercial estiver ativa (senão `INVALID_STATE`) | Reconcilia operações pendentes e avaliações, descarrega buffers de anúncios e de IA, consolida `AD_EVENTS`, limpa propriedades expiradas, captura o indicador diário, reconcilia a fila de e-mails e envia avisos de vencimento | Nada quebra: nenhuma regra de negócio depende dele. Acumulam-se buffers e pendências, e não saem os avisos de vencimento. Alternativa: Superadmin, Diagnóstico, "Consolidar pendências" (`runAdminMaintenanceConsolidation_`) |
| `encerrarAgendamentosPassados_` | `instalarRotinaAgendamentos_` | Diário, 01h | Marca como expirados os atendimentos passados sem desfecho | O estado exibido já é derivado da data oficial; a consolidação na planilha ocorre no próximo ciclo |
| `manutencaoMetricasIa_` | `instalarGatilhoMetricasIa_` | Diário, 07h | Descarrega as métricas de IA | Opcional: `platformDailyMaintenance_` já faz o mesmo, e o instalador não cria este gatilho se o diário existir |
| `processarNotificacoesEmail_` | `instalarGatilhoNotificacoesEmail_` (use `prepararNotificacoesEmail`) | A cada 1 min por padrão; `NOTIFICATIONS_TRIGGER_MINUTES` aceita 1, 5, 10, 15 ou 30 | Processa a fila de e-mails transacionais: reconcilia intenções, envia, tenta de novo, expira | **Nenhum e-mail de agendamento sai** e os itens vencem por expiração; o agendamento em si não depende dele. Módulo desativado por padrão |

Pontos importantes:

- Só o gatilho de e-mails é crítico para uma funcionalidade (as notificações). Nos dados de `auditarGatilhos_` todos os quatro aparecem como não críticos; o diagnóstico de instalação trata a ausência de qualquer um como **aviso**, não como problema bloqueante.
- O gatilho pertence à identidade que o criou, que também consome a cota de e-mail. O diagnóstico só enxerga os gatilhos dessa identidade.
- Os instaladores são idempotentes (não duplicam; o de e-mails remove duplicatas). Confirme sempre com `auditarGatilhosAgenda` depois de rodar um.
- No editor use **`instalarGatilhosAgenda`** (atalho sem `_`, só do proprietário): chama os três instaladores diários, é idempotente (só cria o que falta), relata cada etapa e uma etapa que falha (por exemplo `INVALID_STATE` com a política comercial desligada) não impede as outras. O gatilho de e-mails continua sendo instalado por `prepararNotificacoesEmail`.

### Regras que NÃO dependem de gatilho

- Publicação do profissional: calculada na leitura pela política comercial (datas oficiais, fuso configurado).
- Estado do contrato (programada, vigente, vencida, suspensa, estornada, pendente) e da campanha: idem; a elegibilidade da campanha é reavaliada a cada confirmação de impressão.
- Operação comercial interrompida: a conta fica retida (`commercial_hold`) na hora; o gatilho só reprocessa.
- A descarga do buffer de anúncios também ocorre quando o buffer enche.
- Execuções do processador de e-mails com o módulo desativado terminam antes de tocar em qualquer planilha.

### Como detectar parada

- Superadmin, Diagnóstico: a área "Manutenção" passa a atenção quando a política comercial está ativa e a última execução tem mais de 36 h (`LAST_PLATFORM_MAINTENANCE_AT`), ou quando há lotes de IA/anúncios aguardando consolidação.
- Superadmin, Configurações, Notificações por e-mail, "Diagnóstico do processador": estado, última execução, gatilho ausente ou duplicado, atraso da fila. O módulo só pode ser ativado depois de uma execução do processador nos últimos 10 min.
- Área "E-mails automáticos" do diagnóstico geral.

## 2. Funções que o proprietário executa no editor

Funções **sem** `_` ficam em `EditorTools.gs` e aparecem em "Executar". Todas começam por `editorOwnerOnly_()`: só funcionam quando a pessoa que executa é a mesma conta sob a qual o código roda (o proprietário no editor, ou um gatilho dele); qualquer outro chamador recebe `EDITOR_ONLY` antes de qualquer efeito. Nenhuma devolve dado pessoal, código, token ou segredo: só contagens e estados. Essas funções não estão em `ApiOperations`, portanto o gateway HTTP nunca as executa. Defina `EDITOR_OWNER_EMAIL` (seção 4) para reforçar a trava.

| Função | Efeito | Quando usar |
|---|---|---|
| `diagnosticarInstalacao` | Somente leitura. Confere arquivos colados contra o pacote (por carimbo), contrato (cada operação da API aponta para função existente), propriedades obrigatórias e recomendadas (só presença), gatilhos esperados contra instalados, estado do módulo de e-mails. Devolve problemas e avisos | Depois de colar arquivos, antes de publicar nova versão da implantação, e sempre que algo estranho aparecer |
| `prepararNotificacoesEmail` | Instala ou repara o gatilho de e-mails (remove duplicatas), roda uma verificação do processador se o módulo estiver desativado e confere URL pública, cota, ambiente e estado. **Não ativa o módulo, não envia e-mail, não cria notificações** | Uma vez na configuração e para reparar o gatilho |
| `diagnosticarNotificacoesEmail` | Somente leitura. Estado do processador, fila, cota, lacunas dos últimos 14 dias e causas prováveis de e-mail ausente | E-mail que "não chegou" |
| `pausarNotificacoes` | Pausa o processamento sem apagar fila nem configuração (`NOTIFICATIONS_PAUSED`) | Incidente de envio ou cota |
| `retomarNotificacoes` | Desfaz a pausa | Após resolver |
| `removerGatilhoNotificacoes` | Remove o gatilho do processador; nada é apagado. Reinstalar com `prepararNotificacoesEmail` | Desligar de vez o processamento |
| `auditarGatilhosAgenda` | Somente leitura. Lista gatilhos esperados contra instalados (`[instalado]` ou `[AUSENTE]`) | Rotina semanal e após qualquer publicação |
| `inventariarConfiguracao` | Somente leitura. Inventário de propriedades (nome, tamanho em caracteres, se o valor parece URL `https`; **nunca o valor**) e de gatilhos (função, tipo, início do identificador), para backup da configuração antes de mudanças | Antes de qualquer alteração de configuração ou publicação |
| `homologacaoFormulas`, `homologacaoMigracao`, `homologacaoLimpar` | Só em projeto de teste, com trava de ambiente | Veja `docs/TESTES.md`, seção Homologação. Em produção recusam tudo (`HOMOLOGATION_REFUSED`) |

Funções privadas existentes (terminam em `_`, não aparecem em "Executar" e não são chamáveis pelo navegador):

| Função | Papel |
|---|---|
| `instalarGatilhoComercial_`, `instalarRotinaAgendamentos_`, `instalarGatilhoMetricasIa_` | Instaladores dos gatilhos diários (seção 1); o atalho do editor é `instalarGatilhosAgenda` |
| `instalarGatilhoNotificacoesEmail_`, `desinstalarGatilhoNotificacoesEmail_`, `pausarNotificacoesEmail_`, `retomarNotificacoesEmail_` | Chamadas pelos atalhos `prepararNotificacoesEmail`, `removerGatilhoNotificacoes`, `pausarNotificacoes`, `retomarNotificacoes` |
| `platformDailyMaintenance_`, `encerrarAgendamentosPassados_`, `manutencaoMetricasIa_`, `processarNotificacoesEmail_` | Manipuladores dos gatilhos |
| `auditarGatilhos_`, `inventarioConfiguracaoBackup_`, `diagnosticoInstalacao_` | Base dos atalhos `auditarGatilhosAgenda`, `inventariarConfiguracao` e `diagnosticarInstalacao` |
| `purgarEventosPublicitariosConsolidados_` | Exclusão opcional de eventos brutos de anúncios já consolidados (seção 3.3) |
| `runAdminMaintenanceConsolidation_` | "Consolidar pendências" do Diagnóstico do superadmin (exige sessão administrativa reautenticada; limite de 6 chamadas em 300 s) |

## 3. Rotinas periódicas

### 3.1 Diária (2 minutos)

1. Superadmin, Diagnóstico: todas as áreas em "Normal". Atenção em "Manutenção", "Operações pendentes" ou "E-mails automáticos" pede ação.
2. Se houver pendências: "Consolidar pendências".
3. Se os e-mails estiverem ativados: conferir atraso da fila e cota restante do dia (cota baixa pausa os avisos de vencimento, seção 5).

### 3.2 Semanal (10 minutos)

1. `auditarGatilhosAgenda`: nenhum `[AUSENTE]` inesperado.
2. `diagnosticarInstalacao`: sem problemas bloqueantes.
3. Apps Script, Execuções: sem `INVALID_SIGNATURE`, `WRONG_ENVIRONMENT` ou `REPLAYED_REQUEST` inesperados.
4. Se os e-mails estiverem ativados: `diagnosticarNotificacoesEmail` e revisão do histórico no superadmin.
5. Verificar que `APP_PUBLIC_BASE_URL` e `NOTIFICATIONS_BASE_URL` ainda apontam para a implantação atual (o diagnóstico acusa `LINK_BASE_MISMATCH`; nada é trocado sozinho).
6. Antes de qualquer mudança: backup da planilha, versão salva do Apps Script e `inventariarConfiguracao` (guia de publicação).

### 3.3 Retenção de `AD_EVENTS` (opcional, sob demanda)

- A rotina diária (`AdEvents.consolidate_`) grava um total selado por dia local, campanha e espaço (linhas `type=rollup` na própria aba). Nunca reescreve um dia já selado e nunca exclui.
- A exclusão de linhas brutas já consolidadas está **desabilitada por padrão**. Exige a propriedade `AD_EVENTS_PURGE_ENABLED=true`, o texto de confirmação `EXCLUIR_EVENTOS_CONSOLIDADOS` e mantém no mínimo 90 dias (padrão do exemplo: `keep_days` 180). Só remove dias selados cujo total confere e marca o dia como purgado para os relatórios continuarem somando. **Faça backup da planilha antes.**

### 3.4 Avisos de vencimento

- Um aviso por contratação e evento (`expiring` ou `expired`), registrado em `ADMIN_AUDIT` (`action=commercial_notice`). A chave de propriedade `commercial_notice_*` é só um atalho: se for apagada, o registro persistente impede o reenvio.
- Renovação contínua já programada suprime o aviso. Falha de envio não gera registro (nova tentativa na próxima execução).
- A rotina para quando restam 30 envios diários de `MailApp` (reservados para recuperação de senha e verificação de conta). Lote máximo: 40.

### 3.5 Fila de e-mails

A manutenção diária remove da fila itens terminais com mais de 90 dias e reconcilia intenções pendentes.

## 4. Propriedades do script

Local: Apps Script, Configurações do projeto, Propriedades do script. **Este documento lista só nomes; nunca anote nem cole valores aqui, em e-mails ou em chats.** Quem tem acesso de edição ao projeto lê as propriedades: mantenha a lista de editores mínima.

| Propriedade | Nível | Para quê |
|---|---|---|
| `AUTH_HMAC_SECRET` | Obrigatória (criada automaticamente) | Identifica destinatários e assina dados de autenticação. Não apague nem troque sem plano: invalida o que foi assinado |
| `AD_EVENT_SECRET` | Obrigatória (criada automaticamente) | Assina eventos de anúncios |
| `GAS_API_KEY_ID` | Obrigatória para a PWA | Identificador curto da chave do gateway (`kid`); igual ao segredo de mesmo nome no Worker |
| `GAS_API_SIGNING_SECRET` | Obrigatória para a PWA (32 caracteres ou mais) | Segredo de assinatura HMAC do gateway; igual ao do Worker. Sem chave válida, o `doPost` recusa tudo |
| `GAS_API_KEY_ID_PREVIOUS`, `GAS_API_SIGNING_SECRET_PREVIOUS` | Temporárias | Chave anterior, só durante a rotação (seção 6) |
| `APP_PUBLIC_BASE_URL` | **Obrigatória em modo PWA** | Origem pública do Worker (`https`, sem usuário e senha, sem `?` nem `#`) usada em links de e-mail, perfil, TV, QR e redirecionamentos. Sem ela, em modo PWA, nenhum link é criado |
| `PUBLIC_LINKS` | Opcional | `legacy` = reversão total (links voltam ao Web App). Normalmente ausente |
| `NOTIFICATIONS_BASE_URL` | Recomendada até a migração | URL `/exec` da implantação (nunca `/dev`) para os links dos e-mails gerados por gatilho. **Ignorada quando `APP_PUBLIC_BASE_URL` existe** (esta vence: os links seguem a Cloudflare); depois da migração pode ser apagada |
| `EDITOR_OWNER_EMAIL` | Recomendada | Fixa o e-mail do proprietário e reforça a trava das funções do editor. Se for definida com outro e-mail, até o proprietário é recusado (falha segura) |
| `APP_ENVIRONMENT` | Não deve existir em produção (ou `producao`) | Qualquer outro valor torna o envio de e-mails simulado e faz o gateway recusar o Worker de produção (`WRONG_ENVIRONMENT`) |
| `LEGACY_WEB_ACCESS` | Opcional | Ausente ou `on`: acesso direto antigo (`doGet`) ligado. `off`: `GET /exec` devolve só uma página estática com o novo endereço; o `doPost` continua funcionando; efeito imediato, sem nova publicação. Para voltar, apague a propriedade |
| `SPREADSHEET_ID` | Condicional | Planilha, se o projeto não estiver vinculado a ela. Sem planilha ativa nem esta propriedade, o sistema falha com `DATABASE_NOT_CONFIGURED` (nunca usa planilha padrão) |
| `SUPERADMIN_USER_ID`, `SUPERADMIN_TOTP_SECRET`, `SUPERADMIN_RECOVERY_HASHES` | Obrigatórias para o superadmin | Identidade, segundo fator e códigos de recuperação |
| `SUPERADMIN_SETUP_*` | Só na configuração inicial | Dados temporários do primeiro acesso do superadmin; remover depois de usar |
| `PROXY_IA_URL`, `PROXY_IA_KEY`, `PROXY_IA_MODEL`, `PROXY_IA_ALLOWED_HOSTS`, `PROXY_IA_TOKEN_LIMIT_FIELD` | Opcionais (só com IA) | Endpoint, chave, modelo, lista de hosts permitidos e campo de limite de tokens do proxy de IA. Sem elas a IA fica indisponível e reserva e painel seguem funcionando |
| `NOTIFICATIONS_TRIGGER_MINUTES` | Opcional | Intervalo do gatilho de e-mails: 1 (padrão), 5, 10, 15 ou 30. Reinstale o gatilho depois de mudar |
| `NOTIFICATIONS_PAUSED` | Gerenciada | `true` quando o processamento está pausado (use `pausarNotificacoes` e `retomarNotificacoes`) |
| `NOTIFICATIONS_REAL_SEND_AUTHORIZED`, `NOTIFICATIONS_TEST_ALLOWLIST`, `NOTIFICATIONS_ALLOWED_HOSTS` | Opcionais, controle de envio e de links | Autorização de envio real fora de produção e lista de caixas de teste; hosts extras aceitos nos links. Detalhes em `docs/CONFIGURACAO_NOTIFICACOES.md` |
| `AVATAR_FOLDER_ID` | Gerenciada | Pasta de fotos de perfil (criada na primeira foto) |
| `AD_EVENTS_PURGE_ENABLED`, `AD_MAX_EVENTS_PER_CAMPAIGN_MINUTE` | Opcionais | Libera a exclusão de eventos consolidados (3.3); limite de eventos por campanha por minuto |
| `COMMERCIAL_POLICY_ACTIVE`, `ADS_ACTIVE` | Estado dos módulos | `true` quando o módulo comercial ou de anúncios foi ativado pelo superadmin |
| `DB_SCHEMA_VERIFIED` | Gerenciada | Marca que o esquema do banco foi verificado; apagar força uma nova verificação aditiva na próxima requisição |
| `LAST_PLATFORM_MAINTENANCE_AT`, `LAST_APPOINTMENT_MAINTENANCE_AT`, `LAST_AI_USAGE_FLUSH_AT`, `LAST_AD_EVENT_FLUSH_AT` | Gerenciadas | Carimbos da última manutenção; alimentam o diagnóstico |
| `LEGACY_HASH_CUTOFF`, `AI_CONFIG_ERROR_*`, `NOTIF_*`, `AD_SEEN_CLEANUP_AT`, `SUPERADMIN_SESSION`, `SUPERADMIN_PENDING` e outras de estado | Gerenciadas | Estado interno (sessões, travas, cursores). Não edite à mão |

Sem `appsscript.json` versionado: no editor, confira que o runtime é V8 e **não altere** o fuso nem os escopos já configurados (o sistema usa `America/Sao_Paulo`). Se o manifesto tiver `oauthScopes`, ele precisa conter, no mínimo, `script.send_mail`, `script.scriptapp`, `spreadsheets` e `userinfo.email`, além dos que o projeto já usava; o Web App deve continuar "Executar como: Eu" e "Qualquer pessoa" (a proteção vem da assinatura HMAC).

## 5. Cotas do Apps Script que importam

Fonte: documentação oficial consultada em 14/12/2026. Confira a página oficial antes de decisões de capacidade.

| Recurso | Conta pessoal | Google Workspace |
|---|---|---|
| Tempo por execução | 6 min | 6 min |
| Execuções simultâneas por usuário | 30 | 30 |
| Leitura e gravação de Propriedades por dia | 50.000 | 500.000 |
| Chamadas `UrlFetch` por dia | 20.000 | 100.000 |
| E-mails (`MailApp`) por dia | 100 | 1.500 |
| `CacheService` | 100 KB por valor, 1.000 itens, TTL máximo de 6 h | idem |

Consequências no projeto:

- Não há limite diário de requisições do Web App documentado nas páginas consultadas. O gateway grava propriedades só para o nonce de operações que **gravam** (cerca de 2 operações de propriedades por escrita); leituras usam apenas cache.
- Um gatilho a cada minuto são 1.440 execuções por dia. A duração real de uma execução ociosa **ainda não foi medida** no Apps Script. Se o tempo diário de gatilhos for limitante, use `NOTIFICATIONS_TRIGGER_MINUTES=5` ou `10` e reinstale o gatilho.
- E-mails: o código reserva 30 envios por dia para recuperação de senha e verificação de conta (os avisos de vencimento param quando restam 30). Cota ilegível significa que **nada é enviado** até ser possível ler.
- Modo TV: o limite de consultas é de 30 por minuto por profissional, com um fusível global de 160.000 por dia dividido por 8 a cada hora. Mais de 10 a 12 TVs do mesmo profissional pode gerar `RATE_LIMIT` transitório (recupera em cerca de 1 min).

## 6. Rotação de chaves do gateway (sem indisponibilidade)

O gateway aceita duas chaves ao mesmo tempo e escolhe pelo `kid` do envelope. Não use `wrangler secret put`: os segredos do Worker entram pelo arquivo gerado por `npm run segredos` e pela publicação.

1. Gere um novo segredo (32 caracteres ou mais, aleatório) e um novo id (por exemplo `k2`). Anote-os só no seu gerenciador de senhas.
2. No Apps Script: mova os valores atuais para `GAS_API_KEY_ID_PREVIOUS` e `GAS_API_SIGNING_SECRET_PREVIOUS` e grave os novos em `GAS_API_KEY_ID` e `GAS_API_SIGNING_SECRET`.
3. No computador de publicação: `npm run segredos` (informando o **novo** segredo e id) e `npm run deploy:producao`. A nova versão do Worker leva os segredos novos junto.
4. Confirme com `node scripts/smoke.mjs <URL>` e confira as Execuções do Apps Script (sem `INVALID_SIGNATURE`).
5. Depois de alguns minutos, apague as propriedades `_PREVIOUS`.

Se algo der errado antes do passo 5, a chave anterior ainda vale: reverta a publicação do Worker (`docs/ROLLBACK.md`). As demais chaves (`AUTH_HMAC_SECRET`, `AD_EVENT_SECRET`, TOTP do superadmin) não têm rotação paralela: troque-as somente com plano de impacto (sessões e dados assinados deixam de valer).

## 7. Diagnósticos do superadmin

Superadmin, Diagnóstico (somente leitura, sem dados pessoais). Mostra a identidade da implantação (identificador da versão, versão do esquema, ambiente, referência da implantação) e áreas com estado Normal, Atenção, Falha ou Não verificado:

- Banco de dados (esquema e cabeçalhos), Segurança e integridade, Inteligência artificial, Publicidade.
- Manutenção (execução diária e buffers; atenção acima de 36 h), Operações pendentes (com os itens e o último erro).
- E-mails automáticos (gatilho ausente ou duplicado, processador sem execução recente, última execução com erro).
- Pressão sobre o inventário de propriedades.

Ação disponível: "Consolidar pendências", que roda a consolidação sob demanda (mesmo trabalho da rotina diária, menos os avisos de vencimento e a manutenção da fila de e-mails) e registra a ação na auditoria.

## 8. Atualizar o Apps Script

Procedimento completo, arquivo a arquivo, em `docs/ATUALIZACAO_APPS_SCRIPT.md`. Resumo:

1. Backups: cópia da planilha, versão salva do Apps Script e `inventariarConfiguracao`.
2. `npm run pacote:apps-script`: gera `pacotes/apps-script/` (conjunto completo), `pacotes/atualizacao-incremental/` (só o que mudou desde a versão instalada de referência) e a lista de criar, substituir e remover.
3. Colar os arquivos no editor (sempre incluindo `Diagnostico.gs`) e rodar `diagnosticarInstalacao` até responder "Instalação coerente".
4. Só então: Implantar, Gerenciar implantações, editar a implantação **existente**, Versão: Nova versão, Implantar. Isso mantém a URL `/exec`; criar implantação nova gera outra URL e exige atualizar o segredo `GAS_API_URL` do Worker.
5. No computador de publicação, depois de colar: `npm run pacote:marcar-instalado`, para que os próximos pacotes incrementais usem esta versão como referência.
6. Rodar a parte H do checklist de `docs/TESTES.md`.

Os arquivos do pacote são só os `.gs` e `.html` do Apps Script; `frontend/`, `worker/`, `scripts/`, `tests/`, `docs/`, `dist/`, `backups/`, `pacotes/` e `*.mjs` nunca vão para o editor.

## 9. Como identificar a versão instalada

- **`diagnosticarInstalacao`** (editor): confere cada arquivo do projeto contra o carimbo esperado em `Diagnostico.gs`. O carimbo de cada arquivo é o hash do **conteúdo** dele: arquivo igual, carimbo igual. O resultado devolve o identificador do conjunto (`release`) e nomeia o que falta ou está defasado. Limite: arquivos extras ou obsoletos no editor **não** são detectáveis; compare a lista do editor com `pacotes/apps-script.sha256.txt`.
- **Superadmin, Diagnóstico**: mostra o identificador da versão da aplicação (`APPLICATION_RELEASE_ID`, constante em `PlatformDiagnostics.gs`, fixada na versão implantada, ao contrário das propriedades, que valem para todas as versões), a versão do esquema e uma referência curta da implantação. Atualize a constante antes de criar uma nova versão da implantação.
- **Apps Script, Implantar, Gerenciar implantações**: número da versão em uso e URL `/exec`.
- **Referência do repositório**: `scripts/versao-instalada.json` guarda o conjunto considerado instalado (atualizado por `npm run pacote:marcar-instalado`, depois da conferência). O código-fonte do projeto não recebe carimbo; só as cópias em `pacotes/`.
