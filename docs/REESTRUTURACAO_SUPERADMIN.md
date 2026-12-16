# Reestruturação do Superadmin

Registro do que foi feito na gestão da plataforma (`/superadmin/`), do que foi medido (antes e depois) e do que **não** foi alcançado. Base de comparação: commit `2810a88`. Tudo foi feito na branch `limpeza-cloudflare`, com dados **sintéticos**; nada foi publicado, mesclado, enviado a planilhas reais nem testado em produção, aparelhos físicos, Safari/iOS ou Smart TV.

## 1. Resumo por seção

| Seção | Estado | O que mudou |
|---|---|---|
| Acesso (login) | **Refeito** | Módulo próprio `SuperadminLogin.html`: marca, "Acesso administrativo", e-mail, senha com mostrar/ocultar, código do autenticador (numérico, `one-time-code`) ou "Usar código de recuperação", botão "Acessar painel" em largura total, sem foco automático, campos 16 px, alvos ≥ 44 px, erro em `role="alert"`, senha apagada após falha. Contrato intacto: `apiLogin` + `apiAdminLogin`, sessão de conta órfã encerrada se o 2º fator falhar, limites de tentativas e códigos de uso único continuam no servidor. |
| Casca / navegação | **Evoluída** | Menu lateral recolhível (preferência guardada), gaveta no celular, trilha (breadcrumb), contadores do menu alimentados **por um único pedido** (resumo da Visão geral), link direto `#/<seção>` e `#/usuarios/<id>`, histórico do navegador, filtros e retorno de rolagem preservados (seções não são remontadas). "Contas" passou a se chamar **Usuários**. |
| Visão geral | **Ajustada** | Receita líquida do mês, pagantes, publicados, novos clientes e agendamentos do mês, central de pendências com atalho para as filas filtradas, assinaturas × publicidade, bruto/estornos/líquido. Sem chamada de IA ao abrir. **Não feito:** "a receber" (o servidor não calcula). |
| Aprovações | **Ajustada** | Filas com contadores (já existiam) + busca, ordenação e 20/50 por página no servidor. Ações válidas, confirmação, reautenticação, diário e idempotência são os de sempre. Não há aprovação rotineira de comentário nesta fila. |
| Usuários | **Refeito** (prioridade máxima) | Diretório e Central Individual — ver §3. |
| Avaliações | **Refeito** (prioridade máxima) | Política de publicação por exceção, tabela por segmento, painel lateral e visão de reputação — ver §4. |
| Comunicados, Financeiro, Publicidade, Insights, Configurações, Auditoria | **Mantidos** | Funcionam como antes (continuam na casca nova: menu, trilha, tokens). **Não** foram redesenhados nesta entrega: sem tabela compacta/painel lateral novos, sem divisão em pacotes próprios. Auditoria ganhou apenas o limite de 50 no servidor (`apiAdminAudit`). |

## 2. Modularização e peso (medido, build de produção minificado)

Antes do login a página carregava o CSS inteiro do cliente (`Styles`), o analisador Markdown (≈ 48 KB) e o monólito `SuperadminClient`.

| Momento | Antes | Depois | Variação |
|---|---|---|---|
| Antes do login (bruto / gzip / brotli) | 255,7 / 74,9 / 63,6 KB | **17,3 / 7,4 / 6,2 KB** | −93 % |
| Depois do login (painel base) | — (tudo no início) | 149,3 / 45,1 / 38,5 KB (pacote `sa`) | carregado só após autenticar |
| Usuários + Avaliações | dentro do início | 31,7 / 10,0 / 8,8 KB (pacote `sa-people`) | só ao abrir essas seções |
| Analisador Markdown | no início | pacote `md` do cliente (47,5 KB), só quando um texto formatado aparece | fora do início |
| Total até a Visão geral usável | 255,7 KB | ≈ 166,6 KB (base de tokens + login + `sa`) | −35 % |

Como foi feito: `SuperadminBase.html` (tokens dos dois temas + reset) substitui `Styles`; `SuperadminLogin.html` é a única parte inline; `scripts/build.mjs` ganhou pacotes por página (`SUPERADMIN_CHUNKS`: `sa`, `sa-people`) servidos por `AgendaLazy.ensure()` (JS+CSS juntos, CSS primeiro). No Apps Script (modo legado) tudo continua inline e `AgendaLazy.ensure` resolve na hora. O módulo `SuperadminPeople` recebe os utilitários do painel por `window.SuperadminKit` e se registra em `window.SuperadminModules`.

