/* تبويبات صفحة الإعدادات (1.6.0). بيانات وهمية. التشغيل: node tests/settings-tabs.mjs — وللصور: SHOT=مجلد */
import { createRequire } from "module";
import fs from "fs";
import { createServer } from "./serve.mjs";
const require = createRequire(import.meta.url);
let pw; try { pw = require("playwright"); } catch (e) { pw = require("/opt/node22/lib/node_modules/playwright"); }
const server = createServer();
await new Promise(function (r) { server.listen(0, "127.0.0.1", r); });
const BASE = "http://127.0.0.1:" + server.address().port + "/index.html", SHOT = process.env.SHOT;
if (SHOT) fs.mkdirSync(SHOT, { recursive: true });
let failed = 0, passed = 0;
function check(name, ok, detail) { console.log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : " — " + detail)); if (ok) passed++; else failed++; }

/* 39 عملية وهمية على يومين */
const seed = async function () {
    const set = clone(settingsRec()); set.users[0].hash = "pbkdf2$1$00$00"; set.shopName = "محل تجريبي";
    const d0 = clockDay(), rf = { SYP: "139", TRY: "38.5" };
    await commit([set, { id: "rate-USD-SYP", type: "rate", pair: "USD/SYP", buy: "138", sell: "140" }, { id: "rate-USD-TRY", type: "rate", pair: "USD/TRY", buy: "38", sell: "39" }, { id: "rate-TRY-SYP", type: "rate", pair: "TRY/SYP", buy: "3.5", sell: "3.7" },
        { id: "opening", type: "opening", day: "", at: E.addDays(d0, -1) + "T00:00:01.000Z", balances: { SYP: { qty: "9000000", unitCost: "0.00699" }, USD: { qty: "98765.43", unitCost: "1" }, TRY: { qty: "145678.9", unitCost: "0.026" } } }]);
    const L = [], notes = ["", "زبون دائم", "دفع على دفعتين واستلم الباقي مساءً", ""];
    for (let i = 0; i < 39; i++) {
        const k = i % 3, old = i < 14, usd = 100 + i * 10;
        const o = k === 0 ? { inCur: "USD", outCur: "SYP", inAmt: String(usd), outAmt: String(usd * 138.25), rate: "138.25", pair: "USD/SYP" } :
            k === 1 ? { inCur: "SYP", outCur: "USD", inAmt: "15400", outAmt: "110", rate: "140.000000", pair: "USD/SYP" } : { inCur: "TRY", outCur: "SYP", inAmt: "1000", outAmt: "3512.5", rate: "3.5125", pair: "TRY/SYP" };
        L.push(Object.assign({ id: "x" + i, type: "exchange", no: "QAZ-" + String(i + 1).padStart(6, "0"), day: old ? E.addDays(d0, -1) : d0, at: new Date(Date.now() - (old ? 864e5 : 0) - (40 - i) * 1000).toISOString(), costMethod: "avg", refRates: rf, note: notes[i % 4] }, o));
    }
    await commit(L, { validate: false });
    me = users()[0]; saveSession(); enterApp();
};
/* نسبة التباين الفعلية على الشاشة، بعد دمج الخلفيات الشفافة */
const contrast = function (sel) {
    const cv = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const px = function (list) { cv.clearRect(0, 0, 1, 1); list.forEach(function (c) { cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); }); return Array.from(cv.getImageData(0, 0, 1, 1).data).slice(0, 3); };
    const lum = function (c) { const v = c.map(function (x) { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
    return Array.from(document.querySelectorAll(sel)).filter(function (e) { return e.getClientRects().length && !e.disabled; }).map(function (e) {
        const bgs = []; for (let n = e; n; n = n.parentElement) bgs.unshift(getComputedStyle(n).backgroundColor);
        const bg = px(["#fff"].concat(bgs)), fg = px(["#fff"].concat(bgs, [getComputedStyle(e).color]));
        const a = lum(bg), b = lum(fg), r = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        return { r: r, t: (e.className + " " + e.textContent.trim()).slice(0, 60) };
    }).filter(function (x) { return x.r < 4.5; }).map(function (x) { return x.r.toFixed(2) + " " + x.t; });
};
const browser = await pw.chromium.launch();
async function open(w, h, theme) {
    const page = await (await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: SHOT ? 2 : 1 })).newPage();
    page.errs = []; page.on("pageerror", function (e) { page.errs.push(e.message); }); page.on("console", function (m) { if (m.type() === "error") page.errs.push(m.text()); });
    await page.addInitScript(function (t) { localStorage.setItem("sx_theme", t); window.print = function () { }; }, theme);
    await page.goto(BASE); await page.waitForSelector("#loginScreen:not(.hidden)"); await page.evaluate(seed);
    return page;
}
const rect = function (page, q) { return page.evaluate(function (s) { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width }; }, q); };
const nav = function (page, s) { return page.evaluate(function (x) { document.querySelector("#toasts").innerHTML = ""; go(x); }, s); };
async function shot(page, name) { if (SHOT) { await page.waitForTimeout(900); await page.screenshot({ path: SHOT + "/" + name + ".png" }); } }


