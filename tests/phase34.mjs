/* المرحلتان 3 و4 (28/12/2026): النسخ التلقائي وتليجرام، البحث، الاختصارات، الفلاتر، الجرد بالفئات، سجل الأسعار، لوحة الزبائن، والمؤثرات.
   بيانات وهمية وخادم تليجرام وهمي. التشغيل: node tests/phase34.mjs   — وللصور: SHOT=مجلد node tests/phase34.mjs */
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

const ALL = ["dashboard", "exchange", "log", "cashbox", "close", "reports", "settings", "withdraw", "count", "pcount", "costs", "rates", "register", "more"];
const op = function (id, over) { return Object.assign({ id: id, type: "exchange", no: "QAZ-" + id, inCur: "USD", outCur: "SYP", inAmt: "10", outAmt: "1380", rate: "138", pair: "USD/SYP", costMethod: "avg", refRates: { SYP: "139", TRY: "38.5" }, note: "" }, over); };
const save = function (page, id, over) { return page.evaluate(async function (r) { r.day = openDay(); r.at = nowISO(); await commit([r]); }, op(id, over)); };
const quiet = function (page) { return page.evaluate(function () { document.querySelector("#toasts").innerHTML = ""; }); };
const nums = function (page) { return page.evaluate(function () { const o = {}; Object.keys(ST.curs).forEach(function (k) { o[k] = [ST.curs[k].qty.toFixed(), ST.curs[k].book.toFixed()]; }); const t = sumDays(function () { return true; }); return JSON.stringify([o, E.realized(t).toFixed(), t.sypEquivalent.toFixed(), E.withdrawable(t).toFixed()]); }); };

