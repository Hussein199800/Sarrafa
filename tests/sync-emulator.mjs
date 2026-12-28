/* المزامنة وقواعد الأمان على محاكي Firestore الرسمي (محلي بالكامل، لا يلمس أي مشروع حقيقي).
   يشغّل كود Firebase الفعلي في script.js وقواعد firestore.rules نفسها، ببُرد وهمية.
   التجهيز مرة واحدة خارج المستودع:
     npm i firebase@10.12.2 && curl -o fs.jar https://storage.googleapis.com/firebase-preview-drop/emulator/cloud-firestore-emulator-v1.19.8.jar
   التشغيل: EMU_DIR=<المجلد> node tests/sync-emulator.mjs   (يحتاج Java وPlaywright) */
import { createRequire } from "module";
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import net from "net";
import { createServer, ROOT } from "./serve.mjs";
const require = createRequire(import.meta.url);
let pw; try { pw = require("playwright"); } catch (e) { pw = require("/opt/node22/lib/node_modules/playwright"); }
const DIR = process.env.EMU_DIR;
if (!DIR || !fs.existsSync(path.join(DIR, "fs.jar"))) { console.error("حدّد EMU_DIR (انظر أعلى الملف)"); process.exit(2); }

let failed = 0;
function check(name, ok, detail) { console.log((ok ? "PASS " : "FAIL ") + name + (ok || detail === undefined ? "" : " — " + String(detail).slice(0, 400))); if (!ok) failed++; }
const freePort = () => new Promise(function (r) { const s = net.createServer().listen(0, "127.0.0.1", function () { const p = s.address().port; s.close(function () { r(p); }); }); });

