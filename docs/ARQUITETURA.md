# Arquitetura — Agenda de Cortes

Documento de referência da arquitetura. Para publicar, atualizar, reverter ou manter, use os guias citados no fim de cada seção:
`README.md`, `docs/GUIA_PUBLICACAO_PRODUCAO.md`, `docs/ATUALIZACAO_APPS_SCRIPT.md`, `docs/CONFIGURACAO_NOTIFICACOES.md`, `docs/SEGURANCA.md`,
`docs/TESTES.md`, `docs/MANUTENCAO.md`, `docs/ROLLBACK.md`.

Quando este documento e o código divergirem, **o código manda**. Os números de custo e capacidade (seção 8) são estimativas, não medições.

---

## 1. Visão geral

```
                    ┌──────────────────────── Cloudflare (plano gratuito) ───────────────────────┐
Navegador / PWA ───►│  Worker "agendar-corte"                                                  │
 (instalável)       │   • Static Assets: HTML, JS, CSS, ícones, manifest, sw.js (sem executar o Worker) │
                    │   • /api/v1/*  → gateway / BFF (cookies, CSRF, limites, cabeçalhos)          │
                    └───────────────────────────────┬─────────────────────────────────────────────┘
                                                    │ HTTPS, envelope assinado (HMAC-SHA256)
                                                    ▼
                               Google Apps Script (doPost) ── regras de negócio ── Google Sheets
```

| Camada | Papel | Não faz |
|---|---|---|
| **Google Apps Script** | Único lugar das regras de negócio (agendamento, planos, avaliações, e-mails, IA, TV, superadmin) e dos gatilhos de manutenção. | Não serve a PWA. |
| **Google Sheets** | Banco de dados. Nenhuma aba ou coluna foi criada para a PWA. | — |
| **Cloudflare Worker + Static Assets** | Entrega a PWA (arquivos estáticos) e atua como gateway da API em `/api`: sessão por cookie, CSRF, limites de uso, roteamento, tradução de erros, cabeçalhos de segurança. | **Não contém regras de negócio.** |
| **Frontend** | HTML/CSS/JS puro, sem frameworks. Três páginas: `/` (cliente e profissional), `/superadmin/`, `/tv/`. | — |

**Duas portas de entrada no Apps Script**, que coexistem:

1. **Tradicional**: `doGet` serve o app e o navegador chama o backend por `google.script.run` (URL `/exec`). Continua funcionando; pode ser desligada (seção 10).
2. **HTTP assinado**: `doPost` (`ApiGateway.gs`) recebe somente envelopes assinados pelo Worker. É a porta usada pela PWA.

### 1.1 Decisões e justificativas

| Decisão | Motivo |
|---|---|
| Regras só no Apps Script | Evita uma segunda implementação que poderia divergir da primeira. |
| Worker como BFF | O navegador não deve falar direto com o Apps Script: ele não permite cookies `__Host-`, cabeçalhos de segurança, CSRF nem limites de uso. |
| Token de sessão em cookie `HttpOnly` | JavaScript da página (inclusive um XSS) não consegue lê-lo. O navegador guarda só um marcador público. |
| Envelope assinado Worker → Apps Script | O Web App precisa ser "Qualquer pessoa" (o Worker chama sem login Google); só quem tem o segredo executa operações. |
| Lista explícita de operações | Nunca existe execução por nome livre (`globalThis[nome]`). |
| Service Worker limitado a estáticos | Dados de usuário e respostas da API nunca ficam em cache; agendar offline poderia gerar horários duplicados. |
| Um único Worker, um projeto Apps Script, uma planilha | Sem ambiente de homologação permanente; a validação é feita por testes automatizados e ensaio local (`npm run dev`). |

---

## 2. Mapa de pastas e arquivos

```
raiz/                    .gs e .html do Apps Script (a fonte de verdade das regras E das telas)
  Code.gs                  roteamento doGet + todas as funções apiXxx (a API pública do backend)
  ApiGateway.gs            doPost: valida o envelope assinado e executa a operação
  ApiOperations.gs         lista explícita de operações   ← GERADO (não editar à mão)
  Transport.html           transporte do navegador: modo "gas" (google.script.run) e modo "http" (Worker)
  Index.html, SuperadminIndex.html, TvIndex.html + includes (*.html)   templates das 3 páginas
  package.json, wrangler.jsonc, .claspignore, .dev.vars.example
frontend/                arquivos estáticos fixos: loader.js, pwa.js, pwa.css, sw.js, sw-kill.js,
                         manifest.webmanifest, offline.html/.css/.js, icons/
worker/                  Worker (ESM): index, router, session, security, upstream, ratelimit,
                         operations.generated.mjs   ← GERADO
scripts/                 build, dev-local, dev-backend, verificar, deploy, deploy-checks, criar-segredos, smoke,
                         api-manifest, empacotar-apps-script, empacotar-transferencia, pacote-regras, make-icons, definir-conta
tests/                   testes de backend e Worker (node:test) e tests/browser/ (Chromium via Playwright)
docs/                    esta documentação
dist/                    GERADO por `npm run build`            ← nunca editar
pacotes/                 GERADO por `npm run pacote:apps-script`   ← nunca editar
```

Regras do mapa:

* **`dist/` e `pacotes/` são sempre gerados.** Qualquer correção é feita na fonte e o artefato é regenerado.
* `ApiOperations.gs` e `worker/operations.generated.mjs` estão na árvore-fonte, mas são **gerados** por `node scripts/api-manifest.mjs` (seção 4.4).
* O `.claspignore` impede que tudo que é da PWA/Cloudflare (`frontend/`, `worker/`, `scripts/`, `dist/`, `docs/`, `pacotes/`, `tests/`, `wrangler.jsonc`, `*.mjs`, `*.md`…) suba ao Apps Script: só `.gs` e `.html` da raiz sobem.
* Não existe `appsscript.json` versionado. O do editor define runtime V8 e fuso `America/Sao_Paulo` (usado internamente); não os altere.
* O build monta `dist/` por **lista de permissão**: nunca copia `.gs`, segredos, testes ou documentação.

### 2.1 Camadas do frontend