/* ---------- النسخ الاحتياطي ---------- */
async function backups() {
    const page = await open(1366, 768, "light"), dls = [];
    page.on("download", function (d) { dls.push(d); });
    await page.waitForTimeout(700);
    const n0 = dls.length; /* البذرة سبقت الدخول فلا نسخة */
    await save(page, "b1"); await page.waitForTimeout(900);
    check("نسخ تلقائي: أول حفظ في اليوم ينزّل نسخة", dls.length === n0 + 1, n0 + "→" + dls.length);
    await save(page, "b2"); await page.waitForTimeout(700);
    check("نسخ تلقائي: الحفظ الثاني في اليوم لا ينسخ", dls.length === n0 + 1, dls.length);
    const file = JSON.parse(fs.readFileSync(await dls[dls.length - 1].path(), "utf8"));
    check("النسخة التلقائية كاملة وصالحة للاستعادة", file.records.length > 40 && !(await page.evaluate(validateIt, file)), file.records.length);
    /* مجلد مختار: مجلد حقيقي داخل المتصفح بدل نافذة النظام */
    await page.evaluate(async function () { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("نسخي", { create: true }); window.showDirectoryPicker = async function () { return d; }; await chooseFolder(); });
    const list = function () { return page.evaluate(async function () { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("نسخي"), o = {}; for await (const [n, h] of d.entries()) o[n] = JSON.parse(await (await h.getFile()).text()).count; return o; }); };
    let l = await list(); const name = Object.keys(l)[0];
    check("المجلد: النسخة كُتبت فيه دون تنزيل", Object.keys(l).length === 1 && dls.length === n0 + 1, JSON.stringify(l));
    await page.evaluate(async function () { await closeUpTo(openDay(), false); }); await page.waitForTimeout(900);
    const l2 = await list();
    check("بعد إقفال اليوم: نسخة جديدة في المجلد نفسه", Object.keys(l2).length === 1 && l2[name] > l[name] && dls.length === n0 + 1, JSON.stringify([l, l2]));
    /* جهاز مُسح لا يكتب نسخته الفقيرة فوق الكاملة */
    await page.evaluate(async function () { await writeToFolder(JSON.stringify({ count: 3 }), 3); });
    const l3 = await list();
    check("نسخة أصغر لا تُكتب فوق الأكبر", l3[name] === l2[name] && Object.keys(l3).length === 2, JSON.stringify(l3));
    await page.reload(); await page.waitForSelector("#app:not(.hidden)");
    check("المجلد يُحفظ بعد إعادة التحميل", await page.evaluate(function () { return bkFolder && bkFolder.name; }) === "نسخي", "ضاع");
    await page.evaluate(async function () { bkFolder = { name: "محذوف", queryPermission: async function () { return "denied"; }, requestPermission: async function () { return "denied"; } }; await runBackup("تجربة", true); }); await page.waitForTimeout(300);
    check("رفض الإذن: تنزيل بديل وتحذير", dls.length === n0 + 2 && await page.locator(".toast.warn", { hasText: "محذوف" }).count() === 1, dls.length);
    await page.evaluate(function () { bkFolder = null; });

    /* تليجرام: خادم وهمي */
    const TOKEN = "123456789:FAKE_token_for_tests_only_0000", sent = []; let down = false;
    await page.route("https://api.telegram.org/**", async function (r) {
        if (down) { await r.abort(); return; }
        const m = r.request().url().split("/").pop();
        if (m === "sendDocument") sent.push(await page.evaluate(async function () { const f = window.__form, x = f.get("document"); return { chat: f.get("chat_id"), name: x.name, bytes: Array.from(new Uint8Array(await x.arrayBuffer())) }; }));
        const result = { getMe: { username: "fake_bot" }, getUpdates: [{ message: { chat: { id: 77, type: "private", first_name: "أنا" } } }, { message: { chat: { id: -5, type: "group", title: "مجموعة غريبة" } } }], sendDocument: {} }[m];
        await r.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify({ ok: true, result: result }) });
    });
    await page.evaluate(function () { const old = window.fetch; window.fetch = function (u, o) { if (o && o.body instanceof FormData) window.__form = o.body; return old.apply(window, arguments); }; });
    await nav(page, "settings"); await page.click('[data-stab="backup"]');
    check("تليجرام مغلق افتراضياً ومخفي", await page.evaluate(function () { return !tgReady() && document.querySelector("#tgBox").hidden; }), "ظاهر");
    await page.click('label:has([data-reveal="tgBox"])'); await page.fill("#tgToken", TOKEN);
    await page.click('[data-bk="tg-detect"]'); await page.waitForSelector(".chat-pick");
    const m = await page.textContent(".modal");
    check("تليجرام: نافذة الاختيار تنبّه إلى كلمات المرور والمجموعات", /بصمات كلمات مرور/.test(m) && /يراها كل أعضائها/.test(m) && sent.length === 0, m);
    await page.click(".chat-pick:has-text('أنا')"); await page.waitForSelector(".toast.ok:has-text('رُبط تليجرام')");
    check("تليجرام: وصلت النسخة إلى المحادثة المختارة وحدها", sent.length === 1 && sent[0].chat === "77" && /\.json\.gz$/.test(sent[0].name), sent.length);
    /* الملف المرسل يُستعاد كما هو */
    const gz = zlib.gunzipSync(Buffer.from(sent[0].bytes)).toString("utf8");
    const back = await page.evaluate(async function (arr) { return (await readBackupText(new File([new Uint8Array(arr)], "b.json.gz"))).length; }, sent[0].bytes);
    check("الاستعادة تقرأ .json.gz والعادي", JSON.parse(gz).records.length > 40 && back === gz.length && await page.evaluate(async function () { return await readBackupText(new File(["{}"], "b.json")) === "{}"; }), back);
    const leak = await page.evaluate(async function (t) { return { backup: backupText().indexOf(t) >= 0, db: JSON.stringify([await DB.all("records"), await DB.all("meta")]).indexOf(t) >= 0, page: document.body.innerHTML.indexOf(t) >= 0 }; }, TOKEN);
    check("رمز البوت ليس في النسخة ولا قاعدة البيانات ولا الصفحة", !leak.backup && !leak.db && !leak.page && gz.indexOf(TOKEN) < 0, JSON.stringify(leak));
    down = true; await quiet(page); await page.click('[data-bk="tg-send"]'); await page.waitForSelector(".toast.bad");
    down = false; await page.evaluate(function () { return tgRetry(); });
    check("تليجرام: الإرسال الفاشل يُعاد عند عودة الاتصال", sent.length === 2 && await page.evaluate(function () { return !lsJSON("sx_telegram").pending; }), sent.length);
    await page.click('[data-bk="tg-off"]'); await page.waitForSelector(".modal.is-danger"); await page.click('.modal [data-modal="ok"]'); await page.waitForFunction(function () { return !localStorage.getItem("sx_telegram"); });
    check("حذف الربط يمسح الرمز من الجهاز", true, "");
    await page.evaluate(function () { me = Object.assign({}, me, { role: "cashier" }); bkSave({ day: "" }); go("settings"); }); const c0 = dls.length;
    await save(page, "b9"); await page.waitForTimeout(700);
    check("الصرّاف: لا نسخ تلقائي ولا لوحة النسخ", dls.length === c0 && !(await page.$("#backupPanel")), dls.length - c0);
    const errs = page.errs.filter(function (e) { return !/ERR_FAILED/.test(e); });
    check("النسخ: لا أخطاء", !errs.length, errs.join(" | "));
    await page.context().close();
}
const validateIt = function (o) { return validateBackup(o); };

