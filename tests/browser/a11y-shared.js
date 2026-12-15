// Verificações de acessibilidade avaliadas dentro da página (page.evaluate): estilos computados reais, sem dependências.
const CONTRAST = (roots = '#topbar *, #main-view *, #bottom-nav *, #modal-sheet *') => {
  const parse = c => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return {r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1}; };
  const lum = ({r, g, b}) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const over = (t, b) => ({r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1});
  const background = el => { const chain = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { chain.push(c); if (c.a >= 1) break; } }
    let base = {r: 255, g: 255, b: 255, a: 1}; for (let i = chain.length - 1; i >= 0; i--) base = over(chain[i], base); return base; };
  const bad = [], seen = new Set();
  document.querySelectorAll(roots).forEach(el => {
    if (seen.has(el)) return; seen.add(el);
    const own = Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (!own) return;
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    if (!r.width || !r.height || s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return;
    const fg = parse(s.color); if (!fg) return;
    const bg = background(el), eff = over({...fg, a: fg.a * (Number(s.opacity) || 1)}, bg);
    const l1 = lum(eff), l2 = lum(bg), ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(s.fontSize), bold = Number(s.fontWeight) >= 700, large = size >= 24 || (size >= 18.66 && bold);
    if (!el.closest('[disabled], .is-off') && ratio < (large ? 3 : 4.5)) bad.push(el.tagName + '.' + el.className + ' "' + own.slice(0, 28) + '" ' + ratio.toFixed(2));
  });
  return bad;
};

const STRUCTURE = ({roots = '#topbar, #main-view, #bottom-nav, #modal-sheet', main = '#main-view'} = {}) => {
  const out = [], visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const nameOf = el => (el.getAttribute('aria-label') || '').trim() || (el.getAttribute('aria-labelledby') ? (document.getElementById(el.getAttribute('aria-labelledby')) || {}).textContent : '') ||
    (el.labels && el.labels.length ? Array.from(el.labels).map(l => l.textContent).join(' ') : '') || (el.getAttribute('title') || '') || el.textContent.trim() || (el.querySelector && el.querySelector('img[alt]') ? el.querySelector('img[alt]').alt : '');
  document.querySelectorAll(roots).forEach(root => root.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button]').forEach(el => {
    if (!visible(el) && !(el.type === 'checkbox' || el.type === 'radio')) return;
    if (!String(nameOf(el)).trim()) out.push('sem nome acessível: ' + el.tagName + '.' + el.className + '[' + (el.dataset.action || el.name || el.id) + ']');
  }));
  const ids = {}; document.querySelectorAll('[id]').forEach(el => { ids[el.id] = (ids[el.id] || 0) + 1; });
  Object.keys(ids).filter(k => ids[k] > 1).forEach(k => out.push('id duplicado: ' + k));
  const h1 = Array.from(document.querySelectorAll(main + ' h1')).filter(visible).length;
  if (h1 !== 1) out.push('h1 visíveis: ' + h1);
  document.querySelectorAll(main + ' img').forEach(img => { if (!img.hasAttribute('alt')) out.push('img sem alt'); });
  return out;
};

module.exports = {CONTRAST, STRUCTURE};
