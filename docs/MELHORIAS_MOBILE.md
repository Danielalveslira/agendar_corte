# Evolução mobile-first: início, autenticação, desempenho e modularização

Registro do que mudou, do que foi medido (antes e depois) e do que **não** foi alcançado. Base de comparação: commit `0919168` (consolidação Cloudflare/PWA). Nada aqui foi publicado: não houve *deploy* do Worker nem do Apps Script, nem alteração da planilha real, de contas, de propriedades ou de credenciais; nenhum e-mail real foi enviado e nenhuma IA paga foi usada. Branch: `limpeza-cloudflare` (sem *push*, sem *merge*).

## 1. Melhorias implementadas

| Área | Antes | Depois |
|---|---|---|
| Início | Resumo + "Agendar" levava à aba Agenda e a nova busca de horários | Dias da semana, horários livres por período e botão fixo **"Agendar às HH:mm"**; dois toques para reservar, sem sair da Início |
| Abertura | Apresentação animada (`Intro.html`) que dominava o LCP | **Removida**: a Início aparece direto e responde ao toque; nada cobre a tela, nenhum temporizador artificial |
| Rascunho | Perdido ao fazer login | Data, hora, profissional e serviço guardados antes do login e restaurados depois (o horário é revalidado no servidor) |
| Login / cadastro / recuperação | Modal único | Redesenhados (campos ≥16 px, alvos ≥44 px, sem foco automático, sem `backdrop-filter`, 2 etapas no cadastro, 3 na recuperação com texto neutro) |
| Login (consultas) | `apiLogin` + bootstrap completo (catálogo, serviços, calendário, reputação de novo) | `apiLogin` + **uma** consulta privada `apiGetSessionBoot` (usuário, agendamento, resumo de avaliações e catálogo decorado). Reaproveita os dados públicos já na tela. Backend antigo sem essa operação: cai no bootstrap completo |
| Abertura do visitante | `bootstrap` + `apiGetPublicCatalog` forçado | Só o `bootstrap` (ele já traz o catálogo; revalidação por idade de 60 s e ao voltar à aba) |
| Painel profissional | Dentro do pacote inicial | `ProController.html` + `StylesPro`/`TvStyles`: pacote **`pro`** baixado só quando um profissional abre o painel |
| Telas secundárias | Todas no pacote inicial | Módulos sob demanda: **`account`** (cadastro, recuperação, verificação, dados e avaliações do cliente), **`public`** (perfil público, avaliações públicas), **`assistant`**, **`md`** (Markdown); cada um com seu CSS |
| Markdown | Carregado no início | Sob demanda; texto corrido (inclusive a saudação do assistente) sai idêntico **sem** baixar o analisador de 47,5 KB (equivalência provada por teste, incluindo sorteio de 400 mil textos) |
| Assistente | Consultas simples iam à IA | Horários simples resolvidos localmente; pedidos compostos continuam indo à IA |
| Planilha | Bootstrap frio com 9 leituras (USERS 2×, APPOINTMENTS 2× sem memo) | **8** leituras: a mesma requisição reaproveita a faixa de colunas já lida |
| Medição | LCP lido depois de cliques sintéticos | LCP e CLS lidos **antes** de qualquer interação; a troca de aba registra também o JS síncrono |

## 2. Arquitetura modular do cliente

```
Index.html ─ includes ─► Styles.html (base) · Transport · ClientServices · MarkdownRenderer · Components (núcleo) · Scripts (núcleo)
Pacotes sob demanda (AgendaLazy.ensure, JS e CSS, nunca no pré-cache do Service Worker, nomes com hash):
  pro        StylesPro, TvStyles, Analytic, ProfileUI, TvQr, TvView, ProPanel, ProController
  md         MarkdownVendor
  account    StylesAccount, ComponentsAccount
  public     StylesPublic, ComponentsPublic
  assistant  StylesAssistant, ComponentsAssistant
Rotas exclusivas: /superadmin/ e /tv/ (páginas próprias, não carregam o cliente)
```

