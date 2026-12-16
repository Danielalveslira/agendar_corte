/**
 * ProClients.gs — gestão de clientes do profissional (carteira, frequência de retorno e histórico).
 *
 * Não existe cadastro paralelo: tudo é PROJEÇÃO de APPOINTMENTS (+ nome em USERS e valores em PAYMENTS), sempre restrita ao escopo do
 * próprio profissional autenticado (appointment.user_id === profissional). Conta com solicitação de lista de espera, ou atendimento de
 * outro profissional/estabelecimento, NÃO concede acesso: o vínculo legítimo é ter ao menos um atendimento neste escopo.
 *
 * Definições (documentadas em docs/LISTA_ESPERA_CLIENTES_FIDELIDADE.md; as categorias se SOBREPÕEM e não são somadas):
 *   vinculado   = cliente com ao menos um atendimento (qualquer estado) no escopo;
 *   concluído   = atendimento com status "completed" (reserva futura, cancelamento, falta ou expirado NÃO contam);
 *   novo        = primeiro atendimento concluído dentro da janela (padrão 30 dias);
 *   recorrente  = dois ou mais atendimentos concluídos;
 *   sem retorno = último atendimento concluído anterior à janela.
 * Paginação no servidor (20, máximo 50), ordenação estável (desempate por id) e leituras em lote (sem N+1).
 * Somente leitura: não edita cadastro, avaliações nem cria marcações. Sem exportação e sem disparo de mensagens.
 */