const TABS = ["general", "currencies", "accounting", "users", "sync", "backup"];
const seen = function (page) { return page.evaluate(function () { return Array.from(document.querySelectorAll(".set-panel")).filter(function (p) { return p.getBoundingClientRect().height > 0; }).map(function (p) { return p.dataset.panel; }).join(); }); };

async function behaviour() {
    const page = await open(1366, 768, "light");
    await page.evaluate(function () { bkSave({ auto: false }); });
    await nav(page, "settings");
    const all = await page.evaluate(function () {
        const n = function (q) { return document.querySelectorAll("#main " + q).length; };
        return { tabs: Array.from(document.querySelectorAll("[data-stab]")).map(function (b) { return b.dataset.stab; }).join(), one: ["#stCost", "#stRound", "#stVal", "#stDev2", "#stShop", "#stClose", "#stHour", "#stTz", "#stDev", "#lookCard", "#syncPanel", "#fbWs", "#backupPanel", '[data-act="theme"]', '[data-act="backup"]', '[data-act="restore"]', '[data-act="export-xlsx"]', '[data-act="wipe"]', '[data-act="add-user"]', '[data-act="save-settings"]'].filter(function (q) { return n(q) !== 1; }), many: [n("[data-sc]"), n("[data-ref]"), n("[data-notes]"), n("[data-pw]")] };
    });
    check("ستة تبويبات وكل إعداد قديم موجود مرة واحدة", all.tabs === TABS.join() && !all.one.length && all.many.join() === "18,2,3,1", JSON.stringify(all));
    check("يفتح على «عام» وتبويب واحد ظاهر", (await seen(page)) === "general", await seen(page));
    /* تعديل في ثلاثة تبويبات وحفظ واحد */
    await page.fill("#stShop", "محل الاختبار"); await page.click('[data-stab="currencies"]'); await page.fill('[data-notes="TRY"]', "200 50");
    await page.click('[data-stab="accounting"]'); await page.selectOption("#stHour", "3"); await page.click('[data-stab="users"]');
    check("زر الحفظ يختفي حيث لا حقول تُحفظ", !(await page.isVisible('[data-act="save-settings"]')), "ظاهر");
    await page.click('[data-stab="general"]');
    check("ما كُتب يبقى عند التنقل، ونقطة على كل تبويب معدّل", (await page.inputValue("#stShop")) === "محل الاختبار" && await page.evaluate(function () { return Array.from(document.querySelectorAll(".dirty")).map(function (b) { return b.dataset.stab; }).join(); }) === "general,currencies,accounting" && /العملات، الحساب والإقفال/.test(await page.textContent("#setDirty")), await page.textContent("#setDirty"));
    await shot(page, "1366-light-dirty");
    await page.evaluate(function () { document.activeElement.blur(); renderSoft(); });
    check("تحديث من جهاز آخر لا يمسح التعديلات ولا يغيّر التبويب", (await page.inputValue("#stShop")) === "محل الاختبار" && (await page.$$(".dirty")).length === 3 && (await seen(page)) === "general", await seen(page));
    await page.click('[data-act="save-settings"]'); await page.waitForSelector(".toast.ok");
    const sv = await page.evaluate(function () { const s = settingsRec(); return [s.shopName, s.denoms.TRY.join("-"), s.dayStartHour, document.querySelectorAll(".dirty").length].join(); });
    check("حفظ واحد يحفظ كل التبويبات", sv === "محل الاختبار,200-50,3,0", sv);
    /* الخطأ يفتح تبويبه */
    await page.click('[data-stab="accounting"]'); await page.fill("#stDev2", "900"); await page.click('[data-stab="general"]'); await page.click('[data-act="save-settings"]'); await page.waitForSelector(".toast.bad");
    check("خطأ في تبويب آخر: يُفتح ويُحدَّد الحقل", (await seen(page)) === "accounting" && await page.evaluate(function () { return document.activeElement.id === "stDev2"; }), await seen(page));
    await page.fill("#stDev2", ""); await page.click('[data-stab="currencies"]'); await page.fill('[data-sc="name"][data-i="2"]', ""); await page.click('[data-stab="general"]');
    await page.evaluate(function () { document.querySelector("#toasts").innerHTML = ""; }); await page.click('[data-act="save-settings"]'); await page.waitForSelector(".toast.bad");
    check("اسم عملة فارغ: يفتح «العملات»", (await seen(page)) === "currencies" && await page.evaluate(function () { return document.activeElement.dataset.sc === "name"; }), await seen(page));
    /* الأسهم وتذكر آخر تبويب */
    await page.focus('[data-stab="currencies"]'); await page.keyboard.press("ArrowLeft"); await page.keyboard.press("ArrowLeft");
    check("الأسهم تنقل بين التبويبات", (await seen(page)) === "users" && await page.evaluate(function () { return document.activeElement.dataset.stab === "users"; }), await seen(page));
    await page.reload(); await page.waitForSelector(".set-tabs");
    check("آخر تبويب يُفتح بعد إعادة التحميل", (await seen(page)) === "users", await seen(page));
    /* الروابط المباشرة */
    await nav(page, "more"); await page.click('#main [data-act="sync"]');
    check("«المزامنة» من المزيد تفتح تبويبها", (await seen(page)) === "sync", await seen(page));
    await nav(page, "close"); await page.click('#main [data-stab="accounting"]');
    check("«تغيير الإعدادات» من الإقفال يفتح الحساب والإقفال", (await seen(page)) === "accounting", await seen(page));
    await page.keyboard.press("Control+k"); await page.fill("#findQ", "النسخ"); await page.click('.find-item:has-text("تبويب في الإعدادات")'); await page.waitForTimeout(200);
    check("البحث يفتح تبويب الإعدادات", (await seen(page)) === "backup", await seen(page));
    await page.evaluate(function () { me = Object.assign({}, me, { role: "cashier" }); go("settings"); });
    const cs = await page.evaluate(function () { return Array.from(document.querySelectorAll("[data-stab]")).map(function (b) { return b.dataset.stab; }).join() + "|" + document.querySelectorAll('[data-act="wipe"], [data-act="save-settings"], #stShop, [data-sc]').length; });
    check("الصرّاف: عام والمستخدمون والمزامنة فقط", cs === "general,users,sync|0" && (await seen(page)) === "general", cs);
    check("السلوك: لا أخطاء", !page.errs.length, page.errs.join(" | "));
    await page.context().close();
}

