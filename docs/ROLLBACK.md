# Rollback e recuperação — Agenda de Cortes

Referência única para **voltar atrás** e **recuperar** qualquer parte do sistema. O passo a passo de **publicação** (comandos, variáveis `$PROJ`, `$CLASP`, `$BK`, `$DEPLOYMENT_ID`, confirmação `CONFIRMO_DEPLOY`) continua sendo de `docs/GUIA_PUBLICACAO_PRODUCAO.md`; aqui estão os pontos de retorno e a decisão de qual usar. Relacionados: `docs/ATUALIZACAO_APPS_SCRIPT.md` (atualizar o backend), `docs/SEGURANCA.md` (segredos e rotação), `docs/MANUTENCAO.md` (gatilhos e rotinas), `docs/ARQUITETURA.md`.

Regras:

* Reverta **só a camada que falhou**; escolha o **menor passo que resolve**. Nenhum passo abaixo apaga dados da planilha.
* Os comandos alteram a sua conta Cloudflare/projeto Apps Script: execute-os **no computador pessoal**, onde estão os logins (`wrangler login`, `clasp login`). O computador da empresa é só espelho do código.
* Nunca cole segredos em chat, e-mail ou planilha, nem para pedir ajuda.

## 1. Pontos de retorno que existem

| Camada | Ponto de retorno | Como foi criado | Observação |
|---|---|---|---|
| Planilha | Cópia do arquivo "BACKUP Agenda de Cortes AAAA-MM-DD" (pasta restrita) e histórico de versões do Sheets | GUIA, Parte 2.1 | Conferir nº de abas e de linhas de `USERS`, `APPOINTMENTS`, `PAYMENTS`, `SERVICES`, `REVIEWS`. As migrações da publicação são **aditivas** (abas/colunas novas, nada removido). |
| Apps Script (código no ar antes da mudança) | Clone somente-leitura em `…\Documents\backup_apps_script_AAAA-MM-DD` (`clasp clone`) | GUIA, Parte 2.3 | O código local pode diferir do que está no ar: o clone do projeto real é o único ponto de retorno fiel. **Guarde a pasta.** |
| Apps Script (versão nomeada) | Versão "ANTES DA PWA 2026-12-15" (número **N**) e a versão publicada em seguida "PWA gateway 2026-12-15" (**N2**) | GUIA, Partes 2.4 e 5.3 | Versões são imutáveis. Anote N e N2 (`clasp versions` lista). |
| Apps Script (implantação) | ID da implantação (6 primeiros caracteres), versão em uso, "Executar como: Eu", "Qualquer pessoa" | Anotação manual (GUIA, Parte 2.4); `clasp deployments` lista | A URL `/exec` pertence à implantação e **não pode mudar**: atualize a existente, nunca crie outra. |
| Worker | *Version ID* de cada publicação (a primeira é o modelo "Hello World!" do painel) | `npx wrangler versions list --name agendar-corte` (somente leitura) | Anote o ID da versão boa antes de publicar. Retém as versões recentes (a documentação lida cita 100 versões/30 dias no plano gratuito; confirme com `npx wrangler rollback --help`). |
| Configuração | Inventário de propriedades e gatilhos **sem valores** (seção 2) | `inventariarConfiguracao` | Valores ficam só no gerenciador de senhas. |
| Segredos | Gerenciador de senhas | GUIA, Parte 4 | O Cloudflare não mostra valores depois de gravados. |
| Código local | Cópia de recuperação **fora do projeto** (seção 4), pacote do Apps Script, ZIP de transferência | Seção 4 | O ZIP de transferência também é um ponto de retorno do código. |

## 2. Backup da configuração (propriedades e gatilhos, sem valores)

A configuração (propriedades do script, gatilhos, implantação) **não está em nenhum arquivo do projeto** e se perde se não for registrada. O código e a planilha são recuperáveis pelos itens acima; a configuração só por este inventário mais o gerenciador de senhas.

**Como gerar.** No editor do Apps Script, selecione a função `inventariarConfiguracao` → **Executar** (como proprietário; visitantes recebem `EDITOR_ONLY`; autorize se pedir). O *Registro de execução* mostra um JSON **sem valores**:

```json
{ "generated_at": "…", "timezone": "…",
  "properties_count": 0, "properties": [ { "name": "GAS_API_KEY_ID", "length": 2, "https_url": false }, … ],
  "triggers_count": 0,   "triggers":   [ { "handler": "platformDailyMaintenance_", "event": "CLOCK", "source": "CLOCK", "id_prefix": "a1b2c3" }, … ] }
```

* Das propriedades saem **apenas** nome, tamanho (nº de caracteres) e se o valor parece uma URL `https`. Dos gatilhos, função, tipo e início do identificador. Nada vai para planilha, e-mail ou rede; só para o registro do editor.
* A função `inventarioConfiguracaoBackup_` (terminada em `_`) é a implementação interna e **não aparece** em "Executar"; o ponto de entrada executável é `inventariarConfiguracao`.
* Salve o JSON como `configuracao-AAAA-MM-DD.json` **fora do repositório versionado**: na pasta `backups\` (ignorada por clasp e Git) ou, de preferência, ao lado da cópia de recuperação (seção 4). Gere um **antes** e outro **depois** de cada mudança grande e compare.

**Propriedades (só nomes) para conferir:**

* Estruturais: `AUTH_HMAC_SECRET`, `AD_EVENT_SECRET`, `DB_SCHEMA_VERIFIED`, `COMMERCIAL_POLICY_ACTIVE`, `ADS_ACTIVE` (e `SPREADSHEET_ID`, se o projeto não for vinculado à planilha). O superadmin também mantém propriedades próprias (TOTP, sessão administrativa, códigos de recuperação).
* Da PWA: `GAS_API_KEY_ID`, `GAS_API_SIGNING_SECRET`, `APP_PUBLIC_BASE_URL`; na desativação do acesso antigo, `LEGACY_WEB_ACCESS`; na rotação, `GAS_API_KEY_ID_PREVIOUS` e `GAS_API_SIGNING_SECRET_PREVIOUS`; recomendada, `EDITOR_OWNER_EMAIL`.
* De notificações: `NOTIFICATIONS_BASE_URL`, `NOTIFICATIONS_TRIGGER_MINUTES`, `NOTIFICATIONS_PAUSED` e as demais (`docs/CONFIGURACAO_NOTIFICACOES.md`).
* **Não devem existir em produção:** `APP_ENVIRONMENT` (qualquer valor que não seja `producao`), `HOMOLOGATION_SPREADSHEET_ID`, `NOTIFICATIONS_REAL_SEND_AUTHORIZED`, `NOTIFICATIONS_TEST_ALLOWLIST`.

**Gatilhos esperados:** `platformDailyMaintenance_` (~08h), `encerrarAgendamentosPassados_` (~01h), `manutencaoMetricasIa_` (~07h) e, **só se o módulo de e-mails já foi preparado**, `processarNotificacoesEmail_`. A publicação **não** cria, altera nem remove gatilhos: qualquer diferença entre o antes e o depois é inesperada. `auditarGatilhosAgenda` lista os gatilhos esperados × instalados e o instalador de cada um.

**Implantação (anotar à mão, sem prints com segredos):** ID (6 primeiros caracteres), número da versão, "Executar como: Eu", "Quem tem acesso: Qualquer pessoa", data.

## 3. Situação → ação mínima

| Situação | Ação mínima | Reverte | NÃO reverte |
|---|---|---|---|
| Tela/JS da PWA com defeito, ou API do Worker falhando por código do Worker | **A.** `wrangler rollback` para o *Version ID* bom (ou, no painel, Worker → **Deployments** → Rollback; com Workers Builds ligada, o próximo `git push` na `main` volta a publicar — corrija a causa ou desconecte antes) | Código e arquivos estáticos do Worker | Segredos, variáveis, Apps Script |
| Service Worker causando comportamento estranho ou cache velho nos navegadores | **B.** Kill switch (`deploy:producao -- --kill-sw`) | Service Worker e caches nos navegadores que visitarem | Código do Apps Script |
| `UPSTREAM_REJECTED`, `INVALID_SIGNATURE`, `WRONG_ENVIRONMENT`, `CONFIG_ERROR` após mudar chave, URL ou ambiente | **C.** Corrigir segredos/propriedades (seção 5.C) | Configuração | Código |
| Defeito no backend do Apps Script (mantendo a PWA) | **D.** `clasp redeploy` para uma versão **com `doPost`** (N2 ou posterior) | Código do backend | Planilha, Worker |
| Tudo errado; quero o sistema como antes da PWA | **E.** Voltar tudo ao sistema antigo | Backend e links | Worker (pode ficar no ar sem uso) |
| Segredo de integração (ou credencial do `wrangler`/`clasp`) vazado ou suspeito | **F.** Rotação imediata (seção 5.F) | Confiança no segredo | — |
| Dados da planilha corrompidos ou apagados por engano | **G.** Cópia do arquivo / histórico de versões do Sheets | Dados | Código |
| E-mails indevidos ou em excesso | **H.** `pausarNotificacoes` / desligar o envio no superadmin / `removerGatilhoNotificacoes` | Envio de e-mails | Fila e configuração (nada é apagado) |
| Acesso antigo (`/exec`) desativado e preciso voltar | Apagar `LEGACY_WEB_ACCESS` (ou `on`) | Efeito imediato | — |
| Perdi o código local | Seção 4 | Pasta do projeto | — |

## 4. Recuperar o projeto local

A cópia de recuperação fica **fora da pasta do projeto**, em `..\agendamento_corte_recuperacao\` (ao lado dela, em `Documents`):

| Item | O que é |
|---|---|
| `pre-limpeza-2026-12-15.tar.gz` + `.sha256` | Projeto completo **antes** da limpeza de 15/12/2026: código, testes, documentação antiga, pacotes e os backups antigos (`backups/pre-pwa-2026-12-14` e `pre-publicacao-2026-12-15`, que continuam dentro do tarball). Sem `node_modules` nem credenciais. |

Outros pontos de retorno do **código**:

* **ZIP de transferência** (`npm run pacote:transferencia` gera `pacotes\agenda-de-cortes-transferencia.zip` + `agenda-de-cortes-transferencia.sha256`): contém backend, frontend, Worker, scripts, testes, documentação e `package-lock.json`; **nunca** credenciais. Para usar: confira o hash (4.1) e descompacte com `Expand-Archive` numa pasta **nova**, depois `npm ci` (como em 4.2).
* **Pacote do Apps Script** (`pacotes\apps-script\` + `apps-script.sha256.txt`): os `.gs`/`.html` prontos para colar/enviar.
* **Clone do Apps Script no ar** (seção 1): fiel ao que estava publicado.

### 4.1 Verificar o hash (sempre antes de usar)

Os dois valores precisam ser **iguais**. Nos arquivos `.sha256`, o hash é a primeira palavra da linha.

```powershell
$REC = Join-Path $PROJ "..\agendamento_corte_recuperacao"
Set-Location $REC
(Get-FileHash .\pre-limpeza-2026-12-15.tar.gz -Algorithm SHA256).Hash.ToLower()
(Get-Content .\pre-limpeza-2026-12-15.sha256).Split(' ')[0]

