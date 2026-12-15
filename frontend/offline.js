(function () {
  'use strict';
  var status = document.getElementById('status');
  document.getElementById('retry').addEventListener('click', function () {
    status.textContent = 'Verificando conexão…';
    fetch('/api/v1/health', { cache: 'no-store' }).then(function (r) {
      if (r.ok) { location.replace('/'); } else { status.textContent = 'Ainda não foi possível conectar. Tente novamente em instantes.'; }
    }, function () { status.textContent = 'Continua sem conexão. Tente novamente em instantes.'; });
  });
  window.addEventListener('online', function () { status.textContent = 'Conexão restabelecida. Toque em “Tentar novamente”.'; });
})();