async function look(w, h, theme) {
    const page = await open(w, h, theme), tag = w + "×" + h + (theme === "dark" ? " ليلي" : " نهاري"), wide = [], low = [];
    await page.evaluate(function () { bkSave({ auto: false }); });
    for (const f of ["xl", "m"]) for (const t of TABS) {
        await page.evaluate(function (x) { lsSet("sx_font", x[0]); applyLook(); openSettings(x[1]); }, [f, t]);
        await page.waitForTimeout(f === "m" ? 620 : 60);
        const out = await page.evaluate(function () {
            const off = Array.from(document.querySelectorAll("#main .set-tabs *, #main .set-panel:not([hidden]) *, #setSave *")).some(function (e) { const r = e.getBoundingClientRect(); return r.width && !e.closest(".table-wrap, .reveal-toggle, .sr-only") && (r.left < -1 || r.right > innerWidth + 1); });
            const cut = Array.from(document.querySelectorAll("[data-stab] span")).some(function (e) { return e.scrollWidth > e.parentElement.clientWidth; });
            return off || cut || document.documentElement.scrollWidth > innerWidth + 1;
        });
        if (out) wide.push(f + ":" + t);
        if (f === "m") {
            (await page.evaluate(contrast, ".set-tabs button, #main .set-panel:not([hidden]) .btn")).forEach(function (x) { low.push(t + ": " + x); });
            await shot(page, w + "-" + theme + "-" + t);
        }
    }
    const tap = await page.$$eval("[data-stab]", function (l) { return l.every(function (b) { return b.getBoundingClientRect().height >= 44; }); });
    check(tag + ": لا شيء خارج الشاشة في أي تبويب، حتى بأكبر خط", !wide.length, wide.join(" | "));
    check(tag + ": التباين ≥ 4.5 وارتفاع التبويب ≥ 44", !low.length && tap, low.slice(0, 5).join(" | "));
    check(tag + ": لا أخطاء", !page.errs.length, page.errs.join(" | "));
    await page.context().close();
}

const parts = [behaviour].concat([[1366, 768, "light"], [1366, 768, "dark"], [390, 844, "light"], [390, 844, "dark"]].map(function (a) { return function () { return look(a[0], a[1], a[2]); }; }));
await Promise.all(parts.map(function (f) { return f().catch(function (e) { check("تعطل جزء " + (f.name || "القياسات"), false, e.stack.slice(0, 500)); }); }));
await browser.close(); server.close();
console.log(failed ? "فشل " + failed + " من " + (failed + passed) : "نجحت كل فحوص تبويبات الإعدادات (" + passed + ")");
process.exit(failed ? 1 : 0);
