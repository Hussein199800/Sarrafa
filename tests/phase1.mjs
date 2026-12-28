/* المرحلة 1 (28/12/2026): الطباعة، وصفحة الصرافة على 1366×768، وأزرار السجل، وألوان الأزرار والتنبيهات.
   بيانات وهمية فقط. التشغيل: node tests/phase1.mjs   — وللصور وملف PDF: SHOT=مجلد node tests/phase1.mjs */
import { createRequire } from "module";
import fs from "fs";
import zlib from "zlib";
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
const pdfPages = function (buf) {
    let raw = buf.toString("latin1");
    for (const m of raw.matchAll(/stream\r?\n/g)) { try { raw += zlib.inflateSync(buf.subarray(m.index + m[0].length)).toString("latin1"); } catch (e) { /* مقطع غير مضغوط */ } }
    const box = /MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)/.exec(raw);
    return { n: (raw.match(/\/Type\s*\/Page\b/g) || []).length, w: Number(box[1]), h: Number(box[2]) };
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
const ORDER = { dashboard: 1, exchange: 1, log: 1, cashbox: 1, close: 1, reports: 1, settings: 1, withdraw: 1, count: 1, pcount: 1, costs: 1, rates: 1, register: 1, more: 1 };

async function screen(w, h, theme) {
    const page = await open(w, h, theme), tag = w + "×" + h + (theme === "dark" ? " ليلي" : " نهاري"), file = w + "-" + theme + "-";
    /* صفحة الصرافة */
    await nav(page, "exchange"); await page.fill("#exInAmt", "500"); await page.waitForTimeout(700);
    const tab = await rect(page, "#tabbar"), save = await rect(page, '[data-act="save"]'), quick = await rect(page, "#exQuick"), inp = await rect(page, "#exInAmt");
    check(tag + ": الخانات والربح وزر الحفظ معاً فوق الشريط دون تمرير", inp.t > 60 && quick.b <= save.t && save.b <= tab.t && await page.evaluate(function () { return window.scrollY === 0; }), JSON.stringify([inp, quick, save, tab]));
    await shot(page, file + "exchange");
    await page.fill("#exRate", "160"); await page.waitForTimeout(100);
    const s2 = await rect(page, '[data-act="save"]');
    if (w > 640) check(tag + ": يبقى زر الحفظ ظاهراً مع تنبيه السعر البعيد", s2.b <= tab.t, JSON.stringify(s2));
    await page.click('[data-act="use-default"]');
    check(tag + ": زر «استخدم السعر الافتراضي» يصلح السعر البعيد", (await page.inputValue("#exRate")) === "138" && (await page.inputValue("#exOutAmt")) === "69000", await page.inputValue("#exRate"));
    /* سجل العمليات */
    await nav(page, "log"); await page.waitForTimeout(700);
    const wrap = await rect(page, "#main .table-wrap"), out = [];
    for (const q of ["data-edit", "data-hist", "data-del"]) { const b = await rect(page, "#main tbody tr [" + q + "]"); if (b.l < wrap.l - 1 || b.r > wrap.r + 1 || b.w < 30) out.push(q + JSON.stringify(b)); }
    check(tag + ": أزرار تعديل وحذف وسجل التدقيق داخل الجزء الظاهر", !out.length, out.join());
    const ed = await rect(page, "#main tbody tr [data-edit]"), de = await rect(page, "#main tbody tr [data-del]"), hi = await rect(page, "#main tbody tr [data-hist]");
    check(tag + ": الحذف مفصول بمسافة", Math.max(hi.l - de.r, de.l - hi.r) >= 12 && Math.max(ed.l - de.r, de.l - ed.r) >= 12, JSON.stringify([ed, hi, de]));
    await shot(page, file + "log");
    /* نافذة الحذف */
    await page.click('#main [data-del="x38"]'); await page.waitForSelector(".modal.is-danger"); await page.waitForTimeout(700);
    const m = await page.evaluate(function () {
        const b = document.querySelector(".modal"), bar = getComputedStyle(b, "::before");
        return { t: b.textContent, ok: b.querySelector('[data-modal="ok"]').textContent.trim(), icon: !!b.querySelector('[data-modal="ok"] .ti'), focus: document.activeElement.dataset.modal, bar: bar.backgroundColor + bar.height };
    });
    check(tag + ": نافذة الحذف تذكر الرقم والمبلغين", m.t.indexOf("QAZ-000039") >= 0 && m.t.indexOf("1,000.00") >= 0 && m.t.indexOf("3,513") >= 0, m.t);
    check(tag + ": نص الزر هو الفعل، والتركيز على «إلغاء»، وشريط أحمر أعلاها", m.ok === "حذف العملية" && m.icon && m.focus === "cancel" && /rgb\((179, 38, 30|196, 54, 44)\)8px/.test(m.bar), JSON.stringify(m));
    const low = await page.evaluate(contrast, ".modal .btn, .modal .kv div, .modal p, .modal h3");
    check(tag + ": تباين النافذة ≥ 4.5", !low.length, low.join(" | "));
    await shot(page, file + "delete");
    await page.keyboard.press("Enter"); await page.waitForFunction(function () { return !document.querySelector(".modal"); });
    check(tag + ": Enter لا يحذف", await page.evaluate(function () { return !records.get("x38").deleted; }), "حُذفت");
    /* تباين كل الأزرار والتنبيهات في كل الصفحات */
    const bad = [];
    for (const sec of Object.keys(ORDER)) {
        await nav(page, sec); await page.waitForTimeout(650);
        (await page.evaluate(contrast, "#main .btn, #main .alert > div, #main .alert, #main .seg button")).forEach(function (x) { bad.push(sec + ": " + x); });
    }
    check(tag + ": تباين الأزرار والتنبيهات ≥ 4.5 في كل الصفحات", !bad.length, bad.slice(0, 8).join(" | "));
    /* الرسائل العائمة */
    await nav(page, "dashboard");
    await page.evaluate(function () { toast("حُفظت العملية <b>QAZ-000040</b>.", "ok", 60000); toast("وصل تغييران من جهاز آخر.", "info", 60000); toast("تأثرت أيام مقفلة لاحقة وتحتاج إعادة اعتماد.", "warn"); toast("لم تُحفظ العملية: الرصيد غير كافٍ. أضف رصيداً ثم أعد المحاولة.", "bad"); });
    await page.waitForTimeout(600);
    const bg = await page.evaluate(function () { return Array.from(document.querySelectorAll(".toast")).map(function (t) { return getComputedStyle(t).backgroundColor; }); });
    check(tag + ": لكل نوع رسالة لون خلفية مختلف", new Set(bg).size === 4, bg.join());
    const lowT = await page.evaluate(contrast, ".toast");
    check(tag + ": تباين الرسائل ≥ 4.5", !lowT.length, lowT.join(" | "));
    await shot(page, file + "messages");
    check(tag + ": لا أخطاء في الصفحة", !page.errs.length, page.errs.join(" | "));
    await page.context().close();
}