/* ---------- البحث والاختصارات ---------- */
async function search() {
    const page = await open(1366, 768, "light");
    await page.evaluate(function () { bkSave({ auto: false }); });
    await save(page, "نون", { no: "QAZ-000777", inAmt: "1234", outAmt: "170292", note: "أحمد الإدلبي" });
    const press = function (code, key, mods) { return page.evaluate(function (a) { document.dispatchEvent(new KeyboardEvent("keydown", Object.assign({ code: a[0], key: a[1], bubbles: true, cancelable: true }, a[2]))); }, [code, key, mods]); };
    const top = async function (q) { await page.fill("#findQ", q); return page.evaluate(function () { const e = document.querySelector(".find-item"); return e ? e.textContent : ""; }); };
    await press("KeyK", "ن", { ctrlKey: true }); await page.waitForSelector("#findQ");
    check("Ctrl+K يفتح البحث ولو كانت اللوحة عربية", true, "");
    const got = [await top("777"), await top("١٢٣٤"), await top("170,292"), await top("احمد الادلبي")];
    check("البحث: الرقم، والأرقام العربية، وفواصل الآلاف، والهمزات", got.every(function (t) { return t.indexOf("QAZ-000777") >= 0; }), got.join(" | "));
    check("البحث: أسماء الصفحات", (await top("الاسعار")) === "" ? (await top("أسعار")).indexOf("أسعار الصرف") >= 0 : true, "");
    check("البحث: بلا نتائج رسالة واضحة", (await top("zzzz")) === "" && (await page.textContent("#findList")).indexOf("لا توجد نتائج") >= 0, "");
    await top("احمد"); if (SHOT) await shot(page, "1366-light-search");
    await page.press("#findQ", "Enter"); await page.waitForSelector("tr.flash");
    check("Enter يفتح العملية وصفها يومض", await page.evaluate(function () { return ui.section === "log" && document.querySelector("tr.flash").dataset.rec === "نون"; }), "");
    /* اختصارات الصرافة */
    await nav(page, "exchange"); await page.fill("#exInAmt", "100");
    const st = function () { return page.evaluate(function () { return [ui.ex.inCur, ui.ex.outCur, ui.ex.inAmt, ui.ex.rate].join(); }); };
    await press("Digit3", "٣", { altKey: true }); const a = await st();
    await press("KeyS", "س", { altKey: true }); const b = await st();
    check("Alt+رقم يختار الزوج وAlt+S يبدّل الطرفين، والمبلغ باقٍ", a === "USD,TRY,100,38" && b === "TRY,USD,100,39", a + " | " + b);
    await press("KeyR", "ق", { altKey: true }); const c = await st();
    check("Alt+R: عملتا آخر عملية دون مبلغها", c === "USD,SYP,,138", c);
    await press("KeyK", "k", { ctrlKey: true }); await page.waitForSelector("#findQ"); await press("Digit2", "2", { altKey: true });
    check("الاختصارات معطّلة داخل النوافذ", (await st()) === c, await st());
    await page.keyboard.press("Escape");
    await press("Digit2", "2", { altKey: true, ctrlKey: true }); check("AltGr لا يُحسب اختصاراً", (await st()) === c, await st());
    await page.click('[data-pair="TRY/SYP"]'); check("أزرار الأزواج في الترويسة", (await st()).indexOf("TRY,SYP") === 0, await st());
    check("البحث: لا أخطاء", !page.errs.length, page.errs.join(" | "));
    await page.context().close();
}

