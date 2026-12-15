/**
 * Público atendido por serviço. Fonte única do vocabulário: formato de armazenamento, leitura, inferência
 * explícita por palavras do nome/categoria e compatibilidade com o público pedido pelo cliente.
 *
 * Armazenado em SERVICES.audience como lista separada por vírgula de male|female|kids, ou "all".
 * Vazio significa "não informado": nunca é tratado como compatível com um público específico.
 */
const ServiceAudience = (function () {
  const KEYS = ['male', 'female', 'kids'];
  const LABELS = {male: 'Masculino', female: 'Feminino', kids: 'Infantil', all: 'Todos os públicos'};
  const norm = value => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const NAME_PATTERNS = [['all', /\b(unissex|todos os publicos)\b/], ['female', /\b(feminin[oa]s?|mulher(?:es)?|dama)\b/],
    ['kids', /\b(infantil|infantis|crianca|criancas|kids)\b/], ['male', /\b(masculin[oa]s?|homem|homens)\b/]];
  const REQUEST_PATTERNS = [['female', /\b(feminin\w*|mulher(?:es)?|menina|dama|senhora)\b/],
    ['kids', /\b(infantil|infantis|crianca\w*|kids|bebe|filh[oa])\b/], ['male', /\b(masculin\w*|homem|homens|rapaz)\b/]];

  /** Valor canônico para gravar, '' para vazio ou null para valor inválido. */
  function normalize(value) {
    const items = Array.isArray(value) ? value : String(value == null ? '' : value).split(',');
    const set = new Set(items.map(item => String(item).trim().toLowerCase()).filter(Boolean));
    if ([...set].some(item => item !== 'all' && !KEYS.includes(item))) return null;
    if (set.has('all') || KEYS.every(key => set.has(key))) return 'all';
    return KEYS.filter(key => set.has(key)).join(',');
  }
  function list(stored) {
    const value = normalize(stored);
    return !value ? [] : value === 'all' ? ['all'] : value.split(',');
  }
  /** Público lido apenas de palavras explícitas no nome ou na categoria; nunca presumido. */
  function infer(name, category) {
    const text = norm(name + ' ' + (category || ''));
    const found = NAME_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([key]) => key);
    return normalize(found);
  }
  /** Público pedido pelo cliente: vazio quando ausente ou ambíguo (mais de um). */
  function requested(text) {
    const t = norm(text), found = REQUEST_PATTERNS.filter(([, pattern]) => pattern.test(t)).map(([key]) => key);
    return found.length === 1 ? found[0] : '';
  }
  /** Público efetivo: o cadastrado pelo profissional; na falta dele, o explícito no nome. */
  function effective(service, categoryName) {
    const stored = normalize(service && service.audience);
    if (stored) return {value: stored, source: 'registered'};
    const inferred = infer(service && service.name, categoryName);
    return inferred ? {value: inferred, source: 'name'} : {value: '', source: ''};
  }
  function matches(value, audience) {
    const items = list(value);
    return items.includes('all') || items.includes(audience);
  }
  function label(value) {
    return list(value).map(key => LABELS[key]).join(', ');
  }
  return {KEYS, LABELS, normalize, list, infer, requested, effective, matches, label};
})();