**Meta de 40–50 % no peso inicial: atendida antes do login (−93 %), parcialmente depois dele (−35 % no total).** Não atendido: Comunicados, Financeiro, Publicidade, Insights, Configurações e Auditoria continuam dentro do pacote `sa` (sem divisão por seção).

### Medições de laboratório (`node tests/browser/measure-superadmin.js`, CPU ×4, 390×800, backend simulado instantâneo, 9 execuções)

São medidas **de laboratório** (sem rede nem Apps Script); não são dados de usuários reais.

| Métrica | Antes (`2810a88`) | Depois |
|---|---|---|
| RPCs até o painel pronto | 1 | 1 |
| RPCs ao voltar a uma seção com dados válidos | 0 | 0 |
| Troca de seção com dados em cache (mediana) | 14–19 ms | 14–29 ms (meta ≤ 100 ms atendida; p95 até ≈ 82 ms; re-medido após a correção de `navigate`, 5 execuções) |
| Troca de seção, primeira visita (mediana) | 51–233 ms | 48–217 ms |
| Painel pronto / FCP / LCP (mediana) | 944 / 560 / 660 ms | ≈1010 / 576 / 660 ms (re-medição, 5 execuções) |
| CLS | 0 | 0 |
| Nós de DOM | 1728 | 1643 |

Leitura honesta: neste teste todos os scripts já estão no HTML (sem rede), então o ganho de bytes **não aparece** em tempo; o "pronto" ficou até um pouco acima (ruído de 9 execuções + 2 scripts a mais para interpretar). O ganho real esperado está na rede/primeira visita e não foi medido em produção. Um defeito de desempenho introduzido durante o trabalho (leitura de `scrollY` forçando layout a cada troca de seção, 40–100 ms) foi encontrado por esta medição e corrigido (leitura vinda do evento de rolagem).

## 3. Usuários

Backend (`PlatformAdmin.gs`, `AdminAudit.gs`, `Code.gs`):

- `people()` (usada por `apiAdminAccounts`): busca sem acento (nome, e-mail, telefone, cidade), segmentos (clientes, profissionais, bloqueados/suspensos), filtros (tipo, UF, cidade, conta, cadastro, comercial, datas), ordenação validada e estável (`newest`, `oldest`, `name`, `name_desc`, desempate por `user_id`), página de 20/50 (a UI só oferece 20 e 50; chamadores internos podem pedir 1–50), `total` e `pages` confiáveis e contadores `{total, clients, professionals, blocked}`. A situação comercial só é calculada quando um filtro a exige e, no resto, para os itens da página.
- `apiAdminUserSummary(id)`: cabeçalho, contadores de agendamentos (como profissional e como cliente), reputação, assinatura, e-mail verificado e **indicadores** (perfil incompleto, assinatura perto do vencimento, sem serviço ativo, avaliações negativas recorrentes — média < 3 com ≥ 3 avaliações —, baixa atividade, e-mail não verificado). São sinalizações para investigação, **nunca** punição automática.
- `apiAdminUserSection(id, seção, filtros)`: `registration`, `appointments` (abas, papel, período; só o primeiro nome da contraparte), `reviews` (recebidas/feitas, trecho de 140 caracteres), `finance`, `advertising`, `security`, `history`. Cada seção só é pedida quando aberta.
- Histórico unificado: ADMIN_AUDIT (alvo = conta) + REVIEW_CHANGES das avaliações da pessoa + criação da conta; um evento presente nas duas tabelas (`operation_id` ↔ `rvc_<operation_id>`) aparece **uma vez**; ordem estável e páginas confiáveis.
- Segurança: ID e seção inválidos recusados; nenhuma seção devolve senha, hash, token, segredo do 2º fator ou códigos de recuperação (teste U03/U07); a conta superadmin é marcada como protegida e sem operações; **não há** "último acesso", IP nem dispositivo porque a plataforma não os registra (a tela diz isso); sem personificação. Autorização continua 100 % no servidor (`AdminAuth.requireAdmin`; operações por `accountActions()`/`apiAdminMutate`/`apiAdminGetOperation`).