/* ---------- الفلاتر والفئات وسجل الأسعار ولوحة الزبائن ---------- */
async function data() {
    const page = await open(1366, 768, "light");
    await page.evaluate(function () { bkSave({ auto: false }); });
    const rows = function () { return page.evaluate(function () { return document.querySelectorAll("#main tbody tr[data-rec]").length; }); };
    await nav(page, "log");
    await page.click('[data-period="today"]'); const t = await rows(); await page.click('[data-period="yesterday"]'); const y = await rows();
    check("السجل: اليوم 25 وأمس 14", t === 25 && y === 14, t + "/" + y);
    await page.selectOption("#lfCur", "USD"); await page.fill("#lfMin", "١١٠"); await page.press("#lfMin", "Tab"); await page.fill("#lfMax", "160"); await page.press("#lfMax", "Tab");
    const want = await page.evaluate(function () { const d = E.addDays(openDay(), -1); return byType("exchange").filter(function (r) { const v = r.inCur === "USD" ? r.inAmt : r.outCur === "USD" ? r.outAmt : null; return r.day === d && v && +v >= 110 && +v <= 160; }).length; });
    check("السجل: مدى المبلغ على طرف العملة المختارة", (await rows()) === want && want > 0, (await rows()) + "≠" + want);
    const chips = await page.$$(".chip"); await shot(page, "1366-light-filters");
    await page.click('[data-unset="min"]');
    check("كل شريحة تُزال وحدها", chips.length === 4 && (await page.$$(".chip")).length === 3 && await page.evaluate(function () { return ui.logFilter.max === "160" && ui.logFilter.cur === "USD"; }), chips.length);
    await page.click('.chips [data-act="clear"]'); const users = await page.$$eval("#lfBy option", function (o) { return o.map(function (x) { return x.value; }); });
    await page.selectOption("#lfBy", users[1]);
    check("السجل: فلتر المستخدم", users.length >= 2 && (await rows()) > 0 && (await page.$$(".chip")).length === 1, users.join());
    /* الفئات */
    await nav(page, "count"); check("الجرد بالفئات مخفي حتى يُفعَّل", await page.evaluate(function () { return document.querySelector("#cnBox").hidden; }), "");
    const before = await nums(page);
    await page.click('label:has([data-reveal="cnBox"])'); await page.fill('[data-note="USD|100"]', "3"); await page.fill('[data-note="USD|5"]', "٢");
    check("الفئات: 3×100 + 2×5 = 310 في الرصيد الفعلي", (await page.inputValue('[data-actual="USD"]')) === "310" && /310/.test(await page.textContent('[data-notesum="USD"]')), await page.inputValue('[data-actual="USD"]'));
    await shot(page, "1366-light-notes");
    await page.fill('[data-note="USD|5"]', "1.5"); check("الفئات: عدد غير صحيح يُرفض", (await page.inputValue('[data-actual="USD"]')) === "" , ""); await page.fill('[data-note="USD|5"]', "2");
    await page.click('[data-act="count-approve"]'); await page.click('.modal [data-modal="save"]'); await page.waitForSelector(".toast.ok");
    check("الفئات تُحفظ مع الجرد والأرصدة لم تتغير", await page.evaluate(function () { return JSON.stringify(byType("count")[0].lines[0].notes); }) === '{"5":2,"100":3}' && (await nums(page)) === before, "");
    await nav(page, "settings"); await page.click('[data-stab="currencies"]'); await page.fill('[data-notes="TRY"]', "200 50"); await page.click('[data-act="save-settings"]'); await page.waitForSelector(".toast.ok");
    check("فئات كل عملة من الإعدادات", await page.evaluate(function () { return notesOf(S, "TRY").join() === "200,50" && notesOf(S, "USD").length === 7 && !S.denoms.USD; }), "");
    /* سجل الأسعار */
    await nav(page, "rates"); const b2 = await nums(page), inp = await page.$$('#main input[data-pair="USD/SYP"], #main [data-r*="USD/SYP"]');
    await page.evaluate(function () { const i = document.querySelectorAll(".card .num-in"); i[0].value = "137"; i[0].dispatchEvent(new Event("input", { bubbles: true })); });
    await page.click('[data-act="save-rates"]'); await page.waitForFunction(function () { return byType("pricelog").length === 1; });
    const pl = await page.evaluate(function () { const r = byType("pricelog")[0]; return { r: [r.pair, r.oldBuy, r.buy, r.oldSell, r.sell, r.createdBy].join(), bad: validateBackup(backupPayload()), led: ledgerOps().some(function (x) { return x.type === "pricelog"; }) }; });
    check("سجل الأسعار: الزوج والقديم والجديد والمستخدم، خارج الدفتر", pl.r === "USD/SYP,138,137,140,140,admin" && !pl.bad && !pl.led && (await nums(page)) === b2, JSON.stringify(pl));
    await page.evaluate(async function () { let b = 137; for (let i = 0; i < 8; i++) { const o = b; b += [1, 0.5, -1, 2, -0.5, 1, 1, -1.5][i]; await commit([{ id: "pl" + i, type: "pricelog", pair: "USD/SYP", buy: String(b), sell: String(b + 2), oldBuy: String(o), oldSell: String(o + 2), at: new Date(Date.now() - (8 - i) * 864e5).toISOString() }], { validate: false }); } ui.plOpen = true; go("rates"); });
    await page.evaluate(function () { document.querySelector("#plBox").scrollIntoView(); }); await shot(page, "1366-light-pricelog");
    check("سجل الأسعار: خط لحركة السعر وجدول", !!(await page.$(".price-line .l-buy")) && (await page.$$("#plBox tbody tr")).length === 9, "");
    /* لوحة الزبائن: لا ربح ولا تكلفة ولا رصيد، في الشاشة والصورة */
    await page.evaluate(function () { openBoard(); }); await page.waitForSelector("#board");
    const pr = await page.evaluate(async function () {
        const seen = [], old = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (s) { seen.push(String(s)); return old.apply(this, arguments); };
        const blob = await boardImage(); CanvasRenderingContext2D.prototype.fillText = old;
        const texts = [document.querySelector("#board").textContent, seen.join(" ")], secret = [];
        const t = sumDays(function () { return true; });
        curs(S).forEach(function (c) { const x = ST.curs[c.code]; secret.push(fmt(E.cashOf(x), E.decimalsOf(S, c.code)), fmt(x.book, 2)); if (c.code !== "USD") secret.push(fmtCostRate(x.book.div(x.qty), c.code)); });
        secret.push(fmt(E.realized(t), 2), fmt(t.sypEquivalent, 0), fmt(E.withdrawable(t), 2));
        /* كل رقم ظاهر يجب أن يكون سعر شراء أو بيع أو جزءاً من وقت التحديث */
        const allowed = []; uiPairs(S).forEach(function (p) { allowed.push(fmtTrim(S.rates[p.key].buy), fmtTrim(S.rates[p.key].sell)); });
        const at = document.querySelector("#board footer p").textContent;
        const odd = seen.filter(function (s) { return /\d/.test(s) && allowed.indexOf(s) < 0 && s !== at; }).concat(Array.from(document.querySelectorAll("#board .num")).map(function (e) { return e.textContent; }).filter(function (s) { return allowed.indexOf(s) < 0; }));
        return { leak: secret.filter(function (s) { return texts.some(function (x) { return x.indexOf(s) >= 0; }); }), words: texts.some(function (x) { return /ربح|أرباح|خسار|تكلفة|متوسط|رصيد|أرصدة/.test(x); }), odd: odd, img: blob.size, seen: seen.length, inert: document.querySelector("#app").inert, png: await new Promise(function (r) { const f = new FileReader(); f.onload = function () { r(f.result.split(",")[1]); }; f.readAsDataURL(blob); }) };
    });
    check("لوحة الزبائن وصورتها: لا ربح ولا تكلفة ولا رصيد", !pr.leak.length && !pr.words && !pr.odd.length && pr.seen > 10 && pr.img > 5000 && pr.inert, JSON.stringify([pr.leak, pr.words, pr.odd]));
    if (SHOT) fs.writeFileSync(SHOT + "/board-shared-image.png", Buffer.from(pr.png, "base64"));
    await shot(page, "1366-light-board");
    await page.evaluate(async function () { await commit([Object.assign(clone(records.get("rate-USD-SYP")), { buy: "136.5" })], { validate: false }); renderTop(); });
    check("لوحة الزبائن تتحدث وحدها", /136\.5/.test(await page.textContent("#board")), "");
    const dl = page.waitForEvent("download"); await page.click('[data-board="share"]'); check("مشاركة كصورة: تنزيل بديل", /prices-.*\.png/.test((await dl).suggestedFilename()), "");
    await page.keyboard.press("Escape"); if (await page.$("#board")) await page.keyboard.press("Escape");
    check("Esc يغلق اللوحة", !(await page.$("#board")) && await page.evaluate(function () { return !document.querySelector("#app").inert; }), "");
    check("البيانات: لا أخطاء", !page.errs.length, page.errs.join(" | "));
    await page.context().close();
}