Set-Location $PROJ
```

O ZIP de transferência segue o mesmo padrão (`Get-FileHash` do `.zip` × conteúdo do `.sha256` ao lado). Se os hashes diferirem, **não use** o arquivo: use outro ponto de retorno.

### 4.2 Restaurar

Extraia **sempre numa pasta nova e vazia**, nunca por cima do projeto atual:

```powershell
$DEST = Join-Path $PROJ "..\agendamento_corte_restaurado"
New-Item -ItemType Directory -Force $DEST | Out-Null
tar -xzf (Join-Path $REC "pre-limpeza-2026-12-15.tar.gz") -C $DEST
Set-Location $DEST
npm ci
```

Depois compare com o projeto atual antes de copiar qualquer arquivo de volta (ou apenas copie o que faltar). `node_modules`, `dist` e as credenciais **não** estão nos backups: `npm ci` recria as dependências, `npm run build` recria `dist/`, e os logins/segredos vêm de novo do gerenciador de senhas. Se precisar de um backup novo antes de mexer, o comando está no GUIA, Parte 2.2.

## 5. Procedimentos por situação

Comandos de publicação, variáveis e a frase de confirmação: **GUIA, Partes 5 a 7 e 11**.

### A. Worker (Cloudflare)

```powershell
npx wrangler versions list --name agendar-corte
npx wrangler rollback COLE_AQUI_O_VERSION_ID --name agendar-corte -m "revertendo"
```

* Volta o **código e os arquivos estáticos** para a versão indicada. **Não** reverte segredos, variáveis nem o Apps Script.
* A primeira versão da lista é o modelo "Hello World!": voltar a ela **tira o app do ar**. Use só se for realmente o desejado.

### B. Kill switch do Service Worker

Publica o site com um `sw.js` de emergência que apaga os caches `agenda-*` e se desregistra. Não precisa do arquivo de segredos (os segredos já gravados no Worker são preservados) e usa as mesmas travas de conta e confirmação:

```powershell
$env:CONFIRMO_DEPLOY = "agendar-corte@8_PRIMEIROS_DO_ACCOUNT_ID"
npm run deploy:producao -- --kill-sw
Remove-Item Env:CONFIRMO_DEPLOY
```

* Navegadores que visitarem o site baixam o novo `sw.js` (sempre revalidado), apagam os caches e o removem. Não há recarregamento forçado (evita laço): a próxima abertura já vem sem Service Worker.
* Depois de cerca de 1 dia (tempo em que as abas se atualizam), publique a versão corrigida normalmente (GUIA, Parte 7).
* Alternativa local para gerar só o `dist/` de emergência: `node scripts/build.mjs --kill-sw`.

### C. Segredos e propriedades

* Sintomas: `UPSTREAM_REJECTED` (502) em toda chamada, `INVALID_SIGNATURE`, `WRONG_ENVIRONMENT`, `UPSTREAM_INVALID_RESPONSE`, `CONFIG_ERROR`. Tabela de sintomas completa: GUIA, Parte 10.
* Os dois lados precisam ter **o mesmo** segredo e id. Corrija a propriedade do Apps Script (copie do gerenciador de senhas) **ou** gere novo arquivo com `npm run segredos` (**mesmo segredo**) e republique (GUIA, Parte 7). **Não** use `wrangler secret put`.
* `APP_ENVIRONMENT` **não pode existir** em produção. Se a causa for URL `/exec` errada, refaça `npm run segredos` com a URL certa e republique. Se o acesso do Web App deixou de ser "Qualquer pessoa", corrija no lápis da implantação **sem** criar implantação nova.

### D. Backend (Apps Script)

```powershell
Set-Location $PROJ
& $CLASP redeploy $DEPLOYMENT_ID -V N2 -d "volta"
```

Ou no editor: Implantar → Gerenciar implantações → editar a implantação existente → **Versão** → escolher a anterior → Implantar. A URL `/exec` **não muda**.

* Para **manter a PWA funcionando**, volte a uma versão que **tenha `doPost`** (N2 ou posterior). Voltar à versão **anterior à PWA (N)** remove o `doPost`: o Worker passará a responder `502 UPSTREAM_REJECTED`; nesse caso siga a opção E.
* As mudanças de código da migração são **aditivas** e a planilha não foi alterada de forma destrutiva, então trocar a versão não deixa dados incompatíveis.
* Alternativa à versão nomeada: `clasp push` do clone feito antes da publicação (`$BK`); lembre que o `push` **substitui** os arquivos do projeto.

### E. Voltar tudo ao sistema antigo

1. Reimplante a versão anterior à PWA: `& $CLASP redeploy $DEPLOYMENT_ID -V N -d "volta"`, com **N** o número anotado como "ANTES DA PWA".
2. Apague a propriedade `APP_PUBLIC_BASE_URL` **e** defina `PUBLIC_LINKS` = `legacy` (links de e-mail, TV e perfil voltam à URL do Web App; sem o `legacy`, enquanto o gateway estiver configurado, o sistema não cria link algum).
3. Apague `LEGACY_WEB_ACCESS`, se existir. Quando a PWA voltar, apague `PUBLIC_LINKS`.
4. Aponte os usuários para a URL `/exec` (o frontend, em modo Apps Script, usa `google.script.run` como antes). TVs precisam de novo link (Mais → Modo TV).
5. O Worker pode ficar no ar sem uso.

### F. Segredo vazado ou suspeito

1. **Segredo de integração:** gere outro (`npm run segredos`) com novo id (ex.: `k2`), troque `GAS_API_SIGNING_SECRET` e `GAS_API_KEY_ID` nas Propriedades do script e republique (GUIA, Parte 7). Para trocar **sem indisponibilidade**, use a rotação com as propriedades `_PREVIOUS` (`docs/SEGURANCA.md`, seção 3.1) e apague-as depois. Se a suspeita for grave, **não** mantenha a chave antiga em `_PREVIOUS`: troque direto (os dois lados com o segredo novo) e aceite a breve indisponibilidade, pois a chave vazada deixa de valer imediatamente.
2. **Se a URL `/exec` também vazou** e importa invalidar links antigos: nova implantação + novo `GAS_API_URL` (nova publicação). Só com certeza; normalmente é desnecessário.
3. **Credenciais de ferramenta:** `wrangler logout` e revogue o acesso no painel da Cloudflare; para o `clasp`, revogue o acesso do app na conta Google (e apague `.clasprc.json`). Faça login de novo depois.
4. Apague qualquer arquivo de segredos que tenha sobrado (`npm run segredos -- --status` diz se existe) e limpe a área de transferência (`Set-Clipboard -Value $null`).
5. Confira os logs do Apps Script (Execuções) e do Worker (`npx wrangler tail agendar-corte --format pretty`) atrás de uso suspeito.

### G. Planilha

Nada foi apagado pela publicação. Se houver corrupção por outro motivo: use a cópia do arquivo (GUIA, Parte 2.1) ou o **Histórico de versões** do Sheets (Arquivo → Histórico de versões). Compare nº de abas e linhas com as anotações antes de restaurar.

### H. E-mails

`pausarNotificacoes` (volta com `retomarNotificacoes`) para pausar sem perder nada; desligar *Envio automático* no superadmin para parar de **gerar** e-mails; `removerGatilhoNotificacoes` para remover o gatilho (reinstala com `prepararNotificacoesEmail`). Nada é reenviado retroativamente ao retomar. Detalhes: `docs/CONFIGURACAO_NOTIFICACOES.md`.

### I. Gatilhos e propriedades perdidos

Recrie as propriedades a partir do gerenciador de senhas, usando o inventário como lista de conferência. Para gatilhos: o de e-mails volta com `prepararNotificacoesEmail`; os demais, com `instalarGatilhosAgenda` (confira antes com `auditarGatilhosAgenda`) (rotinas em `docs/MANUTENCAO.md`).

## 6. Checklist depois de qualquer reversão

- [ ] `node scripts/smoke.mjs <url>` (se o Worker estiver no ar) termina com "Todas as verificações passaram".
- [ ] Abrir o app no navegador (aba anônima) e fazer um **login de teste**; conferir que um agendamento fictício abre.
- [ ] Implantação do Web App: mesma URL, "Executar como: Eu", "Qualquer pessoa", versão esperada.
- [ ] `diagnosticarInstalacao` sem problemas bloqueantes; `inventariarConfiguracao` e comparação com o inventário anterior (propriedades e gatilhos).
- [ ] Gatilhos iguais aos de antes (nenhuma publicação os altera).
- [ ] `APP_ENVIRONMENT` ausente; `APP_PUBLIC_BASE_URL` e `LEGACY_WEB_ACCESS` no estado que a situação pede.
- [ ] Anotar o **motivo**, a **versão restaurada** (Worker e Apps Script) e a data; guardar o novo inventário.
- [ ] Depois de corrigir a causa, publicar de novo pelo GUIA (Partes 5 a 8) — de preferência após novo backup (GUIA, Parte 2).