Frontend (`SuperadminPeople.html`): cartões-segmento clicáveis, busca com atraso de 350 ms (uma consulta por digitação, foco preservado), filtros avançados e ordenação, tabela (cartões no celular), 20/50 por página, Central Individual com cabeçalho persistente, ações do servidor, seções em abas carregadas sob demanda, histórico do navegador e link `#/usuarios/<id>`. Resposta atrasada de busca/seção é descartada pela geração/época.

## 4. Avaliações

**Regra nova (refletida nos textos de cliente, profissional e Superadmin):** comentário com consentimento público explícito é publicado **na gravação**; sem consentimento fica privado; sem comentário só a nota conta; denunciado vai para moderação; ocultado nunca é republicado sozinho; retirar o consentimento remove na hora; avaliação inválida fica fora; restaurar a nota não autoriza publicar. Reputação, catálogo e análises têm o cache invalidado.

- Lista administrativa (`Reviews.adminList`): segmentos Todas/Publicadas/Privadas/Sinalizadas/Ocultadas/Inválidas com contadores, filtros (período, estrelas, categoria avaliada, comentário, profissional), ordenação (`newest/oldest/lowest/highest`), 20/50, e resumo com **exceções** (sinalizadas) no lugar de "Comentários pendentes". Com `analytics:true` devolve a visão de reputação com denominadores (distribuição das notas, comentários por situação, média por categoria com `n`, melhores e "precisam de atenção" só com ≥ 3 avaliações).
- Tela: tabela compacta, painel lateral com detalhe, notas por categoria, consentimento e histórico de moderação **carregado só ao abrir**, ações de moderação do servidor, alternância Moderação/Reputação.
- **Reconciliação dos comentários antigos "aguardando aprovação"** (`Reviews.reconcileLegacy`, `rollbackReconciliation`): idempotente, auditável e em lotes ≤ 200 sob trava. Só é elegível o comentário privado com consentimento explícito de uma avaliação válida e sem histórico de moderação; todo o resto é excluído e contado (`sem_comentario`, `sem_consentimento`, `avaliacao_invalida`, `atendimento_invalido`, `ja_publicada`, `ocultada_pela_moderacao`, `denunciada`, `estado_desconhecido`, `historico_ambiguo`). **Nada foi executado sobre dados reais.** O teste P32 exercita simulação, aplicação, repetição e reversão em dados sintéticos.
  - Procedimento (depois de autorização, **no editor do Apps Script, pelo proprietário**): `reconciliarComentariosAntigosSimular` → conferir o relatório (`{dry_run, eligible, excluded{…}}`) → `reconciliarComentariosAntigosAplicar` (repetir até `remaining = 0`) → se preciso, `reverterReconciliacaoComentariosSimular` / `reverterReconciliacaoComentariosAplicar` (só reverte o que ainda está público e cujo último registro é a reconciliação). As funções são sem parâmetros e começam com `editorOwnerOnly_()`.

## 5. Cache e segurança

- Toda resposta da API tem `Cache-Control: no-store` (`worker/security.mjs`); dados administrativos nunca entram no cache do navegador/Service Worker.
- No navegador: `state.cache`, `requests` (deduplicação), `generations` (descarte de resposta antiga), `sessionEpoch`, `readRevision`, `dirty`; tudo é limpo ao sair/trocar de sessão (`invalidateSession` também zera o módulo de Usuários/Avaliações).
- No servidor: `AdminAuth.requireAdmin` antes de qualquer leitura; os novos endpoints são de leitura (`READ_ADMIN` no manifesto → seguros para repetir); projeções explícitas; limites fixos.
- Cache não é fonte para confirmar agendamentos nem pagamentos.

## 6. Escala (dados sintéticos, planilha simulada em memória)

| Operação | 1 mil | 10 mil | 50 mil | 100 mil |
|---|---|---|---|---|
| `people()` — leituras / payload | 2 / 8,7 KB | 2 / 15,7 KB | 2 / 15,7 KB | 2 / 15,7 KB |
| `people()` — tempo (ms, vm local) | 46 | 296 | 1282 | 3821 |
| `Reviews.adminList` (com reputação) — leituras / payload | 3 / 10,8 KB | 3 / 12,0 KB | 3 / 12,0 KB | — |
| `Reviews.adminList` — tempo (ms, vm local) | 13 | 209 | 669 | — |

