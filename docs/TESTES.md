# Testes e validação

Este documento diz como rodar os testes automáticos, o que eles cobrem, o que **não** provam e qual roteiro manual executar depois de publicar. Para o passo a passo de publicação e reversão, veja `docs/GUIA_PUBLICACAO_PRODUCAO.md` e `docs/ROLLBACK.md`. Para a arquitetura que os testes exercitam, veja `docs/ARQUITETURA.md`.

> **Não citamos totais de testes aqui.** Eles mudam a cada alteração: rode o comando e leia a saída (aprovados, falhos, pulados).

## 1. Como rodar

Requisito: Node 20 ou superior e `npm ci` já executado. Nenhum comando abaixo publica nada, usa credenciais ou fala com Google ou Cloudflare (exceto o `smoke.mjs`, que consulta a URL que você informar).

| Comando | O que faz |
|---|---|
| `npm test` | Testes de backend e de regras em Node: `node --test tests/*.test.js`. Rápido; não precisa de navegador. |
| `npm run test:browser` | Testes de navegador: `node --test --test-concurrency=2 tests/browser/*.browser.js`. Usa o **Chrome ou Edge instalado na máquina** por meio de `playwright-core` (não baixa navegador). Se o navegador não for encontrado, defina `BROWSER_PATH` com o caminho do executável. Sem navegador (ou sem `playwright-core`), os testes são **pulados com o motivo** na saída; leia a saída para não confundir "pulado" com "passou". |
| `npm run verificar` | Validação geral em um comando: manifesto da API em dia, testes de backend, build da PWA e geração do pacote do Apps Script. Para no primeiro passo que falhar. |
| `npm run verificar -- --navegador` | Igual ao anterior e inclui os testes de navegador (mais lento). |
| `npm run verificar -- --dry-run` | Igual ao primeiro e inclui o ensaio de publicação do Worker (`wrangler deploy --dry-run`, empacota localmente, não publica). As duas opções podem ser combinadas. |
| `node scripts/api-manifest.mjs --check` | Confere que a lista de operações permitidas (Worker e `ApiOperations.gs`) está em dia com as funções `apiXxx` de `Code.gs`. Sai com código 1 se estiver defasada. Sem `--check`, **regrava** os arquivos gerados. |
| `node scripts/smoke.mjs <url>` | Verificação rápida e somente leitura de uma implantação no ar (ou `http://127.0.0.1:8787` no desenvolvimento local): página inicial, cabeçalhos, manifest, Service Worker, offline, CSRF e cadeia de bootstrap. Imprime `OK`/`FALHA` por item e sai com código 1 se algo falhar. O certificado TLS é sempre verificado. |
| `npm run build` | Gera `dist/` (necessário para ver a PWA; os testes de build o regeneram em área própria). |
| `npm run deploy:dry-run` | Build + ensaio de publicação do Worker, sem publicar. |

Observações:

- **Automação (GitHub Actions, `.github/workflows/ci.yml`):** em todo PR e push na `main` roda `npm ci` → `npm audit --omit=dev` → manifesto da API → `npm test` → `npm run test:browser` → `npm run build` → `npm run deploy:dry-run` → `npm run pacote:apps-script`. Lá `EXIGIR_NAVEGADOR=1`: sem Chrome os testes de navegador **falham** em vez de serem pulados. Localmente, sem Chrome/Edge, eles são pulados com aviso (use `EXIGIR_NAVEGADOR=1` para forçar falha).
- **Cloudflare Workers Builds** roda só `npm test && npm run build` (sem navegador); o CI do GitHub é a verificação completa.
- Um arquivo isolado roda com `node --test tests/<arquivo>.test.js` (ou `tests/browser/<arquivo>.browser.js`).
- O desenvolvimento local (`npm run dev`) sobe um backend simulado; serve para olhar telas, não para validar regras.
- O repositório não tem `appsscript.json` versionado: nenhum teste verifica escopos OAuth do projeto real.

## 2. O que cada família de testes cobre

Os arquivos estão em `tests/`. Aqui eles aparecem agrupados por tema; para achar o teste de um assunto, procure pelo nome do arquivo.

### 2.1 Testes de Node (`tests/*.test.js`)

Os arquivos `.gs` **reais** são carregados em uma área isolada (`vm`) com planilha, cache, trava e propriedades simulados em memória. Os "mundos" prontos ficam em `tests/helpers/` (`backend-world.js`, `world.js`, `gateway-world.js`, `worker-world.js`, `notifications-world.js`, `announcements-world.js`, `tv-*`, entre outros) e os dados fixos em `tests/fixtures/`.