async function print() {
    const page = await open(1366, 768, "dark");
    const pdf = async function (type, file) {
        await page.evaluate(function (k) { printReport(buildReport(k, "", "")); }, type); await page.waitForTimeout(150);
        const buf = await page.pdf({ preferCSSPageSize: true, path: SHOT ? SHOT + "/" + file + ".pdf" : undefined });
        return pdfPages(buf);
    };
    const daily = await pdf("daily", "daily"), pairs = await pdf("pairs", "pairs");
    check("طباعة: تقرير العمليات (12 عموداً) أفقي على A4", daily.w > daily.h && Math.round(daily.w) === 842, JSON.stringify(daily));
    check("طباعة: 39 عملية في صفحتين أو ثلاث", daily.n >= 2 && daily.n <= 3, JSON.stringify(daily));
    check("طباعة: تقرير الأزواج (6 أعمدة) عمودي", pairs.w < pairs.h, JSON.stringify(pairs));
    /* الأعمدة كلها داخل عرض الورقة (277 مم للطباعة) */
    await page.evaluate(function () { printReport(buildReport("daily", "", "")); });
    await page.emulateMedia({ media: "print" }); await page.setViewportSize({ width: 1046, height: 718 });
    const m = await page.evaluate(function () {
        const a = document.querySelector("#printArea"), t = a.querySelector("table"), r = t.getBoundingClientRect(), one = function (el) { return new Set(Array.from(el.getClientRects()).map(function (r) { return Math.round(r.top / 4); })).size === 1; };
        const rows = Array.from(t.tBodies[0].rows).slice(0, 39), heads = Array.from(t.tHead.rows[0].cells).map(function (c) { return c.textContent; });
        const cs = getComputedStyle(rows[0]);
        return { l: r.left, r: r.right, w: innerWidth, sw: document.documentElement.scrollWidth, note: rows[1].cells[11].textContent, noteL: rows[1].cells[11].getBoundingClientRect().left, collapse: getComputedStyle(t).borderCollapse, thead: getComputedStyle(t.tHead).display, inside: cs.breakInside,
            rate: rows[1].cells[heads.indexOf("سعر الصرف")].textContent, rate2: rows[0].cells[heads.indexOf("سعر الصرف")].textContent,
            oneLine: rows.every(function (x) { return one(x.cells[0].firstChild) && one(x.cells[heads.indexOf("سعر التكلفة")].firstChild); }), px: parseFloat(getComputedStyle(rows[0].cells[0]).fontSize) };
    });
    check("طباعة: عمود الملاحظات كامل ولا قص عند الحافة", m.note === "زبون دائم" && m.noteL >= 0 && m.l >= 0 && m.r <= m.w + 1 && m.sw <= m.w + 1, JSON.stringify(m));
    check("طباعة: حدود مفردة، ورأس يتكرر، وصف لا ينقسم", m.collapse === "collapse" && m.thead === "table-header-group" && m.inside === "avoid", JSON.stringify(m));
    check("طباعة: السعر دون أصفار زائدة", m.rate === "140" && m.rate2 === "138.25", m.rate + " " + m.rate2);
    check("طباعة: رقم العملية وسعر التكلفة في سطر واحد، والخط مقروء", m.oneLine && m.px >= 10, JSON.stringify(m));
    const x = await page.evaluate(function () { const r = buildReport("daily", "", ""); return [typeof r.rows[1][7].n, r.rows[1][7].n]; });
    check("Excel: السعر يبقى رقماً", x[0] === "number" && x[1] === 140, JSON.stringify(x));
    await page.context().close();
}