Leituras e payload não crescem com a base (uma página); o tempo cresce linearmente porque `USERS`/`REVIEWS` são lidas por inteiro (limite do Google Sheets, sem índice). Os tempos são do interpretador local, **não** do Apps Script; em produção o custo dominante é o número de células lidas. Para 100 mil usuários isso se aproxima do limite de células da planilha: acima disso é necessário outro armazenamento (fora do escopo). Não foi medido p50/p95 em produção.

## 7. Testes

Veja `docs/TESTES.md`. Novos: `tests/superadmin-users-central.test.js` (U01–U12), `tests/reviews-privacy.test.js` (P30–P34), `tests/browser/superadmin-people.browser.js` (acesso, usuários, avaliações), `tests/browser/superadmin-shell.browser.js` (casca), `tests/browser/measure-superadmin.js` (medição). Testes antigos foram **atualizados** onde o desenho mudou (textos da regra de avaliações, "Contas" → "Usuários", seletor da tabela) — nenhuma asserção foi removida para passar.

### Resultado final dos testes

- `npm test`: **714/714**.
- `npm run test:browser` (suíte completa, após as correções): **406/407**. A única falha foi `TV: mensagens e boas-vindas alternam localmente`, um teste de rotação por tempo em tela de TV que não foi tocado por esta tarefa; isolado, `tv.browser.js` passou 30/30 em duas execuções. Trato como instabilidade sob carga (2 navegadores concorrentes), **não** como regressão comprovada.
- Defeitos encontrados pela suíte completa e corrigidos: (1) um comentário na linha de `navigate` desativou `state.tab=tab` e o fechamento do menu no celular (derrubou NB01–NB04); (2) contraste 4,03:1 do cartão-segmento selecionado em Usuários (tema claro); (3) teste de reautenticação a 320 px ajustado para rolar até o botão antes de clicar (o filtro novo de Aprovações empurra o primeiro item para baixo da dobra; o menu flutuante fecha ao rolar).
- `npm run build`, `deploy:dry-run` e `pacote:apps-script` concluídos; pacote do Superadmin antes do login 17,3 KB (7,4 gzip), painel pós-login 153,4 KB (46,3 gzip), Usuários e Avaliações 32,2 KB (10,1 gzip).

## 8. Limites e riscos

- Seções não refeitas (Comunicados, Financeiro, Publicidade, Insights, Configurações, Auditoria): sem painel lateral/tabela compacta novos e dentro do pacote `sa` (não divididas).
- Aprovações ainda abre o detalhe antigo (não a Central Individual).
- Sem WebKit/Safari, aparelhos reais, Smart TV, produção; sem Lighthouse de campo.
- A casca depende de `AgendaLazy` (PWA); no Apps Script legado tudo é inline.
- Contadores do menu dependem do resumo da Visão geral: com falha nele, ficam ocultos.

## 9. Publicação e reversão (depende de autorização; este PC é só espelho)

1. **Apps Script primeiro** (novas funções `apiAdminUserSummary`, `apiAdminUserSection`, `Reviews.adminList` com segmentos, `AdminAudit.forTarget`, `PlatformAdmin.people` e as quatro funções do editor): atualizar os arquivos `Code.gs`, `ApiOperations.gs`, `PlatformAdmin.gs`, `AdminAudit.gs`, `Reviews.gs`, `EditorTools.gs` (pacote incremental `npm run pacote:apps-script`), mantendo o mesmo ID de implantação.
2. **Worker/estáticos depois** (`worker/operations.generated.mjs` + frontend): publicar pelo PC pessoal. Não ativar `LEGACY_WEB_ACCESS=off` antes de validar.
3. Só então, com autorização, simular e aplicar a reconciliação dos comentários antigos.
4. Reversão: voltar o Worker ao deploy anterior (o Apps Script novo é compatível com o front antigo: as operações antigas seguem existindo; `apiAdminAccounts` continua aceitando os filtros de antes) e, se necessário, `reverterReconciliacaoComentariosAplicar`.