- `Components.html` mantém o registro (`UI.register`, `lazyCall`, `lazyBlock`, `retryModule`) e as telas do caminho principal. Enquanto um módulo não chegou aparece "Carregando…"; se falhar, "Tentar novamente"; ao chegar, o evento `agenda:ui-module` redesenha.
- `Scripts.html` liga o painel por `ensurePro()` (carrega `pro` e `md`, cria o controlador uma vez). Antes disso as pontes são inertes: clientes e visitantes nunca executam código do painel.
- No Apps Script (legado) tudo continua incluído na página e se registra antes da primeira renderização; os testes unitários leem os `.html` nesse mundo.
- O build falha se algum pacote ficar vazio; `scripts/medir-pacote.mjs` lista o pacote inicial e cada grupo (bruto/gzip/brotli).

## 3. Desempenho: antes e depois

Ferramentas: `node scripts/medir-pacote.mjs` e `tests/browser/mobile-performance.browser.js` (Chromium headless local, servidor estático com gzip, Apps Script simulado). **São métricas de laboratório**, não de usuários reais; a latência real do Apps Script não está incluída.

### 3.1 Bytes do pacote inicial do cliente

| | Bruto | gzip | brotli |
|---|---|---|---|
| Antes (`0919168`) | 386,7 KB | 110,5 KB | 94,7 KB |
| Etapa anterior (`548240f`) | 353,6 KB | 97,8 KB | 84,6 KB |
| **Agora** | **216,1 KB** | **64,8 KB** | **56,7 KB** |
| Variação sobre `0919168` | **−44,1 %** | **−41,4 %** | **−40,1 %** |

Evolução do bruto: 353,6 → 310,7 (CSS do painel) → 274,1 (ProController) → 224,9 (módulos de interface e CSS por módulo) → 220,8 (separação por regra dos blocos `@media`) → 215,0 (sem Intro) → 216,1 (consulta privada de login e demais ajustes no núcleo). A página inicial transfere ≈241 KB no total (com ícones, PWA e HTML) e faz 1 chamada de API.

Tamanho dos pacotes sob demanda (bruto): `pro` 229,9 KB, `md` 47,5 KB, `account` 29,0 KB, `public` 10,4 KB, `assistant` 7,6 KB. Superadmin (255,7 KB) e TV (43,1 KB) seguem páginas próprias.

### 3.2 Metas

| Indicador | Meta | Resultado | Situação |
|---|---|---|---|
| Pacote inicial bruto | ≤ 193,35 KB | 216,1 KB | **Não atingida** (faltam ≈23 KB) |
| gzip | ≤ 55,25 KB | 64,8 KB (brotli 56,7 KB) | **Não atingida** (faltam ≈9,5 KB) |
| Troca de aba carregada (mediana) | ≤ 100 ms | 5 ms sem estrangular; 30 ms com CPU 4× | Atendida |
| LCP | ≤ 2,5 s | 0,3–0,6 s sem estrangular; 1,3–2,4 s com CPU 4× + 4G simulado | Atendida em laboratório; **não** validada em aparelho real |
| INP | ≤ 200 ms | candidatos de 40 a 530 ms, só registrados | **Não conclusivo** (ver abaixo) |
| CLS | ≤ 0,1 | 0 | Atendida |
| Leituras de planilha, bootstrap quente | manter/reduzir (2) | 1 (USERS) no caminho real | Atendida |
| Leituras de planilha, bootstrap frio | investigar | 9 → 8 | Reduzida |
| Confirmação de agendamento | 1 escrita | 1 escrita (inclusive em triplo toque) | Atendida |

**Por que a meta de −50 % não foi atingida.** O que restou no pacote inicial é código executado já no primeiro uso: CSS base ≈52 KB minificado, `Scripts.html` ≈90 KB e `Components.html` ≈46 KB. Foi mapeado e **não feito** (risco/benefício): controlador de cadastro/recuperação (≈9 KB), controlador de avaliações do cliente e públicas (≈6 KB), calendário mensal, seletor de profissional e folha de cancelamento como módulos (≈4 KB), ícones só do painel (≈3 KB). Somados dariam ≈22 KB, no limite da meta e sem folga, ao custo de mover estado e eventos compartilhados (mais chance de regressão) e de "Carregando…" em fluxos comuns (aba Perfil, cancelar). Preferi não comprometer funcionalidade, segurança ou manutenção para alcançar o número.