| Tema | Arquivos (padrão de nome) | O que verifica |
|---|---|---|
| Agendamentos e regras de negócio | `appointment-maintenance`, `backend-mobile-appointments`, `operational-integrity`, `concurrency-and-failures`, `concurrency-and-release`, `chat-and-calendar`, `address-redirect`, `service-audience`, `registration-and-locations` | Reserva, remarcação, cancelamento, expiração, disputa pelo mesmo horário, travas, recuperação de falhas, regras por público do serviço, cadastro e endereços |
| Banco de dados e migração | `database-columns`, `database-delete-and-readonly`, `migration-v24`, `properties-retention`, `cache-domains`, `public-settings-sync` | Esquema e cabeçalhos, inicialização aditiva e repetível, leitura sem efeito colateral, retenção de propriedades, invalidação de cache |
| Autenticação e segurança | `auth-security`, `invalid-role-auth`, `editor-security`, `frontend-security-and-rendering`, `data-minimization` | Sessões, papéis, limites de tentativa, trava do proprietário nas funções do editor, escape de conteúdo na tela, minimização de dados pessoais |
| Gateway, Worker e publicação | `api-gateway`, `worker-bff`, `pwa-build`, `deploy-config`, `ci-config`, `transfer-package`, `backup-inventory` | Assinatura HMAC, expiração, replay, ambiente errado, operação desconhecida; cookies, CSRF, limites e tradução de erros no Worker; build determinístico, CSP, manifest, ausência de segredos em `dist/`; travas do deploy; pacote de transferência; inventário de configuração sem valores |
| Painel profissional e cliente | `professional-panel-backend`, `panel-integrity`, `client-mobile-ui`, `profile-ui`, `backend-mobile-conversation`, `boost-panel-and-modals` | Contratos de dados do painel, integridade dos indicadores, interface mobile, perfil, conversa |
| Avaliações | `professional-reviews`, `reviews-privacy`, `superadmin-review` | Nota e média, comentário público só com consentimento, avaliação privada, moderação, paginação |
| Comunicados | `announcements-audit`, `announcements-backend`, `announcements-schema`, `announcements-superadmin-client` | Rascunho/publicação, direcionamento, leitura, expiração, proteção contra fórmulas de planilha |
| Comercial e publicidade | `commercial-onboarding`, `commercial-notifications`, `backend-commerce`, `superadmin-commerce`, `superadmin-plan`, `advertising-*`, `backend-ad-events` | Estado de contratação calculado pela data, assinatura, avisos de vencimento, campanhas, frequência, eventos de anúncio |
| Notificações por e-mail | `notifications-events`, `notifications-queue`, `notifications-coverage`, `notifications-security-ops`, `notifications-superadmin-client`, `email-redesign` | Geração por evento, fila, tentativas, expiração, cota, dry-run, diagnóstico, modelos de e-mail |
| Lista de espera, clientes e fidelidade | `waitlist`, `waitlist-scale`, `pro-clients`, `loyalty`, `loyalty-compensation`, `engagement-admin`, `engage-client`, `pro-engage-ui`, `engagement-superadmin-client`, `superadmin-loyalty-ui`, `civil-time` | Pedido de aviso e limites, detecção de vaga e revalidação antes do envio, cooldown/lote, clientes do profissional (filtros, busca, paginação), crédito único por atendimento, **saldo de créditos e estorno compensatório** (LC01–LC12: o estorno de um crédito revoga só a recompensa ligada a ele e devolve os demais créditos ao saldo; invariantes com sequências pseudoaleatórias de semente fixa; vários ciclos; recompensa resgatada sinalizada sem cobrança; idempotência e retomada de escrita interrompida; prévia somente leitura e `STALE_ACTION`), resgate e valor no recebimento, configuração global, telas do cliente, do profissional e do superadmin (LU01–LU08: Fidelidade da Central Individual com prévia, motivo e confirmação obrigatórios), **dia civil no fuso do sistema** (T01–T09 com relógio controlado: 20h59/21h00/23h59/00h00 de São Paulo, virada de mês e de ano, ano bissexto, horário de verão histórico, guarda contra `toISOString().slice(0,10)` no cliente). **Escala da lista de espera** (1.000/10.000/50.000 solicitações: elegibilidade, prioridade por ordem de adesão, lote, cooldown também dentro do mesmo ciclo, retentativa após falha parcial sem segundo lote, cancelamento e remarcação simultâneos, disputa da mesma vaga, tamanho da resposta e leitura seletiva): `MEASURE=1 node --test tests/waitlist-scale.test.js`. Fidelidade e clientes: `MEASURE=1 node --test tests/loyalty.test.js tests/pro-clients.test.js`. Detalhes em `docs/LISTA_ESPERA_CLIENTES_FIDELIDADE.md` |
| Modo TV | `tv-board`, `tv-capacity`, `tv-hardening`, `tv-qr`, `tv-rollback`, `tv-sync` | Credencial da TV, sincronização, cache e limites de consulta, QR, reversão |
| IA | `ai-*` | Política de endpoint, guarda de entrada, escolha de ferramentas, telemetria, descarga de uso, conversa. A IA externa é sempre simulada |
| Superadmin | `superadmin-client`, `superadmin-dom-flows`, `superadmin-e2e-flows`, `superadmin-overview` | Fluxos das telas administrativas, visão geral, diagnóstico |
| Análises e escala | `analytics-simplified`, `scale-benchmarks` | Indicadores simplificados e custo (leituras de planilha, bytes) por volume de dados, em simulação |
| Homologação | `homologacao` | A trava de `Homologacao.gs` (seção 5) |

