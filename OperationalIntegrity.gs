/** Read-only historical integrity and financial reconciliation report. */
const OperationalIntegrity = (()=>{
  /** Receipts whose business record is missing. Shared by the report and by the hold-release guard. */
  function reconciliationCandidates_(payments,contractById,campaignById,userById,operations,reversedPaymentIds){
    const found=[];
    for(const pay of payments){
      if(pay.kind!=='receipt'||reversedPaymentIds.has(pay.id))continue;
      const owner=userById.get(pay.user_id);
      const inferredOpId=String(pay.id||'').replace(/^(?:platform_pay_|adpay_)/,'');
      const op=operations.find(o=>o.id===inferredOpId)||operations.find(o=>o.target_id===pay.user_id&&o.status==='pending')||null;
      if((pay.product_type||'subscription')==='subscription'){
        if(!(pay.contract_id?contractById.get(pay.contract_id):null))
          found.push({issue_type:'payment_without_contract',user_id:pay.user_id,professional_name:owner?.name||'Conta não localizada',payment_id:pay.id,
            contract_id:pay.contract_id||null,current_state:'missing_contract',expected_state:'confirmed',operation_id:op?.id||inferredOpId||null,
            reason:'Pagamento de assinatura persistido sem contratação correspondente em PLATFORM_CONTRACTS.'});
      }else if(pay.product_type==='advertising'){
        const camp=pay.product_id?campaignById.get(pay.product_id):null;
        if(!camp||camp.payment_status!=='confirmed')
          found.push({issue_type:'ad_payment_without_campaign_update',user_id:pay.user_id,professional_name:owner?.name||'Conta não localizada',payment_id:pay.id,
            contract_id:pay.product_id||null,current_state:camp?camp.payment_status:'missing_campaign',expected_state:'confirmed',operation_id:op?.id||null,
            reason:'Pagamento publicitário persistido sem confirmação correspondente na campanha.'});
      }
    }
    return found;
  }
  /** Accounts with an unresolved financial divergence: their commercial hold must not be released automatically. */
  function divergentUserIds(){
    const payments=DB.readColumns('PLATFORM_PAYMENTS',['id','user_id','contract_id','kind','related_payment_id','product_type','product_id'])||[];
    const contracts=DB.readColumns('PLATFORM_CONTRACTS',['id'])||[];
    const campaigns=DB.readColumns('AD_CAMPAIGNS',['id','payment_status'])||[];
    const reversed=new Set(payments.filter(p=>p.kind==='reversal'&&p.related_payment_id).map(p=>p.related_payment_id));
    return new Set(reconciliationCandidates_(payments,new Map(contracts.map(c=>[c.id,c])),new Map(campaigns.map(c=>[c.id,c])),new Map(),[],reversed).map(rec=>rec.user_id));
  }
  function inspect(){
    const today=Utils.todayStr();
    const users=DB.readColumns('USERS',['user_id','name','role','status','slug','approval_status','commercial_hold'])||[];
    const appointments=DB.readColumns('APPOINTMENTS',['appointment_id','appointment_date','end_time','status'])||[];
    const campaigns=DB.readColumns('AD_CAMPAIGNS',['id','user_id','status','start_date','end_date','payment_status','approval_status','payment_id'])||[];
    const contracts=DB.readColumns('PLATFORM_CONTRACTS',['id','user_id','kind','status','start_date','end_date','amount_cents','payment_id'])||[];
    const payments=DB.readColumns('PLATFORM_PAYMENTS',['id','user_id','contract_id','kind','amount_cents','paid_date','related_payment_id','product_type','product_id'])||[];
    const operations=DB.readColumns('ADMIN_OPERATIONS',['id','target_id','action','status','stage','created_at'])||[];
    const props=PropertiesService.getScriptProperties().getProperties();
    const issues=[],reconciliation=[];
    function issue(type,id,current,proposed,reason,review){
      issues.push({type,id,current,proposed,reason,manual_review:!!review});
    }
    const schemaReport=typeof DB.verifySchemaIntegrity==='function'?DB.verifySchemaIntegrity():null;
    if(schemaReport&&!schemaReport.valid){
      for(const item of schemaReport.issues){
        issue('schema_header_issue',item.sheet,item,'Validar cabeçalho da planilha com DB.SCHEMA antes de gravar.','Cabeçalho ausente ou divergente.',true);
      }
    }
    const checkDuplicates=(list,keyName,label)=>{
      const seen=new Set();
      for(const row of list){
        const k=String(row[keyName]||'');if(!k)continue;
        if(seen.has(k))issue('duplicate_primary_key',label+':'+k,{key:k},'Revisar registros duplicados manualmente.','Identificador duplicado em '+label+'.',true);
        seen.add(k);
      }
    };
    checkDuplicates(users,'user_id','USERS');
    checkDuplicates(contracts,'id','PLATFORM_CONTRACTS');
    checkDuplicates(payments,'id','PLATFORM_PAYMENTS');
    checkDuplicates(operations,'id','ADMIN_OPERATIONS');
    checkDuplicates(campaigns,'id','AD_CAMPAIGNS');

    const userById=new Map(users.map(u=>[u.user_id,u]));
    const contractById=new Map(contracts.map(c=>[c.id,c]));
    const campaignById=new Map(campaigns.map(c=>[c.id,c]));
    const reversedPaymentIds=new Set(payments.filter(p=>p.kind==='reversal'&&p.related_payment_id).map(p=>p.related_payment_id));
    const receiptIds=new Set(payments.filter(p=>p.kind==='receipt').map(p=>p.id));

    for(const row of users)if(!['client','professional'].includes(row.role))
      issue('invalid_role',row.user_id,{role:row.role,status:row.status,slug:row.slug},
        'Preservar sem privilégios até validar a identidade e o histórico.','Papel ausente ou inválido.',true);
    for(const row of appointments)if(['scheduled','confirmed'].includes(row.status)&&
      /^\d{4}-\d{2}-\d{2}$/.test(row.appointment_date)&&row.appointment_date<today)
      issue('past_open_appointment',row.appointment_id,{date:row.appointment_date,end:row.end_time,status:row.status},
        'expired','Dia do atendimento passou sem conclusão confirmada.',false);
    for(const row of campaigns)if(['active','scheduled'].includes(row.status)&&!Advertising.validVigency(row))
      issue('invalid_campaign_vigency',row.id,{status:row.status,start:row.start_date,end:row.end_date,
        payment:row.payment_status,approval:row.approval_status},'Suspender divulgação e revisar contrato.',
        'Datas ausentes, inválidas ou fora de ordem.',true);
    for(const row of contracts){
      if(['confirmed','exempt','trial'].includes(row.status)&&row.kind!=='exemption'&&
        (!/^\d{4}-\d{2}-\d{2}$/.test(row.start_date)||(row.end_date&&(!/^\d{4}-\d{2}-\d{2}$/.test(row.end_date)||row.end_date<row.start_date))))
        issue('invalid_contract_vigency',row.id,{status:row.status,start:row.start_date,end:row.end_date},
          'Revisar documentos e operação original.','Vigência contratual inválida.',true);
      if(row.kind==='paid'&&row.status==='confirmed'&&(!row.payment_id||!receiptIds.has(row.payment_id))){
        issue('contract_without_payment',row.id,{user_id:row.user_id,payment_id:row.payment_id},
          'Auditar origem da contratação paga sem recibo correspondente.','Contratação paga sem registro em PLATFORM_PAYMENTS.',true);
      }
    }
    for(const rec of reconciliationCandidates_(payments,contractById,campaignById,userById,operations,reversedPaymentIds)){
      reconciliation.push(rec);
      issue(rec.issue_type,rec.payment_id,rec,rec.issue_type==='payment_without_contract'
        ?'Executar reconciliação assistida vinculando a operação original.':'Reconciliar campanha publicitária.',rec.reason,true);
    }
    for(const row of operations)if(row.status==='pending')
      issue('pending_operation',row.id,{status:row.status,stage:row.stage,action:row.action,target_id:row.target_id},
        'Executar reconciliação existente após revisão.','Operação administrativa interrompida.',true);
    const pendingAi=Object.keys(props).filter(key=>key.startsWith('AI_USAGE_')).length;
    const counts={};for(const row of issues)counts[row.type]=(counts[row.type]||0)+1;
    return {generated_at:Utils.nowIso(),mode:'read_only',schema:schemaReport,counts,pending_ai_batches:pendingAi,
      reconciliation_candidates:reconciliation,
      issues,requires_manual_review:issues.filter(row=>row.manual_review).length,
      recovery:'Faça backup da planilha antes de qualquer correção em dados reais.'};
  }
  return {inspect,divergentUserIds,reconciliationCandidates_};
})();

function diagnosticarIntegridadeOperacional_(){DB.ensureInitialized();return OperationalIntegrity.inspect();}