**Troca de aba.** O "pior caso de 220 ms" observado antes não é JavaScript: o JS síncrono da troca mede 2–6 ms sem estrangular (≤65 ms com CPU 4×), e os picos de 100–200 ms ocorrem sem nenhuma *long task* no navegador, ou seja, é atraso de apresentação de quadro do Chromium headless. O teste afirma mediana ≤100 ms, JS ≤60 ms (pior caso) e pior caso visual ≤400 ms.

**INP e LCP.** O LCP agora é lido antes de qualquer interação (antes, cliques sintéticos criavam candidatos tardios). O INP vem da apresentação de quadros sem GPU e varia muito entre execuções; só aparelho real responde a isso.

### 3.3 Leituras de planilha e chamadas

| Operação | Antes | Agora |
|---|---|---|
| *Bootstrap* frio (caminho real, com memo de requisição) | 9 | 8 (SERVICES, SERVICE_CATEGORIES, PROFESSIONAL_SETTINGS, BUSINESS_HOURS, SCHEDULE_EXCEPTIONS, USERS, REVIEWS, APPOINTMENTS) |
| *Bootstrap* quente (cache de 15 s) | 2 (sem memo) | 1 (USERS: valida link e elegibilidade) |
| Próximo horário | 2 | 2 |
| Visitante até a Início | `bootstrap` + catálogo | só `bootstrap` |
| Login | `apiLogin` + `apiGetAppBoot` | `apiLogin` + `apiGetSessionBoot` (mais 1 consulta de horários se havia rascunho) |
| Confirmar agendamento | 1 escrita | 1 escrita |

As 8 leituras frias são necessárias para montar a Início (profissionais, serviços, categorias, regras, horários, exceções, reputação e agenda ocupada). O cache nunca é a fonte para confirmar agendamento; confirmar sempre consulta o servidor.

## 4. Cache (política explícita)

| Dado | Onde | TTL | Invalidação |
|---|---|---|---|
| Disponibilidade do mês, horários do dia, catálogo, próximo horário | Navegador (`publicReads`) | 15 s | Qualquer escrita limpa |
| Resumo do *bootstrap* público | Apps Script (`boot_v7_…`) | 15 s | A chave inclui a versão da agenda |
| Janela da Início | Navegador | 30 s de "frescor" | Mais velha: relê antes de abrir a revisão |
| Pacotes JS/CSS | Cloudflare/navegador | imutável (nome com hash) | Novo build, novos nomes |

Sessões, tokens, dados pessoais, agendamentos privados, respostas administrativas e operações de autenticação nunca são cacheados; cookies HttpOnly e CSRF permanecem. Pacotes sob demanda não entram no pré-cache do Service Worker e cada página só referencia os nomes com hash da própria release (sem mistura de releases).

## 5. Testes

| Suíte | Resultado |
|---|---|
| `npm test` (unitários/integração Node) | 697/697 |
| `npm run test:browser` | 402/402 |
| `npm run build`, `node scripts/medir-pacote.mjs`, `npm run deploy:dry-run`, `npm run pacote:apps-script` | executados sem erro |

Testes novos/alterados nesta etapa: `lazy-modules` (LM1–LM5: nenhum módulo secundário nem painel na Início; baixa uma vez; falha de rede e nova tentativa; cadastro só baixa a conta ao abrir), `intro` (sem abertura), QB5/AR9 (login com uma consulta privada), RS1 (troca rápida de dia descarta resposta antiga), RS2 (troca de conta sem dados da anterior em tela e storage), RS3 (frontend novo com backend antigo), Markdown (equivalência do atalho de texto corrido com o analisador real), leituras de planilha (≤8 frio, ≤1 quente; reaproveitamento de faixa de colunas e invalidação por escrita), `mobile-performance` (visitante só com `bootstrap`; LCP; JS da troca de aba; sem Markdown na Início). Testes que liam o código-fonte foram redirecionados para ProController e módulos (leitura da união dos arquivos), sem afrouxar asserções. O teste de 320 px existente (QB-layout) cobre a Início em 320–430 px, claro e escuro.

## 6. Commits (a partir de `548240f`)