### 2.2 Testes de navegador (`tests/browser/*.browser.js`)

Chrome/Edge headless via Playwright, com backend simulado (o Apps Script entra como *stub* de `google.script.run`, ou como `.gs` real em `vm` quando o teste usa o Worker). Há emulação de viewport, toque, tema claro/escuro, relógio simulado e teclado virtual.

| Tema | Arquivos (padrão de nome) |
|---|---|
| PWA e infraestrutura do navegador | `pwa` (manifest, ícones, headers, CSP sem violações, Service Worker, offline, instalação, aviso de atualização, kill switch, CSRF, sessão adulterada, multi-aba, o pacote do painel só baixa ao abrir o painel), `intro` (abertura sem apresentação: nada cobre a tela, interação imediata), `lazy-modules` (LM1–LM5: a Início não baixa módulos secundários nem o painel; módulo baixado uma vez; falha e nova tentativa; cadastro só baixa a conta ao abrir) |
| Autenticação e cliente | `auth`, `auth-redesign` (login, cadastro em 2 etapas, recuperação em 3 etapas, 320–430 px, claro/escuro), `client-mobile`, `home-quick-booking` (reserva rápida na Início, 2 toques, rascunho após login, login com uma só consulta privada, RS1 troca rápida de dia descarta resposta antiga, RS2 troca de conta sem dados anteriores, RS3 backend antigo sem `apiGetSessionBoot`), `markdown-lazy`, `chat`, `reviews-redesign` |
| Desempenho móvel | `mobile-performance` (visitante abre só com `bootstrap`; LCP da carga ≤ 2,5 s sem estrangular; CLS; troca de aba: mediana, JS síncrono e pior caso; INP só registrado; ver `docs/MELHORIAS_MOBILE.md`) |
| Painel profissional | `professional-panel`, `panel-refresh`, `pro-reviews-dashboard`, `analytics`, `home-and-tv-settings`, `activation-center`, `commercial-onboarding`, `engagement-visual` (cliente e profissional: Perfil, Minhas listas, Minha fidelidade, Clientes, Fidelidade e Lista de espera; claro/escuro, 320–430 px; sem rolagem horizontal, sem conteúdo cortado, alvos ≥ 44 px, sem dados sensíveis na tela; dados fictícios e backend real em memória) |
| Superadmin | `superadmin-layout`, `superadmin-modals`, `superadmin-offer`, `notifications-superadmin`, `engagement-superadmin` (Fidelidade da Central Individual: tabelas, prévia, confirmação, estorno; claro/escuro, 320–1280 px) |
| Modo TV | `tv`, `tv-link`, `tv-rollback` |
| Notificações | `notifications-deeplink`, `notifications-email-layout` (renderização do HTML do e-mail no Chromium) |
| Acessibilidade e layout | `app-a11y`, `panel-a11y`, `public-layout` (foco, rótulos, contraste, larguras de 320 a 1920 px) |

Arquivos de apoio: `harness.js`, `fixtures.js`, `tv-fixtures.js`, `pwa-env.js`, `a11y-shared.js`.

## 3. O que os testes NÃO provam

Testes aprovados **não equivalem** a validação em ambiente real. Em particular, nada abaixo foi validado pelos testes automáticos:

- **Apps Script real**: Planilhas, `MailApp`, `LockService`, `CacheService` e `PropertiesService` são simulados. Latência, redirecionamento 302 do Web App, cotas, duração de gatilhos e mensagens de erro reais só aparecem depois do deploy. Também não é validado o comportamento do iframe do Apps Script nem de `google.script.url.getLocation` (relevante para o fragmento `#tv=`).
- **Clientes de e-mail**: nenhuma renderização em Gmail, Outlook ou Apple Mail, em claro ou escuro. O teste de layout usa Chromium.
- **Cloudflare real**: certificado, `_headers`, `run_worker_first`, cotas e limites do plano.
- **Aparelhos reais**: Android, iPhone/Safari, Firefox, Smart TVs, câmeras de celular lendo o QR, teclado virtual de verdade, leitores de tela (TalkBack, VoiceOver, NVDA). Os testes usam Chromium headless; iOS é simulado por *user agent*.
- **Desempenho real**: não há medição de Core Web Vitals (LCP/INP/CLS), nem de tempo com rede e Apps Script reais. As ferramentas de medição (seção 4) são sintéticas.
- **Efeitos externos**: envio real de e-mail, pagamento real, IA paga real.
- **Escopos OAuth do projeto**: o manifesto `appsscript.json` não é versionado.