/* المحاكي بالقواعد الحقيقية، مع قوائم بريد تجريبية */
const MGR = "manager@example.com", CSH = "cashier@example.com", VWR = "viewer@example.com";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sx-emu-")), rulesFile = path.join(tmp, "firestore.rules");
const role = function (src, fn, mail) { return src.replace(new RegExp("(function " + fn + "\\(\\)\\s*\\{[^\\[]*\\[)[^\\]]*\\]"), '$1"' + mail + '"]'); };
fs.writeFileSync(rulesFile, role(role(role(fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8"), "isManager", MGR), "isCashier", CSH), "isViewer", VWR));
const EPORT = await freePort();
const emu = spawn("java", ["-jar", path.join(DIR, "fs.jar"), "--host", "127.0.0.1", "--port", String(EPORT), "--rules", rulesFile], { stdio: "ignore" });
for (let i = 0; i < 100; i++) { try { await fetch("http://127.0.0.1:" + EPORT); break; } catch (e) { await new Promise(function (r) { setTimeout(r, 200); }); } }

const server = createServer();
await new Promise(function (r) { server.listen(0, "127.0.0.1", r); });
const BASE = "http://127.0.0.1:" + server.address().port + "/index.html";
const browser = await pw.chromium.launch();
const SDK = "https://www.gstatic.com/firebasejs/10.12.2/";
const js = function (body) { return { contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: body }; };

/* جهاز: سياق متصفح مستقل. وحدات Firebase الأصلية، موجهة إلى المحاكي، ودخول Google مستبدل بهوية تجريبية */
async function device(email, opts) {
    opts = opts || {};
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block", bypassCSP: true });
    const errors = [], state = { offline: false };
    await context.route("**/*", function (route) {
        const url = route.request().url();
        if (state.offline && url.indexOf(BASE.replace("index.html", "")) !== 0) return route.abort("internetdisconnected");
        if (url.indexOf("http://127.0.0.1:") === 0) return route.continue();
        if (url.indexOf(SDK) !== 0) return route.abort();
        const f = url.slice(SDK.length);
        if (f === "firebase-firestore.js") return route.fulfill(js('export * from "' + SDK + 'firebase-firestore.js?real"; import * as R from "' + SDK + 'firebase-firestore.js?real";' +
            "export function getFirestore(app) { const db = R.getFirestore(app); R.connectFirestoreEmulator(db, '127.0.0.1', " + EPORT + ", { mockUserToken: { sub: 'u', email: window.__mail, email_verified: true } }); window.__db = db; window.__R = R; return db; }"));
        if (f === "firebase-auth.js") return route.fulfill(js("let cb = null; export const getAuth = () => ({}); export const getRedirectResult = async () => null; export class GoogleAuthProvider { setCustomParameters() {} }" +
            "const u = () => ({ uid: 'u', email: window.__mail }); export function onAuthStateChanged(a, f) { cb = f; setTimeout(() => f(u()), 5); return () => {}; } export async function signInWithPopup() { cb && cb(u()); } export const signInWithRedirect = signInWithPopup; export async function signOut() { cb && cb(null); }"));
        return route.fulfill(js(fs.readFileSync(path.join(DIR, "node_modules/firebase", f.split("?")[0]), "utf8")));
    });
    await context.addInitScript(function (o) { window.__mail = o.email; if (o.skew) { const n = Date.now; const D = Date; Date.now = function () { return n() + o.skew; }; window.Date = class extends D { constructor(...a) { if (a.length) super(...a); else super(n() + o.skew); } static now() { return n() + o.skew; } }; } }, { email: email, skew: opts.skew || 0 });
    const page = await context.newPage();
    page.on("pageerror", function (e) { errors.push(e.message); });
    await page.goto(BASE);
    await page.waitForSelector("#loginScreen:not(.hidden)");
    const d = { page: page, context: context, errors: errors, state: state };
    /* دخول مباشر بأول حساب محلي (اختبار الدخول نفسه في smoke.mjs) */
    d.enter = function (role) { return page.evaluate(function (r) { me = users().find(function (u) { return u.role === r; }) || users()[0]; saveSession(); if (!window.__quiet) { window.__quiet = 1; enforcePassword = async function () {}; } enterApp(); }, role || "manager"); };
    d.setup = function (o) {
        return page.evaluate(async function (o) {
            const set = clone(settingsRec()); set.shopName = o.shop || "shop";
            set.users = [{ id: "u-admin", username: "admin", name: "المدير", role: "manager", hash: o.h, mustChange: false }, { id: "u-c", username: "cash", name: "صراف", role: "cashier", hash: o.h, mustChange: false }];
            await commit([set, { id: "rate-USD-SYP", type: "rate", pair: "USD/SYP", buy: "138", sell: "140" }, { id: "rate-USD-TRY", type: "rate", pair: "USD/TRY", buy: "38", sell: "39" },
                { id: "opening", type: "opening", day: "", at: nowISO(), balances: { SYP: { qty: String(o.syp || 100000), unitCost: "0.007" }, USD: { qty: "1000", unitCost: "1" } } }]);
            me = users()[0]; saveSession();
        }, Object.assign({ h: "pbkdf2$1$00$00" }, o || {}));
    };
    d.op = function (usd, syp) { return page.evaluate(async function (a) { const r = { id: uid("x"), type: "exchange", no: nextNo("", "exchange"), day: openDay(), at: nowISO(), inCur: "USD", outCur: "SYP", inAmt: String(a[0]), outAmt: String(a[1]), rate: "138", pair: "USD/SYP", costMethod: "avg", refRates: E.refRatesToStrings(ST.refs), note: "" }; await commit([r]); return r.id; }, [usd, syp]); };
    d.rate = function (buy) { return page.evaluate(function (b) { return commit([Object.assign(clone(records.get("rate-USD-SYP")), { buy: b })], { validate: false }); }, buy); };
    d.enable = async function (ws) { await page.evaluate(function (w) { go("settings"); $("#fbWs").value = w; return syncAction("enable"); }, ws); };
    d.disable = function () { return page.evaluate(async function () { syncMeta.enabled = false; fbStopListen(); clearTimeout(fb.pushTimer); await saveSyncMeta(); }); };
    d.until = async function (fn, arg, ms) { try { await page.waitForFunction(fn, arg, { timeout: ms || 8000 }); return true; } catch (e) { return false; } };
    d.settled = function (ms) { return d.until(function () { return fb.status === "online" && !fb.pushing && !Object.keys(syncMeta.dirty).length; }, null, ms); };
    d.get = function (id) { return page.evaluate(function (i) { return records.get(i) || null; }, id); };
    d.info = function () { return page.evaluate(function () { return JSON.stringify({ en: syncMeta.enabled, st: fb.status, err: fb.error, dirty: Object.keys(syncMeta.dirty) }); }); };
    return d;
}
/* قراءة المخزن المشترك مباشرة (صلاحية مالك المحاكي) */
async function cloud(ws, id) {
    const r = await fetch("http://127.0.0.1:" + EPORT + "/v1/projects/work-1-c2965/databases/(default)/documents/workspaces/" + ws + "/records/" + id, { headers: { Authorization: "Bearer owner" } });
    return r.ok ? JSON.parse((await r.json()).fields.json.stringValue) : null;
}
const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

const scenarios = {
    async rules() {
        const mk = async function (mail) { const d = await device(mail); await d.page.evaluate(async function () { await fbLoadBackend(); }); return d; };
        const M = await mk(MGR), C = await mk(CSH), V = await mk(VWR), X = await mk("stranger@example.com");
        const put = function (d, id, rec, extra) {
            return d.page.evaluate(async function (a) {
                const R = window.__R, ref = R.doc(window.__db, "workspaces", "rules", "records", a.id);
                try { await R.setDoc(ref, Object.assign({ id: a.id, json: JSON.stringify(a.rec), updatedAt: a.rec.updatedAt || "1", deleted: !!a.rec.deleted, syncedAt: R.serverTimestamp() }, a.extra || {})); return true; } catch (e) { return false; }
            }, { id: id, rec: rec, extra: extra });
        };
        const act = function (d, what, id) { return d.page.evaluate(async function (a) { const R = window.__R, ref = R.doc(window.__db, "workspaces", "rules", "records", a.id); try { if (a.what === "del") await R.deleteDoc(ref); else await R.getDocFromServer(ref); return true; } catch (e) { return false; } }, { what: what, id: id }); };
        const ex = { id: "x1", type: "exchange", note: 'نص فيه "type":"audit"' };
        check("القواعد: المدير يضيف ويعدّل", await put(M, "x1", ex) && await put(M, "x1", Object.assign({ v: 2 }, ex)));
        check("القواعد: المدير يحفظ الإعدادات والأسعار", await put(M, "settings", { id: "settings", type: "settings" }) && await put(M, "r1", { id: "r1", type: "rate" }));
        check("القواعد: الصرّاف يضيف صرافة وتدقيقاً وجرداً بلا تسوية", await put(C, "x2", { id: "x2", type: "exchange" }) && await put(C, "a1", { id: "a1", type: "audit" }) && await put(C, "k1", { id: "k1", type: "count", settled: false }));
        check("القواعد: الصرّاف لا يعدّل ولا يغيّر الإعدادات أو الأسعار أو الصندوق", !(await put(C, "x1", { id: "x1", type: "exchange", hack: 1 })) && !(await put(C, "settings", { id: "settings", type: "settings", users: [] })) && !(await put(C, "r2", { id: "r2", type: "rate" })) && !(await put(C, "c1", { id: "c1", type: "cash" })) && !(await put(C, "k2", { id: "k2", type: "count", settled: true })));
        check("القواعد: الصرّاف لا يخفي نوعاً خلف نوع", !(await put(C, "c2", { a: { type: "exchange" }, id: "c2", type: "cash" })));
        check("القواعد: المشاهد يقرأ فقط", await act(V, "get", "x1") && !(await put(V, "x3", { id: "x3", type: "exchange" })));
        check("القواعد: بريد غير مسموح لا يقرأ ولا يكتب", !(await act(X, "get", "x1")) && !(await put(X, "x4", { id: "x4", type: "exchange" })));
        check("القواعد: لا حذف نهائياً ولا تعديل لسجل التدقيق حتى للمدير", !(await act(M, "del", "x1")) && !(await put(M, "a1", { id: "a1", type: "audit", v: 2 })));
        check("القواعد: وقت المزامنة من الخادم فقط، وبلا حقول زائدة", !(await put(M, "x5", ex, { syncedAt: "2020" })) && !(await put(M, "x5", ex, { extra: 1 })));
        const anon = await fetch("http://127.0.0.1:" + EPORT + "/v1/projects/work-1-c2965/databases/(default)/documents/workspaces/rules/records/settings");
        check("القواعد: بلا تسجيل دخول لا قراءة", anon.status === 403, anon.status);
    },
    async share() {
        const A = await device(MGR), B = await device(MGR);
        await A.setup(); await A.enter(); await A.enable("share"); check("مشاركة: الجهاز الأول يرفع كل شيء", await A.settled(), await A.info());
        await B.enter(); await B.enable("share");
        check("مشاركة: الجهاز الثاني الجديد يستلم الصندوق", await B.until(function () { return hasOpening() && ST.curs.SYP.qty.eq(100000); }), await B.info());
        await B.enter();
        const [a, b] = await Promise.all([A.op(100, 13800), B.op(50, 6900)]);
        const same = function () { return byType("exchange").length === 2 && ST.curs.USD.qty.eq(1150) && ST.curs.SYP.qty.eq(79300); };
        check("مشاركة: عمليتان في الوقت نفسه تصلان للجهازين بالأرصدة نفسها", await A.until(same) && await B.until(same));
        await A.page.evaluate(function (id) { const r = clone(records.get(id)); r.deleted = true; return commit([r]); }, b);
        check("مشاركة: الحذف المنطقي يصل", await B.until(function (id) { return records.get(id).deleted === true; }, b));
        /* انقطاع وعودة */
        await B.context.setOffline(true); const c = await B.op(10, 1380); await wait(1800);
        check("انقطاع: العملية محفوظة محلياً ومعلّقة", !!(await B.get(c)) && (await B.info()).indexOf(c) >= 0);
        await B.context.setOffline(false);
        check("عودة الاتصال: تُرفع وتصل للجهاز الآخر دون تدخل", await A.until(function (id) { return records.has(id); }, c, 45000), await B.info());
        check("مشاركة: لا أخطاء JavaScript", !A.errors.concat(B.errors).length, A.errors.concat(B.errors).join(" | "));
    },
    async stale() {
        const A = await device(MGR), B = await device(MGR);
        await A.setup(); await A.enter(); await A.enable("stale"); await A.settled();
        await B.enter(); await B.enable("stale"); await B.until(function () { return hasOpening(); }); await B.enter(); await B.settled();
        await B.disable();
        await wait(20); await A.rate("139"); await A.settled(); await wait(300);
        await B.enable("stale"); await B.settled(); await wait(1500);
        check("جهاز قديم البيانات لا يكتب فوق الأحدث في السحابة", (await cloud("stale", "rate-USD-SYP")).buy === "139", JSON.stringify(await cloud("stale", "rate-USD-SYP")));
        check("الجهاز القديم يستلم الأحدث", (await B.get("rate-USD-SYP")).buy === "139");
    },
    async restore() {
        const A = await device(MGR), B = await device(MGR);
        await A.setup(); await A.enter(); await A.enable("restore"); await A.settled();
        await B.enter(); await B.enable("restore"); await B.until(function () { return hasOpening(); }); await B.enter(); await B.settled();
        const backup = await A.page.evaluate(function () { return JSON.stringify(backupPayload()); });
        await wait(20); await A.rate("139.5"); const x = await B.op(20, 2760);
        await A.until(function (id) { return records.has(id); }, x); await A.settled(); await wait(500);
        await A.page.evaluate(function (j) { restoreFromFile(new File([j], "b.json")); }, backup);
        await A.page.click('.modal [data-modal="ok"]');
        check("استعادة نسخة قديمة: عمليات الجهاز الآخر تعود من السحابة", await A.until(function (id) { return records.has(id); }, x), await A.info());
        await wait(1800);
        check("استعادة نسخة قديمة: لا تُستبدل البيانات الأحدث في السحابة", (await cloud("restore", "rate-USD-SYP")).buy === "139.5");
        check("استعادة نسخة قديمة: الجهاز نفسه يعود للأحدث", (await A.get("rate-USD-SYP")).buy === "139.5", (await A.get("rate-USD-SYP")).buy);
    },
    async cashier() {
        const A = await device(MGR), C = await device(CSH);
        await A.setup(); await A.enter(); await A.enable("cashier"); await A.settled();
        await C.enter(); await C.enable("cashier"); await C.until(function () { return hasOpening(); }); await C.enter("cashier"); await C.settled();
        await C.page.evaluate(async function () { const s = clone(settingsRec()); s.shopName = "ممنوع"; await commit([s], { validate: false }); });
        const x = await C.op(30, 4140);
        check("سجل مرفوض من القواعد لا يوقف رفع عمليات الصرّاف", await A.until(function (id) { return records.has(id); }, x, 10000), await C.info());
        check("المرفوض يبقى معلّقاً مع رسالة واضحة", /settings/.test(await C.info()) && (await C.page.evaluate(function () { return fb.error; })).length > 0, await C.info());
        check("إعدادات السحابة لم تتغير", (await cloud("cashier", "settings")).shopName === "shop");
    },
    async lateOnline() {
        const A = await device(MGR), B = await device(MGR);
        await A.setup(); await A.enter(); await A.enable("late"); await A.settled();
        await B.enter(); await B.enable("late"); await B.until(function () { return hasOpening(); }); await B.enter(); await B.settled();
        B.state.offline = true; await B.page.reload(); await B.page.waitForSelector("#app:not(.hidden)");
        await B.until(function () { return fb.status === "error"; });
        await B.enter(); const x = await B.op(5, 690);
        B.state.offline = false; await B.page.evaluate(function () { window.dispatchEvent(new Event("online")); });
        check("فتح النظام دون إنترنت ثم عودته: المزامنة تبدأ دون إعادة تحميل", await A.until(function (id) { return records.has(id); }, x, 15000), await B.info());
    },
    async twoOpenings() {
        const A = await device(MGR), B = await device(MGR);
        await A.setup({ syp: 100000 }); await A.enter(); await A.enable("two"); await A.settled();
        await wait(20); await B.setup({ syp: 777 }); await B.enter(); await B.op(1, 138); await B.enable("two"); await wait(3000);
        check("صندوقان افتتاحيان مختلفان: السحابة لا تُستبدل", (await cloud("two", "opening")).balances.SYP.qty === "100000", JSON.stringify(await cloud("two", "opening")));
        check("صندوقان مختلفان: لا يختلط أي جهاز بالآخر، مع تنبيه", (await B.get("opening")).balances.SYP.qty === "777" && (await A.page.evaluate(function () { return byType("exchange").length; })) === 0 && !(JSON.parse(await B.info()).en), await B.info());
    },
    async clock() {
        const A = await device(MGR, { skew: 3600000 }), B = await device(MGR);
        await A.setup(); await A.enter(); await A.enable("clock"); await A.settled();
        await B.enter(); await B.enable("clock"); await B.until(function () { return hasOpening(); }); await B.enter(); await B.settled();
        await B.rate("139"); await B.settled(); await wait(800);
        check("تعديل من جهاز ساعته متأخرة لا يضيع", (await cloud("clock", "rate-USD-SYP")).buy === "139" && (await A.get("rate-USD-SYP")).buy === "139", (await A.get("rate-USD-SYP")).buy);
    }
};
const only = process.argv.slice(2);
await Promise.all(Object.keys(scenarios).filter(function (k) { return !only.length || only.indexOf(k) >= 0; }).map(function (k) {
    return scenarios[k]().catch(function (e) { check(k + ": اكتمل السيناريو", false, e.message); });
}));
await browser.close(); server.close(); emu.kill(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? "\n" + failed + " فاشل" : "\nكل الاختبارات ناجحة");
process.exit(failed ? 1 : 0);
