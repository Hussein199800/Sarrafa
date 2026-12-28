/* اختبارات تراجع لإصلاحات 1.3.0: node tests/hardening.mjs */
import { createRequire } from "module";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { createServer, ROOT } from "./serve.mjs";
const require = createRequire(import.meta.url);
let pw; try { pw = require("playwright"); } catch (e) { pw = require("/opt/node22/lib/node_modules/playwright"); }
let failed = 0;
function check(name, ok, detail) { console.log((ok ? "PASS " : "FAIL ") + name + (ok || detail === undefined ? "" : " — " + String(detail).slice(0, 300))); if (!ok) failed++; }
const server = createServer();
await new Promise(function (r) { server.listen(0, "127.0.0.1", r); });
const BASE = "http://127.0.0.1:" + server.address().port + "/index.html";
const browser = await pw.chromium.launch();
const errors = [];
async function open(opts) {
    const context = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 } }, opts || {}));
    const page = await context.newPage();
    page.on("pageerror", function (e) { errors.push(e.message); });
    await page.goto(BASE); await page.waitForSelector("#loginScreen:not(.hidden)");
    return page;
}
/* محل تجريبي جاهز */
async function shop(page) {
    await page.evaluate(async function () {
        const set = clone(settingsRec()); set.users[0].hash = "pbkdf2$1$00$00";
        await commit([set, { id: "rate-USD-SYP", type: "rate", pair: "USD/SYP", buy: "138", sell: "140" }, { id: "rate-USD-TRY", type: "rate", pair: "USD/TRY", buy: "38", sell: "39" }, { id: "rate-TRY-SYP", type: "rate", pair: "TRY/SYP", buy: "3.5", sell: "3.7" },
            { id: "opening", type: "opening", day: "", at: nowISO(), balances: { SYP: { qty: "100000", unitCost: "0.007" }, USD: { qty: "1000", unitCost: "1" } } }]);
        me = users()[0]; saveSession(); enterApp();
    });
}
const tests = {
    async csp() {
        const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
        const h = crypto.createHash("sha256").update(/<script>([\s\S]*?)<\/script>/.exec(html)[1]).digest("base64");
        check("سياسة الأمان: بصمة سكربت المظهر مطابقة", html.indexOf("'sha256-" + h + "'") > 0, h);
        const ver = /APP_VERSION = "([^"]+)"/.exec(fs.readFileSync(path.join(ROOT, "script.js"), "utf8"))[1];
        const refs = (html.match(/(?:src|href)="[^"]+\.(?:js|css)[^"]*"/g) || []);
        check("كل ملف في index.html مربوط برقم الإصدار الحالي", refs.length > 5 && refs.every(function (x) { return x.endsWith("?v=" + ver + '"'); }), refs.join(" "));
        const p = await open();
        const r = await p.evaluate(async function () {
            const d = document.createElement("div"); d.innerHTML = '<img src="x:" onerror="window.__xss=1">'; document.body.appendChild(d);
            const s = document.createElement("script"); s.textContent = "window.__xss=2"; document.body.appendChild(s);
            await new Promise(function (r) { setTimeout(r, 300); }); return window.__xss || 0;
        });
        check("سياسة الأمان: السكربت المحقون لا يعمل", r === 0, r);
    },
    async lockout() {
        const p = await open(), bad = async function () { await p.fill("#loginUser", "admin"); await p.fill("#loginPass", "wrong"); await p.click("#loginForm button[type=submit]"); await p.waitForFunction(function () { return $("#loginError").textContent && !$("#loginForm button[type=submit]").disabled; }); return p.textContent("#loginError"); };
        for (let i = 0; i < 5; i++) await bad();
        await p.reload(); await p.waitForSelector("#loginScreen:not(.hidden)");
        check("قفل المحاولات يبقى بعد إعادة تحميل الصفحة", /انتظر/.test(await bad()));
        await p.evaluate(function () { lsSet("sx_login", JSON.stringify({ fails: 0, until: Date.now() + 9e12 })); });
        check("مدة القفل لا تتجاوز 30 ثانية مهما كانت القيمة المحفوظة", await p.evaluate(function () { return loginGuard().until - Date.now() <= 30000; }));
    },
    async closedDay() {
        const p = await open(); await shop(p);
        const r = await p.evaluate(async function () {
            const out = {}, day = openDay();
            const rec = { id: uid("c"), type: "cash", kind: "add", cur: "USD", amount: "5", unitCost: "1", day: day, at: nowISO(), no: "", reason: "t", refRates: E.refRatesToStrings(ST.refs) };
            const w = { id: "w-1", type: "withdrawal", no: "WX-1", day: day, at: nowISO(), cur: "USD", amount: "1", rate: "1", usdValue: "1", refRates: {} };
            await commit([w]); await closeUpTo(day, false);
            try { await commit([rec]); out.add = "saved"; } catch (e) { out.add = e.user ? "blocked" : e.message; }
            await commit([{ id: "t-1", type: "costadj", no: "T1", cur: "SYP", unitCost: "0.0071", day: day, at: nowISO(), reason: "t" }]); out.adj = records.has("t-1");
            return out;
        });
        check("حركة جديدة على يوم أُقفل للتو تُرفض", r.add === "blocked", r.add);
        check("تسوية التكلفة على يوم مقفل ما زالت مسموحة", r.adj);
        /* حذف أثناء إقفال من تبويب آخر */
        const p2 = await open(); await shop(p2);
        await p2.evaluate(async function () { await commit([{ id: "w-2", type: "withdrawal", no: "WX-2", day: openDay(), at: nowISO(), cur: "USD", amount: "1", rate: "1", usdValue: "1", refRates: {} }]); deleteRecordFlow("w-2"); });
        await p2.fill("#pbVal", "سبب");
        await p2.evaluate(function () { return closeUpTo(openDay(), false); });
        await p2.click('.modal [data-modal="ok"]'); await p2.waitForSelector(".toast.bad");
        check("حذف حركة أُقفل يومها أثناء كتابة السبب يُرفض", !(await p2.evaluate(function () { return records.get("w-2").deleted; })));
    },
    async rates() {
        const p = await open(); await shop(p);
        await p.evaluate(function () { go("rates"); });
        const inputs = p.locator("#main table input.num-in");
        const keys = await p.evaluate(function () { return uiPairs(S).map(function (x) { return x.key; }); });
        const i = keys.indexOf("USD/SYP") * 2;
        await inputs.nth(i).fill("138.5");
        /* جهاز آخر غيّر زوجاً مختلفاً أثناء الكتابة */
        await p.evaluate(function () { return commit([Object.assign(clone(records.get("rate-USD-TRY")), { buy: "38.4" })], { validate: false }); });
        await p.click('[data-act="save-rates"]'); if (await p.locator('.modal [data-modal="ok"]').count()) await p.click('.modal [data-modal="ok"]');
        await p.waitForSelector(".toast.ok");
        const r = await p.evaluate(function () { return [S.rates["USD/SYP"].buy, S.rates["USD/TRY"].buy]; });
        check("حفظ سعر زوج لا يعيد سعر زوج آخر تغيّر من جهاز ثانٍ", r[0] === "138.5" && r[1] === "38.4", r.join());
        check("تعارض الزوج نفسه يُكشف", await p.evaluate(function () { try { changedRates({ a: { buy: "1", sell: "2" } }, { a: { buy: "3", sell: "4" } }, { a: { buy: "5", sell: "6" } }); return false; } catch (e) { return !!e.user; } }));
    },
    async decimals() {
        const p = await open(); await shop(p);
        const save = async function (v) {
            await p.evaluate(function () { $("#toasts").innerHTML = ""; openSettings("currencies"); });
            await p.fill('[data-sc="decimals"][data-i="2"]', v); await p.click('[data-act="save-settings"]'); await p.waitForSelector(".toast");
            return p.evaluate(function () { return S.currencies[2].decimals; });
        };
        check("منازل عشرية فارغة تُرفض ولا تصبح 0", (await save("")) === 2);
        check("منازل عشرية غير صحيحة تُرفض", (await save("1.5")) === 2);
        check("منازل عشرية بأرقام عربية تُقرأ", (await save("٣")) === 3);
    },
    async imported() {
        const p = await open(); await shop(p);
        const r = await p.evaluate(function () {
            const evil = '"><img src=x onerror=alert(1)>', day = openDay();
            const mk = function (f) { const list = Array.from(records.values()).map(clone); f(list); return validateBackup({ format: BACKUP_FORMAT, version: 1, records: list }); };
            const set = function (l) { return l.find(function (x) { return x.id === "settings"; }); };
            return {
                good: mk(function () {}),
                bad: [mk(function (l) { l.push({ id: "x", type: "exchange", day: evil }); }), mk(function (l) { set(l).currencies[0].decimals = evil; }), mk(function (l) { set(l).currencies[0].code = evil; }),
                    mk(function (l) { l.push({ id: "x", type: "cash", cur: evil, day: day }); }), mk(function (l) { l.push({ id: "x", type: "exchange", at: "ليس وقتاً", day: day }); }), mk(function (l) { l.push({ id: evil, type: "a" }, { id: evil, type: "a" }); })],
                day: fmtDay(evil)
            };
        });
        check("النسخة السليمة تُقبل", r.good === null, r.good);
        check("النسخ المعدّلة بمحتوى ضار تُرفض برسالة آمنة", r.bad.every(function (m) { return m && m.indexOf("<img") < 0; }), JSON.stringify(r.bad));
        check("تاريخ غير صالح يُعرض نصاً", r.day.indexOf("<") < 0);
    },
    async numbers() {
        const p = await open(); await shop(p);
        const r = await p.evaluate(async function () {
            const mk = function () { return { id: uid("x"), type: "exchange", no: nextNo("", "exchange"), day: openDay(), at: nowISO(), inCur: "USD", outCur: "SYP", inAmt: "1", outAmt: "138", rate: "138", pair: "USD/SYP", costMethod: "avg", refRates: {} }; };
            const a = mk(), b = mk(); await Promise.all([commit([a]), commit([b])]);
            const future = new Date(Date.now() + 3600000).toISOString(), k = clone(records.get(a.id)); k.updatedAt = future; await DB.write([k], []); await reloadRecords();
            const e = clone(records.get(a.id)); e.note = "x"; await commit([e]);
            let queued = []; const real = navigator.locks; Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
            await Promise.all([withLock(async function () { queued.push(1); await new Promise(function (r) { setTimeout(r, 30); }); queued.push(2); }), withLock(async function () { queued.push(3); })]);
            Object.defineProperty(navigator, "locks", { value: real, configurable: true });
            DB.db.close(); const n = (await DB.all("records")).length;
            return { a: a.no, b: b.no, later: records.get(a.id).updatedAt > future, q: queued.join(""), n: n === records.size, dev: /^[A-Z]{3}$/.test(deviceCode()) };
        });
        check("حفظان متزامنان لا يأخذان الرقم نفسه", r.a !== r.b, r.a + " " + r.b);
        check("وقت التعديل لا يسبق النسخة المعدَّلة", r.later);
        check("بلا أقفال متصفح: الحفظ بالتتابع", r.q === "123", r.q);
        check("اتصال قاعدة البيانات المغلق يُعاد فتحه", r.n);
        check("رمز الجهاز الجديد ثلاثة أحرف", r.dev);
    },
    async offline() {
        const context = await browser.newContext(); const p = await context.newPage();
        await p.goto(BASE); await p.evaluate(function () { return navigator.serviceWorker.ready; });
        await p.waitForFunction(async function () { return (await caches.keys()).indexOf("smart-exchange-v9") >= 0 && !!navigator.serviceWorker.controller; });
        await context.setOffline(true); await p.reload(); await p.waitForSelector("#loginScreen:not(.hidden)");
        check("النظام يفتح دون إنترنت بعد أول زيارة", true);
        const files = /FILES = (\[[\s\S]*?\]);/.exec(fs.readFileSync(path.join(ROOT, "sw.js"), "utf8"))[1];
        check("كل ملفات العمل دون إنترنت موجودة", JSON.parse(files).every(function (f) { return f === "./" || fs.existsSync(path.join(ROOT, f)); }));
    }
};
await Promise.all(Object.keys(tests).map(function (k) { return tests[k]().catch(function (e) { check(k + ": اكتمل", false, e.message); }); }));
check("لا أخطاء JavaScript", !errors.length, errors.join(" | "));
await browser.close(); server.close();
console.log(failed ? "\n" + failed + " فاشل" : "\nكل الاختبارات ناجحة");
process.exit(failed ? 1 : 0);