Consequência prática: depois de publicar, execute o checklist da seção 6. Falhas nas partes A a I são bloqueantes para produção; a parte J (Modo TV) só bloqueia quem for usar o Modo TV; a parte K é informativa.

## 4. Ferramentas de medição manual (`measure-*`)

Scripts **sintéticos**, para comparar antes e depois de uma mudança. Não são números de produção (sem rede, sem Apps Script). Não fazem parte do `npm test`.

| Comando | O que mede |
|---|---|
| `node tests/measure-commercial.js` | Custo do resumo comercial do profissional, do histórico e da oferta pública por volume de contas e pagamentos (leituras de planilha, bytes, tempo) |
| `node tests/measure-reviews.js` | Custo da página pública de avaliações por volume de avaliações |
| `node tests/measure-tv.js` | Leituras de planilha por sincronização da TV (cache frio e aquecido), tamanho do payload e peso da página |
| `node tests/measure-tv-capacity.js` | Recusas por limite, maior intervalo entre dados recebidos e leituras para 1 a 12 TVs, com relógio simulado |
| `RUNS=7 CPU=4 node tests/browser/measure-panel.js` | Tempo do painel profissional em Chrome com CPU limitada (`RUNS` = repetições, `CPU` = fator de lentidão) |
| `RUNS=9 CPU=4 node tests/browser/measure-superadmin.js` | Tempo da gestão (Superadmin) em Chrome com CPU limitada: painel pronto, FCP/LCP/CLS, troca de seção com e sem cache e RPCs por troca (backend simulado; ver `docs/REESTRUTURACAO_SUPERADMIN.md`) |
| `MEASURE=1 node --test tests/superadmin-users-central.test.js` | Escala sintética de Usuários (1 mil a 100 mil) e Avaliações (1 mil a 50 mil): leituras, payload e tempo |

Para números reais, use o aparelho (seção 6, parte E) e a aba Execuções do Apps Script.

## 5. Homologação

**Não há infraestrutura permanente de homologação**: a decisão do responsável é validar em produção com testes de fumaça controlados, com backup prévio e critério de reversão (`docs/GUIA_PUBLICACAO_PRODUCAO.md` e `docs/ROLLBACK.md`). Isso é um risco aceito, não uma homologação; nenhuma validação em ambiente isolado é declarada.

`Homologacao.gs` continua no projeto para o caso de um projeto Apps Script e uma planilha de **teste** (nunca os de produção) serem criados. As funções abaixo começam por `editorOwnerOnly_()` (só o proprietário executa, no editor) e por uma trava de ambiente:

| Função (editor) | O que faz |
|---|---|
| `homologacaoFormulas` | Mostra como o Sheets real guarda e devolve textos que começam com `=`, `+`, `-`, `@`, apóstrofo, espaço, tab e espaço não separável, em abas com formato texto e formato Geral. Esperado em todos os itens: `virou_formula: false` e `ida_e_volta_identica: true`. Qualquer `false` bloqueia |
| `homologacaoMigracao` | Roda a inicialização do banco duas vezes. Esperado: `abas_existentes_alteradas: []`, `segunda_execucao_identica: true`, abas de comunicados com os cabeçalhos esperados |
| `homologacaoLimpar` | Remove somente abas temporárias `__HOMOLOG_*`. Nenhuma função apaga dados de negócio |

Trava: a execução só prossegue se a propriedade `APP_ENVIRONMENT` for exatamente `homologacao` **e** `HOMOLOGATION_SPREADSHEET_ID` for igual ao ID da planilha em uso; caso contrário devolve `HOMOLOGATION_REFUSED` e nada é feito. Nunca há planilha padrão nem alternativa de produção. Em produção essas duas propriedades **não devem existir**, e então tudo é recusado.

Quando usar:

- Antes de uma mudança que altere como textos são gravados na planilha ou o esquema do banco, se você quiser prova no Sheets real e não só na simulação.
- Para ensaiar as pendências da seção 7 sem tocar em dados reais.

Cuidados de ambiente próprio:

- Projeto e planilha **novos**, sem dados pessoais e sem copiar propriedades de produção (segredos, `PROXY_IA_*`, `SUPERADMIN_*`, `SPREADSHEET_ID` de produção). Contas fictícias (2 profissionais, 1 cliente, 1 superadmin de teste).
- Integrações externas desligadas (sem `PROXY_IA_*`, sem pasta de fotos de produção).
- Com `APP_ENVIRONMENT` diferente de vazio/`producao`, o envio de e-mails é **simulado** (dry-run) e o gateway **recusa** o Worker de produção (`WRONG_ENVIRONMENT`). Por isso a propriedade jamais deve ser definida no projeto de produção.
- Confira o ID da planilha a olho antes de executar. Não suba `Homologacao.gs` com `APP_ENVIRONMENT=homologacao` em produção.
- Registre data, versão da implantação, saída JSON de cada função e capturas. Sem evidência, o item conta como não executado.

