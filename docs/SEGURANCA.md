# Segurança — Agenda de Cortes (PWA + gateway)

Referência única de segurança do sistema. Vale desde o primeiro deploy: a ausência de usuários reais simplificou a **implantação**, não os requisitos.

* Arquitetura e fluxo de requisições: `docs/ARQUITETURA.md`.
* Passo a passo de publicação (dono dos comandos): `docs/GUIA_PUBLICACAO_PRODUCAO.md`.
* Recuperação e reversão: `docs/ROLLBACK.md`.
* Notificações por e-mail (configuração e operação): `docs/CONFIGURACAO_NOTIFICACOES.md`.
* Testes automatizados e o que cada suíte cobre: `docs/TESTES.md`.

Princípio central: o **Apps Script é a única fonte das regras de negócio e de autorização**. O Worker da Cloudflare é uma borda (BFF) que reforça defesas de rede, sessão e CSRF; ele **não** decide quem pode o quê.

## 1. Modelo de ameaças resumido

| Ameaça | Defesa |
|---|---|
| Roubo de token de sessão por XSS | Token só em cookie `HttpOnly`; o JavaScript vê apenas um marcador público (`@cookie.<8 hex>`). CSP sem `unsafe-inline` em scripts. |
| CSRF (site malicioso dispara ações) | `Origin` e `Sec-Fetch-Site` conferidos; `Content-Type: application/json` obrigatório; token CSRF ligado à sessão (HMAC) com *double-submit*; cookies `SameSite`. |
| Chamar o Apps Script sem passar pelo Worker | Todo `doPost` exige assinatura HMAC-SHA256 válida com segredo que só o Worker e o Apps Script conhecem. |
| Repetir uma requisição capturada | Janela de ±60 s + *nonce* único (cache; e registro persistente para operações que gravam). |
| Executar função arbitrária do Apps Script | Lista explícita de operações (`ApiOperations.gs`, gerada). Funções terminadas em `_` e funções do editor nunca entram. |
| SSRF (Worker chamando destino indevido) | `GAS_API_URL` só aceita `https://script.google.com/macros/s/<id>/exec`; redirecionamentos só para `script.googleusercontent.com`/`script.google.com`, por `GET`, sem corpo nem credenciais, no máximo 2 saltos. |
| Força bruta / abuso | Limites por faixa no Worker + limites de negócio no Apps Script (seção 4). |
| Vazamento de dados em cache | O Service Worker nunca toca `/api/`; a API responde `no-store` (seção 6). |
| Vazamento por logs | Logs do Worker: `{evento, ambiente, rid, operação, status, código, ms}`, **sem** argumentos, tokens, e-mails, telefones ou nomes. |
| Clickjacking | `frame-ancestors 'none'` e `X-Frame-Options: DENY`. |
| Visitante executando funções administrativas do projeto | Trava `editorOwnerOnly_()` nas funções públicas do editor (seção 8). |
| Isolamento entre contas | O navegador não escolhe a identidade: o Worker sobrescreve os tokens pelos dos cookies; CSRF ligado à sessão (seção 4). |

## 2. Autenticação e sessão

### 2.1 Cookies (HTTPS)

| Cookie | Atributos | Uso |
|---|---|---|
| `__Host-sid` | `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=14 dias` (sem `Domain`) | Sessão de cliente/profissional. |
| `__Host-asid` | `HttpOnly; Secure; SameSite=Strict; Path=/`; `Max-Age` conforme `absolute_hours` do backend (limitado a 1 min–24 h) | Sessão do superadmin. |
| `__Host-csrf` | `Secure; SameSite=Strict; Path=/`, legível pelo JS **de propósito** | Token CSRF. |

O prefixo `__Host-` impede que subdomínio ou conexão HTTP defina ou sobrescreva esses cookies. Em `http://localhost` (só desenvolvimento) os nomes não têm prefixo. Valor de cookie com caracteres fora do padrão é tratado como ausente.

### 2.2 Regras de sessão

