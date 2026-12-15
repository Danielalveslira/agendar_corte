/** Catálogo e validação das ferramentas públicas da recepcionista. */
const AiTools = (function () {
  const filters={date_start:{type:'string',description:'YYYY-MM-DD'},date_end:{type:'string',description:'YYYY-MM-DD'},time:{type:'string',description:'HH:MM 24h'},period:{type:'string',enum:['morning','afternoon','evening']},after:{type:'string',description:'HH:MM 24h'},before:{type:'string',description:'HH:MM 24h'},service:{type:'string'},earliest:{type:'boolean'},option:{type:'integer',minimum:1,maximum:20},alternative:{type:'boolean'}};
  const catalog={
    consultar_disponibilidade:['Vagas reais; alternative=true após rejeição de opções.',filters],
    consultar_perfil:['Perfil público do profissional atual.',{}],
    consultar_servicos:['Serviços, durações e preços; nulo significa desconhecido.',{}],
    consultar_contato:['Contato comercial; owner=true para proprietário.',{owner:{type:'boolean'}}],
    consultar_localizacao:['Endereço e mapa públicos.',{}],
    consultar_profissionais:['Profissionais elegíveis filtrados por serviço, público (male/female/kids), preço e horário, com reputação verificada. order=price ordena do mais barato.',
      {service:{type:'string'},audience:{type:'string',enum:['male','female','kids']},order:{type:'string',enum:['price']},specialty:{type:'string'},max_price_cents:{type:'integer',minimum:0,maximum:100000000},date:{type:'string'},time:{type:'string'}}],
    consultar_regras:['Expediente e regras de atendimento.',{}],
    consultar_reserva:['Reservas do cliente autenticado.',{}],
    consultar_avaliacoes_cliente:['Quantidade de avaliações pendentes e últimas avaliações do cliente autenticado; somente leitura.',{}],
    esclarecer_proposta:['Repete proposta pendente; não executa.',{}],
    selecionar_profissional:['Seleciona profissional elegível.',{professional:{type:'string'}}],
    preparar_agendamento:['Propõe reserva; exige confirmação.',filters],
    preparar_remarcacao:['Propõe remarcação; exige confirmação.',filters],
    preparar_cancelamento:['Propõe cancelamento; exige confirmação.',{}]
  };
  // Booking, availability, service and professional lookups are always offered. The rest is offered only when the
  // message (or a pending proposal) points at it, which keeps the tool payload small without a rigid script.
  const OPTIONAL={
    consultar_perfil:/perfil|bio|sobre|especialidade|quem (e|é)|experiencia|experiência/,
    consultar_contato:/contato|whats|telefone|celular|dono|propriet|falar com|ligar/,
    consultar_localizacao:/onde|endere|local|mapa|fica|chegar|rua|bairro|cidade/,
    consultar_regras:/hor[aá]rio de|funcion|expediente|abre|fecha|regra|pol[ií]tica|toler|atras|cancel|remarc/,
    consultar_reserva:/reserva|reagend|agendamento|agendei|marquei|marcado|meu hor|minha vez|tenho/,
    consultar_avaliacoes_cliente:/avalia|nota|estrela|coment/,
    preparar_remarcacao:/remarc|reagend|adiant|trocar|mudar|alterar|adiar|antecipar|outro dia|outro hor/,
    preparar_cancelamento:/cancel|desmarc|n[aã]o vou|nao vou|desist/
  };
  const norm=value=>String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  function definitions(context,message) {
    const text=message===undefined?null:norm(message),pending=!!(context&&context.pending);
    return Object.keys(catalog).filter(name=>{
      if(name==='esclarecer_proposta'&&!pending)return false;
      if(name==='consultar_avaliacoes_cliente'&&context&&context.authenticated===false)return false;
      if(text===null||!OPTIONAL[name]||pending)return true;
      return OPTIONAL[name].test(text);
    })
    .map(name=>({type:'function',function:{name,description:catalog[name][0],parameters:{type:'object',properties:catalog[name][1],additionalProperties:false}}}));}
  function validate(name,args) {
    if(!Object.prototype.hasOwnProperty.call(catalog,name)||!args||typeof args!=='object'||Array.isArray(args)) throw new Error('AI_TOOL_INVALID');
    const schema=catalog[name][1], out={};
    Object.keys(args).forEach(k=>{
      if(!Object.prototype.hasOwnProperty.call(schema,k)) throw new Error('AI_SCHEMA_INVALID');
      const v=args[k], f=schema[k];if(v===null||v==='') return;
      if(f.type==='integer'?(!Number.isInteger(v)||v<(f.minimum??1)||v>(f.maximum??20)):typeof v!==f.type) throw new Error('AI_SCHEMA_INVALID');
      if(f.enum&&!f.enum.includes(v)||typeof v==='string'&&v.length>100) throw new Error('AI_SCHEMA_INVALID');
      if((k.startsWith('date_')||k==='date')&&!/^\d{4}-\d{2}-\d{2}$/.test(v)||['time','after','before'].includes(k)&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new Error('AI_SCHEMA_INVALID');
      out[k]=v;
    });
    return out;
  }
  return {definitions,validate};
})();
