# Guia de publicação em produção — Agenda de Cortes (PWA)

Para quem **nunca usou Cloudflare**. Siga as partes **na ordem**. Cada passo diz o que digitar, o que você deve ver e o que fazer se não for assim. Todos os comandos são para **Windows PowerShell** e podem ser copiados como estão (onde houver `COLE_AQUI`, troque pelo seu valor).

> **Dois computadores?** O projeto oficial e a publicação ficam no **computador pessoal**. Leve o projeto pela **Parte 0** (no computador da empresa gera-se o ZIP; no pessoal confere-se o hash e descompacta-se). Os logins (`wrangler login`, `clasp login`), os segredos e a publicação só acontecem **lá**.
>
> **Regras de ouro**
> 1. **Nunca cole segredos no chat, e-mail, planilha ou documento.** Eles vão só para o seu gerenciador de senhas, para as Propriedades do Apps Script e para o Cloudflare (pelos comandos abaixo).
> 2. **Não use** `wrangler secret put` (ele publica uma versão nova a cada segredo) nem `wrangler delete`, `clasp push --force`, `clasp delete`. Este guia usa comandos mais seguros.
> 3. Nada aqui apaga dados. Se algo der errado, vá à **Parte 11 (reverter)**.
> 4. A publicação **automática pelo GitHub** (Cloudflare Workers Builds, **Parte 13**) só é ligada **depois** da primeira publicação manual validada (Partes 7 e 8).
> 5. Os testes de e-mail real e de IA paga **dependem da sua autorização específica** e não fazem parte deste guia.

**Tempo estimado:** 60–90 minutos na primeira vez. **Deixe o sistema sem uso real durante o processo** (hoje ainda não há usuários).

## Mapa das etapas (20 passos → Partes deste guia)

| Passo | Parte | Passo | Parte |
|---|---|---|---|
| 1 Transferência para o computador pessoal | 0 | 11 Configuração das notificações | 5.5 |
| 2 Verificação do hash | 0 | 12 Atualização da implantação existente | 5.3 |
| 3 Instalação das dependências | 1 | 13 Build | 6 |
| 4 Account ID | 3 | 14 Validação (testes, ensaio) | 6 |
| 5 Autenticação Wrangler | 3 | 15 Publicação no Worker existente | 7 |
| 6 Autenticação CLASP | 2.3 | 16 Smoke tests | 8 |
| 7 Backup | 2 | 17 Instalação PWA | 9 |
| 8 Segredos | 4 | 18 Verificação de segurança | 10 |
| 9 Configuração do Apps Script | 5.1–5.2 | 19 Desativação futura do acesso legado | 12 |
| 10 Gatilhos | 5.5 | 20 Rollback | 11 (`docs/ROLLBACK.md`) |
| Depois: publicação automática GitHub → Cloudflare | 13 | | |

## Visão do caminho

```
 1 Preparar o PC ─► 2 Backups ─► 3 Conta e Worker corretos ─► 4 Segredo de integração
 ─► 5 Apps Script (propriedades + arquivos + nova versão na MESMA implantação)
 ─► 6 Build, testes e ensaio ─► 7 PUBLICAR ─► 8 Smoke test + checar no navegador
 ─► 9 Instalar no celular ─► 10 Verificar erros ─► (11 Reverter, se preciso) ─► 12 Validação e desativar o acesso antigo
```

Por que essa ordem: o backend (Apps Script) é atualizado **antes** do Worker, mas continua servindo o app antigo (nada muda para quem usa a URL antiga). O link público dos e-mails (`APP_PUBLIC_BASE_URL`) só é trocado **depois** que o Worker passou nos testes.

---

## Parte 0 — Levar o projeto ao computador pessoal

O projeto oficial e a publicação ficam no computador pessoal. A máquina da empresa mantém só uma cópia espelhada: **nenhum segredo, token ou sessão sai de lá nem é criado lá**.

**No computador da empresa:**

```powershell
npm run pacote:transferencia
```

Cria `pacotes\agenda-de-cortes-transferencia.zip` e `pacotes\agenda-de-cortes-transferencia.sha256` (nome fixo: cada geração substitui a anterior). O comando abre o ZIP numa pasta temporária e confere: nada proibido entrou, nenhum padrão de credencial aparece e a contagem confere; se algo falhar, apaga o ZIP e diz o motivo.