* O navegador **não escolhe** o token: nas posições `authToken`/`token`/`adminToken` o Worker sobrescreve o valor pelo dos cookies. Um token de outra conta enviado pelo cliente é ignorado.
* Respostas de login, verificação e admin-login trocam o token real pelo marcador público; o token real vira cookie.
* Logout (`apiLogout`) revoga no backend e limpa cookies, emitindo CSRF novo. Se o servidor estiver inacessível, o app **continua mostrando a sessão ativa e avisa o erro** (não finge ter saído): o usuário tenta de novo. Evita falsa sensação de logout em aparelho compartilhado.
* `UNAUTHORIZED` e `ADMIN_SESSION_EXPIRED` vindos do backend viram 401 e apagam os cookies; o app abre como visitante.
* Várias abas: `BroadcastChannel` + marcador. Se outra aba trocar de conta ou sair, esta recarrega sem exibir dados da conta anterior.
* Regras do backend: sessão de cliente/profissional de 14 dias.

### 2.3 CSRF

Toda escrita exige, juntos: `Origin` igual ao site (quando enviado), `Sec-Fetch-Site: same-origin` (quando enviado), `Content-Type: application/json` e o token CSRF no cabeçalho igual ao do cookie e assinado para a sessão atual (`HMAC('csrf-v1|' + segredo, aleatório|sid|asid)`, chave derivada, nunca a mesma do gateway). Trocar de sessão invalida o token anterior. Token inválido não executa nada e devolve um token novo. Cliente que não é navegador (sem `Origin` e sem `Sec-Fetch-Site`) segue, mas ainda exige o token.

### 2.4 Superadmin: TOTP e reautenticação

* Login administrativo em duas etapas: conta autenticada + código **TOTP** (ou código de recuperação, de uso único e guardado só como *hash*). Falhas do segundo fator contam para bloqueio por tentativas; há também um limitador contra inundação de códigos.
* Sessão administrativa: expira por **ociosidade (15 min)** e por **duração absoluta (4 h)**; está ligada ao token de sessão da conta (trocar de conta a invalida).
* Operações sensíveis exigem **reautenticação por senha** (`ADMIN_REAUTH_REQUIRED`), com janela curta de validade.
* Token administrativo só no cookie `__Host-asid` (Strict). Login/reautenticação usam as faixas de limite `auth` (10/min) e `admin` (60/min).
* O TOTP e seus códigos de recuperação vivem nas propriedades do script; nunca em arquivo do projeto, chat ou planilha.

## 3. Gateway HMAC (`ApiGateway.gs` × `worker/security.mjs`)

Envelope JSON do `POST`: `{ v:1, env, kid, op, ts, nonce, rid, a, sig }`, onde `a` é o array de argumentos serializado (inclui os tokens que o Worker injeta, **cobertos pela assinatura**).

* **Assinatura:** HMAC-SHA256 (hex minúsculo) da string canônica `AC1\nenv\nkid\nop\nts\nnonce\nrid\nsha256hex(a)`. A mesma string é montada no Worker (WebCrypto), no Apps Script e nos testes (vetor fixo idêntico nos três).
* **Comparação em tempo constante.** Chave desconhecida e assinatura errada recebem **a mesma resposta** (`INVALID_SIGNATURE`): não revela quais `kid` existem.
* **Segredo mínimo de 32 caracteres.** Segredo curto é ignorado: o gateway nunca aceita chave fraca. Sem chave válida configurada, **recusa tudo** (`GATEWAY_NOT_CONFIGURED`).
* **Janela de tempo:** ±60 s (`EXPIRED_REQUEST`). Mantenha relógios sincronizados (o Cloudflare e o Google já são).
* **Ambiente:** o envelope carrega `env`; o gateway só aceita o ambiente do projeto (`WRONG_ENVIRONMENT`). Em produção a propriedade `APP_ENVIRONMENT` **não deve existir** (ou valer `producao`); o Worker de produção envia `producao`. Qualquer outro valor faz o gateway recusar o Worker.
* **Nonce / replay:** nonce único de 16–64 caracteres, vida de 150 s (maior que 2 × janela). Leituras: só cache (repetir uma leitura não altera estado). Escritas e autenticação: cache **e** registro persistente em 16 fragmentos de propriedades, sob trava curta; se a trava não vier, responde `BUSY` (503). Repetição devolve `REPLAYED_REQUEST`.
* **Operação:** nome precisa casar `api[A-Za-z0-9]+` e existir em `ApiOperations`; nome fora da lista é recusado sem tocar em nada (`UNKNOWN_OPERATION`). Argumentos: JSON válido, array, no máximo o nº de parâmetros da operação, sem chaves `__proto__`/`constructor`/`prototype`, profundidade ≤ 8. Corpo ≤ 200 000 caracteres; campo `a` ≤ 150 000.
* **Idempotência:** o Worker **nunca reenvia escrita**. Clique duplo gera outro envelope e é tratado pelos identificadores de operação que o backend já exige (`request_id`/`operation_id` em agendamento, pagamento, comunicados, avaliações). Uma escrita de resultado incerto (tempo esgotado) mostra erro ao usuário, que deve conferir antes de repetir.
* **Web App:** "Executar como: Eu" e "Quem tem acesso: Qualquer pessoa". A proteção não vem do Google, vem da assinatura HMAC.