## 6. Checklist de validação manual pós-publicação

Executar **depois** do smoke test (`node scripts/smoke.mjs <URL-de-produção>`) passar, na URL definitiva do Worker. Marque cada item com data e horário. **Parou ou estranhou? Não continue**: consulte a seção de erros e a de reversão do guia de publicação e `docs/ROLLBACK.md`.

Regras:

- **Dados fictícios.** "Cliente Teste", "Barbearia Teste", telefones fictícios em formato válido. Nada de dados de pessoas reais.
- **Nenhum pagamento real.** "Recebimentos" são registros manuais no painel. Se existir cobrança de assinatura real, pare na tela de oferta.
- **E-mail real só com autorização específica** (itens marcados com ✉). Cadastro, verificação e recuperação de senha enviam e-mail de verdade, pela conta do Apps Script e consumindo a cota diária. Use endereços seus. Notificações de agendamento (módulo desativado por padrão) exigem autorização separada.
- **IA paga só com autorização específica** (itens marcados com IA): no máximo 3 perguntas curtas e depois encerre o teste.
- Visitante em aba anônima; segunda conta em outro navegador ou perfil.
- Se uma tela mostrar um código de erro (ex.: `UPSTREAM_REJECTED`), anote o código e o horário.

### Parte A. Publicação, visitante e segurança básica

- [ ] A1. `node scripts/smoke.mjs <URL>` termina sem "FALHA".
- [ ] A2. A URL abre com HTTPS válido, sem aviso de certificado, em poucos segundos.
- [ ] A3. `…/?p=<slug de profissional de teste>` abre a página pública (depois da parte C).
- [ ] A4. `/superadmin/` e `/tv/` carregam (a TV sem chave mostra "link inválido": esperado).
- [ ] A5. Endereços antigos `…/exec?page=superadmin` e `?page=tv` (acesso legado ainda ligado) continuam funcionando ou redirecionam, conforme `LEGACY_WEB_ACCESS`.
- [ ] A6. DevTools, Application, Manifest: nome, ícones e "Installable" sem erros. Service Workers: `sw.js` ativo.
- [ ] A7. Cookies: `__Host-sid` (após login) com HttpOnly e Secure; `__Host-csrf` com Secure; **nenhum token** em Local/Session Storage.
- [ ] A8. Console sem violações de CSP.
- [ ] A9. Network: chamadas `/api/v1/rpc/…` com `Cache-Control: no-store`; `/assets/*` servidos do cache; Cache Storage só com arquivos estáticos (`/assets/…`, `/offline`, ícones), **nenhuma** URL de `/api/`.

### Parte B. Cadastro, login e senha (cliente) ✉

- [ ] B1. Cadastrar "Cliente Teste" com e-mail seu, receber o código de 6 dígitos, confirmar e entrar logado.
- [ ] B2. Sair (Perfil, Sair) e entrar de novo com e-mail e senha.
- [ ] B3. Recuperar senha: pedir, receber e-mail, definir senha nova, entrar com ela.
- [ ] B4. Senha errada 3 vezes: mensagem clara. Após várias tentativas rápidas, aparece limite de tentativas (`RATE_LIMIT`), não erro técnico.
- [ ] B5. Duas abas/navegadores: sair em uma faz a outra voltar a visitante, sem mostrar dados da conta anterior.

### Parte C. Profissional, superadmin e assinatura

- [ ] C1. `/superadmin/`: entrar com a conta de superadmin e o código TOTP. Visão geral, contas, financeiro, auditoria e diagnóstico abrem sem erro.
- [ ] C2. Deixar a sessão administrativa expirar (ou **Sair**): volta ao login e recarregar não reabre. Ação sensível (ex.: aprovar cadastro profissional) pede nova autenticação quando exigido.
- [ ] C3. Cadastrar "Profissional Teste" ✉, completar o perfil (foto JPEG de até 100 KB salva) e, se o fluxo exigir, aprovar no superadmin.
- [ ] C4. Abrir o **Painel profissional** (botão no Perfil): o pacote do painel é baixado **só agora** (Network: `ProPanel…js`, `Analytic…js`, `ProfileUI…js`, `TvQr…js`, `TvView…js`).
- [ ] C5. Configurar serviços (nome, duração, preço fictício) e horários.
- [ ] C6. Mais, Assinatura: conferir oferta, período de teste e status **sem concluir pagamento real**.
- [ ] C7. Criar uma promoção de teste, conferir que aparece e que pode ser encerrada.

### Parte D. Agendamentos e avaliações