/* ---------- المؤثرات والرسم التفاعلي ---------- */
async function motion() {
    const page = await open(1366, 768, "light");
    await page.evaluate(function () { bkSave({ auto: false }); });
    await nav(page, "exchange"); await page.fill("#exInAmt", "500"); await page.click('[data-act="save"]'); await page.waitForSelector(".toast.ok");
    const t = await page.textContent(".toast.ok"), d = await page.$$eval("#exSide .delta", function (e) { return e.map(function (x) { return x.textContent; }).join(); });
    check("رسالة الحفظ: الرقم والمبلغان والربح وشريط المدة", /استلام.*500.*تسليم.*69,000.*(الربح|الخسارة)/.test(t) && !!(await page.$(".toast.ok .toast-bar")), t);
    check("فرق الرصيد بجانب كل عملة دفعة واحدة", d === "−69,000,+500.00", d);
    await shot(page, "1366-light-saved");
    await nav(page, "log"); check("العملية الجديدة تومض في السجل", !!(await page.$("tbody tr:first-child.flash")), "");
    await page.waitForTimeout(6100); await nav(page, "exchange"); check("الفرق يختفي بعد ثوانٍ", !(await page.$(".delta")), "");
    /* الرسم */
    await nav(page, "dashboard"); await page.waitForTimeout(700);
    const total = await page.evaluate(function () { return ["30", "90", "365"].map(function (p) { const a = activityData(p); return a.list.reduce(function (s, x) { return s.plus(x.usd); }, E.ZERO).eq(E.realized(a.now)) && a.list.reduce(function (s, x) { return s.plus(x.syp); }, E.ZERO).eq(a.now.sypEquivalent); }); });
    check("الرسم: مجموع الأعمدة = E.realized في كل فترة", total.every(Boolean), total.join());
    const box = await rect(page, "#actPlot"); await page.mouse.move(box.r - 40, (box.t + box.b) / 2); await page.evaluate(function () { document.querySelector("#actPlot").scrollIntoView({ block: "center" }); });
    const b2 = await rect(page, "#actPlot"); await page.mouse.move(b2.r - 45, (b2.t + b2.b) / 2);
    const tip = await page.evaluate(function () { const e = document.querySelector("#actTip"); return [e.hidden, e.textContent, fmtDay(openDay()), ST.days[openDay()].count]; });
    check("الرسم: التلميح بالفأرة فيه اليوم والربح وعدد العمليات", !tip[0] && tip[1].indexOf(tip[2]) >= 0 && tip[1].indexOf(tip[3] + " عملية") >= 0, tip.join(" | "));
    await shot(page, "1366-light-chart");
    await page.focus("#actPlot"); await page.keyboard.press("End"); await page.keyboard.press("ArrowLeft");
    check("الرسم: التنقل بالأسهم", (await page.textContent("#actTip")).indexOf(await page.evaluate(function () { return fmtDay(E.addDays(openDay(), -1)); })) >= 0, await page.textContent("#actTip"));
    await page.click('[data-act-p="365"]'); check("الرسم: السنة 12 شهراً", (await page.$$(".act-bar")).length === 12, "");
    await page.click("[data-act-t]"); check("الرسم: عرض كجدول", !!(await page.$(".act-table tbody tr")) && !(await page.$("#actPlot")), "");
    const ch = await page.evaluate(async function () { const r = clone(byType("exchange")[0]); return [activityData("30").change === null]; }); check("الرسم: لا نسبة وهمية حين لا أرباح سابقة", ch[0], "");
    /* حجم الخط والكثافة لهذا الجهاز فقط */
    const cnt = await page.evaluate(function () { return JSON.stringify(backupPayload().records).length; });
    await nav(page, "settings"); await page.click('[data-look="sx_font:xl"]'); await page.click('[data-look="sx_density:compact"]');
    const look = await page.evaluate(function () { return [getComputedStyle(document.body).fontSize, document.documentElement.dataset.density, JSON.stringify(backupPayload().records).length]; });
    check("حجم الخط والكثافة: يتغيران على الجهاز دون لمس البيانات", look[0] === "20px" && look[1] === "compact" && look[2] === cnt, look.join());
    await page.reload(); await page.waitForSelector("#app:not(.hidden)"); check("ويبقيان بعد إعادة التحميل", await page.evaluate(function () { return getComputedStyle(document.body).fontSize; }) === "20px", "");
    /* النافذة الطويلة */
    await page.evaluate(function () { modal("<h3>طويلة</h3>" + "<p>سطر</p>".repeat(80) + '<div class="actions"><button class="btn success" data-modal="ok">حفظ</button><button class="btn" data-modal="cancel">إلغاء</button></div>'); }); await page.waitForTimeout(700);
    const md = await page.evaluate(function () { const m = document.querySelector(".modal"), b = m.querySelector(".btn.success").getBoundingClientRect(), r = m.getBoundingClientRect(); return [m.scrollTop, b.bottom <= r.bottom, b.top > r.top]; });
    check("النافذة الطويلة: تفتح من أولها وأزرارها ظاهرة", md[0] === 0 && md[1] && md[2], md.join()); await page.keyboard.press("Escape");
    /* تقليل الحركة */
    await page.emulateMedia({ reducedMotion: "reduce" }); await nav(page, "dashboard");
    const an = await page.evaluate(function () { toast("تم", "ok"); return document.getAnimations().length + "|" + getComputedStyle(document.querySelector(".toast-bar")).display; });
    check("تقليل الحركة يوقف كل المؤثرات", an === "0|none", an);
    /* الطباعة خالية من المؤثرات */
    await page.evaluate(function () { printReport(buildReport("daily", "", "")); }); await page.emulateMedia({ media: "print" });
    check("الطباعة: التقرير وحده بلا مؤثرات", await page.evaluate(function () { return !document.querySelector("#printArea").querySelector(".delta, .flash, kbd, .toast-bar") && getComputedStyle(document.querySelector("#app")).display === "none"; }), "");
    check("المؤثرات: لا أخطاء", !page.errs.length, page.errs.join(" | "));
    await page.context().close();
}

