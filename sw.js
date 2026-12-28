/* عامل الخدمة: يحفظ ملفات النظام ليعمل دون إنترنت بعد أول فتح.
   الاستراتيجية: الشبكة أولاً (لتصل التحديثات)، ثم النسخة المحفوظة عند انقطاع الاتصال. */
const CACHE = "smart-exchange-v6";
const FILES = ["./", "index.html", "style.css", "script.js", "engine.js", "auth.js", "art.js", "xlsx-lite.js", "vendor/decimal.js", "manifest.webmanifest", "icon.svg",
    "vendor/fonts/fonts.css", "vendor/fonts/tabler.woff2",
    "vendor/fonts/readex-ar.woff2", "vendor/fonts/readex-la.woff2", "vendor/fonts/readex-lx.woff2"];
self.addEventListener("install", function (e) {
    e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES.map(function (f) { return new Request(f, { cache: "reload" }); })); }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
    e.waitUntil(caches.keys().then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); }));
});
self.addEventListener("fetch", function (e) {
    const url = new URL(e.request.url);
    if (e.request.method !== "GET") return;
    if (url.origin !== location.origin) return;
    /* no-cache: سؤال الخادم عن التغيير دائماً، حتى لا تختلط ملفات إصدارين بعد التحديث */
    e.respondWith((e.request.mode === "navigate" ? fetch(e.request) : fetch(e.request, { cache: "no-cache" })).then(function (res) {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(e.request, copy); }); }
        return res;
    }).catch(function () {
        return caches.match(e.request).then(function (r) { return r || caches.match(e.request, { ignoreSearch: true }); })
            .then(function (r) { return r || caches.match("index.html"); });
    }));
});
