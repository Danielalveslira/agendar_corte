/**
 * Homologação em planilha REAL DE TESTES. Nada aqui roda sozinho: são funções para executar à mão no editor do Apps Script,
 * num projeto/planilha de homologação sem dados pessoais. Procedimento completo: docs/TESTES.md.
 *
 * Trava (Homologacao.assertSandbox_): só executa se
 *   1. a propriedade de script APP_ENVIRONMENT for exatamente "homologacao";
 *   2. a propriedade HOMOLOGATION_SPREADSHEET_ID estiver definida E for igual ao ID da planilha em uso agora.
 * Propriedade ausente = recusa. Nunca há "planilha padrão" nem fallback para produção.
 * Nenhuma função apaga dados de negócio: só criam/removem abas temporárias cujo nome começa com "__HOMOLOG_".
 */
const Homologacao = (() => {
  const TEMP_PREFIX = '__HOMOLOG_';

  function assertSandbox_() {
    const props = PropertiesService.getScriptProperties();
    const env = String(props.getProperty('APP_ENVIRONMENT') || '').trim();
    const expected = String(props.getProperty('HOMOLOGATION_SPREADSHEET_ID') || '').trim();
    if (env !== 'homologacao') Utils.throwError('Homologação recusada: defina APP_ENVIRONMENT=homologacao neste projeto de TESTE. Nada foi executado.', 'HOMOLOGATION_REFUSED');
    if (!expected) Utils.throwError('Homologação recusada: defina HOMOLOGATION_SPREADSHEET_ID com o ID da planilha de TESTE. Nada foi executado.', 'HOMOLOGATION_REFUSED');
    const actual = String(DB.getSpreadsheet().getId() || '');
    if (actual !== expected) Utils.throwError('Homologação recusada: a planilha em uso (' + actual.slice(0, 6) + '…) não é a planilha de teste declarada (' + expected.slice(0, 6) + '…). Nada foi executado.', 'HOMOLOGATION_REFUSED');
    return DB.getSpreadsheet();
  }

  // Textos que um atacante ou um usuário distraído poderia enviar como "mensagem" e que o Sheets poderia interpretar.
  const SAMPLES = ['=1+1', '+SUM(1,2)', '-10% hoje', '@SUM(1,2)', "'já começa com apóstrofo", "'=1+1", ' =1+1', '\t=1+1', '\u00a0=1+1',
    '=HYPERLINK("https://exemplo.test","clique")', '-', '- item de lista', 'Texto normal', '12/10/2026', '00123', '1e3', 'TRUE'];

  function snapshot_(ss) {
    return ss.getSheets().map(sheet => ({ name: sheet.getName(), rows: sheet.getLastRow(), cols: sheet.getLastColumn(),
      header: sheet.getLastRow() ? sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0].join('|') : '' }));
  }

  /** 1) Como o Sheets REAL guarda e devolve cada texto (formato texto simples e formato Geral). Não depende de simulação. */
  function formulas() {
    const ss = assertSandbox_(), report = [];
    ['plain', 'general'].forEach(kind => {
      const name = TEMP_PREFIX + 'FORMULAS_' + kind.toUpperCase();
      const old = ss.getSheetByName(name); if (old) ss.deleteSheet(old);
      const sheet = ss.insertSheet(name);
      if (kind === 'plain') sheet.getRange(1, 1, SAMPLES.length, 1).setNumberFormat('@');
      sheet.getRange(1, 1, SAMPLES.length, 1).setValues(SAMPLES.map(text => [Announcements.guard_(text)]));
      SpreadsheetApp.flush();
      const range = sheet.getRange(1, 1, SAMPLES.length, 1), values = range.getValues(), formulasRead = range.getFormulas();
      SAMPLES.forEach((text, i) => {
        const stored = values[i][0], back = typeof stored === 'string' ? Announcements.unguard_(stored) : stored;
        report.push({ formato: kind, original: text, gravado: String(stored), tipo: typeof stored, virou_formula: !!formulasRead[i][0],
          ida_e_volta_identica: back === text });
      });
    });
    return report;
  }

  /** 2) Migração: executa a inicialização duas vezes e prova que nada existente mudou. */
  function migration() {
    const ss = assertSandbox_();
    const before = snapshot_(ss);
    DB.ensureInitialized(true);
    const afterFirst = snapshot_(ss);
    DB.ensureInitialized(true);
    const afterSecond = snapshot_(ss);
    const byName = list => Object.fromEntries(list.map(s => [s.name, s]));
    const b = byName(before), a1 = byName(afterFirst);
    const created = afterFirst.filter(s => !b[s.name]).map(s => s.name);
    const changed = afterFirst.filter(s => b[s.name] && (b[s.name].rows !== s.rows || b[s.name].header !== s.header)).map(s => s.name);
    return { abas_criadas: created, abas_existentes_alteradas: changed, segunda_execucao_identica: JSON.stringify(afterFirst) === JSON.stringify(afterSecond),
      abas_de_comunicados: ['ANNOUNCEMENTS', 'ANNOUNCEMENT_TARGETS', 'ANNOUNCEMENT_READS'].map(n => ({ aba: n, existe: !!a1[n], cabecalho: a1[n] ? a1[n].header : null })) };
  }

  /** 3) Remove apenas as abas temporárias deste roteiro. */
  function cleanup() {
    const ss = assertSandbox_(), removed = [];
    ss.getSheets().forEach(sheet => { if (sheet.getName().indexOf(TEMP_PREFIX) === 0) { removed.push(sheet.getName()); ss.deleteSheet(sheet); } });
    return { removidas: removed };
  }
  return { assertSandbox_, formulas, migration, cleanup, TEMP_PREFIX };
})();

// Pontos de entrada para o editor do Apps Script (menu "Executar"). Resultado em Registros de execução.
function homologacaoFormulas() { editorOwnerOnly_(); const r = Homologacao.formulas(); console.info(JSON.stringify(r, null, 1)); return r; }
function homologacaoMigracao() { editorOwnerOnly_(); const r = Homologacao.migration(); console.info(JSON.stringify(r, null, 1)); return r; }
function homologacaoLimpar() { editorOwnerOnly_(); const r = Homologacao.cleanup(); console.info(JSON.stringify(r)); return r; }