* **Entra:** backend (`.gs`), frontend tradicional (`.html`), `frontend\`, `worker\`, `wrangler.jsonc`, `scripts\`, `tests\`, `docs\`, `package.json`, `package-lock.json`, `README.md`, `.github`, `.claspignore`, `.gitignore`, `.dev.vars.example`.
* **Fica de fora:** `node_modules`, `dist*`, `.wrangler*`, `backups\`, `pacotes\`, `.dev.vars*` (menos o `.example`), `.clasp.json`, `.clasprc.json`, `segredos*.json`, `.env*`, `*.log`, chaves/certificados e capturas de tela dos testes.
* `wrangler.jsonc` leva o `account_id` (identificador **público**, não é segredo). Se a conta do computador pessoal for outra: `node scripts/definir-conta.mjs <id> --substituir`.

Copie o ZIP e o `.sha256` por pen drive ou armazenamento pessoal (evite e-mail corporativo).

**No computador pessoal:**

```powershell
# 1) integridade: os dois hashes precisam ser iguais
(Get-FileHash .\agenda-de-cortes-transferencia.zip -Algorithm SHA256).Hash.ToLower()
Get-Content .\agenda-de-cortes-transferencia.sha256

# 2) descompactar numa pasta nova
Expand-Archive .\agenda-de-cortes-transferencia.zip -DestinationPath "$env:USERPROFILE\Documents\agendamento_corte"
Set-Location "$env:USERPROFILE\Documents\agendamento_corte"
```

Depois siga a Parte 1. Para levar mudanças futuras, gere um ZIP novo e descompacte **por cima**: credenciais e `.clasp.json` do computador pessoal não vêm no pacote e não são tocados (rode `npm ci` se o `package-lock.json` mudou). Nunca copie para a máquina da empresa `.clasprc.json`, `.dev.vars`, `segredos.json` nem a pasta `agenda-de-cortes-segredos`.

---

## Parte 1 — Preparar o computador

**Antes de tudo:** abra o **PowerShell já dentro da pasta do projeto** (no Explorador de Arquivos, abra a pasta, clique com o botão direito num espaço vazio → **Abrir no Terminal**). Depois digite:

```powershell
$PROJ = (Get-Location).Path   # a pasta onde você descompactou o projeto (Parte 0)
Set-Location $PROJ
node --version
npm --version
```

Você deve ver `v20…` ou maior (aqui: `v24`). Depois:

```powershell
npm ci
$env:WRANGLER_SEND_METRICS = "false"
```

* `npm ci` instala as ferramentas nas versões exatas do projeto (pode demorar 1–2 min).
* A segunda linha desliga a telemetria do Wrangler **nesta janela**. Se você fechar o PowerShell, repita-a.
* **Mantenha a mesma janela do PowerShell** durante todo o guia (as variáveis `$PROJ`, `$CLASP` etc. só existem nela). Se fechar, refaça as linhas `$… =` que aparecerem de novo.

## Parte 2 — Backups (1 de 15)

Faça **todos** antes de qualquer outra coisa. Explicação completa do que cada backup cobre: `docs/ROLLBACK.md`.

### 2.1 Planilha

1. Abra a planilha do sistema no Google Sheets.
2. **Arquivo → Fazer uma cópia**. Nome: `BACKUP Agenda de Cortes 2026-12-15`. Pasta restrita (só você).
3. Abra a cópia e anote, da original: nº de abas e nº de linhas de `USERS`, `APPOINTMENTS`, `PAYMENTS`, `SERVICES`, `REVIEWS`. Confira se a cópia tem os mesmos números.

### 2.2 Código desta pasta

O próprio ZIP de transferência (Parte 0) é a cópia do código **antes** da publicação: guarde-o, com o `.sha256`, fora desta pasta (Google Drive pessoal, pen drive). Se você alterar o código depois, gere outro ZIP (`npm run pacote:transferencia`) ou, para uma cópia local rápida:

```powershell
New-Item -ItemType Directory -Force ..\agenda_backups | Out-Null
tar -czf ..\agenda_backups\pre-publicacao-NOVO.tar.gz --exclude=./node_modules --exclude=./dist --exclude=./dist-meta --exclude=./pacotes --exclude=./.wrangler --exclude=./.wrangler-dry-run .
(Get-FileHash ..\agenda_backups\pre-publicacao-NOVO.tar.gz -Algorithm SHA256).Hash.ToLower() | Set-Content ..\agenda_backups\pre-publicacao-NOVO.sha256
```

Backups **dentro** da pasta do projeto não são mais usados: a pasta fica limpa e o ZIP nunca carrega backups dentro de backups.

### 2.3 O que está **no ar** no Apps Script (indispensável)

O código desta pasta **não é necessariamente igual** ao que está publicado (várias melhorias ainda não foram para o ar). Este backup é só leitura:

1. Abra o editor do Apps Script do sistema. Clique em ⚙ **Configurações do projeto** e copie o **ID do script**.
2. Abra https://script.google.com/home/usersettings e ligue **“Google Apps Script API”**.
3. No PowerShell:

```powershell
$CLASP = "$PROJ\node_modules\.bin\clasp.cmd"
& $CLASP login
$SCRIPT_ID = "COLE_AQUI_O_ID_DO_SCRIPT"
$BK = "$env:USERPROFILE\Documents\backup_apps_script_2026-12-15"
New-Item -ItemType Directory -Force $BK | Out-Null
Set-Location $BK
& $CLASP clone $SCRIPT_ID
Get-ChildItem $BK -File | Measure-Object | Select-Object Count
Set-Location $PROJ
```

* `clasp login` abre o navegador: entre com a **mesma conta Google dona do projeto** e autorize.
* O clone cria, em `…\Documents\backup_apps_script_2026-12-15`, uma cópia de **todos** os arquivos do projeto (inclusive `appsscript.json`). Você deve ver uma contagem de arquivos maior que 50.
* **Guarde essa pasta.** Ela é o seu “ponto de retorno” do código do Apps Script.

### 2.4 Versão nomeada e anotações da implantação

1. No editor do Apps Script: **Implantar → Gerenciar implantações**. Anote (no papel/bloco de notas, **sem** copiar a URL para lugares públicos): **número da versão** em uso, quem executa (**Eu**), quem tem acesso (**Qualquer pessoa**) e o **ID da implantação** (os 6 primeiros caracteres bastam para identificar).
2. Crie um ponto de retorno nomeado:

```powershell
Set-Location $BK
& $CLASP version "ANTES DA PWA 2026-12-15"
Set-Location $PROJ
```

Ele imprime “Created version N”. **Anote o N** (é a versão para a qual você volta; o `.clasp.json` do clone está em `$BK`, por isso o `Set-Location`).

### 2.5 Propriedades e gatilhos (só nomes)

No editor: ⚙ Configurações do projeto → **Propriedades do script** → anote **apenas os nomes** que existem. Em **Gatilhos** (relógio), anote função e horário. **Nunca copie valores.** Detalhes e o que guardar: `docs/ROLLBACK.md`.

**Checkpoint:** planilha copiada ✔ · hashes conferem ✔ · pasta `backup_apps_script_…` com arquivos ✔ · número da versão “antes da PWA” anotado ✔.

## Parte 3 — Identificar a conta e o Worker corretos (2 de 15)

```powershell
Set-Location $PROJ
npx wrangler login
npx wrangler whoami
```

* `login` abre o navegador. Entre na **sua conta Cloudflare** e clique **Allow**. (Não use a “Global API Key”.)
* `whoami` mostra uma tabela com **Account Name** e **Account ID** (32 letras/números). Se houver mais de uma conta, escolha a que contém o Worker do projeto.

Grave o Account ID no projeto (é um identificador **público**, não é segredo). Ele impede que o deploy vá para a conta errada:

```powershell
node scripts/definir-conta.mjs COLE_AQUI_O_ACCOUNT_ID
```

Identifique o Worker. **O nome definitivo é `agendar-corte`** (o antigo `agenda-de-cortes-homologacao` **não** é usado):

```powershell
npx wrangler versions list --name agendar-corte
npx wrangler deployments list --name agendar-corte
```

* Esperado: já existe 1 Worker `agendar-corte` com poucas versões — o modelo “Hello World!” criado pelo painel. **Anote o “Version ID” mais recente** (ponto de retorno).
* Confirme no painel (https://dash.cloudflare.com → **Workers & Pages**) que `agendar-corte` é o modelo e **não é um app seu**. O primeiro deploy **substitui** esse código. Se for algo seu, **pare** e fale comigo.
* O endereço será `https://agendar-corte.<seu-subdomínio>.workers.dev` (em produção: `https://agendar-corte.dnllira1.workers.dev`). **Nome do Worker:** o `name` do `wrangler.jsonc` é `agendar-corte`, igual ao Worker já publicado (o prefixo do endereço é o nome do Worker). Antes se chamava `agenda-de-cortes` no repositório, divergindo do publicado. A documentação oficial do Workers Builds (consulta de 16/12/2026) diz que o Worker conectado é identificado pela *tag*, não pelo nome, e **não** descreve o que ocorre se o `name` do `wrangler.jsonc` divergir — por isso o nome do repositório foi alinhado ao do Worker existente, para eliminar a dúvida. Confirme em Workers & Pages → `agendar-corte` → Settings → Builds que é o Worker conectado a este repositório; **não crie outro Worker**.