- [ ] D1. Como "Cliente Teste", agendar com o "Profissional Teste". No painel o agendamento aparece (em até cerca de 45 s ou ao reabrir).
- [ ] D2. Remarcar: o horário muda nos dois lados. Cancelar: consta cancelado e o horário volta a ficar livre.
- [ ] D3. Duas contas tentam o **mesmo horário** ao mesmo tempo: só uma consegue; a outra recebe horário indisponível.
- [ ] D4. Profissional marca "realizado" e registra recebimento de teste; conferir em Resultados (o "Recebido hoje" do Início bate com Resultados).
- [ ] D5. Cliente avalia (nota e comentário). Com consentimento, o comentário aparece no perfil público; **sem consentimento**, só o profissional vê, sem identificar o cliente.
- [ ] D6. Denunciar uma avaliação e moderar no superadmin (se disponível).

### Parte E. Notificações por e-mail ✉ (só com autorização específica)

- [ ] E1. Superadmin, Notificações: confirmar que o módulo está **desativado** e que nenhum envio automático ocorre.
- [ ] E2. *(Somente se autorizado)* Enviar e-mail de teste para o **seu** endereço; conferir remetente, texto e link. O link deve começar pela URL pública configurada. A configuração está em `docs/CONFIGURACAO_NOTIFICACOES.md`.
- [ ] E3. Abrir o link em outro aparelho: abre o app na tela certa, pedindo login.

### Parte F. Assistente de IA (só com autorização específica)

- [ ] F1. Cliente pede uma sugestão simples ("quero cortar o cabelo amanhã"): resposta coerente, sem dados de outra pessoa.
- [ ] F2. Encerrar o teste e conferir, no superadmin, que o consumo de IA é o esperado (poucas chamadas). Com a IA indisponível, reserva e painel continuam funcionando.

### Parte G. PWA: instalar, offline e atualizar

- [ ] G1. Android/Chrome: instalar pelo cartão ou menu e abrir em tela cheia pelo ícone.
- [ ] G2. iPhone/Safari: Compartilhar, Adicionar à Tela de Início e abrir pelo ícone.
- [ ] G3. Perfil (cliente) e Mais (profissional) têm **Instalar aplicativo**; a entrada some dentro do app instalado.
- [ ] G4. Modo avião e abrir o app: página "Você está sem conexão" com **Tentar novamente**; nenhuma ação é executada. Com a rede de volta, **Tentar novamente** abre o app.
- [ ] G5. Com o app aberto, perder a rede: faixa de aviso; tentar agendar falha com mensagem clara (nada fica pendente).
- [ ] G6. Após uma nova publicação (basta `APP_VERSION` diferente): aparece "Uma nova versão está disponível". **Depois** dispensa; **Atualizar agora** troca de versão e recarrega.

### Parte H. Apps Script

- [ ] H1. Execuções recentes sem `INVALID_SIGNATURE`, `WRONG_ENVIRONMENT` ou `REPLAYED_REQUEST` inesperados.
- [ ] H2. `auditarGatilhosAgenda` mostra os mesmos gatilhos anotados antes da publicação (`docs/MANUTENCAO.md`).
- [ ] H3. A cota de e-mail do dia (Apps Script, Cotas) é coerente com os itens ✉ autorizados.
- [ ] H4. `diagnosticarInstalacao` responde sem problemas bloqueantes.

Ao concluir tudo, siga para a etapa do guia que desativa o acesso antigo (`LEGACY_WEB_ACCESS=off`), observando 24 a 48 h.

### Parte I. Aparelhos reais e acessibilidade (60 a 90 min)

Android recente (Chrome), de preferência também um Android de entrada (até 3 GB de RAM), e um iPhone com notch (Safari). Opcional: tablet e desktop. Repita em tema claro e escuro. Marque OK, FALHA ou N/A, com observação e captura. **Falhas nesta parte são bloqueantes para produção.**

| # | Verificação | Esperado |
|---|---|---|
| I1 | Abrir o app | Sem apresentação animada: a Início (ou o esqueleto de carregamento) aparece direto e responde ao toque de imediato |
| I2 | Recarregar, abrir nova sessão, entrar e sair | Sempre direto ao conteúdo; link de consulta (`?code=`) também |
| I3 | "Reduzir movimento" no sistema | Nenhuma animação decorativa atrasa nem esconde o conteúdo |
| I4 | Cliente: Início, Agenda, dia e horário, confirmar | Fluxo completo; barra inferior visível; nada atrás do notch ou da barra de gestos |
| I5 | Cliente: campo do Assistente com teclado aberto | Campo visível acima do teclado; a barra inferior some com o teclado e volta ao fechar |
| I6 | Cliente: Perfil, editar dados | Campo focado nunca coberto; Salvar alcançável |
| I7 | Profissional: Início, Agenda, Serviços, Resultados, Mais | Navegação inferior, uma ação principal por tela, sem rolagem horizontal |
| I8 | Profissional: abrir atendimento (modal), "Outras ações", voltar | Modal na parte inferior, rola por dentro, Fechar funciona, o fundo não rola |
| I9 | Profissional: editar serviço com teclado aberto | Campos e Salvar acessíveis; ao fechar o teclado o layout volta |
| I10 | Profissional: Resultados, Minhas avaliações, Carregar mais | Estados de carregamento e fim corretos; nota nunca "0" sem avaliações |
| I11 | Profissional: Mais, Comunicados | Destaque no Início; leitura marcada ao abrir |
| I12 | Superadmin em tablet/desktop e celular | Menu, tabelas com rolagem própria, modais fecham com Esc e botão |
| I13 | Girar o aparelho num formulário | Sem perda do que foi digitado nem sobreposição |
| I14 | Texto do sistema a 130–200% | Nada ilegível ou cortado; botões tocáveis |
| I15 | Conexão lenta ou avião durante uma ação | Erro claro, botão volta ao normal, repetir não duplica |

