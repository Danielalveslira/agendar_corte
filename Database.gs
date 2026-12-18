/**
 * Database.gs — Acesso ao Google Sheets, migração segura de colunas e operações em lote.
 */

const DB = (function () {
  const SCHEMA = {
    USERS: [
      'user_id',
      'name',
      'email',
      'phone',
      'password_hash',
      'photo_url',
      'address',
      'slug',
      'status',
      'created_at',
      'updated_at',
      'specialty',
      'maps_url',
      'role', 'session_version', 'establishment_id', 'establishment_owner', 'invite_hash', 'invite_target', 'invite_expires', 'booking_visible', 'bio', 'cep', 'street', 'address_number', 'address_complement', 'neighborhood', 'city', 'state', 'photo_file_id', 'profile_version', 'legacy_address',
      'platform_role', 'approval_status', 'approval_at', 'approval_note', 'commercial_cohort', 'commercial_hold', 'tv_key_hash', 'tv_key_issued_at',
      'birth_date', 'ibge_city_code', 'email_verified', 'tv_config_json'
    ],
    BUSINESS_HOURS: [
      'id',
      'user_id',
      'weekday',
      'start_time',
      'end_time',
      'break_start',
      'break_end',
      'appointment_duration',
      'buffer_minutes',
      'enabled'
    ],
    SCHEDULE_EXCEPTIONS: [
      'id',
      'user_id',
      'date',
      'type',
      'start_time',
      'end_time',
      'description',
      'created_at'
    ],
    APPOINTMENTS: [
      'appointment_id',
      'user_id',
      'customer_name',
      'customer_phone',
      'appointment_date',
      'start_time',
      'end_time',
      'status',
      'confirmation_token',
      'created_at',
      'updated_at',
      'client_user_id', 'request_id', 'last_request_id', 'service_id', 'service_name', 'operation_ids', 'last_operation', 'service_price', 'status_changed_at', 'status_changed_by', 'status_reason', 'expired_at', 'expired_from_status', 'service_category_id', 'service_category_name', 'completed_at', 'rescheduled_at', 'payment_state', 'ad_campaign_id',
      // Outbox de notificações (v27): intenções de e-mail gravadas na MESMA escrita da linha do atendimento; removidas após virarem item da fila.
      'notify_journal',
      // Diário de vagas liberadas (v28): gravado na MESMA escrita do cancelamento/remarcação; o processador da lista de espera o consome e o esvazia.
      'waitlist_journal'
    ],
    SERVICES: ['id', 'user_id', 'name', 'duration', 'enabled', 'price', 'sort_order', 'updated_at', 'archived', 'category_id', 'audience'],
    SERVICE_CATEGORIES: ['id','user_id','name','created_at'],
    PAYMENTS: ['id','user_id','appointment_id','amount','method','date','created_at','recorded_by'],
    PLATFORM_CONTRACTS: ['id','user_id','kind','status','plan','modality','start_date','end_date','amount_cents','payment_id','created_at','created_by','reversed_by'],
    PLATFORM_PAYMENTS: ['id','user_id','contract_id','kind','amount_cents','method','paid_date','reference','note','related_payment_id','created_at','created_by','product_type','product_id'],
    ADMIN_AUDIT: ['id','operation_id','actor_id','target_id','action','before_state','after_state','reason','result','created_at'],
    ADMIN_OPERATIONS: ['id','actor_id','target_id','action','payload_json','before_json','status','stage','result_json','created_at','updated_at'],
    PLATFORM_SNAPSHOTS: ['id','date','clients','professionals','published','paying','pending','expired','created_at'],
    REVIEWS: ['id','appointment_id','user_id','client_user_id','technical','expectation','service','environment','hygiene','punctuality','value','comment','comment_status','review_status','created_at','updated_at','comment_public_opt_in'],
    REVIEW_CHANGES: ['id','review_id','actor_id','action','before_json','after_json','reason','created_at'],
    AD_PLANS: ['id','name','duration_days','price_cents','enabled','max_active','spaces','rules','created_at','updated_at'],
    AD_CAMPAIGNS: ['id','user_id','plan_id','plan_name','duration_days','price_cents','status','payment_status','approval_status','start_date','end_date','payment_id','request_id','created_at','updated_at','admin_note','spaces'],
    AD_EVENTS: ['id','campaign_id','user_id','client_hash','conversation_hash','type','occurred_at','appointment_id','placement'],
    AI_USAGE_BATCHES: ['id','day','professional_id','model','operation','calls','interactions','failures','input_tokens','output_tokens','cached_tokens','unknown_usage','unknown_cost','cost_microcents','elapsed_ms'],
    CAPACITY_HISTORY: ['id','user_id','date','intervals','captured_at'],
    PROFESSIONAL_SETTINGS: ['user_id', 'min_advance_minutes', 'max_advance_days', 'cancel_min_minutes', 'reschedule_min_minutes'],
    // Comunicados do superadmin (v25). body is the last column so projections of the other columns never read it.
    ANNOUNCEMENTS: ['id','title','summary','type','audience_type','status','starts_at','ends_at','published_at','closed_at','closed_by','cta_label','cta_url','supersedes_id','target_count','created_by','created_at','updated_at','body'],
    ANNOUNCEMENT_TARGETS: ['id','announcement_id','user_id','created_at'],
    ANNOUNCEMENT_READS: ['id','announcement_id','user_id','read_at'],
    // Fila persistente de e-mails transacionais (v27). Sem corpo de e-mail, e-mail do destinatário, telefone ou credenciais.
    NOTIFICATION_QUEUE: ['notification_id','event_key','appointment_id','recipient_user_id','type','event_revision','event_at','event_payload_json','status','phase','priority','attempts','scheduled_at','next_attempt_at','expires_at','lease_id','processing_until','created_at','updated_at','sent_at','last_error'],
    // Lista de espera (v28): NÃO é agendamento; não bloqueia horário. user_id = profissional (escopo). Sem e-mail/telefone do cliente.
    WAITLIST: ['id','client_user_id','status','user_id','service_id','service_name','date_start','date_end','period','created_at','updated_at','last_notified_at','notify_count','closed_reason','closed_at','fulfilled_appointment_id','fulfilled_after_notice','request_id'],
    // Fidelidade (v28): uma linha por revisão do programa; eventos são o livro-razão; recompensas guardam o snapshot das regras.
    LOYALTY_PROGRAMS: ['id','user_id','revision','status','target','discount_percent','validity_days','services_json','active_since','created_at','created_by','operation_id'],
    LOYALTY_EVENTS: ['id','user_id','client_user_id','type','cycle','program_revision','appointment_id','reward_id','delta','reason','operation_id','created_at'],
    LOYALTY_REWARDS: ['id','user_id','client_user_id','cycle','program_revision','discount_percent','services_json','origin_appointment_id','issued_at','expires_at','status','redeemed_at','redeemed_appointment_id','original_cents','discount_cents','final_cents','redeemed_by','operation_id','note','notified_at','credit_ids'],
    SETTINGS: [
      'key',
      'value'
    ]
  };

  const DATE_FIELDS = { date: true, appointment_date: true, birth_date: true };
  const TIME_FIELDS = { start_time: true, end_time: true, break_start: true, break_end: true };

  let memoSpreadsheet_ = null;
  let readMemo_ = null;
  let initializedInProcess_ = false;
  let sheetReads_=0;
  let sheetWrites_=0;
  function readCount(){return sheetReads_;}
  function writeCount(){return sheetWrites_;}
  function withReadMemo(handler) {
    if(readMemo_) return handler();
    readMemo_=Object.create(null);
    try {return handler();} finally {readMemo_=null;}
  }
  // Column reads are memoized under 'cols:SHEET:field,field'; any write to SHEET drops them together with the full-sheet entry.
  function invalidateMemo_(name) {if(readMemo_){delete readMemo_[name];const prefix='cols:'+name+':';Object.keys(readMemo_).forEach(key=>{if(key.indexOf(prefix)===0)delete readMemo_[key];});}if(name==='SETTINGS') AppCache.remove(AppCache.keys.settings());}

  function getSpreadsheet() {
    if (memoSpreadsheet_) return memoSpreadsheet_;

    let ss = null;
    try {
      ss = SpreadsheetApp.getActiveSpreadsheet();
    } catch (_) {
      ss = null;
    }

    if (!ss) {
      const props = PropertiesService.getScriptProperties();
      const savedId = props.getProperty('SPREADSHEET_ID');
      if (savedId) {
        try {
          ss = SpreadsheetApp.openById(savedId);
        } catch (_) {
          Utils.throwError('Base de dados indisponível.', 'DATABASE_UNAVAILABLE');
        }
      }
      if (!ss) {
        Utils.throwError('Base de dados não configurada.', 'DATABASE_NOT_CONFIGURED');
      }
    }

    memoSpreadsheet_ = ss;
    return ss;
  }

  function ensureGrid_(sheet, rows, cols) {
    const maxRows=sheet.getMaxRows(),maxCols=sheet.getMaxColumns();
    if(rows>maxRows&&typeof sheet.insertRowsAfter==='function')sheet.insertRowsAfter(maxRows,rows-maxRows);
    if(cols>maxCols&&typeof sheet.insertColumnsAfter==='function')sheet.insertColumnsAfter(maxCols,cols-maxCols);
  }

  const TEXT_SHEETS_ = { ANNOUNCEMENTS: true, ANNOUNCEMENT_TARGETS: true, ANNOUNCEMENT_READS: true };

  function ensureInitialized(force) {
    const cacheKey = AppCache.keys.dbInit();
    if (force === true) {
      initializedInProcess_ = false;
      AppCache.remove(cacheKey);
      AppCache.remove(AppCache.keys.settings());
      try { PropertiesService.getScriptProperties().deleteProperty('DB_SCHEMA_VERIFIED'); } catch (_) {}
    }
    if (!force && initializedInProcess_) return;
    if (!force && AppCache.get(cacheKey) === 'ok') {
      initializedInProcess_ = true;
      return;
    }

    // Lightweight lock-free verification when cache was evicted on an already-verified schema.
    if (!force) {
      try {
        const propsFast = PropertiesService.getScriptProperties();
        if (propsFast.getProperty('AUTH_HMAC_SECRET') && propsFast.getProperty('AD_EVENT_SECRET')) {
          const ssFast = getSpreadsheet();
          const marker = cacheKey + ':' + (typeof ssFast.getId === 'function' ? ssFast.getId() : 'default');
          if (propsFast.getProperty('DB_SCHEMA_VERIFIED') === marker &&
              Object.keys(SCHEMA).every(function (n) { return !!ssFast.getSheetByName(n); })) {
            AppCache.put(cacheKey, 'ok', 21600);
            initializedInProcess_ = true;
            return;
          }
        }
      } catch (fastErr) {
        if (fastErr && fastErr.isAppError) throw fastErr;
      }
    }

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) Utils.throwError('Base ocupada.', 'BUSY');

    try {
      if (!force && AppCache.get(cacheKey) === 'ok') {
        initializedInProcess_ = true;
        return;
      }

      const props=PropertiesService.getScriptProperties();
      if(!props.getProperty('AUTH_HMAC_SECRET')) props.setProperty('AUTH_HMAC_SECRET',Utilities.getUuid()+Utilities.getUuid());
      if(!props.getProperty('AD_EVENT_SECRET'))props.setProperty('AD_EVENT_SECRET',Utilities.getUuid()+Utilities.getUuid());
      const ss = getSpreadsheet();
      const sheetNames = Object.keys(SCHEMA);

      // Pass 1 (read-only): diagnose every existing sheet before touching anything, so an incompatible header never leaves
      // a half-migrated workbook behind. Pass 2 only creates missing sheets and fills empty header cells.
      const existingHeaders = {};
      const incompatible = [];
      for (let i = 0; i < sheetNames.length; i++) {
        const name = sheetNames[i];
        const expectedHeaders = SCHEMA[name];
        const found = ss.getSheetByName(name);
        if (!found) continue;
        const lastCol = Math.max(found.getLastColumn(), expectedHeaders.length);
        ensureGrid_(found,1,lastCol);
        const existing = found.getLastRow() >= 1
          ? found.getRange(1, 1, 1, lastCol).getValues()[0]
          : [];
        existingHeaders[name] = existing;
        for (let c = 0; c < expectedHeaders.length; c++) {
          const actual = String(existing[c] === undefined || existing[c] === null ? '' : existing[c]).trim();
          if (actual && actual !== expectedHeaders[c]) {
            incompatible.push(name + ' (coluna ' + (c + 1) + ': esperado "' + expectedHeaders[c] + '", encontrado "' + actual + '")');
            break;
          }
        }
      }
      if (incompatible.length) {
        throw new Error('Cabeçalho incompatível: ' + incompatible.join('; ') +
          '. Nada foi alterado; corrija o cabeçalho da aba (ou renomeie a aba existente) e execute a inicialização novamente.');
      }

      for (let i = 0; i < sheetNames.length; i++) {
        const name = sheetNames[i];
        const expectedHeaders = SCHEMA[name];
        let sheet = ss.getSheetByName(name);

        if (!sheet) {
          sheet = ss.insertSheet(name);
          ensureGrid_(sheet,1,expectedHeaders.length);
          const headerRange = sheet.getRange(1, 1, 1, expectedHeaders.length);
          headerRange.setNumberFormat('@');
          headerRange.setValues([expectedHeaders]);
          sheetWrites_++;
          sheet.setFrozenRows(1);
          // Free-text announcement data must be stored literally: plain-text cells are never parsed as formulas, dates or numbers.
          if (TEXT_SHEETS_[name]) sheet.getRange(2, 1, Math.max(1, sheet.getMaxRows() - 1), expectedHeaders.length).setNumberFormat('@');
        } else {
          const existing = existingHeaders[name] || [];

          let needsHeaderSync = existing.length < expectedHeaders.length;
          const mergedHeaders = existing.slice();

          for (let c = 0; c < expectedHeaders.length; c++) {
            if (!String(existing[c] || '').trim()) {
              mergedHeaders[c] = expectedHeaders[c];
              needsHeaderSync = true;
            }
          }

          if (needsHeaderSync) {
            const range = sheet.getRange(1, 1, 1, mergedHeaders.length);
            range.setNumberFormat('@');
            range.setValues([mergedHeaders]);
            sheetWrites_++;
            sheet.setFrozenRows(1);
          }
        }
      }

      const settingsRows = readAllInternal_('SETTINGS', 'America/Sao_Paulo');
      if (settingsRows.length === 0) {
        appendRows('SETTINGS', [
          { key: 'timezone', value: 'America/Sao_Paulo' },
          { key: 'max_advance_days', value: '45' },
          { key: 'app_name', value: 'Agenda de Cortes' }
        ]);
      }

      SpreadsheetApp.flush();
      if (typeof ss.getId === 'function') {
        props.setProperty('DB_SCHEMA_VERIFIED', cacheKey + ':' + ss.getId());
      }
      AppCache.put(cacheKey, 'ok', 21600);
      initializedInProcess_ = true;
    } finally {
      lock.releaseLock();
    }
  }

  function rebuildSchema() {
    readMemo_ = null;
    ensureInitialized(true);
    if (typeof AppCache.bumpPlatformVersion === 'function') {
      AppCache.bumpPlatformVersion();
    }
    return { rebuilt: true, sheets: Object.keys(SCHEMA).length, schema_version: AppCache.keys.dbInit() };
  }

  function verifySchemaIntegrity() {
    const ss = getSpreadsheet();
    const sheetNames = Object.keys(SCHEMA);
    const issues = [];
    for (let i = 0; i < sheetNames.length; i++) {
      const name = sheetNames[i];
      const expected = SCHEMA[name];
      const sheet = ss.getSheetByName(name);
      if (!sheet) {
        issues.push({ sheet: name, type: 'missing_sheet', expected_columns: expected.length });
        continue;
      }
      const lastRow = typeof sheet.getLastRow === 'function' ? sheet.getLastRow() : 1;
      const lastCol = typeof sheet.getLastColumn === 'function' ? sheet.getLastColumn() : expected.length;
      if (lastRow < 1 || lastCol < 1) {
        issues.push({ sheet: name, type: 'empty_header', expected_columns: expected.length });
        continue;
      }
      const rawHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h || '').trim(); });
      sheetReads_++;
      const seen = Object.create(null);
      for (let c = 0; c < rawHeaders.length; c++) {
        const h = rawHeaders[c];
        if (!h) continue;
        if (seen[h]) issues.push({ sheet: name, type: 'duplicate_header', column: c + 1, header: h });
        seen[h] = true;
      }
      if (rawHeaders.length < expected.length) {
        issues.push({ sheet: name, type: 'missing_columns', actual: rawHeaders.length, expected: expected.length, missing: expected.slice(rawHeaders.length) });
      }
      const minLen = Math.min(rawHeaders.length, expected.length);
      for (let c = 0; c < minLen; c++) {
        if (rawHeaders[c] !== expected[c]) {
          issues.push({ sheet: name, type: 'header_mismatch', column: c + 1, actual: rawHeaders[c], expected: expected[c] });
        }
      }
    }
    return { valid: issues.length === 0, checked_sheets: sheetNames.length, issues: issues };
  }

  function getSheet_(sheetName) {
    const ss = getSpreadsheet();
    let sheet = ss.getSheetByName(sheetName);
    if (!sheet && SCHEMA[sheetName]) {
      ensureInitialized(true);
      sheet = ss.getSheetByName(sheetName);
    }
    return sheet;
  }

  function normalizeCellValue_(header, rawVal, tz) {
    if (rawVal === null || rawVal === undefined || rawVal === '') {
      return '';
    }
    if (DATE_FIELDS[header]) {
      return Utils.normalizeDateStr(rawVal, tz);
    }
    if (TIME_FIELDS[header]) {
      return Utils.normalizeTimeStr(rawVal, tz);
    }
    if (Object.prototype.toString.call(rawVal) === '[object Date]') {
      return Utilities.formatDate(rawVal, tz, "yyyy-MM-dd'T'HH:mm:ss");
    }
    return String(rawVal);
  }

  function readAllInternal_(sheetName, tz) {
    const ss = getSpreadsheet();
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) return [];

    sheetReads_++;
    const values = sheet.getDataRange().getValues();
    if (!values || values.length <= 1) return [];

    const headers = values[0].map(function (h) { return String(h).trim(); });
    const rows = new Array(values.length - 1);

    for (let r = 1; r < values.length; r++) {
      const rowArr = values[r];
      const obj = {};
      for (let c = 0; c < headers.length; c++) {
        const key = headers[c];
        if (key) {
          obj[key] = normalizeCellValue_(key, rowArr[c], tz);
        }
      }
      rows[r - 1] = obj;
    }

    return rows;
  }

  function readAll(sheetName) {
    const tz = (sheetName === 'SETTINGS') ? 'America/Sao_Paulo' : Utils.getTimezone();
    if(readMemo_&&Object.prototype.hasOwnProperty.call(readMemo_,sheetName)) return readMemo_[sheetName].map(r=>Object.assign({},r));
    const rows=readAllInternal_(sheetName, tz);
    if(readMemo_) readMemo_[sheetName]=rows;
    return rows.map(r=>Object.assign({},r));
  }

  function readByKey(sheetName,keyField,keyValue) {
    const headers=SCHEMA[sheetName];
    if(!headers)return null;
    const keyColumn=headers.indexOf(keyField);
    if(keyColumn<0) return null;
    if(readMemo_&&Object.prototype.hasOwnProperty.call(readMemo_,sheetName)) {
      const found=readMemo_[sheetName].find(row=>row[keyField]===String(keyValue));
      return found?Object.assign({},found):null;
    }
    const sheet=getSheet_(sheetName), lastRow=sheet.getLastRow();
    if(lastRow<=100)return readAll(sheetName).find(row=>row[keyField]===String(keyValue))||null;
    const ids=sheet.getRange(2,keyColumn+1,lastRow-1,1).getValues();sheetReads_++;
    const index=ids.findIndex(row=>String(row[0])===String(keyValue));
    if(index<0)return null;
    const values=sheet.getRange(index+2,1,1,headers.length).getValues()[0];sheetReads_++;
    const tz=Utils.getTimezone(),result={};
    headers.forEach((header,column)=>result[header]=normalizeCellValue_(header,values[column],tz));
    return result;
  }

  function readColumns(sheetName,fields) {
    const headers=SCHEMA[sheetName];
    if(!headers||!fields.length)throw new Error('Leitura inválida: '+sheetName);
    const columns=fields.map(field=>headers.indexOf(field));
    if(columns.some(index=>index<0))throw new Error('Coluna desconhecida: '+sheetName);
    if(readMemo_&&Object.prototype.hasOwnProperty.call(readMemo_,sheetName)) {
      return readMemo_[sheetName].map(row=>Object.fromEntries(fields.map(field=>[field,row[field]])));
    }
    const memoKey='cols:'+sheetName+':'+fields.join(',');
    if(readMemo_&&Object.prototype.hasOwnProperty.call(readMemo_,memoKey)) return readMemo_[memoKey].map(row=>Object.assign({},row));
    const sheet=getSheet_(sheetName),lastRow=sheet.getLastRow();
    if(lastRow<=1)return [];
    let first=Math.min(...columns),last=Math.max(...columns),values=null,base=0;
    // Na mesma requisição, uma leitura anterior da aba cuja faixa de colunas já cobre esta é reaproveitada (sem nova leitura da planilha).
    const spanKey='cols:'+sheetName+':#span',span=readMemo_?readMemo_[spanKey]:null;
    if(span&&span.first<=first&&span.last>=last&&span.rows===lastRow-1){values=span.values;base=span.first;}
    else {
      if(span&&span.rows===lastRow-1){first=Math.min(first,span.first);last=Math.max(last,span.last);}
      values=sheet.getRange(2,first+1,lastRow-1,last-first+1).getValues();sheetReads_++;base=first;
      if(readMemo_)readMemo_[spanKey]={first:first,last:last,values:values,rows:lastRow-1};
    }
    const tz=Utils.getTimezone();
    const rows=values.map(row=>{
      const result=Object.fromEntries(fields.map((field,index)=>[field,normalizeCellValue_(field,row[columns[index]-base],tz)]));
      return result;
    });
    if(readMemo_) readMemo_[memoKey]=rows;
    return rows.map(row=>Object.assign({},row));
  }
  /**
   * Leitura seletiva: lê só as colunas de filtro (faixa contígua), escolhe as linhas e lê INTEIRAS apenas essas (linhas consecutivas em uma só leitura).
   * Abaixo de 100 linhas, na memoização da requisição ou com mais de `limit` acertos (padrão 25) usa a leitura completa. O predicado recebe os campos de `fields`
   * (e, na leitura completa, a linha inteira). Ordem da planilha preservada.
   */
  function readWhere(sheetName,fields,predicate,limit) {
    const headers=SCHEMA[sheetName];
    if(!headers) throw new Error('Leitura inválida: '+sheetName);
    const complete=()=>readAll(sheetName).filter(predicate);
    if(readMemo_&&Object.prototype.hasOwnProperty.call(readMemo_,sheetName)) return complete();
    const sheet=getSheet_(sheetName),lastRow=sheet.getLastRow();
    if(lastRow<=1) return [];
    if(lastRow<=100) return complete();
    const hits=[];
    readColumns(sheetName,fields).forEach((cells,index)=>{ if(predicate(cells)) hits.push(index+2); });
    if(!hits.length) return [];
    if(hits.length>(limit||25)) return complete();
    const groups=[];
    hits.forEach(rowNumber=>{ const last=groups[groups.length-1]; if(last&&last.first+last.count===rowNumber) last.count++; else groups.push({first:rowNumber,count:1}); });
    const tz=Utils.getTimezone(),result=[];
    groups.forEach(group=>{
      const values=sheet.getRange(group.first,1,group.count,headers.length).getValues();sheetReads_++;
      values.forEach(cells=>{ const row={}; headers.forEach((header,column)=>{ row[header]=normalizeCellValue_(header,cells[column],tz); }); result.push(row); });
    });
    return result;
  }
  function readTailPage(sheetName,page,size) {
    const sheet=getSheet_(sheetName),last=sheet.getLastRow();
    const total=Math.max(0,last-1),offset=(page-1)*size;
    if(!total||offset>=total)return {items:[],total};
    if(total<=100){const rows=readAll(sheetName);return {items:rows.slice(Math.max(0,total-offset-size),total-offset).reverse(),total};}
    const headers=sheet.getRange(1,1,1,sheet.getLastColumn()).getValues()[0].map(value=>String(value).trim());sheetReads_++;
    const count=Math.min(size,total-offset),start=last-offset-count+1;
    const values=sheet.getRange(start,1,count,headers.length).getValues();sheetReads_++;
    const timezone=sheetName==='SETTINGS'?'America/Sao_Paulo':Utils.getTimezone();
    return {items:values.reverse().map(cells=>Object.fromEntries(headers.map((header,index)=>
      [header,normalizeCellValue_(header,cells[index],timezone)]))),total};
  }

  function objectToRowArray_(headers, obj) {
    const arr = new Array(headers.length);
    for (let i = 0; i < headers.length; i++) {
      const key = headers[i];
      const val = obj[key];
      const text = val == null ? '' : String(val);
      arr[i] = /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
    }
    return arr;
  }

  function appendRows(sheetName, objectsArray) {
    invalidateMemo_(sheetName);
    if (!objectsArray || objectsArray.length === 0) return;

    const sheet = getSheet_(sheetName);
    const headers = SCHEMA[sheetName];
    const matrix = new Array(objectsArray.length);

    for (let i = 0; i < objectsArray.length; i++) {
      matrix[i] = objectToRowArray_(headers, objectsArray[i]);
    }

    const startRow = sheet.getLastRow() + 1;
    ensureGrid_(sheet,startRow+matrix.length-1,headers.length);
    const range = sheet.getRange(startRow, 1, matrix.length, headers.length);
    range.setNumberFormat('@');
    range.setValues(matrix);
    sheetWrites_++;
    if(sheetName==='SETTINGS') invalidateMemo_('SETTINGS');
  }

  /**
   * Read-modify-write of one row located by key. `guard(currentRow)` (optional) runs on the fresh row and may veto the write:
   * result.status is 'updated', 'missing' (no such key) or 'guard_failed' (row untouched). Callers hold the ScriptLock when
   * the guard protects a lease or a state transition.
   */
  function updateRowGuarded_(sheetName, keyField, keyValue, patchObj, guard) {
    invalidateMemo_(sheetName);
    const sheet = getSpreadsheet().getSheetByName(sheetName);
    const lastRow=sheet.getLastRow();
    if(lastRow<=1)return {status:'missing',row:null};
    const targeted=lastRow>100;
    const values=targeted?null:sheet.getDataRange().getValues();
    if(values)sheetReads_++;
    let headers = targeted?SCHEMA[sheetName]:values[0].map(function (h) { return String(h).trim(); });
    if(!targeted&&SCHEMA[sheetName]&&headers.length<SCHEMA[sheetName].length&&
       headers.every(function(h,idx){return !h||h===SCHEMA[sheetName][idx];})){
      ensureGrid_(sheet,lastRow,SCHEMA[sheetName].length);
      const hdrRange=sheet.getRange(1,1,1,SCHEMA[sheetName].length);
      hdrRange.setNumberFormat('@');
      hdrRange.setValues([SCHEMA[sheetName]]);
      sheetWrites_++;
      headers=SCHEMA[sheetName];
    }
    const keyIdx = headers.indexOf(keyField);
    if (keyIdx === -1) return {status:'missing',row:null};
    const tz = Utils.getTimezone();
    const targetVal = String(keyValue);
    let rowNumber=0,rowValues=null;
    if(targeted){
      const keys=sheet.getRange(2,keyIdx+1,lastRow-1,1).getValues();sheetReads_++;
      const index=keys.findIndex(row=>String(row[0])===targetVal);
      if(index>=0){rowNumber=index+2;rowValues=sheet.getRange(rowNumber,1,1,headers.length).getValues()[0];sheetReads_++;}
    }else{
      for(let r=1;r<values.length;r++)if(String(values[r][keyIdx])===targetVal){rowNumber=r+1;rowValues=values[r];break;}
    }
    if(rowValues){
        const currentObj = {};
        for (let c = 0; c < headers.length; c++) {
          currentObj[headers[c]] = normalizeCellValue_(headers[c], rowValues[c], tz);
        }
        if(guard&&!guard(Object.assign({},currentObj)))return {status:'guard_failed',row:currentObj};
        const updatedObj = Object.assign({}, currentObj, patchObj);
        const rowArr = objectToRowArray_(headers, updatedObj);
        const range = sheet.getRange(rowNumber, 1, 1, headers.length);
        range.setNumberFormat('@');
        range.setValues([rowArr]);
        sheetWrites_++;
        if(sheetName==='SETTINGS') invalidateMemo_('SETTINGS');
        return {status:'updated',row:updatedObj};
    }
    return {status:'missing',row:null};
  }
  function updateRowByKey(sheetName, keyField, keyValue, patchObj) {
    return updateRowGuarded_(sheetName, keyField, keyValue, patchObj, null).row;
  }
  /** Same as updateRowByKey with a veto: returns {status,row}. Never writes when the guard rejects the fresh row. */
  function updateRowByKeyIf(sheetName, keyField, keyValue, patchObj, guard) {
    return updateRowGuarded_(sheetName, keyField, keyValue, patchObj, guard);
  }

  /**
   * Rows from `startRow` (1-based sheet row, header = 1) to the end, each carrying `_row`. One range read: lets a cursor-based
   * consumer skip the already-closed head of an append-only sheet instead of scanning it on every run.
   */
  function readRowsFrom(sheetName, startRow) {
    const headers=SCHEMA[sheetName];
    if(!headers)throw new Error('Leitura inválida: '+sheetName);
    const sheet=getSheet_(sheetName),lastRow=sheet.getLastRow(),first=Math.max(2,Math.floor(Number(startRow)||2));
    if(lastRow<first)return [];
    const values=sheet.getRange(first,1,lastRow-first+1,headers.length).getValues();sheetReads_++;
    const tz=Utils.getTimezone();
    return values.map(function(cells,index){
      const row={_row:first+index};
      headers.forEach(function(header,column){row[header]=normalizeCellValue_(header,cells[column],tz);});
      return row;
    });
  }
  function lastRow(sheetName) {const sheet=getSheet_(sheetName);return sheet?sheet.getLastRow():0;}
  /**
   * Row-position update. The key cell is verified first (positions shift when rows are deleted): when the key is not where the
   * caller remembers it, the row is found by key instead. Same {status,row} contract as updateRowByKeyIf.
   */
  function updateRowAt(sheetName, rowNumber, keyField, keyValue, patchObj, guard) {
    const headers=SCHEMA[sheetName],keyIdx=headers?headers.indexOf(keyField):-1;
    if(keyIdx<0)return {status:'missing',row:null};
    const sheet=getSpreadsheet().getSheetByName(sheetName),row=Math.floor(Number(rowNumber)||0);
    if(sheet&&row>=2&&row<=sheet.getLastRow()){
      const cells=sheet.getRange(row,1,1,headers.length).getValues()[0];sheetReads_++;
      if(String(cells[keyIdx])===String(keyValue)){
        invalidateMemo_(sheetName);
        const tz=Utils.getTimezone(),current={};
        headers.forEach(function(header,column){current[header]=normalizeCellValue_(header,cells[column],tz);});
        if(guard&&!guard(Object.assign({},current)))return {status:'guard_failed',row:current};
        const next=Object.assign({},current,patchObj),range=sheet.getRange(row,1,1,headers.length);
        range.setNumberFormat('@');range.setValues([objectToRowArray_(headers,next)]);sheetWrites_++;
        return {status:'updated',row:next,_row:row};
      }
    }
    return updateRowGuarded_(sheetName,keyField,keyValue,patchObj,guard);
  }
  /** Deletes `count` consecutive rows starting at `firstRow` (never the header). Used only for append-only retention. */
  function deleteRowRange(sheetName, firstRow, count) {
    invalidateMemo_(sheetName);
    const sheet=getSpreadsheet().getSheetByName(sheetName),first=Math.max(2,Math.floor(Number(firstRow)||2)),n=Math.floor(Number(count)||0);
    if(!sheet||n<1||first>sheet.getLastRow())return 0;
    const real=Math.min(n,sheet.getLastRow()-first+1);
    sheet.deleteRows(first,real);sheetWrites_++;return real;
  }

  function updateRowsWhere(sheetName, predicate, patcher) {
    const sheet=getSpreadsheet().getSheetByName(sheetName), headers=SCHEMA[sheetName];
    sheetReads_++;
    const values=sheet.getDataRange().getValues(), tz=Utils.getTimezone();
    const changed=[]; let group=[], start=0;
    function flushGroup() {
      if(!group.length)return;
      const range=sheet.getRange(start,1,group.length,headers.length);
      range.setNumberFormat('@');range.setValues(group);group=[];
      sheetWrites_++;
    }
    for(let i=1;i<values.length;i++) {
      const row={};headers.forEach((h,j)=>{row[h]=normalizeCellValue_(h,values[i][j],tz);});
      if(!predicate(row)){flushGroup();continue;}
      const next=Object.assign({},row,patcher(row));
      if(!group.length)start=i+1;
      group.push(objectToRowArray_(headers,next));changed.push(next);
    }
    flushGroup();invalidateMemo_(sheetName);return changed;
  }

  function replaceUserRows(sheetName, userId, newObjectsArray) {
    invalidateMemo_(sheetName);
    const sheet = getSpreadsheet().getSheetByName(sheetName);
    const headers = SCHEMA[sheetName];
    const objects = newObjectsArray || [];
    const lastRow = sheet.getLastRow();
    const positions = [];
    if(lastRow > 1) {
      const ids = sheet.getRange(2,headers.indexOf('user_id')+1,lastRow-1,1).getValues();
      sheetReads_++;
      for(let i=0;i<ids.length;i++)if(String(ids[i][0])===String(userId))positions.push(i+2);
    }
    const common=Math.min(positions.length,objects.length);
    for(let i=0;i<common;) {
      let end=i+1;
      while(end<common&&positions[end]===positions[end-1]+1)end++;
      const matrix=objects.slice(i,end).map(obj=>objectToRowArray_(headers,obj));
      const range=sheet.getRange(positions[i],1,matrix.length,headers.length);
      range.setNumberFormat('@');range.setValues(matrix);
      sheetWrites_++;
      i=end;
    }
    for(let i=positions.length-1;i>=common;) {
      let start=i;
      while(start>common&&positions[start-1]===positions[start]-1)start--;
      sheet.deleteRows(positions[start],i-start+1);
      sheetWrites_++;
      i=start-1;
    }
    if(objects.length>common)appendRows(sheetName,objects.slice(common));
  }

  function deleteRowByKey(sheetName, keyField, keyValue, ownerUserId) {
    invalidateMemo_(sheetName);
    if (keyValue == null || String(keyValue) === '') return false;
    const ss = getSpreadsheet();
    const sheet = ss.getSheetByName(sheetName);
    const lastRow = sheet.getLastRow();
    if (lastRow <= 1) return false;

    const targetVal = String(keyValue);
    const targetOwner = ownerUserId ? String(ownerUserId) : null;
    const targeted = lastRow > 100;

    if (targeted) {
      const headers = SCHEMA[sheetName];
      const keyIdx = headers ? headers.indexOf(keyField) : -1;
      const userIdx = headers ? headers.indexOf('user_id') : -1;
      if (keyIdx === -1) return false;
      const keys = sheet.getRange(2, keyIdx + 1, lastRow - 1, 1).getValues();
      sheetReads_++;
      const matches = [];
      for (let i = 0; i < keys.length; i++) {
        if (String(keys[i][0]) === targetVal) matches.push(i + 2);
      }
      if (!matches.length) return false;
      if (matches.length > 1) {
        console.warn(JSON.stringify({ event: 'db_duplicate_key', sheet: sheetName, field: keyField }));
        Utils.throwError('Conflito de integridade: chave duplicada detectada.', 'CONFLICT');
      }
      const rowNumber = matches[0];
      // Re-verify the exact row before physical deletion to protect against stale positions.
      const rowValues = sheet.getRange(rowNumber, 1, 1, headers.length).getValues()[0];
      sheetReads_++;
      if (String(rowValues[keyIdx]) !== targetVal) return false;
      if (targetOwner && userIdx !== -1 && String(rowValues[userIdx]) !== targetOwner) {
        Utils.throwError('Acesso negado a este registro.', 'FORBIDDEN');
      }
      sheet.deleteRow(rowNumber);
      sheetWrites_++;
      invalidateMemo_(sheetName);
      if (sheetName === 'SETTINGS') { AppCache.remove(AppCache.keys.settings()); }
      return true;
    }

    sheetReads_++;
    const values = sheet.getDataRange().getValues();
    if (values.length <= 1) return false;

    const headers = values[0].map(function (h) { return String(h).trim(); });
    const keyIdx = headers.indexOf(keyField);
    const userIdx = headers.indexOf('user_id');
    if (keyIdx === -1) return false;

    const matches = [];
    for (let r = 1; r < values.length; r++) {
      if (String(values[r][keyIdx]) === targetVal) matches.push(r);
    }
    if (!matches.length) return false;
    if (matches.length > 1) {
      console.warn(JSON.stringify({ event: 'db_duplicate_key', sheet: sheetName, field: keyField }));
      Utils.throwError('Conflito de integridade: chave duplicada detectada.', 'CONFLICT');
    }
    const matchIdx = matches[0];
    if (targetOwner && userIdx !== -1 && String(values[matchIdx][userIdx]) !== targetOwner) {
      Utils.throwError('Acesso negado a este registro.', 'FORBIDDEN');
    }
    const verifyVal = sheet.getRange ? sheet.getRange(matchIdx + 1, keyIdx + 1, 1, 1).getValues()[0][0] : values[matchIdx][keyIdx];
    if (sheet.getRange) sheetReads_++;
    if (String(verifyVal) !== targetVal) return false;
    sheet.deleteRow(matchIdx + 1);
    sheetWrites_++;
    invalidateMemo_(sheetName);
    if (sheetName === 'SETTINGS') { AppCache.remove(AppCache.keys.settings()); }
    return true;
  }

  function deleteRowsWhere(sheetName,keyField,keyValue) {
    invalidateMemo_(sheetName);
    const sheet=getSpreadsheet().getSheetByName(sheetName),column=SCHEMA[sheetName].indexOf(keyField)+1;
    if(column<1)throw new Error('Coluna desconhecida: '+sheetName);
    const last=sheet.getLastRow();if(last<2)return 0;
    const values=sheet.getRange(2,column,last-1,1).getValues();sheetReads_++;
    const positions=[];
    values.forEach((row,index)=>{if(String(row[0])===String(keyValue))positions.push(index+2);});
    for(let i=positions.length-1;i>=0;){
      let start=i;while(start>0&&positions[start-1]===positions[start]-1)start--;
      sheet.deleteRows(positions[start],i-start+1);sheetWrites_++;i=start-1;
    }
    return positions.length;
  }

  function getSettings() {
    const cached = AppCache.get(AppCache.keys.settings());
    if (cached) return cached;

    const rows = readAllInternal_('SETTINGS', 'America/Sao_Paulo');
    const map = {
      timezone: 'America/Sao_Paulo',
      max_advance_days: '45',
      app_name: 'Agenda de Cortes'
    };

    for (let i = 0; i < rows.length; i++) {
      if (rows[i].key) {
        map[rows[i].key] = rows[i].value;
      }
    }

    AppCache.put(AppCache.keys.settings(), map, 3600);
    return map;
  }

  return {
    SCHEMA: SCHEMA,
    readCount: readCount,
    writeCount: writeCount,
    getSpreadsheet: getSpreadsheet,
    ensureInitialized: ensureInitialized,
    rebuildSchema: rebuildSchema,
    verifySchemaIntegrity: verifySchemaIntegrity,
    readAll: readAll,
    readByKey: readByKey,
    readColumns: readColumns,
    readWhere: readWhere,
    readTailPage: readTailPage,
    withReadMemo: withReadMemo,
    appendRows: appendRows,
    updateRowByKey: updateRowByKey,
    updateRowByKeyIf: updateRowByKeyIf,
    updateRowAt: updateRowAt,
    readRowsFrom: readRowsFrom,
    lastRow: lastRow,
    deleteRowRange: deleteRowRange,
    updateRowsWhere: updateRowsWhere,
    replaceUserRows: replaceUserRows,
    deleteRowByKey: deleteRowByKey,
    deleteRowsWhere: deleteRowsWhere,
    getSettings: getSettings
  };
})();