| Peça | Arquivo(s) | Função |
|---|---|---|
| Transporte | `Transport.html` → `window.AgendaTransport` | Único ponto de saída para o backend (nenhum outro arquivo chama `google.script.run`). Modo `gas` ou `http`, escolhido por `window.__AGENDA_CONFIG__.transport`. |
| Carregador | `frontend/loader.js` (um por página) | Faz o bootstrap por API (no lugar dos dados que o `doGet` injetava), carrega os scripts em ordem e redireciona URLs antigas (`?page=superadmin` → `/superadmin/`; `?page=tv` → `/tv/?p=<slug>#tv=<chave>`). |
| PWA | `frontend/pwa.js`, `pwa.css`, `sw.js`, `manifest.webmanifest`, `offline.*` | Instalação, atualização, offline. |
| Carga sob demanda | `AgendaLazy.ensure(nome)` (JS e CSS) | Pacotes baixados só quando a tela aparece: `pro` (StylesPro, TvStyles, Analytic, ProfileUI, TvQr, TvView, ProPanel, ProController; só profissional), `account` (StylesAccount, ComponentsAccount: cadastro, recuperação, verificação, dados e avaliações do cliente), `public` (StylesPublic, ComponentsPublic: perfil público e página de avaliações), `assistant` (StylesAssistant, ComponentsAssistant) e `md` (analisador Markdown). Visitantes e clientes nunca baixam `pro`. |
| TV | `/tv/` | Página independente e leve; não carrega o pacote principal. |

---

## 3. Fluxo de uma requisição

Exemplo: criar um agendamento.

