/* Carregador de página da PWA (gerado por scripts/build.mjs: o tipo de página e a lista de scripts são preenchidos no build).
 * 1) abre o app com UMA chamada (/api/v1/bootstrap), no lugar dos dados que o Apps Script injetava no HTML;
 * 2) só então executa os scripts do app, na ordem original. Falha → mensagem clara com "Tentar novamente". */
(function () {
  'use strict';
  var PAGE = '__PAGE__', SCRIPTS = __SCRIPTS__;
  var T = window.AgendaTransport;

  function show(text, canRetry) {
    var host = document.getElementById('main-view') || document.getElementById('superadmin-app') || document.getElementById('tv') || document.body;
    host.textContent = '';
    var box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.style.cssText = 'max-width:420px;margin:15vh auto 0;padding:0 20px;text-align:center;font:16px/1.5 system-ui,sans-serif;color:inherit';
    var p = document.createElement('p'); p.textContent = text; box.appendChild(p);
    if (canRetry) {
      var b = document.createElement('button'); b.type = 'button'; b.textContent = 'Tentar novamente';
      b.style.cssText = 'min-height:44px;padding:0 22px;border-radius:10px;border:1px solid currentColor;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer';
      b.addEventListener('click', start); box.appendChild(b);
    }
    host.appendChild(box);
  }
  function failMessage(err) {
    if (err && (err.code === 'NETWORK' || err.code === 'TIMEOUT') && navigator.onLine === false) return 'Você está sem conexão. Verifique sua internet e tente novamente.';
    if (err && err.code === 'RATE_LIMIT') return 'Muitos acessos em pouco tempo. Aguarde um instante e tente novamente.';
    return 'Não foi possível abrir o aplicativo agora. Tente novamente em instantes.';
  }
  function loadScripts(done) {
    var i = 0;
    (function next() {
      if (i >= SCRIPTS.length) { done(); return; }
      var s = document.createElement('script');
      s.src = SCRIPTS[i++]; s.async = false;
      s.onload = next;
      s.onerror = function () { show('Não foi possível carregar os arquivos do aplicativo. Verifique sua internet e tente novamente.', true); };
      document.body.appendChild(s);
    })();
  }
  function run(setup) { try { setup(); } catch (_) { show('Não foi possível abrir o aplicativo.', true); return; } loadScripts(function () {}); }

  /* Links antigos (Apps Script) continuam funcionando: destinos fixos do próprio site, nunca um endereço vindo da URL. */
  function legacyRedirect() {
    var q = new URLSearchParams(location.search), page = String(q.get('page') || '').toLowerCase();
    if (page === 'superadmin') { location.replace('/superadmin/'); return true; }
    if (page === 'tv' || q.has('tv')) {
      var slug = String(q.get('p') || '').toLowerCase();
      location.replace('/tv/' + (/^[a-z0-9-]{1,60}$/.test(slug) ? '?p=' + slug : '') + location.hash);
      return true;
    }
    return false;
  }

  function start() {
    if (PAGE === 'tv') {
      run(function () { window.__TV__ = { slug: String(new URLSearchParams(location.search).get('p') || '').trim().toLowerCase() }; });
      return;
    }
    if (PAGE === 'client' && legacyRedirect()) return;
    show('Carregando…', false);
    T.bootstrap(PAGE === 'superadmin' ? '?page=superadmin' : location.search).then(function (data) {
      run(function () {
        if (PAGE === 'superadmin') { window.__APP_IDENTITY__ = data.identity || {}; document.documentElement.dataset.appRelease = window.__APP_IDENTITY__.release_id || 'unconfigured'; }
        else { window.__BOOT__ = data.boot || {}; document.documentElement.dataset.appRelease = (window.__BOOT__.appIdentity && window.__BOOT__.appIdentity.release_id) || 'unconfigured'; }
        var host = document.getElementById('main-view') || document.getElementById('superadmin-app');
        if (host) host.textContent = '';
      });
    }, function (err) { show(failMessage(err), true); });
  }
  start();
})();
