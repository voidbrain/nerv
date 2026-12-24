/* Workspace service worker (F-004-T09 review): Angular's ngsw-worker.js (offline shell, update prompt, showing a push,
   its own notification-click focus) plus the reminder push receipt. A tap on a reminder notification posts the push's
   one-off receipt to /api/push/opened (no bearer: the receipt is the credential), so the reminder does not also go to
   Telegram after the fallback deadline. Same rule as the dashboard's worker (web/public/dashboard/sw.js).
   F-130-T44 (B-170): iOS may drop that request, the notification's data or the click event itself, so the receipt is
   also in the notification's tag and is kept (one tiny entry, not a page cache) for the page to report
   (web/src/push-opened.ts), marked "listed" once this phone lists the notification: only then does its later absence
   mean that the owner tapped or removed it. */
importScripts("ngsw-worker.js");
const RECEIPT = /^[A-Za-z0-9_-]{24}$/, TAG = "nerv-push-", KEPT = "nerv-push-app";
const receiptOf = n => {
  const own = n && n.data && n.data.receipt, tag = (n && n.tag) || "";
  return typeof own === "string" && RECEIPT.test(own) ? own : tag.startsWith(TAG) && RECEIPT.test(tag.slice(TAG.length)) ? tag.slice(TAG.length) : "";
};
const kept = work => self.caches ? self.caches.open(KEPT).then(work).catch(() => {}) : Promise.resolve();
const isListed = async receipt => {
  // Angular's worker shows it in its own handler: give it a moment.
  for (let i = 0; i < 20; i++) {
    if ((await self.registration.getNotifications({ tag:TAG + receipt })).length) return true;
    await new Promise(done => setTimeout(done, 100));
  }
  return false;
};
self.addEventListener("push", e => {
  let receipt = "";
  try { receipt = receiptOf(e.data.json().notification); } catch { /* not one of ours */ }
  if (!receipt) return;
  e.waitUntil(isListed(receipt).catch(() => false).then(yes => kept(c => c.put("/push-kept/" + receipt, new Response(yes ? "listed" : "")))));
});
self.addEventListener("notificationclick", e => {
  const receipt = receiptOf(e.notification);
  if (!receipt) return;
  e.waitUntil(fetch("/api/push/opened", { method:"POST", headers:{ "Content-Type":"application/json" },
    body:JSON.stringify({ receipt }) }).then(r => r.ok || r.status === 404 ? kept(c => c.delete("/push-kept/" + receipt)) : undefined).catch(() => {}));
  // Angular's worker opens the app from the notification's data; without it, this does.
  if (!e.notification.data) e.waitUntil(self.clients.openWindow("/?opened=" + receipt));
});