## Parte 4 — Gerar o segredo de integração (3 de 15)

O “segredo de integração” é a senha que o Worker e o Apps Script compartilham para provar que a requisição é legítima. Ele é criado **uma vez**.

1. Pegue a **URL do Web App**: no editor do Apps Script, **Implantar → Gerenciar implantações →** copie a **URL do app da Web** (termina em `/exec`). **Não** crie implantação nova: use a existente.
2. No PowerShell:

```powershell
Set-Location $PROJ
npm run segredos
```

O programa pergunta (a digitação fica **oculta**): (a) a URL `/exec`; (b) o **id da chave** (aperte Enter para `k1`); (c) o segredo (**aperte Enter para ele gerar um aleatório de 64 caracteres**).

3. Se ele gerou o segredo, **ele aparece UMA vez na tela**: copie para o **gerenciador de senhas** agora, com o nome “Agenda de Cortes — segredo de integração k1”. Você vai colar o mesmo valor na Parte 5.
4. Resultado: arquivo `%USERPROFILE%\agenda-de-cortes-segredos\segredos.json` (acesso restrito ao seu usuário; confira a qualquer momento, sem ver valores, com `npm run segredos -- --status`), **fora** da pasta do projeto. Ele será usado e **apagado** automaticamente na publicação (Parte 7). Não o compartilhe.