const ProClients = (() => {
  const PAGE_SIZES = [20, 50];
  const WINDOWS = [7, 15, 30, 60, 90, 180, 365];
  const COLUMNS = ['appointment_id', 'user_id', 'client_user_id', 'customer_name', 'customer_phone', 'status', 'appointment_date', 'start_time', 'end_time', 'service_id', 'service_name', 'service_price', 'created_at'];
  const FILTERS = ['all', 'new', 'recurring', 'lapsed', 'no_completed', 'upcoming'];
  const SORTS = ['last', 'name', 'frequency'];

  const plain_ = text => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const stamp_ = row => String(row.appointment_date) + ' ' + String(row.start_time) + ' ' + String(row.appointment_id);
  const daysBetween_ = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

  function scoped_(userId) {
    return DB.readColumns('APPOINTMENTS', COLUMNS).filter(row => row.user_id === userId && row.client_user_id);
  }
  /** Agrupa por cliente numa única passagem: contadores, datas de atendimento concluído e próximo atendimento ativo. */
  function aggregate_(rows, today) {
    const map = new Map();
    for (const row of rows) {
      let item = map.get(row.client_user_id);
      if (!item) { item = { id: row.client_user_id, completed: 0, cancelled: 0, no_show: 0, total: 0, dates: [], upcoming: null, last_row: row }; map.set(row.client_user_id, item); }
      item.total++;
      if (stamp_(row) > stamp_(item.last_row)) item.last_row = row;
      if (row.status === 'completed') { item.completed++; item.dates.push(String(row.appointment_date)); }
      else if (row.status === 'cancelled') item.cancelled++;
      else if (row.status === 'no_show') item.no_show++;
      else if ((row.status === 'scheduled' || row.status === 'confirmed') && String(row.appointment_date) >= today && Rules.minutesUntil(row.appointment_date, row.end_time) > 0) {
        if (!item.upcoming || stamp_(row) < stamp_(item.upcoming)) item.upcoming = row;
      }
    }
    map.forEach(item => { item.dates.sort(); item.first = item.dates[0] || ''; item.last = item.dates[item.dates.length - 1] || ''; });
    return map;
  }
  function flags_(item, windowStart) {
    const lapsed = item.completed >= 1 && item.last < windowStart;
    return { new: item.completed >= 1 && item.first >= windowStart, recurring: item.completed >= 2, lapsed };
  }
  function situation_(item, flags) {
    if (flags.lapsed) return { key: 'lapsed', label: 'Sem retorno recente' };
    if (flags.recurring) return { key: 'recurring', label: 'Recorrente' };
    if (flags.new) return { key: 'new', label: 'Novo' };
    return { key: 'none', label: item.upcoming ? 'Reserva futura' : 'Sem atendimento concluído' };
  }
  function windowDays_(value) {
    const n = Number(value);
    return WINDOWS.indexOf(n) !== -1 ? n : 30;
  }
  const userNames_ = () => new Map(DB.readColumns('USERS', ['user_id', 'name']).map(row => [row.user_id, row.name]));
  const nameOf_ = (item, names) => names.get(item.id) || String(item.last_row.customer_name || '').trim() || 'Cliente';

  /** Carteira paginada. Nenhum dado de contato sai daqui; busca por telefone só encontra clientes do próprio escopo. */
  function list(token, filters) {
    const user = Auth.requireProfessional(token);
    const f = filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
    const today = Utils.todayStr(), days = windowDays_(f.window_days), windowStart = Utils.addDays(today, -days);
    const filter = FILTERS.indexOf(f.filter) !== -1 ? f.filter : 'all', sort = SORTS.indexOf(f.sort) !== -1 ? f.sort : 'last';
    const size = PAGE_SIZES.indexOf(Number(f.limit)) !== -1 ? Number(f.limit) : 20;
    const groups = aggregate_(scoped_(user.user_id), today), names = userNames_();
    const query = plain_(String(f.query || '').slice(0, 100)), digits = String(f.query || '').replace(/\D/g, '');
    const phones = digits.length >= 4 ? new Map(Array.from(groups.values()).map(item => [item.id, String(item.last_row.customer_phone || '').replace(/\D/g, '')])) : null;
    const items = [];
    const counts = { total: 0, new: 0, recurring: 0, lapsed: 0, no_completed: 0, upcoming: 0 };
    groups.forEach(item => {
      const flags = flags_(item, windowStart);
      counts.total++;
      if (flags.new) counts.new++;
      if (flags.recurring) counts.recurring++;
      if (flags.lapsed) counts.lapsed++;
      if (item.completed === 0) counts.no_completed++;
      if (item.upcoming) counts.upcoming++;
      if (filter === 'new' && !flags.new) return;
      if (filter === 'recurring' && !flags.recurring) return;
      if (filter === 'lapsed' && !flags.lapsed) return;
      if (filter === 'no_completed' && item.completed !== 0) return;
      if (filter === 'upcoming' && !item.upcoming) return;
      const name = nameOf_(item, names);
      if (query && plain_(name).indexOf(query) === -1 && !(phones && phones.get(item.id).indexOf(digits) !== -1)) return;
      items.push({ client_id: item.id, name, completed: item.completed, last_completed: item.last, has_upcoming: !!item.upcoming, situation: situation_(item, flags), cancelled: item.cancelled, no_show: item.no_show });
    });
    const byName = (a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.client_id.localeCompare(b.client_id);
    if (sort === 'name') items.sort(byName);
    else if (sort === 'frequency') items.sort((a, b) => b.completed - a.completed || String(b.last_completed).localeCompare(String(a.last_completed)) || byName(a, b));
    else items.sort((a, b) => String(b.last_completed).localeCompare(String(a.last_completed)) || byName(a, b));
    const pages = Math.max(1, Math.ceil(items.length / size)), page = Math.min(pages, Math.max(1, Math.floor(Number(f.page)) || 1));
    return { counts, window_days: days, windows: WINDOWS, items: items.slice((page - 1) * size, page * size), page, pages, total: items.length, filter, sort, features: Engagement.features() };
  }

  function requireLinked_(user, clientId) {
    if (typeof clientId !== 'string' || !clientId || clientId.length > 80) Utils.throwError('Cliente não encontrado.', 'NOT_FOUND');
    const rows = scoped_(user.user_id).filter(row => row.client_user_id === clientId);
    if (!rows.length) Utils.throwError('Cliente não encontrado.', 'NOT_FOUND');     // mesma resposta para inexistente e de outro escopo: IDs não podem ser sondados
    return rows;
  }
  const centsOf_ = value => (/^\d+(\.\d{1,2})?$/.test(String(value)) ? Math.round(Number(value) * 100) : null);

  /** Resumo individual (sem histórico completo): números, próximo atendimento e cartão de fidelidade do próprio escopo. */
  function detail(token, clientId) {
    const user = Auth.requireProfessional(token);
    const rows = requireLinked_(user, clientId), today = Utils.todayStr();
    const item = aggregate_(rows, today).get(clientId), names = userNames_(), days = windowDays_(30);
    const flags = flags_(item, Utils.addDays(today, -days));
    const completed = rows.filter(row => row.status === 'completed');
    // Serviço preferido: por id (ou nome quando o histórico é anterior ao catálogo), exibindo o nome mais recente.
    const tally = new Map();
    completed.forEach(row => { const key = row.service_id || 'name:' + plain_(row.service_name); const entry = tally.get(key) || { count: 0, name: '', at: '' }; entry.count++; if (stamp_(row) > entry.at) { entry.at = stamp_(row); entry.name = row.service_name; } tally.set(key, entry); });
    const favorite = Array.from(tally.values()).sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name), 'pt-BR'))[0] || null;
    // Frequência de retorno: média dos intervalos entre concluídos; exige pelo menos dois intervalos (três atendimentos), senão não é estimativa confiável.
    const intervals = [];
    for (let i = 1; i < item.dates.length; i++) intervals.push(daysBetween_(item.dates[i - 1], item.dates[i]));
    const payments = new Map(DB.readColumns('PAYMENTS', ['user_id', 'appointment_id', 'amount']).filter(row => row.user_id === user.user_id).map(row => [row.appointment_id, centsOf_(row.amount)]));
    let recorded = 0, recordedCount = 0, contracted = 0, contractedCount = 0;
    completed.forEach(row => {
      const paid = payments.get(row.appointment_id), price = centsOf_(row.service_price);
      if (paid != null) { recorded += paid; recordedCount++; }
      if (price != null) { contracted += price; contractedCount++; }
    });
    const next = item.upcoming ? { appointment_id: item.upcoming.appointment_id, appointment_date: item.upcoming.appointment_date, start_time: item.upcoming.start_time, end_time: item.upcoming.end_time, status: item.upcoming.status, service_name: item.upcoming.service_name || '' } : null;
    return { client: { id: clientId, name: nameOf_(item, names), phone: String(item.last_row.customer_phone || ''), linked_since: rows.reduce((min, row) => (!min || String(row.created_at) < min ? String(row.created_at) : min), '').slice(0, 10) },
      summary: { completed: item.completed, cancelled: item.cancelled, no_show: item.no_show, total: item.total, first_completed: item.first, last_completed: item.last, flags, situation: situation_(item, flags),
        favorite_service: favorite ? { name: favorite.name, count: favorite.count } : null,
        average_return_days: intervals.length >= 2 ? Math.round(intervals.reduce((sum, n) => sum + n, 0) / intervals.length) : null,
        recorded_value_cents: recordedCount ? recorded : null, recorded_count: recordedCount, contracted_value_cents: contractedCount ? contracted : null, contracted_count: contractedCount, completed_without_receipt: completed.length - recordedCount },
      next, loyalty: Engagement.loyaltyOn() ? Loyalty.cardForClient(user.user_id, clientId) : null, features: Engagement.features() };
  }

  /** Histórico paginado e independente do resumo: atendimento, serviço, data, valor registrado (recebimento) e estado. */
  function history(token, clientId, page, limit) {
    const user = Auth.requireProfessional(token);
    const rows = requireLinked_(user, clientId).sort((a, b) => stamp_(b).localeCompare(stamp_(a)));
    const size = PAGE_SIZES.indexOf(Number(limit)) !== -1 ? Number(limit) : 20;
    const pages = Math.max(1, Math.ceil(rows.length / size)), current = Math.min(pages, Math.max(1, Math.floor(Number(page)) || 1));
    const slice = rows.slice((current - 1) * size, current * size);
    const ids = new Set(slice.map(row => row.appointment_id));
    const payments = new Map(DB.readColumns('PAYMENTS', ['user_id', 'appointment_id', 'amount']).filter(row => row.user_id === user.user_id && ids.has(row.appointment_id)).map(row => [row.appointment_id, centsOf_(row.amount)]));
    return { items: slice.map(row => ({ appointment_id: row.appointment_id, appointment_date: row.appointment_date, start_time: row.start_time, service_name: row.service_name || '', status: row.status,
      contracted_cents: centsOf_(row.service_price), recorded_cents: payments.has(row.appointment_id) ? payments.get(row.appointment_id) : null })), page: current, pages, total: rows.length };
  }

  return { list, detail, history };
})();
