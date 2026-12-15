/**
 * BackupInventario.gs — inventário da CONFIGURAÇÃO do projeto, para backup antes de mudanças (docs/ROLLBACK.md).
 * Só pode ser executado pelo editor do Apps Script (nome terminado em "_": não é chamável por google.script.run nem entra no gateway).
 * NUNCA registra valores: das propriedades saem apenas o NOME, o tamanho (nº de caracteres) e se o valor parece um URL https; dos gatilhos,
 * a função, o tipo e o início do identificador. Nada vai para planilha, e-mail ou rede: só para o registro de execução do editor.
 */
function inventarioConfiguracaoBackup_() {
  const all = PropertiesService.getScriptProperties().getProperties();
  const properties = Object.keys(all).sort().map(name => {
    const value = String(all[name] == null ? '' : all[name]);
    return { name: name, length: value.length, https_url: /^https:\/\//i.test(value) };
  });
  const triggers = ScriptApp.getProjectTriggers().map(t => ({
    handler: t.getHandlerFunction(),
    event: String(t.getEventType()),
    source: String(t.getTriggerSource()),
    id_prefix: String(t.getUniqueId()).slice(0, 6)
  })).sort((a, b) => a.handler.localeCompare(b.handler));
  const report = {
    generated_at: new Date().toISOString(),
    timezone: Session.getScriptTimeZone(),
    properties_count: properties.length,
    properties: properties,
    triggers_count: triggers.length,
    triggers: triggers,
    note: 'Sem valores. Compare com docs/ROLLBACK.md.'
  };
  console.log(JSON.stringify(report, null, 2));
  return report;
}
