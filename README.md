# Agenda de Cortes — LEIA-ME PRIMEIRO

Agenda de barbearia/salão: **Google Apps Script** (regras de negócio) + **Google Sheets** (banco de dados) + **PWA** servido pelo **Cloudflare Workers + Static Assets** (Worker `agenda-de-cortes`, plano gratuito). A versão tradicional (`google.script.run`, URL `/exec`) continua funcionando até o PWA ser publicado e validado.

## O que usar, em uma tabela

| Quero… | Use |
|---|---|
| **Editar o sistema** | os arquivos-fonte (veja "Onde editar") |
| **Atualizar o Apps Script** | `pacotes\apps-script\` (completo) ou `pacotes\atualizacao-incremental\` (só o que mudou), lendo `pacotes\INSTRUCOES_DE_ATUALIZACAO.txt` → `docs/ATUALIZACAO_APPS_SCRIPT.md` |
| **Levar o projeto ao computador pessoal** | `pacotes\agenda-de-cortes-transferencia.zip` + `pacotes\agenda-de-cortes-transferencia.sha256` |
| **Publicar no Cloudflare** | `docs/GUIA_PUBLICACAO_PRODUCAO.md` (único guia): 1ª vez pelo script manual; depois, publicação automática pelo GitHub (Parte 13) |
| **Configurar e-mails** | `docs/CONFIGURACAO_NOTIFICACOES.md` |
| **Voltar atrás** | `docs/ROLLBACK.md` |

## Onde editar

| Pasta/arquivo | O que é | Editar? |
|---|---|---|
| `*.gs` e `*.html` na **raiz** | Backend e telas do Apps Script (uma única cópia de cada) | **Sim** — é a fonte de verdade |
| `frontend\` | Arquivos próprios do PWA (Service Worker, manifest, offline, ícones) | **Sim** |
| `worker\` | Gateway `/api` do Cloudflare Worker (`operations.generated.mjs` é gerado) | Sim (menos o gerado) |
| `scripts\` | Build, empacotamento, deploy, segredos, smoke | Sim |
| `tests\` | Testes automatizados | Sim |
| `docs\` | Documentação ativa | Sim |
| `dist\` | Build do PWA | **Nunca** — gerado por `npm run build` |
| `pacotes\` | Pacotes para o Apps Script e para transferência | **Nunca** — gerado pelos comandos `pacote:*` |
| `worker\operations.generated.mjs`, `ApiOperations.gs` | Lista de operações da API | **Nunca à mão** — `node scripts/api-manifest.mjs` |
| `scripts\versao-instalada.json` | Versão do Apps Script que você confirmou ter instalado | Só por `npm run pacote:marcar-instalado` |
| `node_modules\` | Dependências | Nunca (`npm ci`) |

Regra de ouro: **corrija sempre a fonte e gere de novo**. Nenhuma alteração feita diretamente em `dist\` ou `pacotes\` sobrevive à próxima geração.

## Comandos

| Comando | Finalidade |
|---|---|
| `npm ci` | Instalar dependências exatas do `package-lock.json` |
| `npm run dev` | App completo local com backend simulado |
| `npm test` | Testes de backend (simulação em Node) |
| `npm run test:browser` | Testes de navegador (Chrome/Edge local; mais lento) |
| `npm run build` | Gera `dist\` (PWA minificado) |
| `npm run verificar` | Validação geral: manifesto da API, testes, build e pacote (`-- --navegador --dry-run` acrescenta o resto) |
| `npm run pacote:apps-script` | Gera os pacotes do Apps Script (completo, incremental, instruções, hashes) |
| `npm run pacote:marcar-instalado` | Grava a versão atual como instalada (depois de validar no editor) |
| `npm run pacote:transferencia` | Gera o ZIP de transferência + SHA-256 |
| `npm run segredos` | Cria o arquivo de segredos de integração (fora do projeto; só no computador pessoal) |
| `npm run deploy:dry-run` | Ensaio da publicação, sem publicar |
| `npm run deploy:verificar` | Confere configuração e segredos, sem imprimir valores |
| `npm run deploy:producao` | Publica no Worker (exige confirmação digitada; só no computador pessoal) |
| `node scripts/smoke.mjs <url>` | Verificação rápida pós-publicação |

## GitHub + Cloudflare (resumo)

| O quê | Quem faz |
|---|---|
| Código e histórico | GitHub, repositório `Danielalveslira/agendar_corte`, branch `main` |
| Verificação de cada alteração (`.github/workflows/ci.yml`) | GitHub Actions — **só verifica, nunca publica** |
| Publicação do PWA + Worker `agenda-de-cortes` | Cloudflare Workers Builds (depois da 1ª publicação manual validada) |
| Publicação do Apps Script | Manual, pelo pacote (`.github/workflows/apps-script-publicar.yml` é opcional e também manual) |

Configuração a digitar na Cloudflare (Workers & Pages → agenda-de-cortes → Settings → Builds → Connect): repositório `Danielalveslira/agendar_corte` · branch de produção `main` · Root directory `/` · Build command `npm test && npm run build` · Deploy command `npx wrangler deploy` · Preview Builds **desativado**. Passo a passo e pré-requisitos: `docs/GUIA_PUBLICACAO_PRODUCAO.md`, Parte 13.

## Integridade e versão

* **ZIP de transferência:** compare o SHA-256 (`Get-FileHash .\pacotes\agenda-de-cortes-transferencia.zip -Algorithm SHA256`) com o conteúdo de `agenda-de-cortes-transferencia.sha256`.
* **Pacote do Apps Script:** `pacotes\apps-script.sha256.txt` traz o hash de cada arquivo; a primeira linha de `INSTRUCOES_DE_ATUALIZACAO.txt` traz o identificador do conjunto.
* **Versão instalada no editor:** execute `diagnosticarInstalacao` (arquivo `EditorTools.gs`). Ela diz "Instalação coerente" ou nomeia o arquivo que falta/está defasado.
* **Versão do build do PWA:** `dist-meta\build-manifest.json` (campo `build`).

## Mapa da documentação

| Documento | Assunto |
|---|---|
| `docs/ARQUITETURA.md` | Como as peças se encaixam, contrato da API, cache/offline, limites do plano gratuito |
| `docs/ATUALIZACAO_APPS_SCRIPT.md` | Colar arquivos no editor, diagnóstico, pacote incremental |
| `docs/GUIA_PUBLICACAO_PRODUCAO.md` | Do ZIP ao PWA no ar (transferência, backups, segredos, Apps Script, Worker, smoke, rollback, desativar o acesso antigo) |
| `docs/CONFIGURACAO_NOTIFICACOES.md` | E-mails: gatilho, propriedades, diagnóstico, segurança do editor |
| `docs/SEGURANCA.md` | Modelo de segurança, segredos, trava das funções do editor |
| `docs/TESTES.md` | O que cada teste cobre e o que **não** prova; roteiro de validação manual |
| `docs/MANUTENCAO.md` | Gatilhos, rotinas, propriedades, rotação de chaves |
| `docs/ROLLBACK.md` | Pontos de retorno e como reverter |

## Restrições do ambiente atual

O computador da empresa é **espelho**: não há `wrangler login`, `clasp login`, deploy, credenciais de produção nem envio real de e-mail aqui. A publicação definitiva acontece no computador pessoal (ou pela Cloudflare/GitHub, depois de configurados), seguindo `docs/GUIA_PUBLICACAO_PRODUCAO.md`. O repositório é público: **nunca** versione segredos (`docs/SEGURANCA.md`).
