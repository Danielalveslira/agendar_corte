/** Administrative audit is append-only through this service. */
const AdminAudit = (()=>{
  function record(action,actorId,targetId,beforeState,afterState,reason,result,operationId) {
    const row={id:Utils.generateId('aud'),operation_id:String(operationId||''),actor_id:String(actorId||''),target_id:String(targetId||''),
      action:String(action||'').slice(0,60),before_state:JSON.stringify(beforeState||{}).slice(0,3000),
      after_state:JSON.stringify(afterState||{}).slice(0,3000),reason:String(reason||'').slice(0,500),
      result:String(result||'success').slice(0,40),created_at:Utils.nowIso()};
    DB.appendRows('ADMIN_AUDIT',[row]);
    return row.id;
  }
  const LABELS={ad_plan_saved:'Modalidade salva',save_ad_plan:'Modalidade salva',
    commercial_activation:'Política comercial ativada',ads_activation:'Publicidade ativada',
    settings:'Configurações comerciais alteradas',ai_operations_config:'Configurações de IA alteradas',
    review_publish_comment:'Comentário republicado',review_reconcile_public:'Comentários antigos reconciliados',review_hide_comment:'Comentário ocultado',
    review_invalidate:'Avaliação invalidada',review_restore:'Avaliação restaurada',
    confirm_payment:'Pagamento confirmado',confirm_and_approve:'Pagamento e aprovação confirmados',
    renew:'Assinatura renovada',exempt:'Isenção concedida',reverse:'Pagamento estornado',
    suspend_contract:'Contrato suspenso',end_contract:'Contratação encerrada',
    approve:'Cadastro aprovado',reject:'Cadastro reprovado',request_corrections:'Correção solicitada',
    registration_resubmitted:'Cadastro reenviado pelo profissional',
    suspend:'Profissional suspenso',reactivate:'Profissional reativado',block:'Conta bloqueada',
    unblock:'Conta desbloqueada',archive:'Conta arquivada',remove:'Conta removida',
    ad_confirm:'Pagamento publicitário confirmado',ad_approve:'Campanha aprovada',ad_reject:'Campanha rejeitada',
    ad_suspend:'Campanha suspensa',ad_reactivate:'Campanha reativada',ad_cancel:'Campanha cancelada',ad_end:'Campanha encerrada',
    ad_reverse:'Pagamento publicitário estornado',grant_trial:'Período gratuito concedido',
    reserve_promotion:'Oferta de lançamento reservada',
    announcement_save:'Comunicado salvo como rascunho',announcement_publish:'Comunicado publicado ou programado',
    announcement_close:'Comunicado encerrado',
    engagement_config:'Módulos de lista de espera e fidelidade alterados',loyalty_program_saved:'Programa de fidelidade salvo',loyalty_correction:'Crédito de fidelidade corrigido',
    notifications_config:'Notificações por e-mail alteradas',notifications_reprocess:'Notificação reprocessada',notifications_test:'E-mail de teste enviado',
    admin_login:'Entrada do administrador',admin_login_recovery:'Entrada com código de recuperação',admin_login_failed:'Falha no código de segurança',
    admin_reauth:'Senha confirmada para operação sensível',admin_reauth_failed:'Senha incorreta na confirmação',admin_logout:'Saída do administrador'};
  /** Categoria de uma ação para filtros e linha do tempo (anúncio e avaliação antes de contrato/pagamento, que são palavras mais gerais). */
  function category(action){
    const a=String(action||'');
    if(/^ad_|^ads_|^save_ad_|^ad_plan/.test(a))return 'advertising';
    if(/^review_/.test(a))return 'review';
    if(/^(engagement_|loyalty_)/.test(a))return 'engagement';
    if(/payment|renew|exempt|reverse|contract|trial|promotion|commercial|^settings$/.test(a))return 'commercial';
    if(/^(approve|reject|request_corrections|suspend|reactivate|block|unblock|archive|remove|registration_resubmitted)$/.test(a))return 'account';
    return 'other';
  }
  /** Auditoria de UM alvo (conta/recurso), sem janela global: lê as colunas leves de ADMIN_AUDIT uma vez, filtra pelo alvo e pagina com ordem estável
   * (data + id). Sem os JSON de antes/depois (não saem na lista). raw:true devolve todos os eventos do alvo para a linha do tempo unificada. */
  function forTarget(targetId,filters){
    const f=filters&&typeof filters==='object'&&!Array.isArray(filters)?filters:{};
    if(typeof targetId!=='string'||!targetId||targetId.length>100)Utils.throwError('Alvo inválido.','INVALID_INPUT');
    const size=f.raw?100000:Number(f.limit)===50?50:Math.min(50,Math.max(1,Math.floor(Number(f.limit)||20)));
    const current=Math.max(1,Math.min(100000,Math.floor(Number(f.page)||1)));
    const type=f.raw?'':String(f.type||'');
    const rows=DB.readColumns('ADMIN_AUDIT',['id','operation_id','actor_id','target_id','action','reason','result','created_at'])
      .filter(row=>row.target_id===targetId&&(!type||category(row.action)===type))
      .sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||String(b.id).localeCompare(String(a.id)));
    const items=rows.slice((current-1)*size,current*size).map(row=>Object.assign({},row,{action_label:LABELS[row.action]||String(row.action||'').replace(/_/g,' ')}));
    return {items,page:current,total:rows.length,pages:Math.max(1,Math.ceil(rows.length/size))};
  }
  function list(filters,limit) {
    const f=typeof filters==='object'&&filters&&!Array.isArray(filters)?filters:{page:filters};
    const size=Math.min(50,Math.max(1,Math.floor(Number(limit)||20)));
    const current=Math.max(1,Math.min(100000,Math.floor(Number(f.page)||1)));
    const start=f.start?Validation.validateDateStr(f.start,'Início'):'';
    const end=f.end?Validation.validateDateStr(f.end,'Fim'):'';
    if(start&&end&&end<start)Utils.throwError('Período inválido.','INVALID_DATE');
    const targetFilter=String(f.target_id||'').trim().slice(0,100),action=String(f.action||'').trim().slice(0,60),resultFilter=String(f.result||'').trim().slice(0,40);
    const query=String(f.query||'').trim().toLocaleLowerCase('pt-BR').slice(0,100);
    const byId=new Map(DB.readColumns('USERS',['user_id','name']).map(user=>[user.user_id,user.name]));
    const stateName=value=>{try{return JSON.parse(value||'{}').name||'';}catch(_){return '';}};
    const decorate=row=>Object.assign({},row,{actor_name:byId.get(row.actor_id)||'Administrador',
      target_name:byId.get(row.target_id)||stateName(row.after_state)||stateName(row.before_state)||'Plataforma',
      action_label:LABELS[row.action]||row.action.replace(/_/g,' ')});
    if(resultFilter==='pending'){
      const pending=DB.readColumns('ADMIN_OPERATIONS',['id','actor_id','target_id','action','status','stage','created_at'])
        .filter(row=>row.status==='pending'&&(!start||row.created_at.slice(0,10)>=start)&&
          (!end||row.created_at.slice(0,10)<=end)&&(!action||row.action===action)&&
          (!query||[row.action,LABELS[row.action],byId.get(row.actor_id),byId.get(row.target_id)]
            .some(value=>String(value||'').toLocaleLowerCase('pt-BR').includes(query))))
        .sort((a,b)=>b.created_at.localeCompare(a.created_at));
      const items=pending.slice((current-1)*size,current*size).map(row=>decorate({
        id:row.id,operation_id:row.id,actor_id:row.actor_id,target_id:row.target_id,
        action:row.action,result:'pending',reason:'Reconciliação pendente',created_at:row.created_at,
        stage:row.stage}));
      return {items,page:current,total:pending.length,pages:Math.max(1,Math.ceil(pending.length/size))};
    }
    const match=row=>(!start||row.created_at.slice(0,10)>=start)&&(!end||row.created_at.slice(0,10)<=end)&&
      (!action||row.action===action)&&(!resultFilter||row.result===resultFilter)&&(!targetFilter||row.target_id===targetFilter)&&
      (!query||[row.action,LABELS[row.action],row.reason,byId.get(row.actor_id),byId.get(row.target_id)]
        .some(value=>String(value||'').toLocaleLowerCase('pt-BR').includes(query)));
    if(!start&&!end&&!action&&!resultFilter&&!query&&!targetFilter){
      const page=DB.readTailPage('ADMIN_AUDIT',current,size);
      return {items:page.items.map(decorate),page:current,total:page.total,pages:Math.max(1,Math.ceil(page.total/size))};
    }
    let total=0,items=[];
    for(let chunk=1;;chunk++){
      const part=DB.readTailPage('ADMIN_AUDIT',chunk,100);
      if(!part.items.length)break;
      for(const row of part.items){if(!match(row))continue;
        if(total>=(current-1)*size&&items.length<size)items.push(decorate(row));total++;}
      if(chunk*100>=part.total)break;
    }
    return {items,page:current,total,pages:Math.max(1,Math.ceil(total/size))};
  }
  return {record,list,forTarget,category,labelOf:action=>LABELS[action]||String(action||'').replace(/_/g,' ')};
})();