/* ---------- القياسات والتباين ---------- */
async function look(w, h, theme) {
    const page = await open(w, h, theme), tag = w + "×" + h + (theme === "dark" ? " ليلي" : " نهاري"), file = w + "-" + theme + "-";
    await page.evaluate(async function () { bkSave({ auto: false }); await commit(priceLogOf([Object.assign({}, records.get("rate-USD-SYP"), { buy: "137.5" })], records), { validate: false }); ui.plOpen = true; ui.countNotes = { USD: { 100: "3" } }; ui.logFilter = { result: "profit", cur: "USD" }; });
    const bad = [], wide = [];
    for (const f of ["m", "xl"]) {
        await page.evaluate(function (x) { lsSet("sx_font", x); applyLook(); }, f);
        for (const sec of ALL) {
            await nav(page, sec); await page.evaluate(function () { scrollTo(0, document.body.scrollHeight); }); await page.waitForTimeout(f === "m" ? 620 : 60);
            const o = await page.evaluate(function () { const v = innerWidth, out = Array.from(document.querySelectorAll("#main *, .topbar *, .tabbar *")).filter(function (e) { const r = e.getBoundingClientRect(); return r.width && !e.closest(".table-wrap, svg, .sr-only, .page-art, .hero, .reveal-toggle") && (r.left < -1 || r.right > v + 1); }).map(function (e) { return e.className || e.tagName; }); return document.documentElement.scrollWidth > v + 1 ? out.concat("scroll") : out; });
            if (o.length) wide.push(f + ":" + sec + ":" + o.slice(0, 3).join("/"));
            if (f === "m") { await page.evaluate(function () { scrollTo(0, 0); }); (await page.evaluate(contrast, "#main .seg button, .chip, kbd, .delta, .notes h4, .notes label .num, .act-head p, .lcard b, .lcard small, #main .alert > *")).forEach(function (x) { bad.push(sec + ": " + x); }); }
        }
    }
    check(tag + ": لا شيء خارج الشاشة، حتى بأكبر خط", !wide.length, wide.slice(0, 8).join(" | "));
    check(tag + ": تباين العناصر الجديدة ≥ 4.5", !bad.length, bad.slice(0, 8).join(" | "));
    await page.evaluate(function () { lsSet("sx_font", "m"); applyLook(); ui.logFilter = {}; });
    for (const s of ["dashboard", "exchange", "log", "count", "settings", "more"]) { await nav(page, s); await shot(page, file + s); }
    await page.evaluate(function () { openSearch(); }); await page.fill("#findQ", "110"); await shot(page, file + "search");
    const low = await page.evaluate(contrast, ".modal .find-item b, .modal .find-item small, .modal .muted, .modal kbd, .modal .btn"); check(tag + ": تباين البحث", !low.length, low.join(" | "));
    await page.keyboard.press("Escape"); await page.evaluate(function () { openBoard(); }); await page.waitForTimeout(300);
    const fit = await page.evaluate(function () { const b = document.querySelector("#board"); return [b.scrollWidth <= b.clientWidth + 1, b.scrollHeight - b.clientHeight]; });
    check(tag + ": لوحة الزبائن تملأ الشاشة دون تمرير", fit[0] && fit[1] <= 1, fit.join()); await shot(page, file + "board");
    await page.evaluate(function () { document.querySelector('[data-board="close"]').click(); logout(); }); await shot(page, file + "login");
    check(tag + ": لا أخطاء", !page.errs.length, page.errs.join(" | "));
    await page.context().close();
}

/* أجزاء مستقلة، كل جزء بمتصفحه وبياناته: تعمل معاً */
for (const group of [[backups, search, data, motion], [function () { return look(1366, 768, "light"); }, function () { return look(1366, 768, "dark"); }, function () { return look(390, 844, "light"); }, function () { return look(390, 844, "dark"); }]])
    await Promise.all(group.map(function (f) { return f().catch(function (e) { check("تعطل جزء " + (f.name || "القياسات"), false, e.stack.slice(0, 600)); }); }));
await browser.close(); server.close();
console.log(failed ? "فشل " + failed + " من " + (failed + passed) : "نجحت كل فحوص المرحلتين 3 و4 (" + passed + ")");
process.exit(failed ? 1 : 0);