## Parte 5 — Apps Script: propriedades, arquivos e nova versão na implantação existente (4, 5 e 6 de 15)

### 5.1 Propriedades do script

No editor: ⚙ **Configurações do projeto → Propriedades do script → Editar propriedades do script → Adicionar propriedade**. Crie **somente estas duas agora**:

| Propriedade | Valor |
|---|---|
| `GAS_API_KEY_ID` | o id da chave (ex.: `k1`) |
| `GAS_API_SIGNING_SECRET` | o segredo guardado no gerenciador de senhas (cole do gerenciador) |

Salve. **Ainda NÃO** crie `APP_PUBLIC_BASE_URL` (será na Parte 8) e **nunca** crie `APP_ENVIRONMENT`.

### 5.2 Arquivos a enviar

Enviam-se **todos** os `.gs` e `.html` da raiz da pasta do projeto (53 `.gs` + 20 `.html` = 73, o mesmo conjunto de `pacotes\apps-script\`) **mais** o `appsscript.json` oficial do seu projeto. **Não** vão: `worker/`, `frontend/`, `scripts/`, `tests/`, `docs/`, `backups/`, `wrangler.jsonc`, `*.mjs`, `package*.json` (o arquivo `.claspignore` já impede isso).

> **Sem CLASP?** A atualização manual pelo editor (colar `pacotes\apps-script\` ou só `pacotes\atualizacao-incremental\`) é equivalente e está em `docs/ATUALIZACAO_APPS_SCRIPT.md`. Use **uma** das duas formas, não as duas ao mesmo tempo.

Prepare o envio (o `.clasp.json` é ignorado pelo Git e pelo próprio clasp):

```powershell
Set-Location $PROJ
Copy-Item "$BK\appsscript.json" "$PROJ\appsscript.json"
Set-Content -Path "$PROJ\.clasp.json" -Value ('{"scriptId":"' + $SCRIPT_ID + '"}') -Encoding ascii
```

**Confira se alguma coisa que está no ar deixaria de existir** (o `push` troca o conteúdo remoto pelo local):

```powershell
$noAr  = Get-ChildItem $BK -File | Where-Object { $_.Extension -in ".gs",".js",".html" } | ForEach-Object BaseName
$local = Get-ChildItem $PROJ -File | Where-Object { $_.Extension -in ".gs",".html" } | ForEach-Object BaseName
"Só no AR (seriam removidos do projeto):"
Compare-Object $noAr $local | Where-Object SideIndicator -eq "<=" | ForEach-Object InputObject
"Só LOCAL (arquivos novos):"
Compare-Object $noAr $local | Where-Object SideIndicator -eq "=>" | ForEach-Object InputObject
```

* “Só no AR” deve ficar **vazio**. Se aparecer algum nome, **pare** e me mostre a lista (pode ser um arquivo que não existe aqui).
* “Só LOCAL” deve listar os arquivos novos (`ApiGateway`, `ApiOperations`, `Transport`, `BackupInventario`, `TvBoard`… conforme o que já estiver no ar).

Liste o que será enviado e envie:

```powershell
& $CLASP status
& $CLASP push
```

`status` deve listar 74 arquivos (73 + `appsscript.json`). `push` termina com “Pushed N files”.

### 5.3 Nova versão na **mesma** implantação (a URL não muda)

```powershell
& $CLASP version "PWA gateway 2026-12-15"
& $CLASP deployments
```

* `version` imprime o número novo (**anote**, é o `N2`). `deployments` lista as implantações: escolha a que tem o **ID que você anotou** na Parte 2.4 (não a `@HEAD`).

```powershell
$DEPLOYMENT_ID = "COLE_AQUI_O_ID_DA_IMPLANTACAO"
& $CLASP redeploy $DEPLOYMENT_ID -V COLE_AQUI_N2 -d "PWA gateway 2026-12-15"
```

### 5.4 Conferir (obrigatório)

1. **Implantar → Gerenciar implantações:** a implantação mostra a **versão nova**, **Executar como: Eu**, **Quem tem acesso: Qualquer pessoa**, e a **mesma URL** de antes. Se “Quem tem acesso” mudou, corrija no lápis ✏ **sem** criar implantação nova.
2. Abra a URL `/exec` no navegador: o **app antigo funciona como sempre**. (A primeira abertura da nova versão faz a **migração aditiva** da planilha — adiciona abas/colunas, não remove nada; por isso o backup da Parte 2.1.)
3. No editor, rode a função `inventariarConfiguracao` (lista de funções → Executar → autorize se pedir) e salve o JSON do *Registro de execução* num arquivo **fora** da pasta do projeto (por exemplo `..\agenda_backups\configuracao-AAAA-MM-DD.json`). Confira se os **gatilhos** são os mesmos de antes.

**Checkpoint:** versão nova na implantação ✔ · URL igual ✔ · app antigo abre ✔ · gatilhos iguais ✔.

### 5.5 Gatilhos e notificações por e-mail

No editor do Apps Script (com a conta proprietária):

1. Execute **`diagnosticarInstalacao`**: deve dizer "Instalação coerente" e listar só avisos que você entenda.
2. Defina as propriedades recomendadas `EDITOR_OWNER_EMAIL` (seu e-mail) e `NOTIFICATIONS_BASE_URL` (a URL `/exec` da implantação; **só vale até você definir `APP_PUBLIC_BASE_URL`** — depois da migração a propriedade `APP_PUBLIC_BASE_URL` vence e todos os links dos e-mails apontam para a Cloudflare; apague a antiga quando quiser).
3. Execute **`prepararNotificacoesEmail`**: instala **um** gatilho do processador da fila e registra a execução de verificação; **não** ativa nem envia nada.
4. Execute **`instalarGatilhosAgenda`** (instala só os gatilhos diários que faltam: rotina de agendamentos, manutenção comercial — esta exige a política comercial ativa — e métricas de IA) e confira com **`auditarGatilhosAgenda`**. Detalhes: `docs/MANUTENCAO.md`. Ative o *Envio automático* no superadmin só depois de ler `docs/CONFIGURACAO_NOTIFICACOES.md` (e-mail real depende da sua autorização).


## Parte 6 — Build, testes e ensaio (9 e 10 de 15)

```powershell
Set-Location $PROJ
npm test
npm run build
npm run deploy:dry-run
npm run deploy:verificar
```

| Comando | O que faz | Resultado esperado |
|---|---|---|
| `npm test` | Roda todos os testes automatizados do backend. Leva alguns minutos. | Termina com `ℹ fail 0`. |
| `npm run build` | Gera a pasta `dist/` (site estático) | `Build <código> → dist (minificado)` e as linhas de tamanho (cliente ≈ 380 KB inicial; “pro (lazy)” ≈ 138 KB). |
| `npm run deploy:dry-run` | **Ensaio**: empacota o Worker e confere configuração **sem publicar nada** | Lista os arquivos (“Read 4x files from the assets directory”), os *bindings* `ASSETS`, `APP_ENVIRONMENT ("producao")`, `APP_VERSION`, e termina com `--dry-run: exiting now.` |
| `npm run deploy:verificar` | Confere `wrangler.jsonc` (nome, conta, produção) e o arquivo de segredos (formato, tamanho, fora do projeto) **sem imprimir valores** | `✔ Configuração e arquivo de segredos conferem` |

`npm run verificar` (manifesto da API + testes + build + pacote) resume as três primeiras linhas em um comando; acrescente `-- --dry-run` para incluir o ensaio. Se `deploy:verificar` listar problemas, corrija o que ele pedir (ex.: rodar de novo `definir-conta` ou `npm run segredos`). Se `npm test` falhar, **não publique**; me envie a saída.

> Se o ensaio mostrar um aviso sugerindo instalar o `cf` ou migrar — ignore. Não instale nada fora deste guia.

## Parte 7 — Publicar (11 de 15)

Só faça isto quando as Partes 2–6 estiverem ✔. A frase de confirmação junta o nome do Worker + os 8 primeiros caracteres do **seu** Account ID (o programa mostra a frase exata se você errar):

```powershell
Set-Location $PROJ
$env:CONFIRMO_DEPLOY = "agendar-corte@COLE_AQUI_OS_8_PRIMEIROS_DO_ACCOUNT_ID"
npm run deploy:producao
```

O que acontece, nesta ordem (qualquer falha **interrompe antes de publicar**):

1. confere conta, nome e segredos; 2. roda os testes; 3. gera o build; 4. **publica UMA versão completa** (código + arquivos do site + os 3 segredos, juntos — nunca uma versão pela metade); 5. apaga o arquivo de segredos do computador; 6. lista os **nomes** dos segredos no Worker (valores nunca aparecem).

Você verá `Deployed agendar-corte … https://agendar-corte.<subdomínio>.workers.dev` e `✔ Publicado`.

Limpe a variável de confirmação (para não publicar sem querer depois):

```powershell
Remove-Item Env:CONFIRMO_DEPLOY
```

## Parte 8 — Smoke test e verificação no navegador (12 de 15)

```powershell
node scripts/smoke.mjs https://agendar-corte.COLE_AQUI_SEU_SUBDOMINIO.workers.dev
```

Cada linha começa com `OK` ou `FALHA`. Esperado: `Todas as verificações passaram.` (inclui cabeçalhos de segurança, manifest, página offline, CSRF barrando requisição forjada, abertura do app pelo Apps Script, cookies, e “arquivo ausente não vira HTML do app”).

Depois, **no Chrome**, abra a URL:

1. Cadeado com certificado válido (se o navegador avisar do certificado, **não continue**: espere 5–10 minutos — é a propagação do endereço novo — e tente de novo).
2. O app abre (tela inicial). Se aparecer “Não foi possível abrir o aplicativo agora”, vá à **Parte 10**.
3. DevTools (F12) → Console sem erros vermelhos; Application → Manifest sem erros.

**Só agora** troque o endereço usado nos links de e-mail, TV e perfil público. No Apps Script, Propriedades do script → adicione:

| Propriedade | Valor |
|---|---|
| `APP_PUBLIC_BASE_URL` | `https://agendar-corte.<seu-subdomínio>.workers.dev` (sem barra no fim e sem nada depois) |

Reabra o app pela URL do Worker e siga o roteiro de validação (`docs/TESTES.md`, seção de validação pós-publicação) — **com dados fictícios, sem pagamentos reais, sem e-mails reais e sem IA paga** (essas duas últimas dependem da sua autorização específica).

## Parte 9 — Instalar o app no celular (13 de 15)

**Android (Chrome):**
1. Abra `https://agendar-corte.<seu-subdomínio>.workers.dev` no Chrome.
2. Aguarde alguns segundos: aparece o cartão **“Instale nosso aplicativo”** → toque **Instalar aplicativo** → **Instalar**. Se o cartão não aparecer: menu ⋮ → **Instalar app** (ou **Adicionar à tela inicial**).
3. Procurando depois: cliente → **Perfil → Instalar aplicativo**; profissional → **Mais → Instalar aplicativo**.
4. O ícone “Agenda” aparece na tela inicial; abre em tela cheia.

**iPhone (somente Safari):**
1. Abra a URL no **Safari** (não funciona em Chrome/Firefox/navegadores dentro de outros apps).
2. Toque no botão **Compartilhar** (quadrado com seta) → role → **Adicionar à Tela de Início** → **Adicionar**.
3. Abra pelo ícone “Agenda”.

**Computador (Chrome/Edge):** ícone de instalação na barra de endereços → **Instalar**.

Atualizações: depois de uma publicação nova, o app mostra **“Uma nova versão está disponível — Atualizar agora / Depois”**. Ele não troca de versão sozinho no meio de uma ação.

## Parte 10 — Verificar erros (14 de 15)

**Onde olhar**

| Onde | Como | Para quê |
|---|---|---|
| Logs ao vivo do Worker | `npx wrangler tail agendar-corte --format pretty` (Ctrl+C para sair) e use o app em outra janela | Ver `op`, `status`, `code` de cada chamada (nunca dados pessoais) |
| Painel Cloudflare | Workers & Pages → agendar-corte → **Metrics** | Requisições/dia (limite gratuito 100.000), erros |
| Apps Script | **Execuções** (menu à esquerda) | Falhas do backend (`doPost`/`api*`) |
| Superadmin do app | Diagnóstico | Estado do backend |
| Navegador | F12 → Console / Network | Erros de tela, CSP |

**Tabela de sintomas**

| Você vê | Causa provável | O que fazer |
|---|---|---|
| “Não foi possível abrir o aplicativo agora” | Worker sem segredos corretos ou Apps Script sem `doPost` | `npx wrangler tail …`; veja `code`. Confira a Parte 5. |
| `UPSTREAM_REJECTED` (502) em toda chamada | `GAS_API_KEY_ID`/`SIGNING_SECRET` diferentes entre Cloudflare e Apps Script, ou ambiente errado | Os dois lados precisam ter **o mesmo** segredo e id. Corrija a propriedade do Apps Script (copie do gerenciador de senhas) **ou** gere novo arquivo (`npm run segredos`, **mesmo segredo**) e republique (Parte 7). `APP_ENVIRONMENT` **não** pode existir. |
| `UPSTREAM_INVALID_RESPONSE` | URL `/exec` errada, ou o Web App não está “Qualquer pessoa” | Corrija o acesso (Parte 5.4); URL errada → `npm run segredos` de novo + Parte 7. |
| `CONFIG_ERROR` | Segredo/URL ausentes ou fora do padrão no Cloudflare | Refaça Partes 4 e 7. |
| `CSRF_INVALID` repetido | Cookies bloqueados ou página em `http://` | Use `https://`; libere cookies do site. |
| `RATE_LIMIT` / `429` | Muitas ações em pouco tempo, ou cota diária do Cloudflare | Espere 1 min; veja Metrics. |
| `BUSY` (503) | Muitas escritas simultâneas no Apps Script | Tente de novo em instantes. |
| Versão antiga depois de publicar | Aba aberta com a versão anterior | Use “Atualizar agora”; ou feche e reabra o app. |
| Aviso de certificado | Endereço novo ainda propagando | Espere; **não** ignore o aviso. |

## Parte 11 — Reverter (15 de 15)

Escolha **o menor passo que resolve**. Nenhum apaga dados.

| Situação | Comando / ação |
|---|---|
| **A.** Defeito no Worker/PWA (tela, JS, API do Worker) | `npx wrangler versions list --name agendar-corte` → escolha o *Version ID* da versão boa → `npx wrangler rollback COLE_AQUI_O_VERSION_ID --name agendar-corte -m "revertendo"`. Não reverte segredos nem o Apps Script. |
| **B.** Service Worker defeituoso nos navegadores | `$env:CONFIRMO_DEPLOY = "agendar-corte@8_PRIMEIROS_DO_ACCOUNT_ID"` e `npm run deploy:producao -- --kill-sw` (publica o site com um `sw.js` de emergência que apaga os caches e se remove; não precisa do arquivo de segredos). Depois `Remove-Item Env:CONFIRMO_DEPLOY`. |
| **C.** Defeito no backend do Apps Script | `Set-Location $PROJ` → `& $CLASP redeploy $DEPLOYMENT_ID -V N -d "volta"` onde **N** é o número anotado na Parte 2.4 (“ANTES DA PWA”). A URL não muda. |
| **D.** Voltar tudo ao sistema antigo | (1) opção C; (2) apague a propriedade `APP_PUBLIC_BASE_URL` e defina `PUBLIC_LINKS` = `legacy`; (3) apague `LEGACY_WEB_ACCESS` (se existir). Os usuários voltam a usar a URL `/exec`. O Worker pode ficar no ar sem uso. |
| **E.** Segredo errado/vazado | Gere outro segredo (`npm run segredos`), troque em `GAS_API_SIGNING_SECRET` (e `GAS_API_KEY_ID`, p.ex. `k2`) nas Propriedades do script, e republique (Parte 7). Rotação sem indisponibilidade: `docs/MANUTENCAO.md`. |
| **F.** Planilha | Nada foi apagado (migração aditiva). Se precisar, use a cópia da Parte 2.1 ou o histórico de versões do Sheets. |

Depois de qualquer reversão: `node scripts/smoke.mjs <url>` e um login de teste.

## Parte 12 — Depois da validação: desativar o acesso antigo

Faça **somente** quando: (a) todo o roteiro de validação pós-publicação de `docs/TESTES.md` passou; (b) `APP_PUBLIC_BASE_URL` está definido e os e-mails/links já apontam para o Worker; (c) as TVs foram refeitas no endereço novo (gere um novo link em Mais → Modo TV, pois o endereço mudou); (d) passaram-se alguns dias sem erros.

1. Apps Script → Propriedades do script → adicione `LEGACY_WEB_ACCESS` = `off`. (Efeito imediato; não precisa publicar de novo.)
2. Abra a URL `/exec` antiga: deve aparecer só **“A Agenda de Cortes mudou de endereço”** com um botão para o novo endereço. O app novo continua normal.
3. Observe 24–48 h (Apps Script → Execuções; `wrangler tail`).
4. **Voltar atrás:** apague a propriedade (ou valor `on`).
5. Opcional, depois de semanas: se quiser trocar também a **URL** do Web App (para invalidar links antigos), crie nova implantação, atualize o segredo `GAS_API_URL` (nova publicação, Parte 7) — **só** se tiver certeza; não é necessário para a segurança do dia a dia.

---

## Parte 13 — Publicação automática pelo GitHub (Cloudflare Workers Builds)

**Só depois** de a primeira publicação manual (Parte 7) ter passado no smoke test (Parte 8). Motivo: o Worker precisa já existir e já ter os três segredos; `wrangler.jsonc` declara `secrets.required` (GAS_API_URL, GAS_API_KEY_ID, GAS_API_SIGNING_SECRET) e **o `wrangler deploy` recusa publicar se algum faltar** — assim uma publicação automática nunca sobe um Worker incompleto. Os valores já gravados **são mantidos** nas publicações seguintes.

### 13.1 Arquitetura final (quem faz o quê)

| Peça | Responsável |
|---|---|
| Código-fonte e histórico | **GitHub** (`Danielalveslira/agendar_corte`, branch `main`) |
| Verificação de cada alteração (testes de backend e navegador, manifesto da API, build, ensaio, pacote) | **GitHub Actions** (`.github/workflows/ci.yml`) — **nunca publica** |
| Publicação do PWA + Worker | **Cloudflare Workers Builds** (conectada ao GitHub) |
| Publicação do Apps Script | Manual: pacote do `npm run pacote:apps-script` (`docs/ATUALIZACAO_APPS_SCRIPT.md`). Opcional: `.github/workflows/apps-script-publicar.yml` (manual, com a palavra PUBLICAR e ambiente protegido) |

Existe **um único mecanismo** publicando o Worker (a Cloudflare). O GitHub Actions não tem credenciais da Cloudflare.

### 13.2 Conectar o repositório (uma vez, no navegador)

1. Cloudflare → **Workers & Pages** → **agendar-corte** → **Settings** → **Builds** → **Connect**.
2. Escolha **GitHub**, autorize o aplicativo da Cloudflare **somente para o repositório** `agendar_corte` (não dê acesso a todos os repositórios).
3. Preencha **exatamente**:

| Campo | Valor |
|---|---|
| Git repository | `Danielalveslira/agendar_corte` |
| Git branch (produção) | `main` |
| Root directory | `/` (deixe em branco) |
| Build command | `npm test && npm run build` |
| Deploy command | `npx wrangler deploy` |
| Non-production branch builds / **Preview Builds** | **Desativado** (não marque "Enable Preview Builds") |
| Build variables | nenhuma (a versão do Node vem de `.node-version`; instalação por `npm ci` com o `package-lock.json`) |

4. O nome do Worker no painel precisa ser **igual** ao `name` de `wrangler.jsonc` (`agendar-corte`); se forem diferentes o build falha. **Confira antes:** se você já criou um Worker com outro nome (por exemplo `agendar-corte`, que aparece na URL `…workers.dev`), conecte **esse** Worker apenas se o nome do código for alterado para o mesmo (`name` em `wrangler.jsonc` e `WORKER_NAME` em `scripts/deploy-checks.mjs`, mais o teste D01) — caso contrário o `wrangler deploy` criaria um segundo Worker. O nome definitivo é uma decisão sua; o código usa `agendar-corte`.
5. Salve. **Não** crie segredos nem variáveis de build: os segredos de execução já estão no Worker (Parte 7) e continuam lá.

### 13.3 O que acontece a cada alteração

```
git push na main → Cloudflare: npm ci → npm test → npm run build (confere o manifesto da API) → npx wrangler deploy
```

* Se `npm test` ou o build falhar, o comando de deploy **não chega a rodar**: nada novo vai ao ar. A página **Deployments** do Worker mostra a versão ativa; confira lá depois de cada alteração.
* `vars` do `wrangler.jsonc` (`APP_ENVIRONMENT`, `APP_VERSION`) **sobrescrevem** o que estiver no painel: altere-os pelo arquivo, não pelo painel. Segredos não são afetados.
* Plano gratuito da Cloudflare: 3.000 minutos de build por mês, 1 build simultâneo, limite de 20 minutos por build; o build deste projeto leva poucos minutos.
* Não rode `npm run deploy:producao` no dia a dia depois de ligar isto. Ele continua válido para **emergências** e para recriar o Worker do zero, mas use **um** caminho por vez.

### 13.4 Rotina de trabalho no Windows (PowerShell)

```powershell
Set-Location $PROJ
git switch -c minha-alteracao
# ... edite, rode: npm test ; npm run build
git add -A
git commit -m "Descreva a alteração"
git push -u origin minha-alteracao
```

Abra o **Pull Request** no GitHub; o **CI** precisa ficar verde. Ao fazer **Merge** na `main`, a Cloudflare publica. Recomendado: GitHub → Settings → Branches → regra para `main` exigindo o CI ("Require status checks to pass").

### 13.5 Se algo der errado

Reverta pela Parte 11 (A: `wrangler rollback` ou **Deployments → Rollback** no painel). Para parar as publicações automáticas: Settings → Builds → **Disconnect** (o Worker continua no ar).

## Apêndice A — Comandos que este guia usa e o que cada um altera

| Comando | Altera algo? |
|---|---|
| `npm ci`, `npm test`, `npm run build`, `npm run deploy:dry-run`, `npm run deploy:verificar` | Só arquivos locais (`node_modules`, `dist`, `.wrangler-dry-run`). |
| `clasp login`, `clasp clone`, `clasp status`, `clasp deployments`, `clasp versions` | Não alteram o projeto (login/clone/status/listagens). |
| `clasp version "…"` | Cria uma **versão** nomeada (imutável, inofensiva). |
| `clasp push` | **Substitui os arquivos do projeto** Apps Script pelos locais (por isso o backup e a conferência da Parte 5.2). |
| `clasp redeploy` | Aponta a implantação existente para uma versão (a URL não muda). |
| `wrangler login`, `whoami`, `versions list`, `deployments list`, `tail` | Somente leitura/autenticação. |
| `npm run segredos` | Cria o arquivo local de segredos (fora do projeto). |
| `npm run deploy:producao` | **Publica** no Cloudflare (com confirmação). |
| `wrangler rollback` | Volta o Worker para outra versão. |

## Apêndice B — Glossário rápido

* **Worker**: o programa que roda na Cloudflare, entrega o site e a API.
* **Account ID**: identificador público da sua conta Cloudflare (não é segredo).
* **Segredo de integração**: senha compartilhada entre Worker e Apps Script (HMAC).
* **Implantação (deployment)**: a “publicação” do Web App no Apps Script; **a URL `/exec` pertence a ela**.
* **Versão**: foto imutável do código do Apps Script.
* **Smoke test**: verificação rápida de que o essencial funciona.
