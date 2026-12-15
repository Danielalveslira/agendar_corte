/* Service Worker de EMERGÊNCIA ("kill switch"): publicado no lugar do sw.js quando uma versão defeituosa precisa ser removida.
 * Apaga os caches deste app e se desregistra. NÃO recarrega as abas (o app registra o sw.js a cada abertura; recarregar aqui
 * criaria um laço): como este worker não tem tratador de "fetch", todas as requisições já vão direto à rede.
 * Gerado como sw.js por: node scripts/build.mjs --kill-sw */
'use strict';
async function wipe() {
  const names = await caches.keys();
  await Promise.all(names.filter(n => n.startsWith('agenda-')).map(n => caches.delete(n)));
}
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await wipe();
    await self.registration.unregister();
    // o worker antigo pode terminar tarefas em andamento (ex.: gravar um arquivo no cache); uma segunda limpeza garante o resultado
    await new Promise(resolve => setTimeout(resolve, 1500));
    await wipe();
  })());
});