Leitor de tela (TalkBack, VoiceOver; NVDA ou VoiceOver no desktop):

| # | Verificação | Esperado |
|---|---|---|
| I16 | Abrir o app | O leitor de tela vai direto ao conteúdo (não há camada decorativa) |
| I17 | Barra inferior | Cada aba com nome e "selecionado" na atual |
| I18 | Agenda do profissional | Cada atendimento como botão, com cliente, horário e situação |
| I19 | Abrir e fechar modal | Foco entra no modal, o título é anunciado, fechar devolve o foco ao item de origem |
| I20 | Formulários | Cada campo anuncia o rótulo; erros são lidos ao aparecer |
| I21 | Estrelas e notas | Lidas como "Nota 4,6 de 5", não como símbolos |
| I22 | Avisos (toast) e erros | Anunciados sem mover o foco |
| I23 | Gráficos de Resultados | Há alternativa textual (totais, média) |

Teclado (desktop): `Tab` em todas as telas com ordem lógica e foco sempre visível; `Esc` fecha modal e devolve o foco; zoom de 200% e 400% sem rolagem horizontal nem perda de função.

### Parte J. Modo TV em ambiente real

**Estado: pendente, nada disto foi validado em aparelho real nem em Apps Script real.** Só é bloqueante para quem for usar o Modo TV (em especial J1, J8, J10 e J13). Registre modelo e versão do navegador, data, OK ou FALHA e captura.

| # | Verificação | Esperado |
|---|---|---|
| J1 | Abrir `…/exec?page=tv&p=<slug>#tv=<chave>` (URL `/exec` e `/dev`) em desktop | A TV carrega. Anotar se `google.script.url.getLocation` entrega o hash do documento de topo (hipótese não confirmada pela documentação) |
| J2 | Primeiro acesso sem localStorage (janela anônima) com o link completo | Carrega, guarda a credencial e remove o fragmento da barra de endereço |
| J3 | Atualizar a página depois de J2 | Continua funcionando sem o fragmento |
| J4 | Bloquear cookies e dados de terceiros e abrir o link | Carrega; sem armazenamento o fragmento permanece e a atualização continua funcionando |
| J5 | Link novo com TV já autorizada | O link novo vence; a antiga é substituída |
| J6 | Trocar de profissional no mesmo aparelho | Credenciais dos outros profissionais deste aparelho são removidas |
| J7 | Link truncado | Aviso de link inválido; **não** usa a credencial antiga |
| J8 | Smart TV real (marca, modelo, ano, navegador): layout, fonte, QR, rotação de mensagens, tela cheia | Legível a distância, sem rolagem, sem corte nas bordas. **Não declarar compatibilidade de modelo sem este teste** |
| J9 | QR lido por Android (câmera nativa e Google Lens) e iPhone, a 2–3 m | Abre a página pública de agendamento do profissional |
| J10 | Revogar acesso no painel com a TV ligada | Em até cerca de 30 s a TV mostra "Acesso à TV indisponível", limpa os nomes e para de consultar |
| J11 | Gerar novo link com TV conectada | A TV antiga perde o acesso; a tela avisa disso; a nova abre com o link novo |
| J12 | Desligar o Wi-Fi da TV por 2 min e religar | "Conexão indisponível · dados de HH:MM" e recupera sozinha; após 10 min sem sincronizar oculta nomes e vagas |
| J13 | Execução prolongada (8 h ou mais, de preferência 24 h) | Sem travar, sem crescimento perceptível de memória, sem tela apagada, relógio correto na virada do dia |
| J14 | Executions do projeto com 1, 3 e 5 TVs | Conferir execuções por hora e tempo médio; estimativa não é medição |
| J15 | Com a TV aquecida, observar leituras de planilha | Cerca de 2 por minuto por profissional (reconstrução do snapshot); edição manual na planilha vale em até 60 s |
| J16 | 10 a 12 TVs do mesmo profissional ao mesmo tempo | Nenhuma exibe erro permanente; se aparecer limite, recupera em cerca de 1 min (limite de 30 consultas por minuto por profissional) |
| J17 | Reversão em projeto de teste: TV gravada como "Anônimo" e sem QR, voltar ao código anterior | **Antes**, revogar o acesso da TV. A versão anterior mostraria "Nome I."; nada é apagado |
| J18 | Painel, Mais, Modo TV em celular: abrir neste aparelho, copiar, gerar novo link (com confirmação), revogar | Textos claros; o link só aparece no aparelho que o gerou; sair da conta apaga o link guardado |