| Commit | Conteúdo |
|---|---|
| `500d9e2` | CSS do painel vira pacote sob demanda (−43 KB) |
| `59aa0e4` | `ProController.html` sai do núcleo |
| `dae3c6c` | Módulos de interface sob demanda e CSS por módulo |
| `ab81cfd` | Abertura sem apresentação animada |
| `fa5f8b7` | Login com uma consulta privada |
| `01c4e07` | Planilha: faixa de colunas reaproveitada (9 → 8 leituras) |
| `361e0df` | Visitante abre só com o bootstrap |
| `49e5485` | Markdown dispensado em texto corrido; medição corrigida |
| `bd42c8f` | Testes de robustez (troca rápida, troca de conta, backend antigo) |
| (seguinte) | Documentação |

## 7. Arquivos

- **Criados:** `ProController.html`, `ComponentsAccount.html`, `ComponentsPublic.html`, `ComponentsAssistant.html`, `StylesPro.html`, `StylesAccount.html`, `StylesPublic.html`, `StylesAssistant.html`, `tests/browser/lazy-modules.browser.js`.
- **Removidos:** `Intro.html`, `docs/intro-agenda-de-cortes.html`, `tests/browser/measure-intro.js`.
- **Alterados:** `Scripts.html`, `Components.html`, `Styles.html`, `Index.html`, `Transport.html`, `ProPanel.html`, `MarkdownRenderer.html`, `Database.gs`, `scripts/build.mjs`, `scripts/medir-pacote.mjs`, `scripts/make-icons.mjs`, testes e documentação. `scripts/versao-instalada.json` não foi tocado: o empacotador lista `Intro.html` como removido (criar 9, substituir 29, remover 1).
- Código morto removido (comprovado sem uso): `normalizeBusinessHours`, `timeInput` e a abertura. Uma varredura de CSS achou só ≈1,7 KB sem uso e boa parte é de classes montadas dinamicamente (`pro-pill-*`, `badge-*`, `is-*`), por isso nada foi apagado.

## 8. Riscos

- **Publicação em duas etapas / *rolling deploy*.** Publique primeiro o pacote do Apps Script, depois o Worker. Worker novo com Apps Script antigo funciona: o login cai no bootstrap completo e a Início usa uma janela de um horário (sem `quick`). Páginas abertas com o frontend antigo continuam compatíveis com o backend novo (só ganhou campos e operações opcionais).
- **Pacotes sob demanda.** Uma aba aberta durante a troca de release pode pedir um pacote que já não existe: aparece "Tentar novamente" e a atualização do Service Worker resolve.
- **Cache `boot_v7_`:** a troca de chave descarta resumos em cache na primeira publicação (uma leitura a frio por profissional).
- **Primeira abertura de cada módulo** mostra "Carregando…" por um instante em rede lenta (assistente, cadastro, perfil público).
- **Parser local da IA:** só resolve mensagens cujas palavras estão numa lista curta; falso positivo mostraria horários em vez de acionar a IA.
- **Revalidação após login:** com rascunho, o horário é conferido de novo no servidor (1 consulta de horários), de propósito, contra `SLOT_TAKEN` e mudança de preço.

## 9. Publicação e reversão

Ordem: (1) `npm run pacote:apps-script` e colar o pacote (ou o incremental) no Apps Script, rodar `diagnosticarInstalacao`; (2) `npm run deploy:dry-run` e, só então, publicar o Worker pelo fluxo de `docs/GUIA_PUBLICACAO_PRODUCAO.md`. Não rode o *bootstrap* do administrador de novo, não ative `LEGACY_WEB_ACCESS=off` antes de validar e preserve `editorOwnerOnly_()`. **Reversão:** os commits são separados por responsabilidade; reverta-os (ou volte a `548240f`/`0919168`) e republique (`docs/ROLLBACK.md`). O ID da implantação do Apps Script não muda. Nada disso foi executado aqui.

## 10. O que depende de aparelho físico ou de produção (não validado)

Android de entrada, Safari/iOS, Smart TV, Core Web Vitals de usuários reais (LCP/INP de campo), latência real do Apps Script e do Cloudflare, comportamento do Worker em produção e envio real de e-mail. Tudo acima é laboratório local: Chromium headless, servidor estático, Apps Script simulado.

## 11. Como reproduzir

```
npm test                                   # unitários (Node)
npm run test:browser                       # navegador (longo, ≈20 min)
node --test tests/browser/mobile-performance.browser.js
node scripts/build.mjs && node scripts/medir-pacote.mjs
```

Capturas (gitignoradas) em `tests/browser/evidence/`; os números de desempenho ficam em `tests/browser/evidence/mobile-performance.json`.
