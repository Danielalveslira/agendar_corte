# Atualização manual do Apps Script

Guia único para colar os arquivos no editor do Apps Script **sem Cloudflare, CLASP ou segredos** (modo tradicional, URL `/exec`, `google.script.run`). Vale para o computador da empresa e para o pessoal. Para publicar o PWA no Cloudflare use `docs/GUIA_PUBLICACAO_PRODUCAO.md`.

## 1. De onde copiar (e só de lá)

| Pasta | Conteúdo | Quando usar |
|---|---|---|
| `pacotes\apps-script\` | **Pacote completo**: todos os arquivos do Apps Script (53 `.gs` + 20 `.html` = 73), já carimbados | Instalação nova, ou quando você não tem certeza do que está instalado |
| `pacotes\atualizacao-incremental\` | **Só o que mudou** desde a versão que você instalou e confirmou | Atualização de rotina (menos arquivos para colar, menos chance de erro) |
| `pacotes\INSTRUCOES_DE_ATUALIZACAO.txt` | Lista exata de **criar / substituir / remover do editor / manter** e os passos finais | Leia **antes** de colar |
| `pacotes\apps-script.sha256.txt` | SHA-256 de cada arquivo do pacote completo (e os 73 nomes esperados no editor) | Conferência |

Nada mais deve ser colado no editor. Os arquivos de `pacotes\` são **gerados** a partir do código-fonte da raiz do projeto: nunca os edite à mão; corrija a fonte e gere de novo (`npm run pacote:apps-script`).

Não fazem parte do pacote (e **não** vão ao Apps Script): `frontend\`, `worker\`, `scripts\`, `tests\`, `docs\`, `wrangler.jsonc`, `package*.json`, `dist\`, `pacotes\`, `.dev.vars*`, qualquer `*.mjs`, nem o `appsscript.json` (manifesto): mantenha o do seu projeto.

## 2. Como o pacote sabe o que mudou

Cada arquivo carrega um **carimbo = hash do próprio conteúdo**: se o arquivo não mudou, o carimbo não muda. O `Diagnostico.gs` (gerado, vai sempre junto) traz o carimbo esperado de cada arquivo.

`scripts\versao-instalada.json` guarda a **versão de referência**: o que você confirmou ter instalado. É a base do pacote incremental. Para arquivos sem mudança, o diagnóstico também aceita o carimbo antigo que a instalação de referência tinha.

Depois de colar, **e só depois de `diagnosticarInstalacao` dizer "Instalação coerente" e a implantação estar atualizada**, grave a nova referência:

```powershell
npm run pacote:marcar-instalado
```

Assim os próximos incrementais partem da versão certa. **Se a referência estiver errada** (por exemplo, você não colou a rodada anterior), o incremental será insuficiente: o `diagnosticarInstalacao` acusa o arquivo defasado pelo nome; cole esse arquivo ou use o pacote completo.

## 3. Garantias de compatibilidade (cobertas por testes)

| Garantia | Como é assegurada |
|---|---|
| `google.script.run` continua sendo o transporte da versão tradicional | `Transport.html` só usa HTTP quando a página vem do Worker |
| O transporte HTTP do PWA fica pronto, mas inativo | `__AGENDA_CONFIG__` só existe nas páginas geradas pelo build |
| Sem segredos do Cloudflare nada quebra | `GAS_API_*` só são lidas pelo `doPost`; `doGet`/`google.script.run` nunca as usam |
| Sem segredos o gateway HTTP **recusa tudo** | sem chave válida (≥ 32 caracteres) toda requisição recebe a mesma recusa genérica |
| Acesso legado habilitado por padrão | só `LEGACY_WEB_ACCESS=off` fecha o `doGet` |
| Nenhuma chamada externa não configurada | o Apps Script nunca chama o Cloudflare |

## 4. Passo a passo no editor

1. **Cópia de segurança:** no editor, **Visão geral** (ⓘ) → **Fazer uma cópia**. Copie também a planilha (Google Sheets → **Arquivo → Fazer uma cópia**) na primeira atualização.
2. **Versão de segurança:** **Implantar → Gerenciar implantações** e anote o número da versão em uso (é para onde você volta).
3. Abra `pacotes\INSTRUCOES_DE_ATUALIZACAO.txt` e siga as listas:
   * **CRIAR** — `.gs`: **＋ → Script**, nome **sem** `.gs`; `.html`: **＋ → HTML**, nome **sem** `.html`. Os nomes precisam ser exatamente iguais.
   * **SUBSTITUIR** — abra o arquivo, selecione tudo (Ctrl+A), cole o novo conteúdo e salve (Ctrl+S).
   * **REMOVER DO EDITOR** — só o que a lista indicar (arquivo que existia na referência e deixou de existir). Hoje a lista é: nenhum.
4. Confira a contagem no editor: **53 arquivos de script e 20 de HTML** (mais o `appsscript.json`, que não muda).
5. Rode **`diagnosticarInstalacao`** (item 5). Corrija o que ele apontar antes de seguir.
6. **Nova versão na implantação existente (a URL não muda):** **Implantar → Gerenciar implantações →** lápis na implantação ativa → **Versão: Nova versão** → **Implantar**. **Não** use "Nova implantação" (mudaria a URL). Salvar arquivos **não** atualiza a URL `/exec`.
7. Abra a URL `/exec` (Ctrl+F5) e faça uma navegação rápida (cliente, painel, superadmin).
8. `npm run pacote:marcar-instalado` (no computador onde está o projeto).

> A trava das funções do editor usa a identidade de quem executa. Na primeira execução (e ao implantar nova versão) o Google pode pedir uma **nova autorização** ("ver seu endereço de e-mail"). Aceite com a conta dona do projeto.

## 5. `diagnosticarInstalacao`

No editor, selecione **`diagnosticarInstalacao`** (arquivo `EditorTools.gs`) → **Executar**. É **somente leitura**: não altera nada, não usa serviços avançados nem amplia permissões, e nunca mostra valores secretos nem dados pessoais. Só o proprietário executa (`EDITOR_ONLY` para qualquer outra pessoa). Ela confere:

| Verificação | O que acusa |
|---|---|
| Arquivos | `FALTA ou é de versão muito antiga` / `DESATUALIZADO: Arquivo.gs` / `FALTA: Arquivo.html`, nomeando o arquivo |
| Contrato da API | operações de `ApiOperations.gs` que apontam para funções inexistentes (por exemplo, `Code.gs` antigo com `ApiOperations.gs` novo) |
| Configuração | presença das propriedades `AUTH_HMAC_SECRET` (obrigatória), `GAS_API_KEY_ID` e `GAS_API_SIGNING_SECRET` ≥ 32 caracteres (PWA), `APP_PUBLIC_BASE_URL`, `NOTIFICATIONS_BASE_URL`, `EDITOR_OWNER_EMAIL` (recomendadas) e `APP_ENVIRONMENT` fora de produção |
| Gatilhos | gatilhos esperados × instalados |
| Notificações | módulo desativado (padrão de fábrica) e origem da URL dos links |

O resultado também vai para o **Registro de execução**. "Problemas" impedem o uso correto; "avisos" são recomendações.

**Limite conhecido:** o Apps Script não permite que o código liste os arquivos do próprio projeto sem ampliar permissões (API do Apps Script, escopo adicional). Por isso **arquivos extras ou obsoletos deixados no editor não são detectáveis automaticamente**. Compare visualmente a lista do editor com os 73 nomes de `pacotes\apps-script.sha256.txt`. Qualquer recomendação de apagar um arquivo do editor vem da lista **REMOVER DO EDITOR**, calculada pela comparação com a versão de referência.

## 6. Propriedades do script

Para a versão tradicional **nada novo é obrigatório**. O sistema usa as propriedades que já existem e cria sozinho `AUTH_HMAC_SECRET`, `AD_EVENT_SECRET` e `DB_SCHEMA_VERIFIED`. A experiência de ativação/assinatura só vale para contas novas quando `COMMERCIAL_POLICY_ACTIVE` é `true` (o superadmin liga em Configurações).

Recomendadas: `EDITOR_OWNER_EMAIL` (seu e-mail de proprietário, reforça a trava das funções do editor) e `NOTIFICATIONS_BASE_URL` (veja `docs/CONFIGURACAO_NOTIFICACOES.md`).

Do PWA (só no computador pessoal, na publicação): `GAS_API_KEY_ID`, `GAS_API_SIGNING_SECRET`, `APP_PUBLIC_BASE_URL`, `LEGACY_WEB_ACCESS`. **Nunca** crie `APP_ENVIRONMENT` em produção.

## 7. Migrações da planilha

Automáticas e **somente aditivas**, na primeira requisição depois da atualização (`Database.ensureInitialized`): criam abas que faltam e preenchem cabeçalhos vazios. Cabeçalho incompatível: nada é alterado e o erro é acusado. Nunca apaga abas, colunas ou linhas. A atualização dos arquivos não cria nem remove gatilhos.

## 8. Se algo der errado

**Gerenciar implantações → lápis → Versão:** escolha a versão anotada no passo 2 → **Implantar**. A URL continua a mesma. Detalhes de recuperação: `docs/ROLLBACK.md`.

## 9. Gerar os pacotes (no projeto)

```powershell
npm run pacote:apps-script        # completo + incremental + INSTRUCOES + sha256
npm run pacote:marcar-instalado   # grava a versão atual como instalada (depois de validar)
```

O comando recusa gerar o pacote se algum arquivo tiver padrão de credencial, apaga saídas antigas de `pacotes\` e inclui somente arquivos `.gs`/`.html` da raiz.