async function behaviour() {
    const page = await open(1366, 768, "light");
    const color = function (q) { return page.evaluate(function (s) { const e = document.querySelector(s); return e ? getComputedStyle(e).backgroundColor : "غير موجود " + s; }, q); };
    const RED = "rgb(179, 38, 30)", GREEN = "rgb(29, 116, 70)", AMBER = "rgb(242, 181, 58)", BLUE = "rgb(230, 239, 250)", XL = "rgb(223, 243, 239)";
    const map = [["log", "[data-del]", RED], ["log", "[data-edit]", AMBER], ["log", '[data-act="print"]', BLUE], ["log", '[data-act="xlsx"]', XL], ["exchange", '[data-act="save"]', GREEN], ["rates", '[data-act="save-rates"]', GREEN],
        ["withdraw", '[data-act="wd-save"]', RED], ["settings", '[data-act="save-settings"]', GREEN], ["settings", '[data-act="restore"]', RED], ["settings", '[data-act="wipe"]', RED], ["settings", "[data-ue]", AMBER], ["settings", '[data-act="export-xlsx"]', XL],
        ["reports", '[data-act="print"]', BLUE], ["reports", '[data-act="xlsx"]', XL], ["close", '[data-act="close-today"]', GREEN], ["close", '[data-act="reopen"]', AMBER], ["count", '[data-act="count-approve"]', GREEN], ["pcount", '[data-act="pc-save"]', GREEN], ["pcount", '[data-act="pc-print"]', BLUE], ["costs", "[data-cost]:not(.primary)", AMBER]];
    const wrong = [];
    for (const m of map) { await nav(page, m[0]); await page.waitForTimeout(20); const c = await color("#main " + m[1]); if (c !== m[2]) wrong.push(m.join(" ") + " ← " + c); }
    for (const t of [["withdraw", RED], ["zero", RED], ["replace", AMBER]]) { await nav(page, "cashbox"); await page.click('[data-tab="' + t[0] + '"]'); const c = await color('[data-act="cash-save"]'); if (c !== t[1]) wrong.push(t.join(" ") + " ← " + c); }
    check("كل وظيفة بلونها الثابت في كل الصفحات", !wrong.length, wrong.join(" | "));
    await nav(page, "more"); const lo = await color('[data-act="logout"]');
    check("تسجيل الخروج محايد لا أحمر", lo === "rgba(0, 0, 0, 0)", lo);
    const noIcon = [];
    for (const sec of Object.keys(ORDER)) { await nav(page, sec); (await page.evaluate(function () { return Array.from(document.querySelectorAll("#main .danger.btn, #main .act-danger, #main .act-edit, #main .success, #main .act-print, #main .act-xlsx")).filter(function (b) { return !b.querySelector(".ti") || !b.textContent.trim(); }).map(function (b) { return b.outerHTML.slice(0, 90); }); })).forEach(function (x) { noIcon.push(sec + " " + x); }); }
    check("كل زر ملوّن معه أيقونة ونص", !noIcon.length, noIcon.join(" | "));
    /* بقاء الخطأ والتحذير */
    await nav(page, "dashboard");
    await page.evaluate(function () { toast("تم", "ok", 300); toast("معلومة", "info", 300); toast("خطأ", "bad", 300); toast("تحذير", "warn", 300); toast("خطأ", "bad"); });
    await page.waitForTimeout(600);
    const left = await page.evaluate(function () { return Array.from(document.querySelectorAll(".toast .toast-text")).map(function (t) { return t.textContent; }).join(); });
    check("الخطأ والتحذير يبقيان دون تكرار، والنجاح والمعلومة يختفيان", left === "تحذير,خطأ", left);
    await page.click(".toast.bad .toast-text"); const still = await page.$(".toast.bad"); await page.click(".toast.bad .toast-x");
    check("الخطأ يُغلق بزر × فقط", !!still && !(await page.$(".toast.bad")), "");
    /* التنبيهات البارزة وأزرارها */
    const al = function () { return page.evaluate(function () { return Array.from(document.querySelectorAll("#alerts .alert")).map(function (a) { return a.className + ":" + (a.querySelector("[data-fix]") || { dataset: {} }).dataset.fix; }).join(" | "); }); };
    await nav(page, "dashboard");
    check("يوم غير مقفل: تنبيه كهرماني مع زر", (await al()).indexOf("alert warn has-act:close-past") >= 0, await al());
    const before = await page.evaluate(function () { return JSON.stringify([E.realized(sumDays(function () { return true; })).toFixed(8), Object.keys(ST.curs).map(function (k) { return ST.curs[k].qty.toFixed(); })]); });
    /* النسخ التلقائي بعد الإقفال يزيل تنبيه النسخة وحده (يفحصه phase34)؛ هنا يُفحص الزر اليدوي */
    await page.evaluate(function () { bkSave({ auto: false }); });
    await page.click('[data-fix="close-past"]'); await page.waitForSelector(".modal"); await page.click('.modal [data-modal="ok"]'); await page.waitForSelector(".toast.ok");
    check("زر «إقفالها الآن» يقفل الأيام السابقة فقط ولا يغيّر الأرصدة والأرباح", await page.evaluate(function (b) { return isClosed(E.addDays(clockDay(), -1)) && !isClosed(clockDay()) && JSON.stringify([E.realized(sumDays(function () { return true; })).toFixed(8), Object.keys(ST.curs).map(function (k) { return ST.curs[k].qty.toFixed(); })]) === b; }, before), "");
    check("بعد الإقفال يختفي التنبيه", (await al()).indexOf("close-past") < 0, await al());
    await page.evaluate(function () { localStorage.setItem("sx_last_backup", new Date(Date.now() - 9 * 864e5).toISOString()); fb.error = "انقطع الاتصال"; syncMeta.enabled = true; go("dashboard"); });
    let a = await al();
    check("نسخة قديمة وفشل مزامنة: تنبيهان بلونيهما وزران", a.indexOf("alert warn has-act:backup") >= 0 && /alert bad has-act:sync-(in|now)/.test(a), a);
    const dl = page.waitForEvent("download"); await page.click('[data-fix="backup"]'); await dl; a = await al();
    check("زر النسخة ينزّلها ويزول التنبيه", a.indexOf(":backup") < 0, a);
    await page.evaluate(async function () {
        fb.error = ""; syncMeta.enabled = false;
        await commit([{ id: "rate-TRY-SYP", type: "rate", pair: "TRY/SYP", buy: "9", sell: "9.5" }, { id: "neg", type: "cash", kind: "withdraw", no: "CQAZ-9", cur: "TRY", amount: "900000", day: openDay(), at: nowISO(), reason: "اختبار" }], { validate: false }); go("dashboard");
    });
    a = await al();
    check("رصيد سالب أحمر وسعر بعيد كهرماني، ولكل منهما زر", a.indexOf("alert bad has-act:cash-add") >= 0 && a.indexOf("alert warn has-act:rates") >= 0, a);
    if (SHOT) { await page.evaluate(function () { document.querySelector("#toasts").innerHTML = ""; document.querySelector("#alerts").scrollIntoView(); }); await shot(page, "alerts"); }
    await page.click('[data-fix="cash-add"]');
    check("زر الرصيد السالب يفتح إضافة العملة نفسها", (await page.inputValue("#cbCur")) === "TRY" && !!(await page.$("#cbAmt")), "");
    /* تصفير وسحب: النافذة تذكر المبلغ والفعل */
    await page.click('[data-tab="zero"]'); await page.selectOption("#cbCur", "SYP"); await page.fill("#cbReason", "اختبار"); await page.click('[data-act="cash-save"]'); await page.waitForSelector(".modal.is-danger");
    const z = await page.evaluate(function () { const b = document.querySelector(".modal"); return b.querySelector('[data-modal="ok"]').textContent.trim() + "|" + b.textContent; });
    check("نافذة التصفير تذكر المبلغ وزرها «تصفير رصيد»", z.indexOf("تصفير رصيد|") === 0 && /\d,\d{3}/.test(z), z);
    await page.keyboard.press("Escape");
    const generic = await page.evaluate(function () { return fetch("script.js").then(function (r) { return r.text(); }).then(function (t) { return (t.match(/okText: "تأكيد"|, "تأكيد"\)/g) || []).length; }); });
    check("لا زر نصه «تأكيد»", generic === 0, generic);
    check("السلوك: لا أخطاء في الصفحة", !page.errs.length, page.errs.join(" | "));
    await page.context().close();
}
await Promise.all([screen(1366, 768, "light"), screen(1366, 768, "dark"), screen(390, 844, "light"), screen(390, 844, "dark"), print(), behaviour()].map(function (p) { return p.catch(function (e) { check("تنفيذ الاختبار", false, e.message); }); }));
await browser.close(); server.close();
console.log(failed ? "\nفشل " + failed : "\nنجحت كل فحوص المرحلة 1 (" + passed + ")");
process.exit(failed ? 1 : 0);