### 3.1 Rotação de chave (sem indisponibilidade)

1. Gere novo segredo e novo id (ex.: `k2`) com `npm run segredos`, informando o **novo** id e o **novo** segredo. O programa não sobrescreve arquivo existente; como a publicação anterior já apagou o arquivo, ele cria um novo (se ainda existir um sobrando, confira com `-- --status` e apague-o).
2. No Apps Script, mova os valores atuais para `GAS_API_KEY_ID_PREVIOUS` / `GAS_API_SIGNING_SECRET_PREVIOUS` e grave os novos em `GAS_API_KEY_ID` / `GAS_API_SIGNING_SECRET`. O gateway aceita as duas chaves e escolhe pelo `kid` do envelope.
3. No Cloudflare, publique de novo com o arquivo de segredos novo (comando e confirmação no GUIA, Parte 7). A nova versão leva código e segredos juntos.
4. Depois de alguns minutos, apague as propriedades `_PREVIOUS`.

Rotação é **manual**. Ela também é a resposta a segredo vazado (`docs/ROLLBACK.md`).

## 4. Autorização no backend, isolamento e rate limiting

* **Autorização por proprietário e validações de negócio ficam no Apps Script** (funções `.gs`). O Worker só garante que o token vem do cookie. Nada do que o Worker faz substitui essas regras.
* **Isolamento entre contas:** CSRF ligado à sessão, troca de conta invalida o token anterior, marcador público + `BroadcastChannel` recarregam as outras abas.
* **Concorrência:** regras de negócio do backend (travas de script); o Worker não tem estado compartilhado além do limitador em memória.

### 4.1 Rate limiting: Worker × backend

| Camada | O que faz | Alcance |
|---|---|---|
| Worker (`worker/ratelimit.mjs`) | Janela de 60 s por faixa: `auth` 10, `ai` 15, `write` 40, `read` 180, `admin` 60. Identidade: IP (faixa `auth` ou sem sessão) ou IP + prefixo da sessão. Excesso devolve `429 RATE_LIMIT` com `Retry-After`. | **Melhor esforço**: contadores na memória de cada instância (isolate); não é global e reinicia. Serve para frear abuso simples e proteger a cota do Apps Script. |
| Backend (Apps Script) | Limites de negócio: tentativas de login e de segundo fator, cotas de e-mail e de IA, limites por plano, `Security.limit`. | **Autoritativo.** É o limite forte. |

O recurso nativo de *Rate Limiting* da Cloudflare não teve disponibilidade no plano gratuito confirmada na documentação lida; por isso não foi usado.

## 5. Cabeçalhos e CSP

Arquivo `_headers` gerado pelo build + respostas do Worker:

* `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' https://servicodados.ibge.gov.br; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`.
* `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (câmera, microfone, geolocalização e pagamento desativados), `Strict-Transport-Security`, `Cross-Origin-Opener-Policy: same-origin`.
* Respostas da API: `Cache-Control: no-store`, CSP `default-src 'none'; frame-ancestors 'none'`, `Cross-Origin-Resource-Policy: same-origin`.
* O build recusa *scriptlet*/script inline; `dist/` é montado por **lista de permissão** (nunca copia `.gs`, segredos, testes ou documentação).

Observações honestas:

* `style-src-attr 'unsafe-inline'` existe porque o app gera atributos `style="…"` em tempo de execução (cores/larguras). **Não** afrouxa scripts.
* `img-src https:` permite fotos de perfil hospedadas em HTTPS; é o ponto mais largo da política (melhoria futura: restringir ao domínio das imagens).
* O IBGE (`servicodados.ibge.gov.br`) é consultado direto pelo navegador para listar cidades.
* Mesmo com um XSS hipotético, o token de sessão não está acessível ao JavaScript (`HttpOnly`).

## 6. Service Worker: o que nunca é armazenado

O Service Worker (`frontend/sw.js`) só responde a `GET` do **mesmo site** e só guarda arquivos estáticos (`/assets/*` com *hash*, `/icons/*`, página offline). Respeita `Cache-Control: no-store/private`.

**Nunca entram em cache nem passam pelo Service Worker:** qualquer rota `/api/*`; sessões e tokens (cookies, marcador); dados pessoais (clientes, e-mails, telefones); dados financeiros (pagamentos, assinaturas); agendamentos; respostas de IA; credenciais do Modo TV (a credencial fica no armazenamento do aparelho da TV, fora do cache, e o link usa fragmento `#tv=`, que não vai ao servidor); HTML das páginas (rede primeiro; offline cai para `/offline`). Não existe fila de escrita offline: agendar sem rede não existe, de propósito.

Detalhes de cache e kill switch: `docs/ARQUITETURA.md` e `docs/ROLLBACK.md`.

## 7. Segredos

### 7.1 Onde moram

| Segredo | Lugares permitidos | Proibido |
|---|---|---|
| `GAS_API_SIGNING_SECRET` | Gerenciador de senhas; Propriedades do script; Segredos do Cloudflare | Chat, e-mail, planilha, repositório, `wrangler.jsonc`, `dist/`, logs, URLs, prints |
| `GAS_API_URL` | Gerenciador de senhas; Segredos do Cloudflare | Idem (a URL `/exec` é a "porta": trate como sensível) |
| `GAS_API_KEY_ID` | Idem (não é secreto, mas é par do segredo) | Idem |
| Outras propriedades secretas (`AUTH_HMAC_SECRET`, TOTP do superadmin etc.) | Somente Propriedades do script | Qualquer arquivo ou canal |
| Arquivo temporário de segredos | Fora do projeto, só durante a publicação | Dentro da pasta do projeto (a publicação recusa) |

`wrangler.jsonc` declara só os **nomes** em `secrets.required`: o `wrangler deploy` (inclusive o da Cloudflare Workers Builds) recusa publicar se faltar algum no Worker, e as publicações seguintes mantêm os valores gravados. O GitHub Actions **não** recebe nenhum segredo da Cloudflare. **Histórico do Git:** em 2026-12-15 o histórico do repositório (público) foi varrido e só continha valores de exemplo/local (`.dev.vars.example`, fixtures de teste); nenhuma credencial real. Se algum dia um segredo real for versionado, troque-o (seção 3.1) — não basta apagar o arquivo.

Mínimo de 32 caracteres para o segredo de integração; comparação em tempo constante; mesma resposta para chave desconhecida e assinatura errada. `.dev.vars` está no `.gitignore` e no `.claspignore`; o pacote de transferência varre o conteúdo atrás de padrões de credencial e recusa `.dev.vars`, `segredos*.json`, `.env*`, `.clasp.json` e `.clasprc.json`.

### 7.2 Como os segredos NUNCA circulam

* **Nunca** no chat, e-mail, planilha, documento, `wrangler.jsonc`, `dist/`, logs ou URLs. Nem para pedir ajuda.
* `npm run segredos` pergunta tudo com digitação **oculta**, grava `%USERPROFILE%\agenda-de-cortes-segredos\segredos.json` (acesso restrito ao seu usuário, **fora** da pasta do projeto) e, se você deixar o programa gerar o segredo, mostra-o **uma única vez**: copie para o gerenciador de senhas. Variantes: `-- --status` (diz se o arquivo existe e é válido, sem valores) e `-- --copiar` (recopia o segredo para a área de transferência; limpe depois com `Set-Clipboard -Value $null`).
* A publicação usa `wrangler deploy --secrets-file`: código, estáticos e os 3 segredos entram na **mesma versão** (nunca uma versão pela metade) e o arquivo é **apagado** ao terminar com sucesso. Depois lista só os **nomes** dos segredos (valores nunca aparecem). O Cloudflare não mostra valores depois de gravados.
* **Proibido `wrangler secret put`**: cada segredo cria e implanta imediatamente uma versão nova (três versões intermediárias no ar). Também proibidos `wrangler delete`, `clasp push --force`, `clasp delete`.
* Nunca use a *Global API Key* da Cloudflare; `wrangler login` usa OAuth do navegador.
* Os logins (`wrangler login`, `clasp login`) e a publicação acontecem **somente no computador pessoal**; o computador da empresa é apenas espelho.
* Quem edita o projeto Apps Script lê as Propriedades do script (inclui o segredo): mantenha a lista de editores mínima.

## 8. Funções executáveis pelo editor do Apps Script

As funções de instalação e diagnóstico internas terminam em `_` (privadas) e não aparecem em "Executar". Os pontos de entrada **sem `_`** ficam em `EditorTools.gs` e `Homologacao.gs`:

| Arquivo | Funções |
|---|---|
| `EditorTools.gs` | `prepararNotificacoesEmail`, `diagnosticarNotificacoesEmail`, `pausarNotificacoes`, `retomarNotificacoes`, `removerGatilhoNotificacoes`, `diagnosticarInstalacao`, `auditarGatilhosAgenda`, `inventariarConfiguracao` |
| `Homologacao.gs` | `homologacaoFormulas`, `homologacaoMigracao`, `homologacaoLimpar` (só em planilha de TESTE; recusam em produção por `APP_ENVIRONMENT`/`HOMOLOGATION_SPREADSHEET_ID`, **depois** da trava do proprietário) |

Funções sem `_` também podem ser chamadas por `google.script.run` a partir de qualquer página da implantação. Por isso **todas** começam por `editorOwnerOnly_()`:

* **Identidade ativa × efetiva.** Num Web App "Executar como: Eu", a identidade *efetiva* é **sempre** o proprietário, inclusive para visitantes anônimos; ela sozinha não prova nada. A trava compara a identidade de **quem está executando** (ativa) com a da conta sob a qual o código roda (efetiva). Só são iguais e não vazias quando o proprietário executa no editor (ou por gatilho dele). Visitante anônimo, de outro domínio ou de outra conta tem identidade ativa vazia ou diferente e recebe `EDITOR_ONLY` **antes de qualquer efeito** (nenhum gatilho, pausa, consulta, envio ou leitura de configuração). Comparação sem diferença de caixa/espaços.
* **Reforço opcional recomendado: `EDITOR_OWNER_EMAIL`.** Propriedade com o e-mail do proprietário. Cobre implantação mal configurada como "Executar como: o usuário que acessa" (onde ativa = efetiva para todos). Se definida com outro e-mail, **até o proprietário é recusado** (falha segura). `diagnosticarInstalacao` e `diagnosticarNotificacoesEmail` informam, sem mostrar o e-mail, se o reforço está configurado.
* **Falha segura.** Erro ao ler qualquer identidade (escopo ausente, exceção) fecha o acesso. A primeira execução pode pedir o escopo `userinfo.email`; se o `appsscript.json` tiver `oauthScopes`, ele precisa incluí-lo, senão a trava fecha para todos.
* **Sem superfície para injeção:** as funções públicas do editor não recebem parâmetros; a recusa tem a mesma mensagem para todos os motivos; nenhuma devolve e-mail, token, segredo ou dado pessoal, só contagens e estados.
* **A API HTTP nunca executa essas funções.** `doPost` só roda operações `api*` listadas em `ApiOperations.gs`; nenhuma função do editor ou de homologação está lá, e `ApiGateway.gs` não referencia `EditorTools`. Mesmo com assinatura **válida**, pedir uma dessas funções é recusado (`UNKNOWN_OPERATION`/`BAD_REQUEST`) sem alterar estado. As únicas funções públicas fora das `api*` são exatamente `doGet`, `doPost`, as de `EditorTools.gs` e as três `homologacao*`; um teste varre os `.gs` e falha se aparecer outra.
* **Risco residual:** quem usar o navegador com a **sua** sessão do Google logada, ou tiver acesso de edição ao projeto, é, por definição, o proprietário. Além disso, a premissa de que `google.script.run` só é acionável a partir de uma página servida pelo próprio script não é verificável daqui: com `LEGACY_WEB_ACCESS=off` (seção 10) não há página servida.

Cobertura: `tests/editor-security.test.js` (visitante, outra conta, falha de leitura de identidade, e-mail fixado, API assinada, contrato, funções públicas conhecidas).

## 9. Notificações por e-mail (aspectos de segurança)

Operação e diagnóstico completos: `docs/CONFIGURACAO_NOTIFICACOES.md`.

* O módulo vem **desativado de fábrica**. Só passa a gerar e-mails depois que o **superadmin** o ativa (com reautenticação) e o processador provou rodar. `prepararNotificacoesEmail` **não** ativa o módulo, não envia e não cria notificações.
* **Envio real só autorizado.** Em produção (sem `APP_ENVIRONMENT`) o módulo ativado envia de verdade; fora de produção o envio é **simulado (dry-run)**, salvo `NOTIFICATIONS_REAL_SEND_AUTHORIZED=true` **e** destinatário na lista de caixas de teste (`NOTIFICATIONS_TEST_ALLOWLIST`, máx. 20). Em produção, **não** defina `APP_ENVIRONMENT`, `NOTIFICATIONS_REAL_SEND_AUTHORIZED` nem `NOTIFICATIONS_TEST_ALLOWLIST`. Testes de e-mail real dependem de autorização específica do proprietário.
* **Sem retroativo.** Ativar vale para frente; nada acumulado é reenviado ao corrigir problema. Itens `failed`/`uncertain` só são reprocessados um a um, por superadmin, com decisão explícita.
* Reservas: o processador nunca consome os últimos 30 envios do dia (ficam para código de cadastro e recuperação de senha); cota ilegível = nada é enviado; e-mail de cliente não verificado = item suprimido.
* Links usam `APP_PUBLIC_BASE_URL` (vence; obrigatória em modo PWA, onde a ausência dela **bloqueia** o link em vez de apontar para o Apps Script) ou, no modo legado, `NOTIFICATIONS_BASE_URL`, válidos (`https`, sem credenciais); endereço de teste `/dev` nunca vira link. No navegador, `AgendaLinks` reconstrói todo link público/TV sobre a origem atual, validando slug e chave (sem open redirect); a chave da TV só viaja no fragmento (`#tv=`) e o QR é sempre o perfil público, sem chave.
* Pausa de emergência: `pausarNotificacoes` / `removerGatilhoNotificacoes` (reversíveis, nada é apagado).

## 10. Acesso legado (`LEGACY_WEB_ACCESS`)

O que um atacante que conheça a URL `/exec` consegue:

| Caminho | O que dá | Contorna alguma proteção? |
|---|---|---|
| `POST /exec` (`doPost`) | Nada sem assinatura HMAC válida. Cada tentativa consome uma execução (cota). | Não. Risco: **esgotar cota** com lixo. Mitigação: não divulgar a URL. |
| `GET /exec` (`doGet`) | Serve o **app legado**, que chama `google.script.run` direto. | Contorna as defesas de **borda** (limite por IP, CSRF/cookies HttpOnly, CSP; no modo legado o token fica em `sessionStorage`). **Não** contorna autenticação, autorização por proprietário, validações e limites do backend. |
| `google.script.run` | Funções globais públicas: as `api*` (mesmas regras do gateway), `doGet`/`doPost`, as do editor e `homologacao*` (protegidas, seção 8). | Não. |

Desativação controlada pela propriedade `LEGACY_WEB_ACCESS`:

| Valor | Efeito de `GET /exec` |
|---|---|
| ausente ou `on` | Como antes (permite voltar atrás). **Padrão.** |
| `off` | Página estática "mudou de endereço" com link para `APP_PUBLIC_BASE_URL` (preserva `?p=slug`, `superadmin`, `tv`). **Não lê a planilha, não carrega o app, não tem script nem `google.script.run`.** `doPost` (Worker) continua funcionando. Efeito imediato, sem nova publicação. |

Só ative `off` depois de a PWA passar em todo o roteiro de validação **e** de os links de e-mail e as TVs já apontarem para o Worker (procedimento: GUIA, Parte 12). Reversão em 1 minuto: apague a propriedade (ou `on`).

## 11. Checklist de verificação de segurança

**Antes de cada publicação**

- [ ] Testes passam (`docs/TESTES.md`) e `npm run deploy:dry-run` sem avisos novos.
- [ ] Nenhum `.dev.vars`, `segredos*.json` ou valor de segredo na pasta do projeto. A busca por `GAS_API_SIGNING_SECRET` em `*.mjs`, `*.js` e `*.json` (fora de `node_modules`) só pode mostrar **nomes** de variáveis.
- [ ] `npm run deploy:verificar` confere (arquivo de segredos fora do projeto, formato e tamanho válidos).

**Depois de publicar**

- [ ] `node scripts/smoke.mjs <url>` termina com "Todas as verificações passaram" (cabeçalhos, CSRF barrando requisição forjada, cookies, arquivo ausente não vira HTML do app).
- [ ] DevTools → Network: resposta de `/api/` com `Cache-Control: no-store`; Application → Cookies: `__Host-sid`/`__Host-asid` com `HttpOnly` e `Secure`; Application → Cache Storage: só `agenda-static-*` e `agenda-meta`, **nenhuma** entrada de `/api/`.
- [ ] Console sem erro de CSP.
- [ ] Lista de segredos do Worker mostra exatamente os 3 nomes esperados (`wrangler secret list`, somente nomes).
- [ ] Apps Script: `APP_ENVIRONMENT` **não existe**; `GAS_API_KEY_ID` e `GAS_API_SIGNING_SECRET` (≥ 32) existem; implantação em "Executar como: Eu" / "Qualquer pessoa", mesma URL de antes.
- [ ] Editor: `diagnosticarInstalacao` sem problemas bloqueantes; trava do proprietário ativa e `EDITOR_OWNER_EMAIL` configurado (o diagnóstico informa).
- [ ] Lista de editores do projeto Apps Script mínima.
- [ ] Notificações: módulo desativado até autorização expressa; propriedades de envio de teste ausentes em produção.
- [ ] Estado de `LEGACY_WEB_ACCESS` é o pretendido (`on`/ausente até a validação completa; `off` depois).
- [ ] Logs (`wrangler tail`) mostram só operação, status e código, sem dados pessoais.

## 12. Limitações conhecidas

1. **Rate limit do Worker é por instância (melhor esforço).** O limite forte é o do backend.
2. **Esgotamento de cota** do Apps Script por requisições inválidas ao `doPost` (cada tentativa custa uma execução).
3. **Acesso direto ao Apps Script (`doGet`)** permanece até a desativação controlada (seção 10).
4. **Quem edita o projeto Apps Script lê as Propriedades do script**, inclusive o segredo.
5. `style-src-attr 'unsafe-inline'` e `img-src https:` (seção 5).
6. **Rotação de segredo é manual** (seção 3.1).
7. Credencial do Modo TV viaja em fragmento de URL e fica no histórico/favoritos do navegador da TV; mitigada por ser somente leitura, revogável na hora e fora do servidor (fragmento).
8. A trava do proprietário não distingue pessoas que usam a sessão Google do proprietário (seção 8).
9. Web Push **não** foi implementado.
9a. **`npm audit` completo mostra 8 avisos (6 moderados, 2 altos)**, todos na cadeia de desenvolvimento do `@google/clasp` (`glob`, `minimatch`, `zod` e derivados). O PWA e o Worker não têm dependências de produção (`npm audit --omit=dev` = 0) e essas ferramentas só rodam na máquina do proprietário ou no workflow manual do Apps Script, sem entrada de terceiros. `npm audit fix --force` instalaria o `clasp` 2.5.0 (versão anterior, incompatível com o fluxo atual), por isso **não** foi aplicado; reavalie quando sair uma versão do `clasp` com as dependências corrigidas.
10. Sem teste de intrusão externo e sem teste contra Google/Cloudflare reais em dispositivos reais; a validação é por testes automatizados e de navegador local. Não é possível verificar daqui o que o Google expõe além do `doGet`/`doPost` do projeto.
11. A validação do comportamento no ambiente publicado (Apps Script real, e-mail real) é manual e feita pelo proprietário.