### Parte K. Medições no aparelho (opcional, recomendado)

Cronometrar o tempo até o painel profissional ficar utilizável em 4G e Wi-Fi no Android de entrada; perceber a troca entre abas (instantânea, até 1 s ou lenta); anotar modelo, versão do SO e do navegador.

### Registro

| Data | Quem | Itens com problema | Código do erro / observação |
|---|---|---|---|
| | | | |

### Se algo falhar

| Sintoma | Provável causa | O que fazer |
|---|---|---|
| `502 UPSTREAM_REJECTED` em toda chamada | Segredo ou `kid` diferentes entre Worker e Apps Script; implantação sem `doPost`; ambiente errado | Conferir `GAS_API_KEY_ID` e `GAS_API_SIGNING_SECRET` nos dois lados; reimplantar o Apps Script como **nova versão** da implantação existente |
| `502 UPSTREAM_INVALID_RESPONSE` | `GAS_API_URL` aponta para outra implantação, ou o Web App não está com acesso "Qualquer pessoa" | Corrigir a URL (`npm run segredos` e `npm run deploy:producao`) e o acesso |
| `403 CSRF_INVALID` no primeiro uso | Cookies bloqueados ou site em `http` | Usar HTTPS; liberar cookies |
| Tela branca com erros de CSP | Script externo novo | Ver o console; não afrouxar a CSP, hospedar o arquivo no próprio site |
| App "velho" depois do deploy | Aba antiga com Service Worker anterior | Usar o aviso de atualização; se persistir, kill switch (`docs/ARQUITETURA.md`) |
| `429` | Limite do Worker ou cota do plano | Aguardar e tentar de novo |
| Aviso de certificado | Certificado do subdomínio ainda propagando | Esperar alguns minutos; **não** ignorar o aviso |

## 7. Pendências que só o ambiente real responde

Nenhuma destas foi executada. Se um projeto de teste existir, é lá que se ensaiam (nunca em produção, e e-mail real só com autorização expressa):

- Migração do esquema de notificações em planilha de teste: coluna e aba da fila criadas, repetição sem duplicar.
- Instalação do gatilho de e-mails pelo editor (`prepararNotificacoesEmail`): um único gatilho e diagnóstico "Ativo" após a primeira execução.
- Dry-run em ambiente de teste: itens suprimidos por `DRY_RUN` e `MailApp` não chamado.
- Envio real isolado, autorizado: chegada, remetente e renderização em Gmail, Outlook e Apple Mail (claro e escuro), link e cota.
- Escopos do projeto (`script.send_mail` presente, nenhum escopo de caixa de entrada): bloqueado enquanto o manifesto não for versionado.
- Duração real de uma execução do gatilho (ociosa e com lote) e efeito de 1 min contra 5 ou 10 min.
- Mensagens de erro reais do `MailApp` (cota, destinatário inválido, ambíguo) para confirmar a classificação.
- Itens do Modo TV que dependem do Apps Script real: J1, J14, J15, J16 e J17.

## 8. Evidências geradas

Os testes de navegador gravam capturas de tela em `tests/browser/evidence/` (incluindo `engagement-*.png`: lista de espera, fidelidade, clientes e correção de crédito, com dados fictícios, cartão de instalação, aviso de atualização, página offline, temas claro e escuro em larguras de celular e desktop). A pasta é **gerada a cada execução** e fica fora do Git e do ZIP de entrega (`.gitignore`). São capturas de ambiente **simulado**; não servem como evidência da validação em aparelho real.
# Experimento D1 local (migração incompleta)

`node --test tests/d1-crypto.test.js` verifica salt individual, formato PBKDF2, senha incorreta e digest de token. Não é teste de integração de autenticação nem medição de CPU do Workers.

`migrations/0001_core.sql` e `0002_appointment_states.sql` foram aplicados com Wrangler local, sem acesso remoto. `PRAGMA quick_check` retornou `ok`. O smoke HTTP `node scripts/d1-smoke.mjs` confirmou `apiGetEngagementFeatures` no D1 local e ausência de fallback em operações não portadas. Consulte `docs/MIGRACAO_D1.md`: a migração continua incompleta; a suíte existente ainda exercita o backend Apps Script simulado.