1. O app chama `AgendaTransport.invoke('apiCreateAppointment', [...])`.
2. Modo HTTP: `POST /api/v1/rpc/apiCreateAppointment`, `Content-Type: application/json`, cookie `csrf` + cabeçalho `X-CSRF-Token`. O navegador aborta a chamada após 35 s.
3. O Worker (só `/api` e `/api/*` o executam primeiro) valida, **nesta ordem**: método → *Origin*/*Sec-Fetch-Site* → `Content-Type` → CSRF → operação na lista → tamanho do corpo → JSON e número de argumentos → limite de uso.
4. O Worker **sobrescreve** as posições de token (`authToken`/`token`, `adminToken`) pelos valores dos cookies `HttpOnly`, monta o envelope, assina (HMAC-SHA256) e faz `POST` ao Web App do Apps Script.
5. `doPost` valida assinatura, ambiente, janela de tempo, operação, argumentos e nonce (seção 4.3); executa a função `apiXxx` **existente** e devolve o mesmo JSON de sempre (`executeApi_`) + `request_id`.
6. O Worker confere o `request_id`, troca tokens emitidos por marcador, converte o código de erro em status HTTP e responde. Escritas **nunca** são reenviadas.

Abrir o app = 1 requisição ao Worker + 1 execução do Apps Script (`GET /api/v1/bootstrap` → `apiGetBootstrap`), equivalente ao `doGet` antigo. A função `buildPublicBoot_` é compartilhada entre os dois caminhos.

### 3.1 Cookies, CSRF e sessão

| Cookie (em HTTPS, com prefixo `__Host-`) | Conteúdo | Atributos | Duração |
|---|---|---|---|
| `sid` | token de sessão do usuário | `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/` | 14 dias (igual ao TTL do backend) |
| `asid` | token da sessão administrativa (superadmin) | `HttpOnly`, `Secure`, `SameSite=Strict` | conforme `absolute_hours` devolvido pelo backend (padrão 12 h; limitado a 1 min–24 h) |
| `csrf` | token CSRF | legível por JS, `Secure`, `SameSite=Strict` | 14 dias |

Em `http://localhost` (desenvolvimento) o prefixo `__Host-` é impossível e não é usado.

* **Token CSRF** = valor aleatório + HMAC (chave derivada do segredo de assinatura, sessão `sid`+`asid`). Trocar de sessão invalida o token anterior. A validação é de **duplo envio** (cabeçalho = cookie) **e** assinatura para a sessão atual.
* `GET /api/v1/session` e `GET /api/v1/bootstrap` renovam o cookie CSRF. Sessão que muda (login, logout, expiração) devolve novo `csrfToken` e `session: { hasSession, hasAdminSession, marker, adminMarker }`.
* **O cliente não escolhe o token.** Respostas que emitem credencial (`apiLogin`, `apiVerifyEmail`, `apiAdminLogin`) têm o token trocado por um marcador público `@cookie.<8 hex>` (sem valor de acesso; serve só para o app perceber troca de conta entre abas, junto com `BroadcastChannel`). O valor real vira cookie `HttpOnly`.
* `apiLogout`, `apiAdminLogout`, `UNAUTHORIZED` e `ADMIN_SESSION_EXPIRED` apagam os cookies correspondentes.
* `CSRF_INVALID` devolve token novo no cabeçalho `X-CSRF-Token`; nada foi executado, e o cliente repete **uma** vez.

### 3.2 Limites e timeouts

| Item | Valor | Onde |
|---|---|---|
| Corpo da requisição ao Worker | ≤ 100 KB; `apiUpdateProfile` ≤ 200 KB (foto JPEG ≤ 100 KB em base64) | `worker/router.mjs` (`413`) |
| Argumentos | no máximo o nº de parâmetros da operação (teto 12) | Worker e `ApiGateway.gs` |
| Resposta do Apps Script aceita pelo Worker | ≤ 1.500.000 caracteres | `worker/upstream.mjs` |
| Envelope no Apps Script | corpo ≤ 200.000 caracteres; campo `a` ≤ 150.000 | `ApiGateway.gs` |
| Timeout Worker → Apps Script | 25 s (ajustável por `UPSTREAM_TIMEOUT_MS`, não definida) | `upstream.mjs` |
| Timeout do navegador | 35 s | `Transport.html` |
| Redirecionamentos do Apps Script | no máximo 2, só `script.google.com` / `script.googleusercontent.com`, por `GET` sem credenciais | `upstream.mjs` |
| Janela de tempo do envelope | ±60 s; nonce guardado por 150 s | `ApiGateway.gs` |
| Subrequisições por chamada | no máximo 6 (POST + 2 redirecionamentos, e o mesmo na nova tentativa de leitura); limite do plano: 50 | — |
| Tempo por execução no Apps Script | 6 min | cota do Google |

**Limites de uso por origem (Worker, por minuto).** `auth` 10, `ai` 15, `write` 40, `read` 180, `admin` 60. A chave é o IP (e o início do `sid`, exceto em `auth`). O limitador é **de melhor esforço, em memória de cada isolate**: reduz abuso e protege a cota do Apps Script, mas não é contador global. A autoridade dos limites comerciais e de segurança (tentativas de login, e-mail, IA, planos) continua no backend (`docs/SEGURANCA.md`).

**Novas tentativas.** Só leituras seguras (`GET*`/`Lookup*` e consultas administrativas, exceto IA — 54 operações) têm **1** nova tentativa (após 250 ms, com nonce novo), e apenas por indisponibilidade, tempo esgotado ou resposta inválida. **Escritas nunca são reenviadas** (resultado incerto): o app mostra o erro e o usuário decide.

---

## 4. Contrato da API

Dois contratos, um por salto. O navegador nunca fala com o Apps Script.

### 4.1 Navegador → Worker (`/api/v1`)

| Método e rota | Para quê | Toca no backend? |
|---|---|---|
| `GET /api/v1/health` | Estado do Worker (`status`, `environment`, `version`). | Não |
| `GET /api/v1/session` | Estado da sessão + renova o token CSRF. | Não |
| `GET /api/v1/bootstrap?p=&code=&date=&view=&appointment=&page=` | Abertura do app (só leitura; valores limitados a 200 caracteres). | Sim (`apiGetBootstrap`) |
| `POST /api/v1/rpc/:operacao` | Qualquer operação existente. Corpo `{"args":[…]}` na **mesma ordem de parâmetros** das funções `apiXxx` de `Code.gs`. | Sim |

Qualquer outra rota `/api/*` responde **404 JSON** (nunca o HTML do app). Método errado: `405` com `Allow`.

**Envelope de resposta**

```jsonc
{ "ok": true,  "data": { … }, "requestId": "…", "correlation_id": "req_…" }            // sucesso
{ "ok": false, "error": { "code": "RATE_LIMIT", "message": "…" }, "requestId": "…" }    // erro
```

`requestId` é o do Worker (também em `X-Request-Id` e nos logs). `correlation_id` é o do Apps Script. Códigos e mensagens de negócio são exatamente os do backend.

**Requisitos de todo `POST`**

* `Content-Type: application/json` (senão `415`);
* `Origin` igual à origem do site e, se enviado, `Sec-Fetch-Site: same-origin` (senão `403 CSRF_INVALID`); cliente sem esses cabeçalhos ainda precisa do token CSRF;
* `X-CSRF-Token` igual ao cookie `csrf` **e** assinado para a sessão atual (senão `403 CSRF_INVALID`);
* corpo e argumentos dentro dos limites da seção 3.2.

**Códigos de erro → HTTP**

| `error.code` | HTTP |
|---|---|
| `UNAUTHORIZED`, `ADMIN_SESSION_EXPIRED`, `INVALID_CREDENTIALS` | 401 |
| `FORBIDDEN`, `CSRF_INVALID` | 403 |
| `NOT_FOUND`, `UNKNOWN_OPERATION` | 404 |
| `CONFLICT`, `STALE_ACTION`, `REQUEST_USED`, `PRICE_CHANGED`, `PROFILE_CONFLICT`, `SUPERSEDED`, `INVALID_STATE` | 409 |
| `EXPIRED`, `CONVERSATION_EXPIRED` | 410 |
| `RATE_LIMIT`, `LIMIT` | 429 (+ `Retry-After`) |
| `BUSY`, `AI_UNAVAILABLE`, `AI_CIRCUIT_OPEN` | 503 |
| `INTERNAL_ERROR`, `CONFIG_ERROR` | 500 |
| `UPSTREAM_UNAVAILABLE`, `UPSTREAM_INVALID_RESPONSE`, `UPSTREAM_REJECTED` | 502 |
| `UPSTREAM_TIMEOUT` | 504 |
| erros do próprio Worker: `METHOD_NOT_ALLOWED` / `UNSUPPORTED_MEDIA_TYPE` / `PAYLOAD_TOO_LARGE` / `BAD_REQUEST` | 405 / 415 / 413 / 400 |
| qualquer outro erro de validação do backend (`INVALID_INPUT`, `INVALID_DATE`, …) | 400 |

`UPSTREAM_TIMEOUT` e `UPSTREAM_UNAVAILABLE` trazem `Retry-After: 5`.

### 4.2 Worker → Apps Script (`doPost`)

Uma única URL (o Web App `/exec`; o Worker só aceita `https://script.google.com/.../macros/s/<id>/exec`). Corpo JSON:

```json
{ "v":1, "env":"producao", "kid":"k1", "op":"apiGetBootstrap", "ts":1700000000000,
  "nonce":"<24 caracteres aleatórios>", "rid":"<id do pedido>", "a":"[{\"p\":\"joao\"}]", "sig":"<hex 64>" }
```

`a` é o array de argumentos **serializado** (inclui os tokens injetados pelo Worker, por isso cobertos pela assinatura).

```
canonical = "AC1" \n env \n kid \n op \n ts \n nonce \n rid \n sha256hex(a)
sig       = hex( HMAC-SHA256( segredo_da_chave_kid , canonical ) )
```

A string canônica é idêntica no Apps Script (`Utilities`) e no Worker (WebCrypto); um vetor de teste fixo cobre as duas pontas (`tests/api-gateway.test.js` G01 e `tests/worker-bff.test.js` W14).

### 4.3 Validações do gateway (`ApiGateway.gs`), nesta ordem

1. formato do envelope e tamanhos (`BAD_REQUEST`);
2. chave configurada (`GATEWAY_NOT_CONFIGURED` — sem chave o gateway recusa tudo), `kid` conhecido e assinatura válida em tempo constante (`INVALID_SIGNATURE`, **a mesma resposta** para chave desconhecida e assinatura errada; segredo com menos de 32 caracteres é ignorado);
3. ambiente igual ao do projeto (`WRONG_ENVIRONMENT`);
4. janela de tempo ±60 s (`EXPIRED_REQUEST`);
5. operação na lista explícita `ApiOperations.gs` (`UNKNOWN_OPERATION`);
6. argumentos: array, no máximo o nº de parâmetros, sem chaves `__proto__`/`constructor`/`prototype`, profundidade ≤ 8 (`BAD_REQUEST`);
7. nonce não repetido (`REPLAYED_REQUEST`; `BUSY` se a trava curta de 5 s não for obtida). **Leituras**: nonce só no cache (melhor esforço). **Escritas e autenticação**: cache + registro persistente em 16 propriedades fragmentadas (`GW_NONCE_*`) sob trava, para que um pedido de escrita capturado não seja reproduzido nem com o cache descartado;
8. executa a função `apiXxx` e devolve o JSON de `executeApi_` + `request_id`.

O Worker converte qualquer rejeição 1–7 em `502 UPSTREAM_REJECTED` genérico; o detalhe fica só no log.

### 4.4 Lista de operações (geração automática)

`ApiOperations.gs` e `worker/operations.generated.mjs` são gerados de `Code.gs` por `node scripts/api-manifest.mjs`; `--check` só confere (e é um dos passos de `npm run verificar`). O teste G14 (`tests/api-gateway.test.js`) falha se `Code.gs` ganhar uma função `apiXxx` sem regenerar. Funções que terminam em `_` ou que não começam com `api` nunca entram.

Cada entrada registra: nº de parâmetros, posição do token de sessão, posição do token administrativo, se é leitura, balde de limite, se emite ou revoga credencial e se admite nova tentativa.

Estado atual: **110 operações**.

| Balde | Qtde | Critério |
|---|---|---|
| `read` | 54 | `apiGet*`, `apiLookup*` e consultas administrativas; única classe com nova tentativa automática (exceto IA) |
| `write` | 44 | tudo que altera estado; nunca reenviado |
| `auth` | 8 | cadastro, verificação de e-mail, login, recuperação de senha, login/reautenticação admin |
| `ai` | 4 | `apiAskAiAssistant`, `apiAskAnalytics`, `apiImproveProfileBio`, `apiAdminAskAI` |

Operações administrativas (nome `apiAdmin*`, 36 no total, distribuídas entre `read` e `write`) usam o balde de limite `admin` no Worker.

---

## 5. Static Assets, cabeçalhos, cache e Service Worker

### 5.1 Rotas

| Rota | Quem atende |
|---|---|
| `/`, `/superadmin/`, `/tv/`, `/assets/*`, `/icons/*`, `/manifest.webmanifest`, `/sw.js`, `/offline` | Static Assets. **Não executam o Worker e não consomem a cota de 100.000/dia.** |
| `/api`, `/api/*` | Worker (`run_worker_first`). |
| Navegação a caminho inexistente | Fallback de SPA (`index.html`). |
| Requisição que não é navegação e não casou com arquivo (ex.: `.js` ausente) | Worker responde `404` de texto — nunca o HTML do app no lugar de um `.js`/`.css`/`.png`. |

### 5.2 O que o build gera em `dist/`

`scripts/build.mjs` transforma os templates do Apps Script em páginas estáticas: extrai `<style>`/`<script>` inline para `/assets/<nome>.<hash>.js|css`, gera um loader por página, `manifest.webmanifest`, ícones, página offline, `sw.js` (com `BUILD_ID` e lista de pré-cache) e `_headers`. O CSP não usa `unsafe-inline` para scripts; estilo inline só como atributo (`style-src-attr`). O relatório do build vai para `dist-meta/` (fora do que é publicado).

Os pacotes sob demanda são `LAZY_CHUNKS` em `scripts/build.mjs` (`pro`, `md`, `account`, `public`, `assistant`): cada um vira uma lista de URLs com hash em `__AGENDA_CONFIG__.chunks`, marcada `client-<nome>` no manifesto, fora do pré-cache e da lista de scripts do carregador; o build falha se um pacote ficar vazio. `AgendaLazy.ensure(nome)` carrega `.css` como `<link>` e `.js` como `<script async=false>`; a falha rejeita e libera nova tentativa. No Apps Script (legado) tudo já vem na página.

Camadas do cliente: `Scripts.html` (núcleo: estado, navegação, agendamento, login, ponte para o painel) → `Components.html` (núcleo de telas + registro `UI.register`/`lazyCall`) → módulos de tela `ComponentsAccount/Public/Assistant.html` (registram suas funções em `UI`; enquanto não chegam aparece "Carregando…", com "Tentar novamente" se falhar) → `ProController.html` (controlador do painel; o núcleo o liga em `ensurePro()` e usa pontes inertes até lá). Não há mais abertura animada (`Intro.html` removido). O Markdown (`MarkdownVendor`) só é baixado quando um texto formatado precisa dele: texto corrido (sem listas, links, ênfase) sai idêntico sem o analisador (`plainText` em `MarkdownRenderer.html`, comparado ao analisador por teste); até lá o texto aparece escapado e simples. `node scripts/medir-pacote.mjs` imprime bruto/gzip/brotli por grupo (ver `docs/MELHORIAS_MOBILE.md`).

**`_headers` dos estáticos**

| Padrão | Cabeçalhos |
|---|---|
| `/*` | `Content-Security-Policy` (`default-src 'self'`; `script-src 'self'`; `style-src 'self'` + `style-src-attr 'unsafe-inline'`; `img-src 'self' data: blob: https:`; `connect-src 'self' https://servicodados.ibge.gov.br`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (câmera, microfone, geolocalização, pagamento, USB desligados), `Strict-Transport-Security`, `Cross-Origin-Opener-Policy: same-origin` |
| `/assets/*` | `Cache-Control: public, max-age=31536000, immutable` (nome com hash) |
| `/icons/*` | `Cache-Control: public, max-age=86400` |
| `/sw.js`, `/manifest.webmanifest` | `Cache-Control: no-cache` |

As respostas da **API** carregam cabeçalhos próprios: `Cache-Control: no-store`, `nosniff`, `Referrer-Policy: no-referrer`, CSP `default-src 'none'`, `Cross-Origin-Resource-Policy: same-origin`, HSTS.

### 5.3 O que cada camada guarda

Regra de ouro: **só arquivos estáticos do próprio site ficam em cache. Dados de usuário, agendamentos e respostas da API nunca.**

| Camada | O que guarda | Invalidação |
|---|---|---|
| Cache HTTP do navegador | `/assets/*` (imutável) e `/icons/*` (1 dia) | O nome muda a cada mudança de conteúdo. |
| `/sw.js`, `/manifest.webmanifest` | Sempre revalidados (`no-cache`) | Navegador detecta a versão nova. |
| Cache do Service Worker `agenda-static-<build>` | Página offline (`/offline`, `.css`, `.js`), ícones e os arquivos do app cliente (lista de pré-cache gerada no build); arquivos de `/assets/` de outras páginas e o pacote do profissional entram no cache ao serem usados | Um cache por build; ficam **o atual e o anterior** (abas antigas continuam funcionando); os mais velhos são apagados na ativação. |
| Cache `agenda-meta` | Lista dos builds retidos | Idem. |
| `/api/*` | **Nada.** O Service Worker nem intercepta. | — |
| HTML das páginas | Rede primeiro; sem rede, cai em `/offline` | Sempre atual com rede. |

O Service Worker responde só a `GET` do **mesmo site**, usa cache-first apenas para `/assets/*`, `/icons/*`, `/offline.css` e `/offline.js`, respeita `Cache-Control: no-store/private` e ignora todo o resto.

### 5.4 Comportamento por situação

| Situação | O que acontece |
|---|---|
| Abrir com internet | Página e API vêm da rede; estáticos de `/assets/` vêm do cache. |
| Abrir sem internet | Página "Sem conexão" com **Tentar novamente**. |
| Perder a rede com o app aberto | Faixa informativa; ações que dependem do servidor falham com mensagem clara. Nada é enfileirado nem executado depois. |
| Nova versão publicada | Aviso "Uma nova versão está disponível" (**Atualizar agora** / **Depois**). Sem `skipWaiting` automático: o SW novo espera o aceite do usuário (mensagem `SKIP_WAITING`) e não oferece troca durante uma operação em andamento. |
| Aba antiga + versão nova | Atendida pelo cache anterior até fechar/atualizar. |

**Não funcionam offline, de propósito** (decisão de segurança e de consistência — o Apps Script é a fonte da verdade): criar/cancelar/remarcar agendamentos, login, pagamentos, avaliações, IA, painel profissional, superadmin e modo TV.

### 5.5 Kill switch

Se um `sw.js` defeituoso for publicado:

1. `node scripts/build.mjs --kill-sw` gera um `dist/` cujo `sw.js` (de `frontend/sw-kill.js`) apaga os caches `agenda-*` e se desregistra;
2. publique com as mesmas travas do deploy normal, **sem** testes longos nem arquivo de segredos (os segredos já gravados são preservados): `$env:CONFIRMO_DEPLOY = "agendar-corte@<8 primeiros do account_id>"; npm run deploy:producao -- --kill-sw`;
3. os navegadores baixam o novo `sw.js` (`no-cache`), apagam os caches e o removem. Não há recarregamento forçado (evita laço); a abertura seguinte já vem sem Service Worker;
4. após ~1 dia, publique a versão corrigida normalmente (`docs/ROLLBACK.md`).

### 5.6 Instalação como app

* Nome "Agenda de Cortes" (curto "Agenda"), `standalone`, cor `#0B1019`, ícones 192/512 e *maskable*, `apple-touch-icon` 180. Escopo `/`: cliente e profissional. **Superadmin e TV não são instalados como app separado** (abrem no navegador; TV em tela cheia por link).
* Onde aparece: cartão discreto após alguns segundos (somente onde o navegador permite; "Agora não" é lembrado por 30 dias em `localStorage`, chave `agenda_pwa`); **Perfil → Instalar aplicativo** (cliente); **Mais → Instalar aplicativo** (profissional). Some dentro do app instalado.
* Android/desktop (Chrome/Edge): diálogo nativo, com instrução manual como reserva. **iOS (Safari)**: não há diálogo programático; o app mostra *Compartilhar → Adicionar à Tela de Início*. Firefox desktop: funciona no navegador; instalação depende do suporte.
* **Web Push: não implementado.** Possível no futuro sem mudar a arquitetura (evento `push` no SW, inscrições numa nova aba da planilha, envio no Worker com chaves VAPID acionado por operação assinada; no iOS só com o app instalado, 16.4+). Exige consentimento, página de preferências e limpeza de inscrições. O canal de notificação continua sendo o e-mail.
* Limite conhecido: instalação e offline foram validados no Chromium (Playwright); **não** em aparelhos reais nem em Safari/Firefox. Use o checklist de `docs/TESTES.md`.

---

## 6. Configuração do Worker `agendar-corte`

Definida em `wrangler.jsonc` (versionado, sem segredos):

| Chave | Valor | Por quê |
|---|---|---|
| `name` | `agendar-corte` | Nome definitivo; um único Worker. |
| `main` | `worker/index.mjs` | — |
| `workers_dev` / `preview_urls` | `true` / `false` | URL `https://agendar-corte.<seu-subdominio>.workers.dev`; sem domínio próprio nesta etapa. |
| `assets.directory` / `binding` | `./dist` / `ASSETS` | Static Assets. |
| `assets.not_found_handling` | `single-page-application` | Fallback de navegação para `index.html`. |
| `assets.run_worker_first` | `["/api", "/api/*"]` | **Só a API passa pelo Worker.** Estáticos são gratuitos e ilimitados; `/api/*` inexistente responde JSON 404. |
| `observability.enabled` | `false` | Sem custo/cota de logs a acompanhar (a franquia de logs do plano gratuito não consta nas páginas oficiais lidas). Diagnóstico em tempo real: `npx wrangler tail agendar-corte`. |
| `vars` | `APP_ENVIRONMENT=producao`, `APP_VERSION` | Não sensíveis. |

**Plano gratuito.** 100.000 requisições/dia que executam o Worker (aqui, só `/api/*`), 10 ms de CPU por requisição, 50 subrequisições por requisição, 20.000 arquivos estáticos, 25 MiB por arquivo. Passando da cota, a API falha (`429`/erro 1027) até a meia-noite UTC; os estáticos continuam sendo servidos.

### 6.1 Segredos do Worker

| Segredo | Para quê |
|---|---|
| `GAS_API_URL` | URL `/exec` do Web App (trate como sensível). |
| `GAS_API_SIGNING_SECRET` | Segredo HMAC (≥ 32 caracteres), **o mesmo** da propriedade do Apps Script. Também deriva a chave do token CSRF. |
| `GAS_API_KEY_ID` | Id curto da chave (ex.: `k1`), o mesmo do Apps Script. |

Variáveis opcionais lidas pelo código e **não definidas** em produção: `UPSTREAM_TIMEOUT_MS`, `ALLOWED_ORIGINS`.

**Como gravar segredos: nunca `wrangler secret put`.** Esse comando cria e implanta uma versão a cada segredo (versões intermediárias no ar). O fluxo correto:

1. `npm run segredos` cria `segredos.json` **fora do projeto** (pasta `agenda-de-cortes-segredos` no diretório pessoal), sem exibir valores (digitação oculta; `-- --clasp` descobre a URL e gera o segredo, copiando-o para a área de transferência). Nunca sobrescreve arquivo existente; `-- --status` confere sem mostrar valores.
2. `npm run deploy:verificar` confere nome do Worker, conta e arquivo de segredos (não publica nem chama a Cloudflare).
3. `npm run deploy:dry-run` gera o build e valida o pacote do Worker sem publicar.
4. `CONFIRMO_DEPLOY=agendar-corte@<8 primeiros do account_id>` + `npm run deploy:producao`: roda testes, build e `wrangler deploy --secrets-file` (código, estáticos e segredos na **mesma** versão), apaga o arquivo de segredos e lista os nomes dos segredos (valores nunca são exibidos).
5. `node scripts/smoke.mjs <url>` verifica a implantação (somente leitura; TLS sempre verificado).

Passo a passo completo: `docs/GUIA_PUBLICACAO_PRODUCAO.md`. A telemetria do Wrangler pode ser desligada com `WRANGLER_SEND_METRICS=false`.

### 6.2 Desenvolvimento local

`npm run dev` sobe um backend **simulado** (os mesmos `.gs`, planilha em memória, e-mails simulados) e o Worker local (`wrangler dev`) em `http://127.0.0.1:8787`. Nenhum segredo real é usado: os valores são gerados a cada execução. `.dev.vars.example` mostra o formato (valores falsos). Localhost conta como contexto seguro para testar instalação.

---

## 7. Propriedades do Apps Script

Em **Configurações do projeto → Propriedades do script**. Quem edita o projeto as lê: mantenha a lista de editores mínima. **Valores nunca entram em arquivo do projeto, chat, planilha ou e-mail.**

### 7.1 Gateway e PWA

| Propriedade | Situação | Para quê |
|---|---|---|
| `GAS_API_KEY_ID` | **Obrigatória** (PWA) | Id da chave (`^[A-Za-z0-9_-]{1,32}$`); igual ao segredo do Worker. |
| `GAS_API_SIGNING_SECRET` | **Obrigatória** (PWA) | Segredo HMAC ≥ 32 caracteres; igual ao do Worker. Gere com `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` ou com `npm run segredos`. Sem chave válida o gateway recusa tudo. |
| `APP_PUBLIC_BASE_URL` | **Obrigatória em modo PWA** (gateway configurado) | Origem pública da PWA (`https`, sem usuário/senha, sem `?`/`#`; hoje `https://agendar-corte.dnllira1.workers.dev`). **Fonte única** dos links de perfil (`/?p=slug`), TV (`/tv/?p=slug#tv=CHAVE`), QR, e-mails e página de redirecionamento. Em modo PWA, sem ela **nenhum link é criado** (nada aponta em silêncio para `script.google.com`): a rotação da chave da TV é recusada antes de trocar a chave (`PUBLIC_URL_NOT_CONFIGURED`), e-mails ficam adiados (`LINK_BASE_UNAVAILABLE`) e o diagnóstico do editor acusa a propriedade. |
| `PUBLIC_LINKS` | Opcional (só reversão total) | `legacy` desliga o “modo PWA” dos links e eles voltam ao endereço do Web App (`docs/ROLLBACK.md`). Ausente = comportamento normal. |
| `GAS_API_KEY_ID_PREVIOUS` + `GAS_API_SIGNING_SECRET_PREVIOUS` | Temporárias | Só durante a rotação de chave (seção 7.3). |
| `APP_ENVIRONMENT` | **Não definir** em produção | O Worker envia `producao`; ausente (ou `producao`) é produção. Outro valor faz o gateway recusar (`WRONG_ENVIRONMENT`). |
| `LEGACY_WEB_ACCESS` | Opcional (interruptor) | `off` fecha o acesso tradicional (seção 10). Ausente ou `on` = ligado. |

### 7.2 Propriedades já existentes do sistema

| Propriedade | Situação | Para quê |
|---|---|---|
| `AUTH_HMAC_SECRET` | **Obrigatória** (criada automaticamente) | Identificação segura de usuários/destinatários. |
| `AD_EVENT_SECRET`, `DB_SCHEMA_VERIFIED` | Criadas automaticamente | Assinatura de eventos de anúncio; marca de esquema verificado. |
| `SPREADSHEET_ID` | Obrigatória se o projeto não estiver vinculado à planilha | Identifica a planilha. Sem planilha ativa nem esta propriedade: `DATABASE_NOT_CONFIGURED`. |
| `SUPERADMIN_USER_ID`, `SUPERADMIN_TOTP_SECRET`, `SUPERADMIN_RECOVERY_HASHES` | Obrigatórias para usar o superadmin | Conta, segundo fator e códigos de recuperação. `SUPERADMIN_SETUP_*` só durante a configuração inicial. |
| `NOTIFICATIONS_BASE_URL` | Recomendada **até a migração** | URL `/exec` pública (https, sem `?`) usada em links de notificação **somente quando `APP_PUBLIC_BASE_URL` não está definida** (ordem: `APP_PUBLIC_BASE_URL` → `NOTIFICATIONS_BASE_URL` → `/exec` detectada → `/exec` memorizada); sem nenhuma, itens podem ficar "adiados" (`docs/CONFIGURACAO_NOTIFICACOES.md`). |
| `EDITOR_OWNER_EMAIL` | **Recomendada** | E-mail do proprietário; reforça a trava das funções do editor (falha segura se divergir). |
| `NOTIFICATIONS_TRIGGER_MINUTES`, `NOTIFICATIONS_PAUSED`, `NOTIFICATIONS_CONFIG_V1`, `NOTIFICATIONS_ALLOWED_HOSTS` | Opcionais / gerenciadas pela tela do superadmin | Frequência do gatilho (1, 5, 10, 15 ou 30 min), pausa e configuração das notificações. |
| `NOTIFICATIONS_REAL_SEND_AUTHORIZED`, `NOTIFICATIONS_TEST_ALLOWLIST` | **Não definir** em produção | Trava de envios de teste. |
| `PROXY_IA_URL`, `PROXY_IA_KEY`, `PROXY_IA_MODEL`, `PROXY_IA_ALLOWED_HOSTS`, `PROXY_IA_TOKEN_LIMIT_FIELD` | Opcionais | Integração de IA. Sem elas, a IA aparece como indisponível e o resto funciona. |
| `AVATAR_FOLDER_ID` | Opcional | Pasta do Drive para fotos de perfil. |
| `COMMERCIAL_POLICY_ACTIVE`, `ADS_ACTIVE` | Gerenciadas pelo superadmin | Liga a ativação/assinatura comercial (só para contas novas) e o módulo de anúncios. |
| `AD_EVENTS_PURGE_ENABLED`, `AD_MAX_EVENTS_PER_CAMPAIGN_MINUTE`, `LEGACY_HASH_CUTOFF` | Opcionais | Retenção/limites de eventos de anúncio; corte de hashes legados. |
| `LAST_*`, `AD_SEEN_CLEANUP_AT`, `GW_NONCE_*`, outros carimbos internos | Internas | Controle de manutenção e anti-repetição do gateway. **Não editar.** |
| `HOMOLOGATION_SPREADSHEET_ID` | **Não definir** em produção | Só existe em projeto de teste; sem ela `Homologacao.gs` recusa tudo. |

A função privada `inventarioConfiguracaoBackup_` lista nomes e tamanhos das propriedades e dos gatilhos **sem valores** (usada para comparar antes e depois de uma atualização).

### 7.3 Rotação de chave sem indisponibilidade

1. Gere novo segredo e novo id (`k2`).
2. No Apps Script, mova os valores atuais para `GAS_API_KEY_ID_PREVIOUS`/`GAS_API_SIGNING_SECRET_PREVIOUS` e grave os novos nas propriedades normais. O gateway aceita as duas chaves (escolhe pelo `kid`).
3. Crie novo arquivo de segredos (`npm run segredos`, com o **novo** segredo e id) e republique (`npm run deploy:producao`). Não use `wrangler secret put`.
4. Depois de alguns minutos, apague as propriedades `_PREVIOUS`.

### 7.4 Implantação do Web App

**Executar como: Eu** e **Quem tem acesso: Qualquer pessoa** — necessário para o Worker chamar sem login Google; a proteção vem da assinatura HMAC. Para atualizar o código, edite a **implantação existente** (nova versão): isso **mantém a URL `/exec`**; uma implantação nova gera outra URL e exigiria trocar `GAS_API_URL` no Worker. Procedimento: `docs/ATUALIZACAO_APPS_SCRIPT.md`.

**Gatilhos** (rodam no Apps Script, não passam pelo Worker, não são alterados pela PWA): manutenção de IA (diário, ~7h), encerramento de agendamentos passados (diário, ~1h), manutenção da plataforma (diário, ~8h) e processamento de notificações por e-mail (a cada N minutos, se ativado). Detalhes em `docs/MANUTENCAO.md`.

**Cotas do Apps Script** (documentação oficial, lida em 14/12/2026):

| Recurso | Conta pessoal | Google Workspace |
|---|---|---|
| Tempo por execução | 6 min | 6 min |
| Execuções simultâneas | 30 | 30 |
| Leitura/gravação de Propriedades por dia | 50.000 | 500.000 |
| Chamadas UrlFetch por dia | 20.000 | 100.000 |
| E-mails (MailApp) por dia | 100 | 1.500 |
| CacheService | 100 KB por valor, 1.000 itens, TTL máx. 6 h | idem |

Não há limite diário de requisições do Web App documentado nas páginas consultadas.

---

## 8. Custos e limites do plano gratuito (estimativa)

> **Simulação com premissas declaradas, não medição de produção.** Substitua as premissas pelos números reais depois dos primeiros dias de uso (Cloudflare → Workers → Métricas; Apps Script → Execuções).

Custos: Cloudflare Workers gratuito + `workers.dev` = **R$ 0** até os limites; Apps Script e Sheets = **R$ 0** (conta Google; Workspace só se a cota de e-mail exigir); domínio próprio não é necessário. Preço do plano pago do Workers **não foi verificado**: consulte a página oficial antes de decidir.

**Premissas**

| Premissa | Valor |
|---|---|
| Agendamentos por profissional por dia | 15 |
| Requisições de API por agendamento | 8 (abrir app, ver horários, criar, consultar) |
| Painel do profissional | aberto 8 h/dia, sincroniza a cada 45 s ⇒ ≈ 640/dia (limite superior; abas ocultas costumam pausar timers) |
| Modo TV (opcional) | 1 TV por profissional, 12 h/dia (10 h com o local aberto). Consulta a cada **30 s com o local aberto** e **120 s fechado** (intervalo informado pelo servidor) ⇒ ≈ 1.260/dia por TV (TV 24 h: ≈ 1.620/dia) |
| Escritas por agendamento | 2 |
| E-mails por agendamento | 2 (cliente e profissional, conforme as notificações ativas) |

Por profissional por dia: **≈ 760** requisições ao Worker sem TV; **≈ 2.020** com TV.

**Requisições ao Worker por dia (cota gratuita: 100.000)**

| Profissionais | Sem TV | Com 1 TV cada | Situação |
|---|---|---|---|
| 10 | 7.600 | 20.200 | Folgada |
| 50 | 38.000 | 101.000 | Sem TV folgada; **com TV no limite (≈ 101 %)** |
| 100 | 76.000 | 202.000 | Sem TV 76 %; **com TV ultrapassa** |
| 500 | 380.000 | 1.010.000 | **Ultrapassa** (exige plano pago) |

* **Primeiro limite do Cloudflare a ser atingido: o polling da TV** (≈ 62 % do tráfego quando há TVs). Já mitigado sem piorar a experiência: pausa com a aba oculta, uma requisição por vez, resposta `unchanged` quando nada mudou, recuo em falhas/limites, 120 s com o local fechado (com reconsulta no instante da abertura e na virada do dia).
* **Decisão registrada:** o intervalo de 30 s com o local aberto **não foi aumentado** porque mantém fila e próximo horário atualizados com folga para a janela de "dados desatualizados" (150 s) e para o limite do servidor (30 consultas/min por profissional). Se a cota apertar, a alavanca seguinte é decisão de negócio (ex.: 45–60 s) ou plano pago.

**Apps Script**

| Recurso | Cálculo | 10 | 50 | 100 | 500 | Limite (pessoal / Workspace) |
|---|---|---|---|---|---|---|
| Execuções (sem TV) | req/dia | 7,6 mil | 38 mil | 76 mil | 380 mil | sem limite diário documentado; **30 simultâneas** |
| Propriedades (nonce de escritas, ≈ 2 ops por escrita) | 15×2×2 = 60/prof/dia | 600 | 3.000 | 6.000 | 30.000 | 50.000 / 500.000 |
| **E-mails** | 15×2 = 30/prof/dia | 300 | 1.500 | 3.000 | 15.000 | **100 / 1.500** |

* O gargalo mais provável **não é a PWA**, e sim a **cota de e-mail do Apps Script**: em conta pessoal (100/dia) bastam ≈ 4 profissionais com esse volume; em Workspace (1.500/dia), ≈ 50. O sistema de notificações já limita e enfileira envios.
* Propriedades: o gateway consome pouco, mas sessões e caches persistentes de outras partes também as usam; a soma só será conhecida em produção.
* **30 execuções simultâneas:** picos de agendamento podem enfileirar ou gerar `BUSY`; o Worker devolve `503 BUSY` e o app mostra a mensagem. Leituras têm 1 nova tentativa.
* Tamanho de referência (rode `npm run build` para os números atuais): o inicial do cliente ≈ 372 KB de JS+CSS, o pacote do profissional ≈ 131 KB (43 KB gzip, sob demanda) e a TV ≈ 41 KB.

**Acompanhamento:** Cloudflare → Workers & Pages → `agendar-corte` → Métricas (requisições/dia, erros, CPU); Apps Script → Execuções e o relatório de diagnósticos do superadmin; compare semanalmente com as tabelas acima.

---

## 9. Fonte única de verdade e fluxo de build

**Uma só fonte, dois destinos.** Os templates `.html` e os `.gs` da raiz são a única fonte: a versão tradicional (Apps Script) e a PWA usam exatamente os mesmos arquivos. Nada gerado é editado à mão.

```
raiz (.gs/.html) + frontend/ + worker/ ──► npm run build ───────────────► dist/            ──► wrangler deploy (Cloudflare)
raiz (.gs/.html)                       ──► npm run pacote:apps-script ──► pacotes/apps-script/ ──► colar no editor do Apps Script
Code.gs ──► node scripts/api-manifest.mjs ──► ApiOperations.gs + worker/operations.generated.mjs
```

| Comando | O que faz |
|---|---|
| `npm ci` | Instala dependências exatas (Node ≥ 20). |
| `npm run dev` | Ambiente local completo com backend simulado (seção 6.2). |
| `npm test` | Testes de backend e Worker (`node --test tests/*.test.js`). Rode-o para ver a contagem atual; detalhes em `docs/TESTES.md`. |
| `npm run test:browser` | Testes em Chromium (Playwright), concorrência 2. |
| `npm run build` | Gera `dist/` (e `dist-meta/`). `--no-minify`, `--kill-sw`, `--out=` são opções do script. |
| `npm run verificar` | Validação geral sem publicar: manifesto da API em dia → testes → build → pacote do Apps Script. Opções `--navegador` e `--dry-run`. |
| `npm run pacote:apps-script` | Gera `pacotes/apps-script/` (somente `.gs`/`.html` da raiz) com `apps-script.sha256.txt`, `INSTRUCOES_DE_ATUALIZACAO.txt` e `atualizacao-incremental/` (o que mudou desde a versão instalada de referência). Recusa gerar se detectar padrão de segredo. |
| `npm run pacote:marcar-instalado` | Grava a versão atual como "instalada" (`scripts/versao-instalada.json`). Rode **depois** de colar os arquivos e de `diagnosticarInstalacao` responder "Instalação coerente". |
| `npm run pacote:transferencia` | Pacote do projeto para levar a outro computador, sem segredos, `node_modules`, `dist`, `.clasp.json` nem `.dev.vars`. |
| `npm run segredos` | Cria o arquivo de segredos fora do projeto (seção 6.1). |
| `npm run deploy:dry-run` | Build + `wrangler deploy --dry-run` (não publica). |
| `npm run deploy:verificar` | Confere configuração, conta e arquivo de segredos (não publica). |
| `npm run deploy:producao` | Testes + build + publicação de uma versão completa, com confirmação explícita. |
| `node scripts/smoke.mjs <url>` | Verificação somente leitura de uma implantação. |

Detalhes do fluxo de pacote:

* Cada arquivo do pacote recebe um **carimbo** = hash do seu conteúdo (se o arquivo não mudou, o carimbo não muda). O `Diagnostico.gs` do pacote é **gerado** (não existe na raiz) e traz os carimbos esperados; a função `diagnosticarInstalacao` diz quais arquivos faltam ou estão defasados. O código-fonte do projeto não recebe carimbo.
* O pacote lista o que **criar, substituir, remover e manter**. Procedimento: `docs/ATUALIZACAO_APPS_SCRIPT.md`.
* **GitHub Actions** (`.github/workflows/ci.yml`) só **verifica** em todo PR/push (dependências, manifesto da API, testes de backend e de navegador — sem Chrome a execução falha —, build, dry-run do Worker e pacote do Apps Script). Nunca publica.
* **Cloudflare Workers Builds** (ligada ao repositório, branch `main`; `npm test && npm run build` + `npx wrangler deploy`) publica o Worker/PWA depois da primeira publicação manual validada (`docs/GUIA_PUBLICACAO_PRODUCAO.md`, Parte 13). `wrangler.jsonc` declara `secrets.required` (só os nomes): sem os três segredos no Worker o deploy é recusado.
* O Apps Script só é publicado de forma manual: pelo pacote (`npm run pacote:apps-script`) ou por `.github/workflows/apps-script-publicar.yml` (manual, PUBLICAR + ambiente protegido, envia o **pacote**, nunca os arquivos brutos, e exige o `appsscript.json` oficial).

Pontos de atenção:

* `npm run build` só lê a fonte; o ID do build é um hash do conjunto de arquivos, então o mesmo conteúdo gera o mesmo build.
* O viewport do cliente em `Code.gs` deve coincidir com o do build; o build avisa se divergir.
* Se alguém mudar `Code.gs` (nova `apiXxx`), rode `node scripts/api-manifest.mjs` antes de testar/publicar.

---

## 10. Compatibilidade tradicional × PWA e o interruptor `LEGACY_WEB_ACCESS`

| | Tradicional (`doGet`, URL `/exec`) | PWA (Worker) |
|---|---|---|
| Entrega da interface | Apps Script (`HtmlService`) | Static Assets |
| Chamadas ao backend | `google.script.run` (modo `gas` do `Transport.html`) | `fetch` same-origin a `/api/v1` (modo `http`) |
| Sessão | token em `sessionStorage` | cookie `HttpOnly` + marcador |
| Defesas de borda (CSRF, CSP, limite por IP, cabeçalhos) | **Não tem** | Tem |
| Instalável / offline | Não | Sim (limitado a estáticos) |
| Regras de negócio | Mesmas funções `apiXxx` | Mesmas funções `apiXxx` |

O acesso tradicional **foi mantido** para permitir retorno rápido e não quebrar links antigos. Ele não permite nada que o backend não permita ao usuário autenticado (as regras estão nas funções `.gs`), mas dispensa as defesas de borda do Worker.

**`LEGACY_WEB_ACCESS`** (propriedade do script):

| Valor | Efeito |
|---|---|
| ausente ou `on` | Comportamento original. **É o estado atual: o acesso tradicional NÃO está desligado.** |
| `off` | `GET /exec` devolve só uma página estática "A Agenda de Cortes mudou de endereço" com link para `APP_PUBLIC_BASE_URL`. Não lê a planilha, não carrega o app, não contém script nem `google.script.run`. **`doPost` continua funcionando** (a PWA não é afetada). Efeito imediato, sem nova publicação. |

Desligar só depois do roteiro de validação completo, com `APP_PUBLIC_BASE_URL` definido e as TVs refeitas; observar 24–48 h. Para voltar atrás, apague a propriedade (ou use `on`). Procedimento: `docs/GUIA_PUBLICACAO_PRODUCAO.md`; retorno: `docs/ROLLBACK.md`.

Independentemente do modo, as URLs geradas pelo backend (e-mails, TV, perfil público) usam `APP_PUBLIC_BASE_URL` quando definida. Sem ela: no modo legado (gateway não configurado) mantêm a URL do Web App; no **modo PWA** (gateway configurado) não geram link algum. No navegador, `AgendaLinks` (`Transport.html`) reconstrói qualquer link recebido do servidor sobre `location.origin`, aproveitando só o slug e a chave da TV (validados): um `public_url` antigo ou um endereço do Apps Script memorizado nunca é seguido.

**Rotas canônicas:** `/` (início), `/?p=<slug>` (perfil), `/tv/?p=<slug>#tv=<chave>` (TV; a chave só no fragmento), `/superadmin/`, `/api/v1/*`, `/manifest.webmanifest`, `/sw.js`. Os endereços antigos (`/?page=tv&p=…`, `/?page=superadmin`) são encaminhados pelo `frontend/loader.js` preservando o fragmento.

### 10.1 Riscos e limites conhecidos

1. O comportamento real do Web App do Apps Script em produção (latência, redirecionamentos, cotas) só se confirma após a publicação (`node scripts/smoke.mjs <url>`).
2. Safari/iOS e Firefox não foram exercitados; os testes de navegador cobrem apenas Chromium.
3. O limitador de uso do Worker é por isolate (melhor esforço); a autoridade continua no backend.
4. O primeiro limite do plano gratuito tende a ser o polling da TV, e o segundo a cota de e-mail do Apps Script (seção 8).
5. Web Push não existe; offline não permite nenhuma operação com dados.
