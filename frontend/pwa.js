/* PWA: registro do Service Worker, instalação (Android/desktop via beforeinstallprompt; iOS por instruções), atualização com confirmação
 * e aviso de conexão. Nada aqui guarda dado pessoal: só preferências não sensíveis (quando o convite foi dispensado). */
(function () {
  'use strict';
  var STORE = 'agenda_pwa', DISMISS_MS = 30 * 24 * 3600 * 1000, SHOW_AFTER_MS = 6000, UPDATE_CHECK_MS = 3600 * 1000;
  var ua = navigator.userAgent || '';
  var deferred = null, installedNow = false, cardTries = 0, card = null, updateBox = null, offlineBox = null, waiting = null, reloadRequested = false, busyCheck = null, lastUpdateCheck = 0;

  function standalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  }
  function platform() {
    if (/iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
    return /Android/i.test(ua) ? 'android' : 'desktop';
  }
  function read() { try { return JSON.parse(localStorage.getItem(STORE) || '{}') || {}; } catch (_) { return {}; } }
  function write(patch) { try { var s = read(); Object.keys(patch).forEach(function (k) { s[k] = patch[k]; }); localStorage.setItem(STORE, JSON.stringify(s)); } catch (_) {} }
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }
  function button(label, cls, handler) { var b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', handler); return b; }

  /* ---------- instalação ---------- */
  /* "Instalado" = rodando como aplicativo (standalone) ou instalado nesta sessão (appinstalled). Uma preferência gravada de outra ocasião NÃO prova nada:
     o app pode ter sido desinstalado. E, se o navegador oferece beforeinstallprompt, é porque o app NÃO está instalado. */
  function installed() { return standalone() || installedNow; }
  function dismissedRecently() { var at = Number(read().dismissedAt) || 0; return at && Date.now() - at < DISMISS_MS; }
  function canPrompt() { return !!deferred; }
  function removeCard() { if (card && card.parentNode) card.parentNode.removeChild(card); card = null; }

  function showCard() {
    if (card || installed() || dismissedRecently()) return;
    var ios = platform() === 'ios';
    if (!deferred && !ios) return;   // sem convite nativo e fora do iOS: só a entrada permanente do menu
    /* Convite contextual e discreto: nunca sobre modal, login, agendamento, pagamento ou formulário em edição. Tenta de novo adiante (poucas vezes). */
    if (busy()) { if (++cardTries <= 6) setTimeout(showCard, 20000); return; }
    card = el('aside', 'pwa-card');
    card.setAttribute('role', 'region'); card.setAttribute('aria-label', 'Instalar aplicativo');
    card.appendChild(el('strong', '', 'Instale nosso aplicativo'));
    card.appendChild(el('p', '', ios ? 'Para acessar mais rápido: toque em Compartilhar e depois em “Adicionar à Tela de Início”.'
      : 'Acesse mais rápido e agende com mais praticidade, direto da tela inicial.'));
    var actions = el('div', 'pwa-actions');
    if (!ios) actions.appendChild(button('Instalar aplicativo', 'pwa-primary', function () { requestInstall(); }));
    actions.appendChild(button(ios ? 'Entendi' : 'Agora não', 'pwa-secondary', function () { write({ dismissedAt: Date.now() }); removeCard(); }));
    card.appendChild(actions);
    document.body.appendChild(card);
  }

  function dialog(title, steps, note) {
    var d = el('dialog', 'pwa-dialog');
    d.setAttribute('aria-labelledby', 'pwa-dlg-title');
    var h = el('h2', '', title); h.id = 'pwa-dlg-title'; d.appendChild(h);
    if (steps && steps.length) { var ol = el('ol'); steps.forEach(function (s) { ol.appendChild(el('li', '', s)); }); d.appendChild(ol); }
    if (note) d.appendChild(el('p', '', note));
    d.appendChild(button('Fechar', 'pwa-primary', function () { d.close(); }));
    d.addEventListener('close', function () { if (d.parentNode) d.parentNode.removeChild(d); });
    document.body.appendChild(d);
    if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
    return d;
  }

  function help() {
    if (installed()) return dialog('Aplicativo instalado', null, 'O aplicativo já está instalado neste dispositivo.');
    var p = platform();
    if (p === 'ios') return dialog('Instalar no iPhone ou iPad', ['Toque no botão Compartilhar do navegador.', 'Escolha “Adicionar à Tela de Início”.', 'Confirme em “Adicionar”.'],
      'No iOS a instalação é feita pelo menu Compartilhar do Safari.');
    if (p === 'android') return dialog('Instalar no Android', ['Abra o menu do navegador (⋮).', 'Toque em “Instalar aplicativo” ou “Adicionar à tela inicial”.'],
      'Se a opção não aparecer, o seu navegador pode não oferecer a instalação.');
    return dialog('Instalar no computador', ['No Chrome ou Edge, clique no ícone de instalação na barra de endereço, ou abra o menu e escolha “Instalar Agenda de Cortes”.'],
      'Se a opção não aparecer, o seu navegador pode não oferecer a instalação.');
  }

  /** Dispara o convite nativo quando existe; senão mostra as instruções. Nunca afirma que instalou sem o evento do navegador. */
  function requestInstall() {
    if (installed()) { help(); return Promise.resolve('installed'); }
    if (!deferred) { help(); return Promise.resolve('instructions'); }
    var event = deferred; deferred = null; removeCard();
    return event.prompt().then(function () { return event.userChoice; }).then(function (choice) {
      if (choice && choice.outcome === 'accepted') return 'accepted';
      write({ dismissedAt: Date.now() }); return 'dismissed';
    }, function () { return 'unavailable'; });
  }

  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault(); deferred = event; installedNow = false;
    if (read().installedAt) write({ installedAt: 0 });   // o navegador só oferece instalar quando NÃO está instalado: a marca antiga era de um app já desinstalado
    setTimeout(showCard, SHOW_AFTER_MS);
  });
  window.addEventListener('appinstalled', function () { deferred = null; installedNow = true; write({ installedAt: Date.now() }); removeCard(); });

  /* ---------- atualização ---------- */
  function busy() {
    if (busyCheck) { try { return !!busyCheck(); } catch (_) { return true; } }
    var modal = document.getElementById('modal-backdrop');
    if (modal && !modal.classList.contains('hidden')) return true;
    if (document.querySelector('[aria-busy="true"], [data-btn-busy="1"], .is-processing')) return true;
    var a = document.activeElement;
    return !!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && String(a.value || '').length > 0);
  }
  function offerUpdate(worker) {
    waiting = worker;
    if (updateBox) return;
    updateBox = el('aside', 'pwa-update');
    updateBox.setAttribute('role', 'status'); updateBox.setAttribute('aria-live', 'polite');
    updateBox.appendChild(el('strong', '', 'Uma nova versão está disponível.'));
    var note = el('p', '', 'Atualize para usar as melhorias mais recentes.');
    updateBox.appendChild(note);
    var actions = el('div', 'pwa-actions');
    actions.appendChild(button('Atualizar agora', 'pwa-primary', function () {
      if (busy()) { note.textContent = 'Conclua o que está fazendo e toque em “Atualizar agora” de novo.'; return; }
      reloadRequested = true;
      waiting.postMessage({ type: 'SKIP_WAITING' });
      setTimeout(function () { if (reloadRequested) location.reload(); }, 4000);
    }));
    actions.appendChild(button('Depois', 'pwa-secondary', function () { if (updateBox.parentNode) updateBox.parentNode.removeChild(updateBox); updateBox = null; }));
    updateBox.appendChild(actions);
    document.body.appendChild(updateBox);
  }

  function register() {
    if (!('serviceWorker' in navigator)) return;
    var secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (!secure) return;
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).then(function (reg) {
      if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
      reg.addEventListener('updatefound', function () {
        var worker = reg.installing;
        if (!worker) return;
        worker.addEventListener('statechange', function () { if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(worker); });
      });
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible' && Date.now() - lastUpdateCheck > UPDATE_CHECK_MS) { lastUpdateCheck = Date.now(); reg.update().catch(function () {}); }
      });
    }).catch(function () { /* o app funciona sem Service Worker */ });
    navigator.serviceWorker.addEventListener('controllerchange', function () { if (reloadRequested) { reloadRequested = false; location.reload(); } });
  }

  /* ---------- conexão (informativo; navigator.onLine nunca decide nada sozinho) ---------- */
  function showOffline(on) {
    if (on && !offlineBox) {
      offlineBox = el('div', 'pwa-offline', 'Você está sem conexão. Algumas ações ficam indisponíveis até a internet voltar.');
      offlineBox.setAttribute('role', 'status');
      document.body.appendChild(offlineBox);
    } else if (!on && offlineBox) { if (offlineBox.parentNode) offlineBox.parentNode.removeChild(offlineBox); offlineBox = null; }
  }
  window.addEventListener('offline', function () { showOffline(true); });
  window.addEventListener('online', function () { showOffline(false); });

  window.AgendaPwa = {
    standalone: standalone, platform: platform, installed: installed, canPrompt: canPrompt,
    requestInstall: requestInstall, help: help,
    /** O app pode informar operações críticas em andamento para adiar a atualização. */
    setBusyCheck: function (fn) { busyCheck = typeof fn === 'function' ? fn : null; },
    /** Mostra a entrada "Instalar aplicativo" nos menus? Não quando já se está dentro do app instalado. */
    showMenuEntry: function () { return !standalone(); }
  };

  if (document.readyState === 'complete') register(); else window.addEventListener('load', register);
  if (platform() === 'ios') setTimeout(showCard, SHOW_AFTER_MS);
  if (navigator.onLine === false) showOffline(true);
})();
