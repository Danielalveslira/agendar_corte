# Evolução mobile-first: início, autenticação e desempenho

Registro do que mudou, do que foi medido (antes e depois) e do que **não** foi alcançado. Base de comparação: commit `0919168` (consolidação Cloudflare/PWA). Nada aqui foi publicado: não houve *deploy*, *merge*, alteração da planilha real nem envio de e-mail.

## 1. O que mudou

| Área | Antes | Depois |
|---|---|---|
| Início | Resumo + "Agendar" levava à aba Agenda e a nova busca de horários | Dias da semana, horários livres por período (Manhã/Tarde/Noite) e botão fixo **"Agendar às HH:mm"**. Dois toques até a folha de revisão, sem aba Agenda e sem chamada de horários do dia |
| Rascunho | Perdido ao fazer login | Data, hora, profissional e serviço são guardados antes do login e restaurados depois |
| Login | Modal único, foco automático no campo | Título "Acesse sua conta", sem foco automático (não abre o teclado), `autocomplete` correto, "Esqueci minha senha", "Criar minha conta" e caixa "Você é profissional?" |
| Cadastro | Formulário longo | Cartões "Sou cliente"/"Sou profissional" e duas etapas no cliente |
| Recuperação | Um formulário | Três etapas (e-mail, código, nova senha) com **duas** chamadas ao servidor, texto neutro (não revela se o e-mail existe) e reenvio com espera de 30 s |
| Acessibilidade | Alguns textos de 12–13 px, desfoque no fundo do modal | Campos ≥16 px, texto de apoio ≥14 px, alvos ≥44 px, botão principal 48–52 px, sem `backdrop-filter`, áreas seguras |
| Markdown | Carregado no início | Carregado sob demanda (`chunk md`, 47,5 KB) quando o assistente/painel precisa; até lá, texto simples escapado |
| Assistente | Consultas simples iam à IA | "tem vaga hoje?", "amanhã à tarde", "depois das 15h" e similares são resolvidas **localmente**, sem chamar a IA. Pedidos compostos continuam indo à IA |
| Início (servidor) | Busca separada do próximo horário | O *bootstrap* já traz `quick` (janela de 7 dias); resumo em cache de 15 s (`boot_v7_`) |

## 2. Medições

Ferramenta: `node scripts/medir-pacote.mjs` (bytes do pacote inicial do cliente) e `tests/browser/mobile-performance.browser.js` (Chromium headless, servidor estático com gzip, Apps Script simulado em `vm`). Os números de tempo **não incluem latência real do Apps Script** e variam entre execuções.

### 2.1 Bytes do pacote inicial do cliente

| | Bruto | gzip | brotli |
|---|---|---|---|
| Antes (`0919168`) | 386,7 KB | 110,5 KB | 94,7 KB |
| Depois | 353,6 KB | 97,8 KB | 84,6 KB |
| Variação | −8,6 % | −11,5 % | −10,7 % |

**Meta de −50 % NÃO foi atingida.** Só o Markdown saiu do início. O restante é código executado já no primeiro uso (`Scripts.html` ≈127 KB e `Components.html` ≈84 KB), cuja parte administrativa compartilha estado com o restante da *closure* e não pôde ser movida sem uma refatoração maior. Uma varredura conservadora indica que cerca de 34 % do CSS (≈42 KB de fonte) só serve ao painel profissional: é a próxima economia óbvia (≈35 KB), não implementada. O painel profissional (138 KB) já era carregado sob demanda.

### 2.2 Leituras de planilha

| Operação | Leituras |
|---|---|
| *Bootstrap* a frio | 10 (teto do teste: 12) |
| *Bootstrap* com cache quente | 2 (3 com calendário) |
| Próximo horário | 2 |

### 2.3 Chamadas ao servidor

| Fluxo | Chamadas |
|---|---|
| Até a Início ficar útil | 1 `bootstrap` + catálogo público (sem busca extra de horários) |
| Login | 1 `apiLogin` + 1 `apiGetAppBoot` (sem *bootstrap* duplicado, sem `ReviewOverview`) |
| Recuperação de senha | 2 |
| Confirmar agendamento | 1 escrita; nenhum *bootstrap* completo depois |

### 2.4 Experiência (headless, sem GPU)

| Métrica | Meta | Medido | Leitura |
|---|---|---|---|
| CLS | ≤ 0,1 | 0 | Atendida |
| Início utilizável | — | ≈0,3 s (sem estrangular); ≈2–3 s (CPU 4× + 4G simulado) | Informativo |
| Troca de aba | ≤ 100 ms | mediana ≤ 100 ms sem estrangular; pior caso 39–220 ms (primeira renderização) | Atendida na mediana, **não** em todo caso |
| LCP | ≤ 2,5 s | 0,2 s a 5,7 s entre execuções | **Não conclusivo**: dominado pela abertura animada (intro) |
| INP | ≤ 200 ms | candidatos de 88 a 544 ms | **Não conclusivo**: a apresentação de quadros headless atrasa o evento; o commit-base mostrou o mesmo padrão (264–400 ms) e não há tarefas longas |

LCP e INP ficam registrados em `tests/browser/evidence/mobile-performance.json`, mas **não são asserção** do teste, de propósito. Só aparelhos reais (Android de entrada, Safari/iOS) respondem a esses dois.

## 3. Cache (política explícita)

| Dado | Onde | TTL | Invalidação |
|---|---|---|---|
| Disponibilidade do mês, horários do dia, catálogo, próximo horário | Navegador (`publicReads` em `ClientServices.html`) | 15 s | Qualquer escrita limpa o cache |
| Horários do dia (`agSelectDate`) | Navegador | 15 s | Idem |
| Resumo do *bootstrap* público | Apps Script (`boot_v7_…`) | 15 s | A chave inclui a versão da agenda do profissional (`getScheduleVersion`): mudar a agenda troca a chave |
| Janela da Início | Navegador | 30 s de "frescor" | Mais velha que isso: o botão rechecha o horário antes de abrir a revisão |

Dados privados não entram no cache público. Sem conexão, a confirmação é bloqueada. `SLOT_TAKEN` limpa a seleção e atualiza a janela.

## 4. Riscos

- **Publicação em duas etapas.** O Worker novo com o Apps Script antigo funciona, mas a Início cai para uma janela de um horário só (sem `quick`). Publique primeiro o pacote do Apps Script, depois o Worker.
- **Cache `boot_v7_`**: a troca da chave descarta os resumos em cache na primeira publicação (custo: uma leitura a frio por profissional).
- **Parser local da IA**: só resolve mensagens cujas palavras estão todas numa lista curta; o resto continua indo à IA. Um falso positivo mostraria horários em vez de acionar a IA.
- **Não verificado**: aparelhos físicos, Safari/iOS, Smart TV, produção, envio real de e-mail.

## 5. Reversão

Todo o trabalho está em *commits* separados na branch `limpeza-cloudflare`. Para voltar, reverta os *commits* desta evolução (ou volte a `0919168`) e republique (`docs/ROLLBACK.md`). O contrato da API só **ganhou** campos opcionais (`quick`); nada foi removido, então o frontend antigo continua compatível com o backend novo.

## 6. Como reproduzir

```
npm test                                   # unitários (Node)
npm run test:browser                       # navegador (longo)
node --test tests/browser/mobile-performance.browser.js
node scripts/build.mjs && node scripts/medir-pacote.mjs
```

Capturas (gitignoradas, geradas a cada execução) em `tests/browser/evidence/`: `home-quick-{light,dark}-{390,320}.png`, `auth-login-*.png`, `auth-register-*.png`.
