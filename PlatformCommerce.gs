/** Manual commercial operations with idempotent journal and fail-closed hold. */
const PlatformCommerce = (()=>{
  const ACTIONS=new Set(['confirm_payment','confirm_and_approve','renew','exempt','reverse','approve','reject',
    'request_corrections','suspend','reactivate','block','unblock','archive','remove','review_legacy','suspend_contract','end_contract','settings',
    'ad_create_direct','ad_confirm','ad_approve','ad_reject','ad_suspend','ad_reactivate','ad_cancel','ad_end','ad_reverse',
    'save_ad_plan','grant_trial','reserve_promotion','announcement_save','announcement_publish','announcement_close']);
  const isAnnouncement=action=>String(action).startsWith('announcement_');
  // Operations that target a platform resource (settings, ad plan, announcement) instead of an account.
  const isGlobal=action=>action==='settings'||action==='save_ad_plan'||isAnnouncement(action);
  const ALLOWED_CORRECTION_FIELDS=['name','specialty','phone','address','bio','photo','services','hours'];
  const today=()=>Utils.todayStr(Utils.getTimezone());
  const readCols=(sheet,cols)=>typeof DB.readColumns==='function'?DB.readColumns(sheet,cols):DB.readAll(sheet);
  function reason(value,required){
    const text=Validation.sanitizeText(value||'',500);
    if(required&&text.length<5)Utils.throwError('Informe o motivo da operação.','INVALID_INPUT');
    return text;
  }
  function date(value,label,optional){return !value&&optional?'':Validation.validateDateStr(value,label);}
  function paymentInput(payload){
    const amount=Number(payload.amount_cents);
    if(!Number.isSafeInteger(amount)||amount<=0||amount>100000000000)Utils.throwError('Valor inválido em centavos.','INVALID_INPUT');
    const method=String(payload.method||'');
    if(!['pix','cash','transfer','card','other'].includes(method))Utils.throwError('Forma de pagamento inválida.','INVALID_INPUT');
    const start=date(payload.start_date||today(),'Início'),end=date(payload.end_date,'Fim',true);
    if(!end||end<start||Date.parse(end+'T00:00:00Z')-Date.parse(start+'T00:00:00Z')>31*86400000)
      Utils.throwError('Informe uma vigência de até um mês.','INVALID_DATE');
    const paid=date(payload.paid_date||today(),'Pagamento');
    if(paid>today())Utils.throwError('Pagamento futuro não pode ser confirmado.','INVALID_DATE');
    const modality=String(payload.modality||'');
    if(!['period','recurring','one_time'].includes(modality))Utils.throwError('Modalidade inválida.','INVALID_INPUT');
    return {amount_cents:amount,method,start_date:start,end_date:end,paid_date:paid,modality,
      plan:Validation.sanitizeText(payload.plan||'',80),reference:Validation.sanitizeText(payload.reference||'',120),
      note:Validation.sanitizeText(payload.note||'',500)};
  }
  function clean(action,payload){
    const p=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload:{};
    if(isAnnouncement(action))return Announcements.clean(action,p);
    if(action==='save_ad_plan'){
      const id=Validation.requireString(p.id,'modalidade',3,80),name=Validation.sanitizeText(p.name||'',80);
      if(!/^[A-Za-z0-9_-]{3,80}$/.test(id))Utils.throwError('Identificador de modalidade inválido.','INVALID_INPUT');
      const duration=Number(p.duration_days),price=Number(p.price_cents),limit=Number(p.max_active??1);
      const spaces=String(p.spaces||'assistant');
      if(name.length<3||!Number.isInteger(duration)||duration<2||duration>3650||
        !Number.isSafeInteger(price)||price<1||price>100000000000||
        !Number.isInteger(limit)||limit<0||limit>10000||
        !['assistant','catalog','assistant,catalog'].includes(spaces)||
        ![true,false,'true','false'].includes(p.enabled))Utils.throwError('Modalidade inválida.','INVALID_INPUT');
      return {id,name,duration_days:duration,price_cents:price,max_active:limit,spaces,
        enabled:p.enabled===true||p.enabled==='true',rules:Validation.sanitizeText(p.rules||'',500),creating:p.creating===true};
    }
    if(action==='ad_create_direct'){
      const plan_id=Validation.requireString(p.plan_id,'modalidade',3,80);
      if(!/^[A-Za-z0-9_-]{3,80}$/.test(plan_id))Utils.throwError('Modalidade inválida.','INVALID_INPUT');
      const method=String(p.method||'');
      if(!['pix','cash','transfer','card','other'].includes(method))Utils.throwError('Forma de pagamento inválida.','INVALID_INPUT');
      const paid_date=date(p.paid_date||today(),'Pagamento');
      if(paid_date>today())Utils.throwError('Pagamento futuro não pode ser confirmado.','INVALID_DATE');
      const start_date=date(p.start_date||today(),'Início');
      const end_date=date(p.end_date,'Fim',true);
      if(end_date&&end_date<=start_date)Utils.throwError('A data final precisa ser posterior ao início.','INVALID_DATE');
      const rawAmount=p.amount_cents;
      const amount_cents=rawAmount===''||rawAmount==null?null:Number(rawAmount);
      if(amount_cents!==null&&(!Number.isSafeInteger(amount_cents)||amount_cents<=0||amount_cents>100000000000))
        Utils.throwError('Valor inválido em centavos.','INVALID_INPUT');
      return {plan_id,method,paid_date,start_date,end_date,amount_cents,
        reference:Validation.sanitizeText(p.reference||'',120),
        note:Validation.sanitizeText(p.note||'',500)};
    }
    if(action.startsWith('ad_')){
      const campaign_id=Validation.requireString(p.campaign_id,'campanha',3,100);
      if(action==='ad_confirm'){
        const method=String(p.method||'');if(!['pix','cash','transfer','card','other'].includes(method))Utils.throwError('Forma inválida.','INVALID_INPUT');
        const paid_date=date(p.paid_date||today(),'Pagamento');if(paid_date>today())Utils.throwError('Data futura.','INVALID_INPUT');
        return {campaign_id,method,paid_date,reference:Validation.sanitizeText(p.reference||'',120)};
      }
      return {campaign_id,start_date:action==='ad_approve'?date(p.start_date||today(),'Início'):'',reason:reason(p.reason,['ad_reject','ad_suspend','ad_cancel','ad_end','ad_reverse'].includes(action))};
    }
    if(['confirm_payment','confirm_and_approve','renew'].includes(action))return paymentInput(p);
    if(action==='exempt'){
      const start=date(p.start_date||today(),'Início'),end=date(p.end_date,'Fim',true);
      if(end&&end<start)Utils.throwError('Fim anterior ao início.','INVALID_DATE');
      return {start_date:start,end_date:end,plan:Validation.sanitizeText(p.plan||'',80),reason:reason(p.reason,true)};
    }
    if(action==='reverse')return {payment_id:Validation.requireString(p.payment_id,'pagamento',3,100),reason:reason(p.reason,true)};
    if(action==='suspend_contract'||action==='end_contract')return {contract_id:Validation.requireString(p.contract_id,'contratação',3,100),reason:reason(p.reason,true)};
    if(action==='request_corrections'){
      const rawFields=Array.isArray(p.fields)?p.fields:typeof p.fields==='string'&&p.fields.trim()?p.fields.split(','):[];
      const fields=[...new Set(rawFields.map(f=>String(f||'').trim()).filter(f=>ALLOWED_CORRECTION_FIELDS.includes(f)))];
      return {reason:reason(p.reason,true),fields};
    }
    if(['suspend','block','archive','reject'].includes(action))return {reason:reason(p.reason,true)};
    if(action==='review_legacy'){
      if(!['pending','correction_requested','resubmitted','approved','rejected','suspended'].includes(p.approval_status))Utils.throwError('Aprovação inválida.','INVALID_INPUT');
      return {approval_status:p.approval_status,reason:reason(p.reason,false)};
    }
    if(action==='settings'){
      const current=settings();
      const readFlag=(value,fallback)=>{
        if(value===undefined)return fallback;
        if(value===true||value==='true')return true;
        if(value===false||value==='false')return false;
        Utils.throwError('Controle de publicidade inválido.','INVALID_INPUT');
      };
      const adSales=readFlag(p.ad_sales_enabled,current.ad_sales_enabled);
      const adServing=readFlag(p.ad_serving_enabled,current.ad_serving_enabled);
      const value=Number(p.default_amount_cents),duration=Number(p.default_duration_days),grace=Number(p.grace_days),warning=Number(p.warning_days),
        attribution=Number(p.ad_attribution_days||7),frequency=Number(p.ad_frequency_per_day||2),prior=Number(p.recommend_prior_weight||8);
      const trialDays=Number(p.trial_days??7),promoPrice=Number(p.promo_price_cents??3999),
        promoMonths=Number(p.promo_months??3),promoLimit=Number(p.promo_limit??10);
      const regularRaw=p.regular_amount_cents,regular=regularRaw===''||regularRaw==null?null:Number(regularRaw);
      if(!Number.isSafeInteger(value)||value<0||value>100000000000||!Number.isInteger(duration)||duration<0||duration>3650||
        !Number.isInteger(grace)||grace<0||grace>90||!Number.isInteger(warning)||warning<0||warning>90||
        !Number.isInteger(attribution)||attribution<1||attribution>30||!Number.isInteger(frequency)||frequency<1||frequency>10||
        !Number.isInteger(prior)||prior<1||prior>100||!Number.isInteger(trialDays)||trialDays<1||trialDays>90||
        !Number.isSafeInteger(promoPrice)||promoPrice<1||!Number.isInteger(promoMonths)||promoMonths<1||promoMonths>12||
        !Number.isInteger(promoLimit)||promoLimit<1||promoLimit>1000||
        (regular!==null&&(!Number.isSafeInteger(regular)||regular<1)))Utils.throwError('Configuração comercial inválida.','INVALID_INPUT');
      if((p.promo_enabled===true||p.promo_enabled==='true')&&(regular===null||promoPrice>=regular))
        Utils.throwError('Para habilitar a oferta, defina a mensalidade regular e um valor promocional menor que ela.','INVALID_INPUT');
      const modality=p.modality===undefined?current.modality:p.modality;
      if(!['period','recurring','one_time'].includes(modality))Utils.throwError('Modalidade inválida.','INVALID_INPUT');
      const rawWa=p.platform_whatsapp===undefined?current.platform_whatsapp:String(p.platform_whatsapp||'').trim();
      const platformWhatsapp=rawWa
        ?(typeof Validation.brazilPhone==='function'?Validation.brazilPhone(rawWa):Validation.sanitizeText(rawWa,24))
        :'';
      return {default_amount_cents:value,default_duration_days:duration,grace_days:grace,warning_days:warning,
        ad_attribution_days:attribution,ad_frequency_per_day:frequency,recommend_prior_weight:prior,
        ad_sales_enabled:adSales,ad_serving_enabled:adServing,
        ad_serving_reason:Validation.sanitizeText(p.ad_serving_reason||'',500),
        trial_days:trialDays,promo_price_cents:promoPrice,promo_months:promoMonths,promo_limit:promoLimit,
        promo_enabled:p.promo_enabled===true||p.promo_enabled==='true',regular_amount_cents:regular,
        trial_enabled:readFlag(p.trial_enabled,current.trial_enabled),pix_receiver_name:Validation.sanitizeText(p.pix_receiver_name===undefined?current.pix_receiver_name:p.pix_receiver_name||'',80),
        modality,instructions:Validation.sanitizeText(p.instructions||'',1000),
        pix_key:Validation.sanitizeText(p.pix_key||'',140),
        platform_whatsapp:platformWhatsapp,
        pending_message:Validation.sanitizeText(p.pending_message||'',500),
        renewal_rules:Validation.sanitizeText(p.renewal_rules||'',500)};
    }
    return {reason:reason(p.reason,false)};
  }
  function state(user){return user?{account:user.status,approval:user.approval_status||'',cohort:user.commercial_cohort||'',hold:user.commercial_hold||''}:{};}
  /** Short one-way fingerprint: proves a payment-sensitive value CHANGED in the audit trail without storing it. */
  const fingerprint_=value=>{const text=String(value||'');return text?Security.digest('settings-fp:'+text).slice(0,8):'';};
  function auditState(action,user,payload){
    if(isAnnouncement(action))return Announcements.auditState_(payload);
    if(action==='save_ad_plan'){
      const plan=DB.readByKey('AD_PLANS','id',payload.id);
      return plan?{id:plan.id,name:plan.name,duration_days:plan.duration_days,price_cents:plan.price_cents,
        enabled:plan.enabled,max_active:plan.max_active,spaces:plan.spaces}:{};
    }
    if(action==='settings'){const value=settings();return {default_amount_cents:value.default_amount_cents,
      default_duration_days:value.default_duration_days,grace_days:value.grace_days,warning_days:value.warning_days,
      ad_attribution_days:value.ad_attribution_days,ad_frequency_per_day:value.ad_frequency_per_day,
      recommend_prior_weight:value.recommend_prior_weight,modality:value.modality,has_pix_key:!!value.pix_key,pix_key_fingerprint:fingerprint_(value.pix_key),instructions_fingerprint:fingerprint_(value.instructions),
      has_platform_whatsapp:!!value.platform_whatsapp,platform_whatsapp_fingerprint:fingerprint_(value.platform_whatsapp),
      ad_sales_enabled:value.ad_sales_enabled,ad_serving_enabled:value.ad_serving_enabled};}
    const base=state(user);
    if(action.startsWith('ad_')){const cid=action==='ad_create_direct'?(payload.campaign_id||''):payload.campaign_id;
      const campaign=cid?DB.readByKey('AD_CAMPAIGNS','id',cid):null;
      base.campaign=campaign?{id:campaign.id,status:campaign.status,payment_status:campaign.payment_status,approval_status:campaign.approval_status,
        start_date:campaign.start_date,end_date:campaign.end_date,payment_id:campaign.payment_id}:null;}
    return base;
  }
  function rowById(table,id){return DB.readByKey(table,'id',id);}
  function appendOnce(table,id,row){if(!rowById(table,id))DB.appendRows(table,[row]);}
  function setUser(user,patch){return DB.updateRowByKey('USERS','user_id',user.user_id,patch);}
  function ready(user){return CommercialPolicy.profileReady(user,CommercialPolicy.context([user],true));}
  function promotionFor(userId,contracts){return contracts.find(c=>c.user_id===userId&&c.kind==='promotion'&&c.status==='reserved')||null;}
  function promotionCycles(offer,contracts){return contracts.filter(c=>c.user_id===offer.user_id&&c.kind==='paid'&&
    String(c.plan||'').startsWith('promo:'+offer.id+':')&&c.status!=='reversed').length;}
  function assertTarget(action,user,admin){
    if(isGlobal(action))return;
    if(!user)Utils.throwError('Conta não encontrada.','NOT_FOUND');
    if(user.user_id===admin.user_id||user.platform_role==='superadmin')Utils.throwError('A conta do superadmin é protegida.','FORBIDDEN');
    if(['approve','reject','request_corrections','suspend','reactivate','confirm_payment','confirm_and_approve','renew',
      'exempt','reverse','suspend_contract','end_contract','review_legacy','grant_trial','reserve_promotion'].includes(action)||action.startsWith('ad_')){
      if(user.role!=='professional')Utils.throwError('Ação restrita a profissionais.','INVALID_INPUT');
    }
  }
  function preflight(action,user,payload){
    if(isAnnouncement(action))return Announcements.preflight_(action,payload);
    if(action==='settings'&&settings().ad_serving_enabled&&!payload.ad_serving_enabled&&
      payload.ad_serving_reason.trim().length<10)
      Utils.throwError('Justifique a suspensão da divulgação.','INVALID_INPUT');
    if(action==='save_ad_plan'){
      const existing=DB.readByKey('AD_PLANS','id',payload.id);
      if(payload.creating&&existing||!payload.creating&&!existing)Utils.throwError('Modalidade alterada. Atualize a lista.','CONFLICT');
      return;
    }
    if(['approve','confirm_payment','confirm_and_approve','renew','exempt','reactivate',
      'ad_create_direct','ad_confirm','ad_approve','ad_reactivate'].includes(action)&&user.status!=='active')
      Utils.throwError('Ative a conta antes desta operação.','INVALID_STATE');
    if(action==='grant_trial'){
      if(!settings().trial_enabled)Utils.throwError('Período gratuito desabilitado.','INVALID_STATE');
      if(user.status!=='active'||!['pending','correction_requested','resubmitted','approved'].includes(user.approval_status)||!ready(user))
        Utils.throwError('Conta ou cadastro indisponível para período gratuito.','INVALID_STATE');
      if(readCols('PLATFORM_CONTRACTS',['user_id','kind']).some(c=>c.user_id===user.user_id&&c.kind==='trial'))
        Utils.throwError('Período gratuito já concedido.','INVALID_STATE');
      return;
    }
    if(action==='reserve_promotion'){
      const cfg=settings();
      if(!cfg.promo_enabled||user.status!=='active'||user.approval_status!=='approved'||!ready(user))
        Utils.throwError('Oferta indisponível para esta conta.','INVALID_STATE');
      const contracts=readCols('PLATFORM_CONTRACTS',['user_id','kind']),reserved=contracts.filter(c=>c.kind==='promotion');
      if(reserved.some(c=>c.user_id===user.user_id))Utils.throwError('Oferta já concedida.','INVALID_STATE');
      if(new Set(reserved.map(c=>c.user_id)).size>=cfg.promo_limit)Utils.throwError('Todas as vagas promocionais foram utilizadas.','LIMIT');
      const users=new Map(readCols('USERS',['user_id','email','phone']).map(u=>[u.user_id,u]));
      if(reserved.some(c=>{const old=users.get(c.user_id);return old&&c.user_id!==user.user_id&&
        (old.email&&old.email===user.email||old.phone&&user.phone&&old.phone===user.phone);} ))
        Utils.throwError('Oferta já vinculada a este contato.','INVALID_STATE');
      return;
    }
    if(action==='ad_create_direct'){
      if(typeof Advertising!=='undefined'&&typeof Advertising.active==='function'&&!Advertising.active())
        Utils.throwError('Ative o módulo de publicidade antes de registrar campanhas.','ADS_INACTIVE');
      if(!CommercialPolicy.eligible(user))
        Utils.throwError('Profissional precisa estar aprovado, publicado e com assinatura vigente para impulsionamento.','NOT_ELIGIBLE');
      const plan=DB.readByKey('AD_PLANS','id',payload.plan_id);
      if(!plan||Advertising.flag(plan.enabled)!==true||!Advertising.validPlan(plan))
        Utils.throwError('Modalidade de publicidade indisponível ou inválida.','NOT_FOUND');
      const expectedPrice=Number(plan.price_cents);
      if(payload.amount_cents!==null&&payload.amount_cents!==expectedPrice)
        Utils.throwError('O valor informado difere do preço configurado da modalidade.','PRICE_CHANGED');
      const end=payload.end_date||Utils.addDays(payload.start_date,Number(plan.duration_days)-1);
      if(!Advertising.validVigency({start_date:payload.start_date,end_date:end})||end<today())
        Utils.throwError('Vigência da campanha inválida.','INVALID_DATE');
      if(Number(plan.max_active)>0){
        const activeCount=DB.readAll('AD_CAMPAIGNS').filter(c=>c.user_id===user.user_id&&c.plan_id===plan.id&&
          ['scheduled','active'].includes(typeof Advertising.effectiveStatus==='function'?Advertising.effectiveStatus(c):c.status)).length;
        if(activeCount>=Number(plan.max_active))
          Utils.throwError('Este profissional já possui uma campanha ativa ou agendada nesta modalidade.','LIMIT');
      }
      return;
    }
    if(action.startsWith('ad_')){
      const campaign=DB.readByKey('AD_CAMPAIGNS','id',payload.campaign_id);
      if(!campaign||campaign.user_id!==user.user_id)Utils.throwError('Campanha não encontrada.','NOT_FOUND');
      const state=campaign.status;
      if(action==='ad_confirm'&&(state!=='payment_pending'||campaign.payment_status!=='pending'||campaign.payment_id))Utils.throwError('Pagamento já processado.','INVALID_STATE');
      if(action==='ad_approve'&&(state!=='approval_pending'||campaign.payment_status!=='confirmed'||!campaign.payment_id||
        !DB.readByKey('PLATFORM_PAYMENTS','id',campaign.payment_id)))Utils.throwError('Pagamento não confirmado.','INVALID_STATE');
      if(['ad_approve','ad_reactivate'].includes(action)&&!CommercialPolicy.eligible(user))
        Utils.throwError('Profissional indisponível para divulgação.','NOT_ELIGIBLE');
      if(action==='ad_approve'){
        const start=campaign.start_date||payload.start_date;
        const end=campaign.end_date||Utils.addDays(start,Number(campaign.duration_days)-1);
        if(!Advertising.validVigency({start_date:start,end_date:end}))
          Utils.throwError('Vigência da campanha inválida.','INVALID_DATE');
      }
      if(action==='ad_reactivate'&&(state!=='suspended'||campaign.payment_status!=='confirmed'||campaign.approval_status!=='approved'||
        !Advertising.validVigency(campaign)||campaign.end_date<today()))Utils.throwError('Campanha não pode ser reativada.','INVALID_STATE');
      if(action==='ad_reverse'){
        // The only advertising reversal flow: it records (never executes) the refund of exactly this campaign's own receipt.
        if(campaign.payment_status!=='confirmed'||!campaign.payment_id||
          readCols('PLATFORM_PAYMENTS',['kind','related_payment_id']).some(row=>row.kind==='reversal'&&row.related_payment_id===campaign.payment_id))
          Utils.throwError('Pagamento já estornado ou inexistente.','INVALID_STATE');
        const receipt=rowById('PLATFORM_PAYMENTS',campaign.payment_id);
        if(!receipt||receipt.kind!=='receipt'||receipt.user_id!==user.user_id||receipt.product_type!=='advertising'||receipt.product_id!==campaign.id)
          Utils.throwError('O pagamento não pertence a esta campanha.','INVALID_STATE');
      }
    if(action==='ad_reject'&&!['payment_pending','approval_pending'].includes(state))
        Utils.throwError('Campanha não pode ser reprovada.','INVALID_STATE');
      if(action==='ad_suspend'&&(!['scheduled','active'].includes(state)||!Advertising.validVigency(campaign)||campaign.end_date<today()))
        Utils.throwError('Campanha não pode ser suspensa.','INVALID_STATE');
      if((action==='ad_cancel'||action==='ad_end')&&(!['payment_pending','approval_pending','scheduled','active','suspended'].includes(state)||
        campaign.end_date&&campaign.end_date<today()))
        Utils.throwError('Campanha já encerrada.','INVALID_STATE');
      return;
    }
    if(['confirm_payment','confirm_and_approve','renew'].includes(action)){
      const contracts=DB.readAll('PLATFORM_CONTRACTS').filter(c=>c.user_id===user.user_id);
      const hasPaidHistory=contracts.some(c=>c.kind==='paid'&&['confirmed','ended','suspended'].includes(c.status));
      const hasActivePaid=contracts.some(c=>c.kind==='paid'&&c.status==='confirmed'&&(!c.end_date||c.end_date>=today()));
      if(action==='renew'&&!hasPaidHistory)Utils.throwError('Não há contratação paga para renovar.','INVALID_STATE');
      if(action!=='renew'&&hasActivePaid)Utils.throwError('Utilize a renovação para uma contratação existente.','INVALID_STATE');
      if(contracts.some(c=>c.kind==='paid'&&['confirmed','suspended'].includes(c.status)&&
        (!c.end_date||!payload.start_date||c.start_date<=payload.end_date&&payload.start_date<=c.end_date)))
        Utils.throwError('Já existe uma vigência paga sobreposta.','CONFLICT');
      const offer=promotionFor(user.user_id,contracts);
      if(offer){
        const cycles=promotionCycles(offer,contracts),max=Number(String(offer.plan).split(':')[1]);
        const expected=cycles<max?Number(offer.amount_cents):settings().regular_amount_cents;
        if(expected===null)Utils.throwError('Preço regular ainda não configurado.','INVALID_STATE');
        if(payload.amount_cents!==expected)Utils.throwError('Valor diferente da oferta contratada.','PRICE_CHANGED');
        if(!payload.end_date||Date.parse(payload.end_date+'T00:00:00Z')-Date.parse(payload.start_date+'T00:00:00Z')>31*86400000)
          Utils.throwError('Informe a vigência de um mês.','INVALID_DATE');
      }else{
        const regular=settings().regular_amount_cents;
        if(regular===null)Utils.throwError('Preço regular ainda não configurado.','INVALID_STATE');
        if(payload.amount_cents!==regular)
          Utils.throwError('Valor diferente da assinatura configurada.','PRICE_CHANGED');
      }
    }
    const approval=user?.approval_status||'pending',account=user?.status;
    if(action==='approve'&&!['pending','correction_requested','resubmitted','rejected'].includes(approval)||
      action==='confirm_and_approve'&&!['pending','correction_requested','resubmitted','rejected'].includes(approval)||
      action==='reject'&&!['pending','correction_requested','resubmitted'].includes(approval)||
      action==='request_corrections'&&!['pending','correction_requested','resubmitted'].includes(approval)||
      action==='suspend'&&approval!=='approved'||
      action==='reactivate'&&approval!=='suspended'||
      action==='block'&&account!=='active'||
      action==='unblock'&&account!=='blocked'||
      action==='archive'&&!['active','blocked'].includes(account)||
      action==='remove'&&account!=='archived')
      Utils.throwError('Ação incompatível com a situação atual.','INVALID_STATE');
    if(action==='approve'&&(!user.name||!user.email||!user.phone))Utils.throwError('Dados básicos do profissional incompletos para aprovação.','INVALID_STATE');
    if(action==='confirm_and_approve'&&(!user.name||!user.email||!user.phone))Utils.throwError('Cadastro básico incompleto.','INVALID_STATE');
    if(action==='suspend_contract'||action==='end_contract'){
      const contract=rowById('PLATFORM_CONTRACTS',payload.contract_id);
      if(!contract||contract.user_id!==user.user_id)Utils.throwError('Contratação não encontrada.','NOT_FOUND');
      if(action==='suspend_contract'&&!['confirmed','trial','exempt'].includes(contract.status))
        Utils.throwError('Apenas contratações ativas podem ser suspensas.','INVALID_STATE');
      if(action==='end_contract'&&!['confirmed','trial','exempt','suspended'].includes(contract.status))
        Utils.throwError('Contratação já encerrada ou estornada.','INVALID_STATE');
    }
    if(action==='review_legacy'&&user.commercial_cohort==='new')Utils.throwError('Cadastro novo não pertence à migração.','INVALID_INPUT');
    if(action==='remove'){
      const id=user.user_id;
      if(user.photo_file_id)Utils.throwError('Conta possui foto. Arquive e remova a foto antes.','HAS_HISTORY');
      if(readCols('APPOINTMENTS',['user_id','client_user_id']).some(r=>r.user_id===id||r.client_user_id===id)||
        readCols('PAYMENTS',['user_id']).some(r=>r.user_id===id)||readCols('PLATFORM_PAYMENTS',['user_id']).some(r=>r.user_id===id)||
        readCols('PLATFORM_CONTRACTS',['user_id']).some(r=>r.user_id===id)||readCols('ADMIN_AUDIT',['target_id']).some(r=>r.target_id===id)||
        readCols('REVIEWS',['user_id','client_user_id']).some(r=>r.user_id===id||r.client_user_id===id)||readCols('AD_CAMPAIGNS',['user_id']).some(r=>r.user_id===id)||
        readCols('AD_EVENTS',['user_id']).some(r=>r.user_id===id))
        Utils.throwError('Conta possui histórico. Utilize arquivamento.','HAS_HISTORY');
    }
    if(action==='reverse'){
      const payment=rowById('PLATFORM_PAYMENTS',payload.payment_id);
      if(!payment||payment.user_id!==user.user_id||payment.kind!=='receipt')Utils.throwError('Pagamento não encontrado.','NOT_FOUND');
      // Advertising receipts are reversed only through ad_reverse, which also closes the campaign.
      if((payment.product_type||'subscription')!=='subscription'||!payment.contract_id)Utils.throwError('Estorne pagamentos de publicidade pela campanha.','INVALID_STATE');
      if(readCols('PLATFORM_PAYMENTS',['kind','related_payment_id']).some(row=>row.kind==='reversal'&&row.related_payment_id===payment.id))Utils.throwError('Pagamento já estornado.','PAYMENT_REVERSED');
    }
  }
  function applyPayment(action,user,payload,opId,actorId){
    const contractId='contract_'+opId,paymentId='platform_pay_'+opId;
    const existing=rowById('PLATFORM_CONTRACTS',contractId);
    const contracts=existing?[]:DB.readAll('PLATFORM_CONTRACTS').filter(c=>c.user_id===user.user_id);
    const offer=existing?null:promotionFor(user.user_id,contracts);
    const cycle=offer?promotionCycles(offer,contracts)+1:0;
    const max=offer?Number(String(offer.plan).split(':')[1]):0;
    const plan=existing?existing.plan:offer?(cycle<=max?'promo:'+offer.id+':'+cycle:'regular:'+offer.id):payload.plan;
    appendOnce('PLATFORM_PAYMENTS',paymentId,{id:paymentId,user_id:user.user_id,contract_id:contractId,kind:'receipt',
      amount_cents:String(payload.amount_cents),method:payload.method,paid_date:payload.paid_date,reference:payload.reference,
      note:payload.note,related_payment_id:'',created_at:Utils.nowIso(),created_by:actorId,product_type:'subscription',product_id:contractId});
    appendOnce('PLATFORM_CONTRACTS',contractId,{id:contractId,user_id:user.user_id,kind:'paid',status:'confirmed',
      plan,modality:payload.modality,start_date:payload.start_date,end_date:payload.end_date,
      amount_cents:String(payload.amount_cents),payment_id:paymentId,created_at:Utils.nowIso(),created_by:actorId,reversed_by:''});
    if(action==='confirm_and_approve')setUser(user,{approval_status:'approved',approval_at:Utils.nowIso()});
    return {contract_id:contractId,payment_id:paymentId};
  }
  function apply(action,user,payload,opId,actorId){
    const now=Utils.nowIso();
    if(action==='save_ad_plan')return Advertising.writePlanLocked_(payload);
    if(isAnnouncement(action))return Announcements.apply_(action,payload,opId,actorId);
    if(action==='grant_trial'){
      const id='trial_'+opId,days=payload.trial_days,start=payload.start_date;
      appendOnce('PLATFORM_CONTRACTS',id,{id,user_id:user.user_id,kind:'trial',status:'trial',plan:'Período gratuito',
        modality:'one_time',start_date:start,end_date:Utils.addDays(start,days-1),amount_cents:'0',payment_id:'',
        created_at:now,created_by:actorId,reversed_by:''});
      const saved=rowById('PLATFORM_CONTRACTS',id);
      return {contract_id:id,days:Number((Date.parse(saved.end_date+'T00:00:00Z')-Date.parse(saved.start_date+'T00:00:00Z'))/86400000)+1,
        start_date:saved.start_date,end_date:saved.end_date};
    }
    if(action==='reserve_promotion'){
      const id='promo_'+opId;
      appendOnce('PLATFORM_CONTRACTS',id,{id,user_id:user.user_id,kind:'promotion',status:'reserved',
        plan:'launch:'+payload.promo_months,modality:'recurring',start_date:payload.start_date,end_date:'',
        amount_cents:String(payload.promo_price_cents),payment_id:'',created_at:now,created_by:actorId,reversed_by:''});
      const saved=rowById('PLATFORM_CONTRACTS',id);
      return {contract_id:id,price_cents:Number(saved.amount_cents),paid_months:Number(String(saved.plan).split(':')[1])};
    }
    if(action==='ad_create_direct'){
      const campaignId=payload.campaign_id||('adcamp_'+opId);
      const paymentId='adpay_'+campaignId;
      const status=payload.start_date>today()?'scheduled':'active';
      appendOnce('PLATFORM_PAYMENTS',paymentId,{
        id:paymentId,user_id:user.user_id,contract_id:'',kind:'receipt',
        amount_cents:String(payload.amount_cents),method:payload.method,paid_date:payload.paid_date,
        reference:payload.reference||'',note:payload.note||'',related_payment_id:'',
        created_at:now,created_by:actorId,product_type:'advertising',product_id:campaignId
      });
      appendOnce('AD_CAMPAIGNS',campaignId,{
        id:campaignId,user_id:user.user_id,plan_id:payload.plan_id,plan_name:payload.plan_name||'Impulsionamento',
        duration_days:String(payload.duration_days),price_cents:String(payload.amount_cents),
        spaces:payload.spaces||'assistant,catalog',status,payment_status:'confirmed',approval_status:'approved',
        start_date:payload.start_date,end_date:payload.end_date,payment_id:paymentId,request_id:opId,
        created_at:now,updated_at:now,admin_note:payload.note||''
      });
      return {campaign_id:campaignId,payment_id:paymentId,status,start_date:payload.start_date,end_date:payload.end_date};
    }
    if(action.startsWith('ad_')){
      const campaign=DB.readByKey('AD_CAMPAIGNS','id',payload.campaign_id);
      if(!campaign||campaign.user_id!==user.user_id)Utils.throwError('Campanha não encontrada.','NOT_FOUND');
      const patch={updated_at:now,admin_note:payload.reason||campaign.admin_note||''};
      if(action==='ad_confirm'){
        const id='adpay_'+campaign.id;
        appendOnce('PLATFORM_PAYMENTS',id,{id,user_id:user.user_id,contract_id:'',kind:'receipt',amount_cents:campaign.price_cents,
          method:payload.method,paid_date:payload.paid_date,reference:payload.reference,note:'',related_payment_id:'',
          created_at:now,created_by:actorId,product_type:'advertising',product_id:campaign.id});
        Object.assign(patch,{payment_status:'confirmed',payment_id:id,status:'approval_pending'});
      }else if(action==='ad_approve'){
        const start=campaign.start_date||payload.start_date;
        const end=campaign.end_date||Utils.addDays(start,Number(campaign.duration_days)-1);
        if(!Advertising.validVigency({start_date:start,end_date:end}))
          Utils.throwError('Vigência da campanha inválida.','INVALID_DATE');
        Object.assign(patch,{approval_status:'approved',start_date:start,end_date:end,
          status:start>today()?'scheduled':'active'});
      }else if(action==='ad_reject')Object.assign(patch,{approval_status:'rejected',status:'rejected'});
      else if(action==='ad_suspend')patch.status='suspended';
      else if(action==='ad_reactivate'){
        if(!Advertising.validVigency(campaign)||campaign.end_date<today())
          Utils.throwError('Campanha não pode ser reativada.','INVALID_STATE');
        patch.status=campaign.start_date>today()?'scheduled':'active';
      }
      else if(action==='ad_cancel')patch.status='cancelled';
      else if(action==='ad_end'){
        patch.status='ended';
        if(!campaign.end_date||campaign.end_date>=today())patch.end_date=Utils.addDays(today(),-1);
      }
      else if(action==='ad_reverse'){
        const original=DB.readByKey('PLATFORM_PAYMENTS','id',campaign.payment_id),id='adrefund_'+opId;
        if(!original)Utils.throwError('Pagamento não encontrado.','NOT_FOUND');
        appendOnce('PLATFORM_PAYMENTS',id,{id,user_id:user.user_id,contract_id:'',kind:'reversal',amount_cents:original.amount_cents,
          method:original.method,paid_date:today(),reference:'',note:payload.reason,related_payment_id:original.id,
          created_at:now,created_by:actorId,product_type:'advertising',product_id:campaign.id});
        Object.assign(patch,{payment_status:'reversed',status:'cancelled'});
      }
      DB.updateRowByKey('AD_CAMPAIGNS','id',campaign.id,patch);return {campaign_id:campaign.id,status:patch.status||campaign.status};
    }
    if(['confirm_payment','confirm_and_approve','renew'].includes(action))return applyPayment(action,user,payload,opId,actorId);
    if(action==='exempt'){
      const id='contract_'+opId;
      appendOnce('PLATFORM_CONTRACTS',id,{id,user_id:user.user_id,kind:'exemption',status:'exempt',plan:payload.plan,
        modality:'one_time',start_date:payload.start_date,end_date:payload.end_date,amount_cents:'0',payment_id:'',
        created_at:now,created_by:actorId,reversed_by:''});
      return {contract_id:id};
    }
    if(action==='reverse'){
      const original=rowById('PLATFORM_PAYMENTS',payload.payment_id),id='platform_pay_'+opId;
      appendOnce('PLATFORM_PAYMENTS',id,{id,user_id:user.user_id,contract_id:original.contract_id,kind:'reversal',
        amount_cents:original.amount_cents,method:original.method,paid_date:today(),reference:'',note:payload.reason,
        related_payment_id:original.id,created_at:now,created_by:actorId,product_type:'subscription',product_id:original.contract_id});
      DB.updateRowByKey('PLATFORM_CONTRACTS','id',original.contract_id,{status:'reversed',reversed_by:id});
      return {reversal_id:id};
    }
    if(action==='suspend_contract'){
      const contract=rowById('PLATFORM_CONTRACTS',payload.contract_id);
      if(!contract||contract.user_id!==user.user_id)Utils.throwError('Contratação não encontrada.','NOT_FOUND');
      DB.updateRowByKey('PLATFORM_CONTRACTS','id',contract.id,{status:'suspended'});return {contract_id:contract.id,status:'suspended'};
    }
    if(action==='end_contract'){
      const contract=rowById('PLATFORM_CONTRACTS',payload.contract_id);
      if(!contract||contract.user_id!==user.user_id)Utils.throwError('Contratação não encontrada.','NOT_FOUND');
      const endDate=contract.end_date&&contract.end_date<today()?contract.end_date:today();
      DB.updateRowByKey('PLATFORM_CONTRACTS','id',contract.id,{status:'ended',end_date:endDate});
      return {contract_id:contract.id,status:'ended',end_date:endDate};
    }
    if(action==='settings'){
      const row={key:'commercial_settings_v1',value:JSON.stringify(payload)};
      if(!DB.updateRowByKey('SETTINGS','key',row.key,row))DB.appendRows('SETTINGS',[row]);
      return {saved:true};
    }
    if(action==='remove'){
      if(!user)return {removed:true};
      for(const table of ['BUSINESS_HOURS','SCHEDULE_EXCEPTIONS','SERVICES','SERVICE_CATEGORIES','CAPACITY_HISTORY','PROFESSIONAL_SETTINGS'])
        DB.deleteRowsWhere(table,'user_id',user.user_id);
      DB.deleteRowByKey('USERS','user_id',user.user_id);
      if(user.role==='professional')AppCache.invalidateUserProfile(user.user_id,user.slug,user.slug); // a TV deste profissional deixa de funcionar na hora
      return {removed:true};
    }
    const patch={updated_at:now};
    if(action==='approve'||action==='reactivate'){patch.approval_status='approved';patch.approval_at=now;if(action==='approve')patch.approval_note='';}
    if(action==='reject'){patch.approval_status='rejected';patch.approval_at=now;patch.approval_note=payload.reason;}
    if(action==='request_corrections'){
      const fieldLabels={name:'Nome profissional',specialty:'Especialidade',phone:'Telefone comercial',address:'Endereço/Localização',bio:'Apresentação',photo:'Foto de perfil',services:'Serviços e preços',hours:'Horários de funcionamento'};
      const prefix=Array.isArray(payload.fields)&&payload.fields.length
        ?'[Campos: '+payload.fields.map(f=>fieldLabels[f]||f).join(', ')+'] '
        :'';
      patch.approval_status='correction_requested';
      patch.approval_at=now;
      patch.approval_note=(prefix+payload.reason).slice(0,500);
    }
    if(action==='suspend'){patch.approval_status='suspended';patch.approval_at=now;patch.approval_note=payload.reason;}
    if(action==='block'||action==='archive'){patch.status=action==='block'?'blocked':'archived';patch.session_version=Utilities.getUuid();}
    if(action==='unblock')patch.status='active';
    if(action==='review_legacy'){patch.commercial_cohort='reviewed';patch.approval_status=payload.approval_status;patch.approval_note=payload.reason;}
    setUser(user,patch);
    return {account:patch.status||user.status,approval:patch.approval_status||user.approval_status||'',approval_note:patch.approval_note!==undefined?patch.approval_note:(user.approval_note||'')};
  }
  function releaseHold(targetId){
    const target=Users.findById(targetId,true);
    if(target&&target.commercial_hold==='true')DB.updateRowByKey('USERS','user_id',targetId,{commercial_hold:'false'});
    if(target){AppCache.invalidateUserProfile(targetId,target.slug,target.slug);AppCache.invalidateUserSchedule(targetId);}
  }
  /**
   * E-mails comerciais do profissional (fila existente, tipos desligados por padrão). Chamado só depois de a operação estar confirmada
   * e gravada, com o ScriptLock ainda retido; não envia nada e nunca falha a operação. Uma aprovação com pagamento gera UM e-mail
   * (confirm_and_approve), não dois. A chave do evento é determinística (tipo + operação/contrato/pagamento): repetir não duplica.
   */
  function notifyCommercial_(action,user,result,operationId){
    try{
      if(!user||user.role!=='professional'||typeof Notifications==='undefined'||typeof Notifications.enqueueCommercial!=='function')return;
      const lockHeld={locked:true};
      if(action==='approve')Notifications.enqueueCommercial('pro_approved',user.user_id,'approval:'+operationId,{paid:false},lockHeld);
      else if(action==='confirm_and_approve')Notifications.enqueueCommercial('pro_approved',user.user_id,'approval:'+operationId,{paid:true},lockHeld);
      else if(action==='confirm_payment'||action==='renew')Notifications.enqueueCommercial('payment_confirmed',user.user_id,result.payment_id,{},lockHeld);
      else if(action==='reserve_promotion')Notifications.enqueueCommercial('promo_granted',user.user_id,result.contract_id,{reg:cents_(settings().regular_amount_cents)||0},lockHeld);
      else if(action==='grant_trial')Notifications.enqueueCommercial('trial_started',user.user_id,result.contract_id,{},lockHeld);
    }catch(_){}
  }
  const cents_=value=>{const n=Number(value);return Number.isSafeInteger(n)&&n>0?n:null;};
  function run(token,adminToken,operationId,action,targetId,input){
    const startedAt=Date.now();
    const readsBefore=typeof DB.readCount==='function'?DB.readCount():0;
    const writesBefore=typeof DB.writeCount==='function'?DB.writeCount():0;
    let stageReached='auth';
    const actor=AdminAuth.requireAdmin(token,adminToken,true);
    if(!ACTIONS.has(action)||typeof operationId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(operationId))Utils.throwError('Operação inválida.','INVALID_INPUT');
    stageReached='clean';
    const payload=clean(action,input);
    Security.limit('admin_mutation',actor.user_id,30,60,2000);
    const lock=LockService.getScriptLock();if(!lock.tryLock(10000))Utils.throwError('Sistema ocupado.','BUSY');
    try {
      const admin=AdminAuth.requireAdmin(token,adminToken,true);
      let journal=rowById('ADMIN_OPERATIONS',operationId);
      if(['grant_trial','reserve_promotion'].includes(action)){
        const snapshot=journal?JSON.parse(journal.payload_json):settings();
        if(action==='grant_trial')Object.assign(payload,{trial_days:snapshot.trial_days,
          start_date:journal?snapshot.start_date:today()});
        else Object.assign(payload,{promo_price_cents:snapshot.promo_price_cents,promo_months:snapshot.promo_months,
          start_date:journal?snapshot.start_date:today()});
      }
      if(action==='ad_create_direct'){
        if(journal){
          const snap=JSON.parse(journal.payload_json);
          Object.assign(payload,{campaign_id:snap.campaign_id,plan_name:snap.plan_name,duration_days:snap.duration_days,
            amount_cents:snap.amount_cents,spaces:snap.spaces,end_date:snap.end_date});
        }else{
          const plan=DB.readByKey('AD_PLANS','id',payload.plan_id);
          if(plan){
            const durationDays=Number(plan.duration_days);
            const endDate=payload.end_date||Utils.addDays(payload.start_date,durationDays-1);
            const computedDays=Math.max(2,Math.round((Date.parse(endDate+'T00:00:00Z')-Date.parse(payload.start_date+'T00:00:00Z'))/86400000)+1);
            Object.assign(payload,{
              campaign_id:'adcamp_'+operationId,
              plan_name:plan.name,
              duration_days:payload.end_date?computedDays:durationDays,
              amount_cents:payload.amount_cents===null?Number(plan.price_cents):payload.amount_cents,
              spaces:plan.spaces||'assistant,catalog',
              end_date:endDate
            });
          }
        }
      }
      const serialized=JSON.stringify(payload);
      if(journal){
        if(journal.actor_id!==admin.user_id||journal.target_id!==String(targetId||'')||journal.action!==action||journal.payload_json!==serialized)Utils.throwError('Identificador de operação reutilizado.','REQUEST_USED');
        if(journal.status==='committed'){
          return JSON.parse(journal.result_json||'{}');
        }
      }
      if(!journal&&readCols('ADMIN_OPERATIONS',['target_id','status']).some(row=>row.status==='pending'&&row.target_id===String(targetId||'')))
        Utils.throwError('Existe uma operação pendente para esta conta. Execute a reconciliação.','OPERATION_PENDING');
      const user=isGlobal(action)?null:Users.findById(targetId,true);
      stageReached='preflight';
      if(!(journal&&action==='remove'&&!user))assertTarget(action,user,admin);
      if(!journal)preflight(action,user,payload);
      const before=auditState(action,user,payload);
      const resumed=!!journal;
      // One durable point before any business effect: hold (fail-closed) and journal intent are flushed together.
      // The order of the writes is what matters for recovery; a hold without journal is released by reconcilePending_.
      if(user&&user.role==='professional'&&user.commercial_hold!=='true'){setUser(user,{commercial_hold:'true'});user.commercial_hold='true';}
      if(!journal){
        journal={id:operationId,actor_id:admin.user_id,target_id:String(targetId||''),action,payload_json:serialized,before_json:JSON.stringify(before),
          status:'pending',stage:'held',result_json:'',created_at:Utils.nowIso(),updated_at:Utils.nowIso()};
        DB.appendRows('ADMIN_OPERATIONS',[journal]);
      }else if(journal.stage==='intent')DB.updateRowByKey('ADMIN_OPERATIONS','id',operationId,{stage:'held',updated_at:Utils.nowIso()});
      SpreadsheetApp.flush();
      stageReached='held';
      const result=apply(action,user,payload,operationId,admin.user_id);
      SpreadsheetApp.flush();
      const domains=domainsFor(action);
      stageReached='applied';
      DB.updateRowByKey('ADMIN_OPERATIONS','id',operationId,{stage:'applied',updated_at:Utils.nowIso()});
      const afterObj=auditState(action,targetId?Users.findById(targetId,true):null,payload);
      if(action==='request_corrections'&&payload.fields?.length)afterObj.fields=payload.fields;
      // A brand-new journal cannot have an audit row yet; only a resumed one needs the (growing) ADMIN_AUDIT scan.
      if(!resumed||!readCols('ADMIN_AUDIT',['operation_id']).some(row=>row.operation_id===operationId))
        AdminAudit.record(action,admin.user_id,String(targetId||''),JSON.parse(journal.before_json||'{}'),afterObj,payload.reason||payload.ad_serving_reason||'',
          'success',operationId);
      // The official state is computed once, as it will be after the hold is released (the release below is deterministic).
      const freshTarget=targetId&&!isGlobal(action)&&action!=='remove'?Users.findById(targetId,true):null;
      let fullResult=result;
      if(freshTarget&&freshTarget.role==='professional'&&typeof CommercialPolicy.status==='function'){
        const released=Object.assign({},freshTarget,{commercial_hold:'false'});
        const officialState=CommercialPolicy.status(released,CommercialPolicy.context([released],true));
        fullResult=Object.assign({},result,{commercial_state:{
          account_state:officialState.account_state,
          registration_state:officialState.registration_state,
          payment_state:officialState.payment_state,
          contract_state:officialState.contract_state,
          published:officialState.published,
          reason:officialState.reason
        }});
      }
      DB.updateRowByKey('ADMIN_OPERATIONS','id',operationId,{status:'committed',stage:'done',result_json:JSON.stringify(fullResult),updated_at:Utils.nowIso()});
      SpreadsheetApp.flush(); // audit row and commit marker become durable together, before the hold is released
      if(user)releaseHold(targetId);
      notifyCommercial_(action,user,fullResult,operationId);
      AppCache.bumpPlatformVersion(domains);
      if(isAnnouncement(action))Announcements.bumpVersion(); // after the flush: a reader can no longer re-cache the pre-commit state
      SpreadsheetApp.flush();
      stageReached='done';
      console.info(JSON.stringify({
        event:'admin_operation_telemetry',
        operation_id:operationId,
        action,
        stage:stageReached,
        elapsed_ms:Date.now()-startedAt,
        sheet_reads:(typeof DB.readCount==='function'?DB.readCount():0)-readsBefore,
        sheet_writes:(typeof DB.writeCount==='function'?DB.writeCount():0)-writesBefore,
        invalidated:domains
      }));
      return fullResult;
    }catch(err){
      // The hold was written without a cache bump: make sure readers do not keep serving a pre-operation snapshot.
      if(stageReached==='held'||stageReached==='applied'){try{AppCache.bumpPlatformVersion(domainsFor(action));if(isAnnouncement(action))Announcements.bumpVersion();}catch(_){}}
      console.warn(JSON.stringify({
        event:'admin_operation_failed',
        operation_id:operationId,
        action,
        stage:stageReached,
        code:err?.code||'ERROR',
        elapsed_ms:Date.now()-startedAt
      }));
      throw err;
    }finally{lock.releaseLock();}
  }
  function operationStatus(token,adminToken,operationId){
    AdminAuth.requireAdmin(token,adminToken);
    if(typeof operationId!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(operationId))
      Utils.throwError('Identificador de operação inválido.','INVALID_INPUT');
    const row=rowById('ADMIN_OPERATIONS',operationId)||rowById('ADMIN_OPERATIONS','review_'+operationId);
    if(!row)return {status:'missing',operation_id:operationId};
    const result=row.status==='committed'?JSON.parse(row.result_json||'{}'):null;
    const resource=row.action==='save_ad_plan'?DB.readByKey('AD_PLANS','id',row.target_id):null;
    const announcement=isAnnouncement(row.action)?Announcements.adminSummary_(row.target_id):null;
    return {status:row.status,action:row.action,target_id:row.target_id,result,announcement,
      resource:resource?{id:resource.id,name:resource.name,duration_days:Number(resource.duration_days),
        price_cents:Number(resource.price_cents),enabled:resource.enabled==='true'}:null};
  }
  function domainsFor(action){
    if(action==='save_ad_plan')return ['ad_plans','commerce'];
    if(isAnnouncement(action))return ['announcements']; // clients (syncPlatform) refresh the panel; Announcements also keeps its own ann_ver_v1
    if(action==='settings')return ['commerce','ad_plans','campaigns','catalog','analytics'];
    if(action.startsWith('ad_'))return ['campaigns','catalog','commerce','analytics'];
    return ['accounts','catalog','commerce','campaigns','analytics'];
  }
  function settings(){
    let saved={};try{saved=JSON.parse(DB.getSettings().commercial_settings_v1||'{}');}catch(_){}
    const storedFlag=value=>value===undefined||value===true||value==='true';
    return {default_amount_cents:Number(saved.default_amount_cents||0),default_duration_days:Number(saved.default_duration_days||0),
      grace_days:Number(saved.grace_days||0),warning_days:Number(saved.warning_days||0),
      ad_attribution_days:Number(saved.ad_attribution_days||7),ad_frequency_per_day:Number(saved.ad_frequency_per_day||2),
      ad_sales_enabled:storedFlag(saved.ad_sales_enabled),
      ad_serving_enabled:storedFlag(saved.ad_serving_enabled),
      ad_serving_reason:saved.ad_serving_reason||'',
      recommend_prior_weight:Number(saved.recommend_prior_weight||8),
      trial_enabled:storedFlag(saved.trial_enabled),pix_receiver_name:saved.pix_receiver_name||'',
      trial_days:Number(saved.trial_days??7),promo_price_cents:Number(saved.promo_price_cents??3999),
      promo_months:Number(saved.promo_months??3),promo_limit:Number(saved.promo_limit??10),
      promo_enabled:saved.promo_enabled===true,
      regular_amount_cents:saved.regular_amount_cents==null||saved.regular_amount_cents===''?null:Number(saved.regular_amount_cents),
      modality:saved.modality||'period',instructions:saved.instructions||'',pix_key:saved.pix_key||'',
      platform_whatsapp:saved.platform_whatsapp||'',
      pending_message:saved.pending_message||'Sua conta está aguardando aprovação.',renewal_rules:saved.renewal_rules||''};
  }
  function lastError_(journal){try{const parsed=JSON.parse(journal.result_json||'{}');return parsed&&parsed.last_error?parsed.last_error:null;}catch(_){return null;}}
  /**
   * Replays interrupted operations from the existing journal (every apply() step is idempotent) and then releases only the
   * holds that are safe to release: no pending operation and no unresolved financial divergence for the account.
   * Failures keep the operation pending and record the reason in result_json (never read as a result while pending).
   */
  function reconcilePending_(){
    DB.ensureInitialized();
    const pending=readCols('ADMIN_OPERATIONS',['id','action','status','created_at']).filter(row=>row.status==='pending'&&ACTIONS.has(row.action))
      .sort((a,b)=>String(a.created_at).localeCompare(String(b.created_at))).slice(0,20);
    const report={reconciled:0,failed:0,held_for_review:0,details:[]};
    for(const entry of pending){
      const lock=LockService.getScriptLock();
      if(!lock.tryLock(10000)){report.failed++;report.details.push({id:entry.id,outcome:'busy'});continue;}
      try{
        const journal=rowById('ADMIN_OPERATIONS',entry.id);
        if(!journal||journal.status!=='pending')continue;
        try{
          const actor=Users.findById(journal.actor_id,true),adminId=PropertiesService.getScriptProperties().getProperty('SUPERADMIN_USER_ID');
          if(!actor||actor.user_id!==adminId||actor.platform_role!=='superadmin'||actor.status!=='active')Utils.throwError('Vínculo administrativo inválido.','ADMIN_BINDING_INVALID');
          const user=isGlobal(journal.action)?null:journal.target_id?Users.findById(journal.target_id,true):null,
            payload=JSON.parse(journal.payload_json);
          if(user&&user.role==='professional'&&user.commercial_hold!=='true'){setUser(user,{commercial_hold:'true'});SpreadsheetApp.flush();}
          const result=apply(journal.action,user,payload,journal.id,actor.user_id);
          SpreadsheetApp.flush();
          if(!readCols('ADMIN_AUDIT',['operation_id']).some(row=>row.operation_id===journal.id))
            AdminAudit.record(journal.action,actor.user_id,journal.target_id,JSON.parse(journal.before_json||'{}'),auditState(journal.action,journal.target_id?Users.findById(journal.target_id,true):null,payload),
              payload.reason||payload.ad_serving_reason||'','reconciled',journal.id);
          DB.updateRowByKey('ADMIN_OPERATIONS','id',journal.id,{status:'committed',stage:'done',result_json:JSON.stringify(result),updated_at:Utils.nowIso()});
          SpreadsheetApp.flush();AppCache.bumpPlatformVersion(domainsFor(journal.action));if(isAnnouncement(journal.action))Announcements.bumpVersion();
          report.reconciled++;report.details.push({id:journal.id,action:journal.action,outcome:'reconciled'});
        }catch(err){
          report.failed++;
          const code=err&&err.code?String(err.code):'ERROR',previous=lastError_(journal);
          report.details.push({id:entry.id,action:journal.action,outcome:'failed',code});
          console.warn(JSON.stringify({event:'admin_reconcile_failed',operation_id:entry.id,code}));
          try{DB.updateRowByKey('ADMIN_OPERATIONS','id',entry.id,{result_json:JSON.stringify({last_error:{code,at:Utils.nowIso(),attempts:(previous?Number(previous.attempts)||0:0)+1}}),updated_at:Utils.nowIso()});}catch(_){}
        }
      }finally{lock.releaseLock();}
    }
    const outstanding=new Set(readCols('ADMIN_OPERATIONS',['target_id','action','status']).filter(row=>row.status==='pending'&&ACTIONS.has(row.action)).map(row=>row.target_id));
    const holds=readCols('USERS',['user_id','commercial_hold']).filter(row=>row.commercial_hold==='true'&&!outstanding.has(row.user_id));
    const divergent=holds.length&&typeof OperationalIntegrity!=='undefined'&&typeof OperationalIntegrity.divergentUserIds==='function'?OperationalIntegrity.divergentUserIds():new Set();
    for(const user of holds){
      if(divergent.has(user.user_id)){report.held_for_review++;report.details.push({id:user.user_id,outcome:'held_for_review'});continue;}
      const lock=LockService.getScriptLock();if(!lock.tryLock(10000)){report.failed++;continue;}
      try{releaseHold(user.user_id);SpreadsheetApp.flush();report.reconciled++;}
      catch(_){report.failed++;}finally{lock.releaseLock();}
    }
    return report;
  }
  return {run,operationStatus,settings,reconcilePending_,lastError_};
})();
