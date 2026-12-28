/* اختبار آلي للواجهة في متصفح حقيقي — بيانات تجريبية فقط.
   التشغيل: node tests/smoke.mjs   (يحتاج Playwright) */
import { createRequire } from "module";
import fs from "fs";
import { createServer } from "./serve.mjs";

const require = createRequire(import.meta.url);
function loadPlaywright() {
    for (const id of ["playwright", "/opt/node22/lib/node_modules/playwright"]) {
        try { return require(id); } catch (e) { /* التالي */ }
    }
    console.error("Playwright غير مثبت: npm install --no-save playwright");
    process.exit(2);
}
const { chromium } = loadPlaywright();

const server = createServer();
await new Promise(function (r) { server.listen(0, "127.0.0.1", r); });
const BASE = "http://127.0.0.1:" + server.address().port + "/index.html";

let failed = 0;
function check(name, ok, detail) {
    console.log((ok ? "PASS " : "FAIL ") + name + (ok || detail === undefined ? "" : " — " + detail));
    if (!ok) failed++;
}

/* مخزن Firebase وهمي مشترك بين «جوالين» */
const store = {};
let clock = 1000;
async function attachFakeFirebase(context, email) {
    await context.exposeBinding("__sxPush", function (src, ws, list) {
        store[ws] = store[ws] || {};
        list.forEach(function (r) { clock += 1; store[ws][r.id] = Object.assign({}, r, { syncedAt: clock }); });
        return true;
    });
    await context.exposeBinding("__sxPull", function (src, ws, since) {
        return Object.values(store[ws] || {}).filter(function (d) { return d.syncedAt > since; });
    });
    await context.addInitScript(function (mail) {
        window.__SX_FB_TEST = {
            onUser: function (cb) { setTimeout(function () { cb({ uid: "u1", email: mail }); }, 10); return function () {}; },
            signIn: function () { return Promise.resolve(); },
            signOut: function () { return Promise.resolve(); },
            listen: function (ws, since, onDocs) {
                let last = since || 0, stop = false;
                window.__sxListens = (window.__sxListens || 0) + 1;
                async function tick() {
                    if (stop) return;
                    const docs = await window.__sxPull(ws, last);
                    if (docs.length) { last = Math.max.apply(null, docs.map(function (d) { return d.syncedAt; })); onDocs(docs); }
                    setTimeout(tick, 200);
                }
                tick();
                return function () { if (!stop) window.__sxListens--; stop = true; };
            },
            push: function (ws, list) {
                if (window.__sxFailPush) return Promise.reject(Object.assign(new Error("network unavailable"), { code: "unavailable" }));
                return window.__sxPush(ws, list);
            }
        };
    }, email);
}

const browser = await chromium.launch();
const errors = [];
async function newPhone(name) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
    await attachFakeFirebase(context, "owner@example.com");
    const page = await context.newPage();
    page.on("pageerror", function (e) { errors.push(name + ": " + e.message); });
    page.on("console", function (m) { if (m.type() === "error") errors.push(name + " console: " + m.text()); });
    page.on("dialog", function (d) { d.dismiss(); });
    await page.goto(BASE);
    return { context: context, page: page };
}
const NEW_PASS = "Halab-2026";
async function login(page, pass) {
    await page.fill("#loginUser", "admin");
    await page.fill("#loginPass", pass || "1234");
    await page.click("#loginForm button[type=submit]");
    await page.waitForSelector("#app:not(.hidden)");
}
async function modalOk(page) {
    await page.waitForSelector('.modal [data-modal="ok"]');
    await page.click('.modal [data-modal="ok"]');
}
async function nav(page, sec) {
    /* تبويب في الشريط السفلي، أو بطاقة داخل «المزيد» */
    if (await page.$('#tabbar [data-sec="' + sec + '"]')) { await page.click('#tabbar [data-sec="' + sec + '"]'); return; }
    await page.click('#tabbar [data-sec="more"]');
    await page.click('#main .lcard[data-sec="' + sec + '"]');
}
async function state(page) {
    return page.evaluate(function () {
        const o = {};
        Object.keys(ST.curs).forEach(function (k) { o[k] = ST.curs[k].qty.toFixed(); });
        return { bal: o, day: openDay(), ops: byType("exchange").length, net: sumDays(function () { return true; }).net.toFixed(6), neg: ST.negatives.length };
    });
}

/* ---------- الجوال الأول: الإعداد ---------- */
const A = await newPhone("A");
const pa = A.page;
await pa.waitForSelector("#loginScreen:not(.hidden)");
check("تظهر شاشة الدخول", true);
await pa.fill("#loginUser", "admin");
await pa.fill("#loginPass", "0000");
await pa.click("#loginForm button[type=submit]");
await pa.waitForFunction(function () { return document.querySelector("#loginError").textContent.length > 0; });
check("كلمة مرور خاطئة تُرفض", true);
await login(pa);
await pa.waitForSelector(".setup");
check("يظهر معالج الإعداد الافتتاحي عند أول تشغيل", true);
const order = await pa.$$eval("[data-c=code]", function (els) { return els.map(function (e) { return e.value; }); });
check("ترتيب العملات: ليرة سورية جديدة، دولار، تركي (بلا يورو)", order.join(",") === "SYP,USD,TRY", order.join(","));
await pa.click('[data-act="s-next"]');
const rates = { "USD/SYP": ["110", "112"], "USD/TRY": ["38", "39"], "TRY/SYP": ["2.8", "2.9"] };
for (const k of Object.keys(rates)) {
    await pa.fill('[data-rate="' + k + '"][data-side="buy"]', rates[k][0]);
    await pa.fill('[data-rate="' + k + '"][data-side="sell"]', rates[k][1]);
}
await pa.click('[data-act="s-next"]');
await pa.fill('[data-o="qty"][data-cur="SYP"]', "1,000,000");
await pa.fill('[data-o="rate"][data-cur="SYP"]', "111");
await pa.fill('[data-o="qty"][data-cur="USD"]', "5000");
await pa.fill('[data-o="qty"][data-cur="TRY"]', "20000");
await pa.fill('[data-o="rate"][data-cur="TRY"]', "40");
const total = await pa.textContent("#openTotal");
check("إجمالي الصندوق الافتتاحي يُحسب", total.indexOf("14,509.01") >= 0, total);
await pa.click('[data-act="s-save"]');
await modalOk(pa);
await pa.waitForSelector(".cur-card");
/* كلمة المرور الافتراضية: تغيير إلزامي، بلا تخطٍّ */
await pa.waitForSelector("#pwNew");
await pa.keyboard.press("Escape");
await pa.fill("#pwNew", "1234"); await pa.fill("#pwNew2", "1234");
await modalOk(pa);
check("11: 1234 مرفوضة والنافذة لا تُغلق دون تغيير", (await pa.textContent("#pwErr")).length > 0 && !!(await pa.$("#pwNew")));
await pa.fill("#pwNew", NEW_PASS); await pa.fill("#pwNew2", NEW_PASS);
await modalOk(pa);
await pa.waitForFunction(function () { return me && me.hash.indexOf("pbkdf2$") === 0 && !document.querySelector(".modal"); });
check("11: كلمة المرور الجديدة محفوظة بتجزئة قوية والجلسة مستمرة", true);
let st = await state(pa);
check("حُفظت الأرصدة الافتتاحية", st.bal.SYP === "1000000" && st.bal.USD === "5000" && st.bal.TRY === "20000" && !("EUR" in st.bal), JSON.stringify(st.bal));

/* ---------- عملية صرافة ---------- */
await nav(pa, "exchange");
await pa.waitForSelector("#exInAmt");
check("السعر الافتراضي عند استلام الدولار = سعر الشراء", (await pa.inputValue("#exRate")) === "110");
await pa.fill("#exInAmt", "100");
check("المبلغ الناتج تلقائياً 11000", (await pa.inputValue("#exOutAmt")) === "11000");
await pa.fill("#exOutAmt", "10950");
check("تعديل المبلغ الناتج يحدّث السعر الفعلي إلى 109.5", (await pa.inputValue("#exRate")) === "109.5");
await pa.fill("#exInAmt", "200");
check("بعد تعديل الناتج يبقى هو الأساس (السعر يتغير)", (await pa.inputValue("#exOutAmt")) === "10950");
await pa.fill("#exRate", "110");
check("تعديل السعر يعيد حساب الناتج", (await pa.inputValue("#exOutAmt")) === "22000");
await pa.click('[data-act="reset"]');
check("تصفير العملية يمسح المبالغ", (await pa.inputValue("#exInAmt")) === "" && (await pa.inputValue("#exOutAmt")) === "");
st = await state(pa);
check("التصفير لا يمس الأرصدة", st.bal.USD === "5000" && st.ops === 0);

await pa.fill("#exInAmt", "100");
await pa.click('[data-act="save"]');
await pa.waitForFunction(function () { return byType("exchange").length === 1; });
st = await state(pa);
check("شراء دولار مقابل ليرة: تحديث الرصيدين", st.bal.USD === "5100" && st.bal.SYP === "989000", JSON.stringify(st.bal));
check("ربح العملية محسوب", Number(st.net) > 0.9 && Number(st.net) < 0.91, st.net);

/* بيع دولار مقابل ليرة */
await pa.click(".swap-btn");
check("زر التبديل يعكس الاتجاه ويستدعي سعر البيع", (await pa.inputValue("#exRate")) === "112");
await pa.fill("#exInAmt", "11200");
check("الناتج 100 دولار", (await pa.inputValue("#exOutAmt")) === "100");
await pa.press("#exInAmt", "Enter");
await pa.waitForFunction(function () { return byType("exchange").length === 2; });

/* فحص السعر: ممنوع عند خطأ شبه مؤكد، والفاصلة العشرية تُفهم */
await pa.fill("#exInAmt", "1000");
await pa.fill("#exRate", "11,2");
await pa.click('[data-act="save"]');
await pa.waitForTimeout(150);
check("7: سعر بعيد جداً عن المرجع مرفوض", (await pa.textContent("#exErr")).indexOf("السعر المرجعي") >= 0 && (await state(pa)).ops === 2, await pa.textContent("#exErr"));
await pa.fill("#exInAmt", "11200,");
await pa.fill("#exRate", "112,5");
check("1: 112,5 تُقرأ 112.5", (await pa.inputValue("#exOutAmt")) === "99.56", await pa.inputValue("#exOutAmt"));
await pa.click(".page-title h2");
check("1: الحقل يعرض الرقم كما فُهم", (await pa.inputValue("#exRate")) === "112.5", await pa.inputValue("#exRate"));
await pa.fill("#exInAmt", "1,23,4"); await pa.click(".page-title h2");
check("1: الرقم الملتبس يُعلَّم خطأً برسالة", (await pa.getAttribute("#exInAmt", "class")).indexOf("invalid") >= 0 && (await pa.textContent("#toasts")).indexOf("غير واضح") >= 0);
await pa.fill("#exRate", "112");

/* تجاوز الرصيد */
await pa.fill("#exInAmt", "1000000");
await pa.click('[data-act="save"]');
await pa.waitForTimeout(200);
check("منع عملية تتجاوز الرصيد", (await pa.textContent("#exErr")).indexOf("الرصيد غير كافٍ") >= 0, await pa.textContent("#exErr"));
await pa.click('[data-act="reset"]');

/* تبديل عملتين غير الدولار + تكلفة يدوية */
await pa.selectOption("#exInCur", "TRY");
await pa.selectOption("#exOutCur", "SYP");
await pa.fill("#exInAmt", "1000");
await pa.click("#exMore > summary");
await pa.click('[data-cm="manual"]');
await pa.fill("#exManual", "110");
await pa.click('[data-act="save"]');
await pa.waitForFunction(function () { return byType("exchange").length === 3; });
const manualRes = await pa.evaluate(function () { const r = byType("exchange").find(function (x) { return x.inCur === "TRY"; }); return { m: r.costMethod, v: ST.results[r.id].valuation.toFixed(6) }; });
check("التكلفة اليدوية تُحفظ وتُفصل تسوية التقييم", manualRes.m === "manual" && manualRes.v !== "0", JSON.stringify(manualRes));

/* ---------- الصندوق ---------- */
const netBeforeCash = (await state(pa)).net;
await nav(pa, "cashbox");
await pa.selectOption("#cbCur", "USD");
await pa.fill("#cbAmt", "1000");
await pa.fill("#cbReason", "رأس مال");
await pa.click('[data-act="cash-save"]');
await modalOk(pa);
await pa.waitForFunction(function () { return ST.curs.USD.qty.eq(6000); });
st = await state(pa);
check("إضافة رصيد لا تغيّر الأرباح", st.net === netBeforeCash, st.net + " vs " + netBeforeCash);

/* ---------- سجل العمليات: تعديل وحذف ---------- */
await nav(pa, "log");
await pa.waitForSelector("[data-edit]");
check("سجل العمليات يعرض 3 عمليات", (await pa.$$("[data-edit]")).length === 3);
const firstId = await pa.evaluate(function () { return byType("exchange").sort(E.sortLedger)[0].id; });
await pa.click('[data-edit="' + firstId + '"]');
await pa.waitForSelector("#exInAmt");
await pa.fill("#exInAmt", "50");
await pa.click('[data-act="save"]');
await pa.waitForFunction(function (id) { return records.get(id).inAmt === "50"; }, firstId);
const audits = await pa.evaluate(function (id) { return byType("audit").filter(function (a) { return a.refId === id; }).length; }, firstId);
check("تعديل عملية يحفظ نسختها السابقة في سجل التدقيق", audits === 1);

/* ---------- الإقفال ---------- */
const dayBefore = (await state(pa)).day;
await nav(pa, "close");
await pa.click('[data-act="close-today"]');
await modalOk(pa);
await pa.waitForFunction(function (d) { return isClosed(d); }, dayBefore);
st = await state(pa);
check("بعد الإقفال يُفتح اليوم التالي", st.day > dayBefore, st.day);
check("الإقفال لا يصفّر الأرصدة", st.bal.USD !== "0");
const dup = await pa.evaluate(async function (d) { try { await closeUpTo(d, false); return "closed-again"; } catch (e) { return e.message; } }, dayBefore);
check("منع الإقفال المكرر", dup !== "closed-again" && (await pa.evaluate(function () { return byType("close").length; })) === 1, dup);
const editLocked = await pa.evaluate(function (id) { return isClosed(records.get(id).day); }, firstId);
check("عمليات اليوم المقفل مقفلة للتعديل", editLocked);

/* ---------- التكلفة والتسويات: تعديل يوم مقفل، معاينة، إعادة اعتماد ---------- */
const costBefore = await pa.evaluate(function () { return { net: E.realized(sumDays(function () { return true; })).toFixed(), usd: ST.curs.USD.qty.toFixed(), closed: E.realized(closeOf(byType("close")[0].day).snapshot).toFixed() }; });
await nav(pa, "costs");
await pa.click('[data-cost="opening:SYP"]');
await pa.fill("#ecRate", "100");
await pa.click('.modal [data-modal="ok"]');
check("تعديل التكلفة يتطلب سبباً", (await pa.textContent("#ecErr")).length > 0);
await pa.fill("#ecReason", "تصحيح تكلفة الافتتاحي");
await pa.click('.modal [data-modal="ok"]');
await pa.waitForSelector(".modal:has-text('معاينة أثر التعديل')");
const prevText = await pa.textContent(".modal");
check("المعاينة تعرض القيمتين والأيام المقفلة المتأثرة", prevText.indexOf("القيمة السابقة") >= 0 && prevText.indexOf("مقفل") >= 0 && prevText.indexOf("العمليات المتأثرة") >= 0);
await modalOk(pa);
await pa.waitForFunction(function () { return staleCloses().length === 1; });
const costAfter = await pa.evaluate(function () { return { net: E.realized(sumDays(function () { return true; })).toFixed(), usd: ST.curs.USD.qty.toFixed(), closed: E.realized(closeOf(byType("close")[0].day).snapshot).toFixed(), aud: byType("audit").filter(function (a) { return a.action === "cost" && a.impact && a.reason; }).length }; });
check("تعديل تكلفة الافتتاحي يعيد حساب الأرباح دون تغيير الأرصدة ولا الإقفال المعتمد", costAfter.net !== costBefore.net && costAfter.usd === costBefore.usd && costAfter.closed === costBefore.closed && costAfter.aud === 1, JSON.stringify([costBefore, costAfter]));
await nav(pa, "close");
await pa.click('[data-act="reapprove"]');
await pa.fill("#pbVal", "اعتماد بعد تصحيح التكلفة");
await modalOk(pa);
await pa.waitForFunction(function () { return staleCloses().length === 0; });
check("إعادة الاعتماد تحفظ الإصدار السابق وسببه", await pa.evaluate(function (old) { const c = byType("close")[0], h = c.history[c.history.length - 1]; return E.realized(h.snapshot).toFixed() === old && h.note === "اعتماد بعد تصحيح التكلفة" && c.snapshot.count === 3; }, costBefore.closed));

/* إضافة غير نقدية مع رسم، ثم تعديل المبلغ الإضافي، ثم حذفها */
const cashTry = (await state(pa)).bal.TRY;
await nav(pa, "cashbox");
await pa.selectOption("#cbCur", "TRY");
await pa.fill("#cbAmt", "4000");
await pa.fill("#cbTotal", "100");
check("سعر الوحدة يُحسب من إجمالي التكلفة", (await pa.inputValue("#cbCost")) === "40");
await pa.click('.reveal-toggle:has([data-reveal="cbNcBox"])');
await pa.click('.reveal-toggle:has([data-reveal="cbExBox"])');
await pa.fill("#cbXAmt", "25");
await pa.fill("#cbReason", "إضافة دفترية");
await pa.click('[data-act="cash-save"]');
await modalOk(pa);
await pa.waitForFunction(function () { return byType("cash").some(function (r) { return r.nonCash; }); });
let nc = await pa.evaluate(function () { return { cash: E.cashOf(ST.curs.TRY).toFixed(), qty: ST.curs.TRY.qty.toFixed(), inc: ST.days[openDay()].income.toFixed(), id: byType("cash").find(function (r) { return r.nonCash; }).id }; });
check("إضافة غير نقدية: النقد ثابت والدفتري يزيد والرسم دخل مستقل", nc.cash === cashTry && Number(nc.qty) === Number(cashTry) + 4000 && nc.inc === "25", JSON.stringify(nc));
await pa.click('[data-cost="cash:' + nc.id + '"]');
await pa.fill("#ecXAmt", "40");
await pa.fill("#ecReason", "تصحيح الرسم");
await pa.click('.modal [data-modal="ok"]');
await pa.waitForSelector(".modal:has-text('معاينة أثر التعديل')");
await modalOk(pa);
await pa.waitForFunction(function () { return ST.days[openDay()].income.eq(40); });
check("تعديل المبلغ الإضافي لا يمس تكلفة الإضافة", await pa.evaluate(function (id) { return ST.results[id].bookDelta.eq(100); }, nc.id));
const same = await pa.evaluate(function () {
    const all = sumDays(function () { return true; }), want = fmt(E.realized(all), 2);
    const t = ["pnl", "annual", "monthly"].map(function (k) { const r = buildReport(k, "", ""); return r.totals[5].t; });
    return t.every(function (x) { return x === want; }) ? "" : want + " / " + t.join(",");
});
check("قبول 9: تطابق لوحة التحكم والتقارير", same === "", same);
await pa.evaluate(async function (id) { const r = clone(records.get(id)); r.deleted = true; await commit([r]); render(); }, nc.id);

/* تسوية تكلفة جديدة ثم حذفها */
await nav(pa, "costs");
await pa.click('[data-cost="new"]');
await pa.selectOption("#ecCur", "TRY");
await pa.fill("#ecRate", "38");
await pa.fill("#ecReason", "تسوية");
await pa.click('.modal [data-modal="ok"]');
await pa.waitForSelector(".modal:has-text('معاينة أثر التسوية')");
await modalOk(pa);
await pa.waitForFunction(function () { return byType("costadj").length === 1; });
check("تسوية التكلفة منفصلة عن الربح والمتاح للسحب", await pa.evaluate(function () { const d = ST.days[openDay()]; return ST.curs.TRY.qty.div(ST.curs.TRY.book).toFixed(6) === "38.000000" && d.costAdj.gt(0) && E.realized(d).isZero() && E.withdrawable(d).isZero(); }));
await pa.click("#main [data-del]");
await pa.fill("#pbVal", "حذف التجربة");
await modalOk(pa);
await pa.waitForFunction(function () { return byType("costadj").length === 0; });

/* ---------- إلغاء اليورو دون فقد بيانات قديمة ---------- */
const eur = await pa.evaluate(async function () {
    const keep = clone(settingsRec()), old = clone(keep);
    old.currencies.push({ code: "EUR", name: "اليورو", symbol: "€", decimals: 2, strength: 4, enabled: true });
    const add = { id: "legacy-eur", type: "cash", kind: "add", no: "C-E", cur: "EUR", amount: "100", unitCost: "1.1", day: openDay(), at: nowISO() };
    const shown = function (sec) { go(sec); return /EUR|يورو/.test(document.querySelector("#main").innerText); };
    const out = {};
    await commit([old, { id: "rate-EUR-USD", type: "rate", pair: "EUR/USD", buy: "1.14", sell: "1.16" }]);
    out.unused = ["dashboard", "exchange", "rates", "cashbox", "costs", "count", "pcount", "settings", "reports", "log"].filter(shown);
    await commit([add]);
    out.qty = ST.curs.EUR.qty.toFixed(); out.balance = shown("dashboard");
    go("exchange"); out.inHas = !!document.querySelector('#exInCur option[value="EUR"]'); out.outHas = !!document.querySelector('#exOutCur option[value="EUR"]');
    const del = clone(records.get("legacy-eur")); del.deleted = true; await commit([del]);
    out.after = shown("dashboard"); out.kept = records.has("legacy-eur") && records.has("rate-EUR-USD") && settingsRec().currencies.some(function (c) { return c.code === "EUR"; });
    await commit([keep]);
    return out;
});
check("اليورو لا يظهر في أي شاشة، ورصيده القديم إن وُجد يظهر حتى يُصرف وسجلاته محفوظة", eur.unused.length === 0 && eur.qty === "100" && eur.balance && !eur.inHas && eur.outHas && !eur.after && eur.kept, JSON.stringify(eur));

/* ---------- الجرد ---------- */
await nav(pa, "count");
const usdRecorded = Number((await state(pa)).bal.USD);
await pa.fill('[data-actual="USD"]', String(usdRecorded - 20));
await pa.fill("#countReason", "نقص 20");
await pa.click('[data-act="count-approve"]');
await pa.click('.modal [data-modal="settle"]');
await pa.waitForFunction(function () { return byType("count").length === 1; });
st = await state(pa);
const inv = await pa.evaluate(function () { return ST.days[openDay()].inventory.toFixed(); });
check("تسوية الجرد تعدل الرصيد وتُفصل عن الربح", st.bal.USD === String(usdRecorded - 20) && inv === "-20", st.bal.USD + " / " + inv);

/* ---------- جرد الأرباح (مستقل) ---------- */
const beforePc = await state(pa);
await nav(pa, "pcount");
await pa.fill('[data-pc="open"][data-cur="USD"]', "1000");
await pa.fill('[data-pc="close"][data-cur="USD"]', "1050");
await pa.fill('[data-pc="open"][data-cur="SYP"]', "110000");
await pa.fill('[data-pc="close"][data-cur="SYP"]', "104500");
await pa.fill('[data-pc="rate"][data-cur="SYP"]', "110");
check("جرد الأرباح: الفرق بالدولار لكل عملة", (await pa.textContent('[data-du="USD"]')).trim() === "+50.00" && (await pa.textContent('[data-du="SYP"]')).trim() === "-50.00",
    (await pa.textContent('[data-du="USD"]')) + " / " + (await pa.textContent('[data-du="SYP"]')));
check("جرد الأرباح: الإجمالي متطابق", (await pa.textContent("#pcTS")).indexOf("متطابق") >= 0);
await pa.fill('[data-pc="close"][data-cur="SYP"]', "110000");
check("جرد الأرباح: زيادة إجمالية", (await pa.textContent("#pcTS")).indexOf("زيادة") >= 0 && (await pa.textContent("#pcTD")).trim() === "+50.00");
await pa.click('[data-act="pc-save"]');
await pa.waitForFunction(function () { return byType("profitcount").length === 1; });
const afterPc = await state(pa);
check("جرد الأرباح لا يغيّر الأرصدة ولا الأرباح", JSON.stringify(beforePc) === JSON.stringify(afterPc));
check("جرد الأرباح محفوظ في السجل", (await pa.$$("[data-pcview]")).length === 1);
await pa.click("[data-pcview]");
await pa.waitForSelector(".modal table");
check("عرض جرد محفوظ", (await pa.textContent(".modal")).indexOf("50.00") >= 0);
await pa.click('.modal [data-modal="cancel"]');

/* ---------- سحب الأرباح ---------- */
await nav(pa, "withdraw");
await pa.selectOption("#wdCur", "USD");
await pa.fill("#wdAmt", "1");
await pa.click('[data-act="wd-save"]');
await modalOk(pa);
await pa.waitForFunction(function () { return byType("withdrawal").length === 1; });
check("سحب الأرباح يخفض الرصيد", (await state(pa)).bal.USD === String(usdRecorded - 21));

/* ---------- التقارير ---------- */
await nav(pa, "reports");
for (const t of ["daily", "monthly", "pnl", "carried", "balances", "moves", "withdrawals", "counts", "countDiffs", "pairs", "annual", "costs"]) {
    await pa.selectOption("#rpType", t);
    await pa.waitForTimeout(30);
}
check("كل التقارير تُعرض دون أخطاء", errors.length === 0, errors.join(" | "));
const [dl] = await Promise.all([pa.waitForEvent("download", { timeout: 5000 }).catch(function (e) { console.log("download errors:", errors); throw e; }), pa.click('[data-act="xlsx"]')]);
const xlsxPath = await dl.path();
const head = fs.readFileSync(xlsxPath).subarray(0, 2).toString();
check("تصدير Excel ينتج ملف xlsx", head === "PK" && dl.suggestedFilename().endsWith(".xlsx"), head + " " + dl.suggestedFilename() + " " + (await dl.failure()));

/* ---------- لوحة التحكم ---------- */
await nav(pa, "dashboard");
check("لوحة التحكم تعرض الرسوم البيانية", (await pa.$$("svg.chart")).length === 4);

/* ---------- الحفظ بعد إعادة التحميل ---------- */
const before = await state(pa);
await pa.reload();
await pa.waitForSelector(".cur-card");
const after = await state(pa);
check("البيانات محفوظة بعد إعادة فتح المتصفح", JSON.stringify(before) === JSON.stringify(after));

/* ---------- النسخ الاحتياطي ---------- */
await nav(pa, "settings"); await pa.click('[data-stab="backup"]');
const [bk] = await Promise.all([pa.waitForEvent("download"), pa.click('[data-act="backup"]')]);
const backupFile = await bk.path();
const backup = JSON.parse(fs.readFileSync(backupFile, "utf8"));
check("النسخة الاحتياطية تحتوي كل السجلات وبصمة", backup.format === "smart-exchange-backup" && backup.records.length > 10 && backup.checksum.length === 64);
const badFile = backupFile + ".bad.json";
const bad = JSON.parse(JSON.stringify(backup)); bad.records[0].id = "tampered";
fs.writeFileSync(badFile, JSON.stringify(bad));
const badMsg = await pa.evaluate(async function (txt) { return validateBackup(JSON.parse(txt)); }, fs.readFileSync(badFile, "utf8"));
check("استعادة ملف غير صالح تُرفض", !!badMsg, badMsg);

/* ---------- جوالان بالحساب نفسه في الوقت نفسه ---------- */
await pa.click('[data-stab="sync"]'); await pa.click('[data-sync="enable"]');
await pa.waitForFunction(function () { return fb.status === "online"; });
await pa.waitForFunction(function () { return Object.keys(syncMeta.dirty).length === 0; }, null, { timeout: 8000 });
check("الجوال الأول رفع بياناته", Object.keys(store.exchange || {}).length >= records_count());
function records_count() { return backup.records.length; }

const B = await newPhone("B");
const pb = B.page;
await login(pb);
await pb.waitForSelector(".setup");
await pb.click('[data-act="s-sync"]');
await pb.click('[data-sync="enable"]');
await pb.waitForFunction(function () { return hasOpening() && byType("exchange").length === 3; }, null, { timeout: 8000 });
/* كلمة المرور تغيّرت على الجوال الأول ← الثاني يطلب الدخول بالجديدة */
await pb.waitForSelector("#loginScreen:not(.hidden)");
await pb.fill("#loginUser", "admin"); await pb.fill("#loginPass", "1234");
await pb.click("#loginForm button[type=submit]");
await pb.waitForFunction(function () { return document.querySelector("#loginError").textContent.length > 0; });
check("11: كلمة المرور القديمة مرفوضة على الجوال الثاني بعد المزامنة", true);
await login(pb, NEW_PASS);
const sb = await state(pb), sa = await state(pa);
check("الجوال الثاني (admin نفسه) استلم كل البيانات", JSON.stringify(sa.bal) === JSON.stringify(sb.bal), JSON.stringify(sb.bal));

await nav(pb, "exchange");
await pb.waitForSelector("#exInAmt");
await pb.fill("#exInAmt", "10");
await pb.click('[data-act="save"]');
await pa.waitForFunction(function () { return byType("exchange").length === 4; }, null, { timeout: 8000 });
check("عملية من الجوال الثاني تظهر في الأول خلال ثوانٍ", true);
const nos = await pa.evaluate(function () { return byType("exchange").map(function (r) { return r.no; }); });
check("أرقام العمليات لا تتكرر بين الجهازين", new Set(nos).size === nos.length, nos.join(","));
check("الجوال الأول ما زال مسجلاً للدخول", await pa.evaluate(function () { return !!me; }));

/* ---------- تعدد التبويبات ---------- */
const tab2 = await A.context.newPage();
tab2.on("pageerror", function (e) { errors.push("tab2: " + e.message); });
await tab2.goto(BASE);
await tab2.waitForSelector("#app:not(.hidden)");
await nav(pa, "cashbox");
await pa.selectOption("#cbCur", "TRY");
await pa.fill("#cbAmt", "5");
await pa.fill("#cbReason", "اختبار تبويب");
await pa.click('[data-act="cash-save"]');
await modalOk(pa);
await tab2.waitForFunction(function () { return byType("cash").length === 2; }, null, { timeout: 5000 });
check("تبويب آخر يتحدث تلقائياً", true);

/* ================= اختبارات إصلاحات مراجعة 17/11/2026 ================= */

/* B04: تعديل حقلين مختلفين من تبويبين يحتفظ بكليهما */
await nav(pa, "settings"); await pa.click('[data-stab="general"]');
await tab2.evaluate(function () { openSettings("accounting"); });
await tab2.waitForSelector("#stRound");
await pa.fill("#stShop", "NEW SHOP");
await pa.click('[data-act="save-settings"]');
await pa.waitForFunction(function () { return settingsRec().shopName === "NEW SHOP"; });
await tab2.selectOption("#stRound", "down");
await tab2.click('[data-act="save-settings"]');
await tab2.waitForFunction(function () { return settingsRec().rounding === "down"; }, null, { timeout: 5000 });
await pa.waitForFunction(function () { return settingsRec().rounding === "down"; }, null, { timeout: 5000 });
check("B04: حفظ نسخة إعدادات قديمة لا يمسح تعديل تبويب آخر", await pa.evaluate(function () { return settingsRec().shopName === "NEW SHOP" && settingsRec().rounding === "down"; }));
/* B04: تعديل الحقل نفسه بعد أن غيّره تبويب آخر يُرفض بتنبيه */
await tab2.evaluate(function () { openSettings("general"); });
await tab2.waitForSelector("#stShop");
await tab2.fill("#stShop", "SHOP B");
await tab2.click(".page-title h2");
await pa.evaluate(function () { openSettings("general"); });
await pa.fill("#stShop", "SHOP A");
await pa.click('[data-act="save-settings"]');
await tab2.waitForFunction(function () { return settingsRec().shopName === "SHOP A"; }, null, { timeout: 5000 });
check("B04: مسودة التبويب الثاني باقية بعد التحديث", (await tab2.inputValue("#stShop")) === "SHOP B");
await tab2.click('[data-act="save-settings"]');
await tab2.waitForTimeout(400);
check("B04: تعديل الحقل نفسه من نسخة قديمة يكشف التعارض ولا يستبدل بصمت", await tab2.evaluate(function () { return settingsRec().shopName === "SHOP A"; }));
await tab2.close();

/* B05: رمز عملة لها رصيد افتتاحي مقفل، ومحاولة تغييره تُرفض */
await pa.evaluate(function () { openSettings("currencies"); });
check("B05: حقل رمز عملة لها بيانات للقراءة فقط", await pa.evaluate(function () { return document.querySelector('[data-sc="code"][data-i="2"]').readOnly; }));
await pa.evaluate(function () { const el = document.querySelector('[data-sc="code"][data-i="2"]'); el.readOnly = false; el.value = "GBP"; el.dispatchEvent(new Event("input")); });
await pa.click('[data-act="save-settings"]');
await pa.waitForTimeout(300);
check("B05: تغيير رمز TRY إلى GBP مرفوض ويبقى الرصيد ظاهراً", await pa.evaluate(function () { return !!E.curInfo(S, "TRY") && !E.curInfo(S, "GBP") && ST.curs.TRY.qty.gt(0); }));

/* B09: تحديث خارجي لا يمسح ما كُتب في نموذج الصندوق */
await nav(pa, "cashbox");
await pa.fill("#cbAmt", "123");
await pa.fill("#cbReason", "مسودة");
await pa.click(".page-title h2");
await pa.evaluate(function () { renderSoft(); });
check("B09: المسودة باقية بعد التحديث", (await pa.inputValue("#cbAmt")) === "123" && (await pa.inputValue("#cbReason")) === "مسودة");
await pb.evaluate(async function () { await commit([{ id: uid("c"), type: "cash", kind: "add", cur: "USD", amount: "1", day: openDay(), at: nowISO(), reason: "من الجوال الثاني", no: nextNo("C", "cash") }]); });
await pa.waitForFunction(function () { return byType("cash").some(function (r) { return r.reason === "من الجوال الثاني"; }); }, null, { timeout: 8000 });
await pa.waitForTimeout(200);
check("B09: المسودة باقية بعد وصول تغيير من جوال آخر", (await pa.inputValue("#cbAmt")) === "123" && (await pa.inputValue("#cbReason")) === "مسودة");

/* B06: استبدال الرصيد يحترم دقة العملة */
await pa.click('[data-tab="replace"]');
await pa.selectOption("#cbCur", "USD");
const usdNow = await pa.evaluate(function () { return ST.curs.USD.qty.toFixed(); });
await pa.fill("#cbTarget", "5000.001");
await pa.fill("#cbReason", "اختبار الدقة");
await pa.click('[data-act="cash-save"]');
await pa.waitForTimeout(200);
check("B06: رفض 5000.001 USD دون تغيير البيانات", (await pa.textContent("#cbErr")).indexOf("المنازل العشرية") >= 0 && (await pa.evaluate(function () { return ST.curs.USD.qty.toFixed(); })) === usdNow);
await pa.selectOption("#cbCur", "SYP");
await pa.fill("#cbTarget", "1.5");
await pa.click('[data-act="cash-save"]');
await pa.waitForTimeout(200);
check("B06: رفض 1.5 SYP", (await pa.textContent("#cbErr")).indexOf("المنازل العشرية") >= 0);

/* U02: التركيز محصور داخل النافذة ويعود بعد إغلاقها */
await pa.focus("#cbReason");
await pa.evaluate(function () { window.__cb = confirmBox("اختبار", "نص", "موافق"); });
await pa.waitForSelector(".modal");
let inside = true;
for (let i = 0; i < 6; i++) { await pa.keyboard.press("Tab"); inside = inside && await pa.evaluate(function () { return !!document.activeElement.closest(".modal"); }); }
for (let i = 0; i < 3; i++) { await pa.keyboard.press("Shift+Tab"); inside = inside && await pa.evaluate(function () { return !!document.activeElement.closest(".modal"); }); }
check("U02: Tab وShift+Tab لا يخرجان من النافذة", inside);
check("U02: النافذة مسماة بعنوانها", await pa.evaluate(function () { const m = document.querySelector(".modal"); return !!m.getAttribute("aria-labelledby") && !!document.getElementById(m.getAttribute("aria-labelledby")); }));
await pa.keyboard.press("Escape");
await pa.waitForTimeout(100);
check("U02: التركيز يعود إلى العنصر الذي فتح النافذة", await pa.evaluate(function () { return document.activeElement && document.activeElement.id === "cbReason"; }));

/* B08: فشل الرفع لا يُعرض نجاحاً، والسجلات تبقى بانتظار الرفع */
await pa.evaluate(function () { window.__sxFailPush = true; });
await pa.fill("#cbReason", "");
await pa.click('[data-tab="add"]');
await pa.selectOption("#cbCur", "USD");
await pa.fill("#cbAmt", "2");
await pa.fill("#cbReason", "اختبار فشل الرفع");
await pa.click('[data-act="cash-save"]');
await modalOk(pa);
await pa.waitForFunction(function () { return byType("cash").some(function (r) { return r.reason === "اختبار فشل الرفع"; }); });
await nav(pa, "settings"); await pa.click('[data-stab="sync"]');
await pa.waitForSelector('[data-sync="now"]');
await pa.click('[data-sync="now"]');
await pa.waitForTimeout(400);
const toastsFail = await pa.evaluate(function () { return Array.from(document.querySelectorAll(".toast")).map(function (t) { return t.textContent; }).join(" | "); });
check("B08: فشل الشبكة لا يعرض «تم»", toastsFail.indexOf("لم تكتمل") >= 0 && toastsFail.indexOf("تم رفع") < 0, toastsFail);
check("B08: السجلات تبقى بانتظار الرفع", await pa.evaluate(function () { return Object.keys(syncMeta.dirty).length > 0; }));
check("U03: مؤشر المزامنة يوضح الحالة بنص متاح", await pa.evaluate(function () { const b = document.getElementById("syncBadge"); return b.tagName === "BUTTON" && /حالة المزامنة/.test(b.getAttribute("aria-label")); }));
await pa.evaluate(function () { window.__sxFailPush = false; document.querySelectorAll(".toast").forEach(function (t) { t.style.display = "none"; t.className = "x"; }); });
await pa.click('[data-sync="now"]');
await pa.waitForFunction(function () { return Object.keys(syncMeta.dirty).length === 0; }, null, { timeout: 5000 });
const toastsOk = await pa.evaluate(function () { return Array.from(document.querySelectorAll(".toast")).map(function (t) { return t.textContent; }).join(" | "); });
check("B08: النجاح يظهر بعد إعادة المحاولة الناجحة فقط", toastsOk.indexOf("تم رفع") >= 0, toastsOk);

/* B07: ثلاث دورات إيقاف/تفعيل دون إعادة تحميل */
let cyclesOk = true;
for (let i = 0; i < 3; i++) {
    await pa.click('[data-sync="disable"]');
    await modalOk(pa);
    await pa.waitForFunction(function () { return !syncMeta.enabled; });
    const offState = await pa.evaluate(function () { return [window.__sxListens, fb.status]; });
    if (!(offState[0] === 0 && offState[1] === "off")) console.log("B07 off", i, JSON.stringify(offState));
    cyclesOk = cyclesOk && offState[0] === 0 && offState[1] === "off";
    await pa.click('[data-sync="enable"]');
    await pa.waitForFunction(function () { return fb.status === "online" && !!fb.unsub; }, null, { timeout: 5000 }).catch(function () {});
    const onState = await pa.evaluate(function () { return [window.__sxListens, fb.status]; });
    if (!(onState[0] === 1 && onState[1] === "online")) console.log("B07 on", i, JSON.stringify(onState));
    cyclesOk = cyclesOk && onState[0] === 1 && onState[1] === "online";
}
check("B07: الإيقاف وإعادة التفعيل 3 مرات (مستمع واحد أثناء التفعيل وصفر أثناء الإيقاف)", cyclesOk);
await pb.evaluate(async function () { await commit([{ id: uid("c"), type: "cash", kind: "add", cur: "USD", amount: "1", day: openDay(), at: nowISO(), reason: "بعد إعادة التفعيل", no: nextNo("C", "cash") }]); });
await pa.waitForFunction(function () { return byType("cash").some(function (r) { return r.reason === "بعد إعادة التفعيل"; }); }, null, { timeout: 8000 }).then(function () { check("B07: يستقبل تغييرات الجوال الثاني بعد إعادة التفعيل", true); }, function () { check("B07: يستقبل تغييرات الجوال الثاني بعد إعادة التفعيل", false); });

/* U01: التاريخ والوقت ورقم العملية كاملة عند 320 و360 */
for (const w of [320, 360]) {
    await pa.setViewportSize({ width: w, height: 844 });
    await nav(pa, "exchange");
    await pa.waitForSelector("#exClock");
    const clipped = await pa.evaluate(function () {
        return Array.from(document.querySelectorAll(".meta-chips span, .ex-side select")).filter(function (el) { return el.scrollWidth > el.clientWidth + 1; }).map(function (el) { return el.textContent; });
    });
    check("U01: لا قص في بيانات العملية عند " + w, clipped.length === 0, clipped.join(","));
}
await pa.setViewportSize({ width: 390, height: 844 });

/* ---------- الوضع الليلي وشاشة الكمبيوتر ---------- */
/* على الجوال زر المظهر في «المزيد» (مكانه في الأعلى للبحث) */
await nav(pa, "more"); await pa.click('#main [data-act="theme"]');
check("الوضع الليلي", (await pa.getAttribute("html", "data-theme")) === "dark");
await pa.setViewportSize({ width: 1366, height: 900 });
await nav(pa, "dashboard");
const overflow = await pa.evaluate(function () { return document.documentElement.scrollWidth > window.innerWidth + 1; });
check("لا تمرير أفقي على الكمبيوتر", !overflow);
await pa.setViewportSize({ width: 390, height: 844 });
const wide = [];
for (const sec of ["dashboard", "exchange", "rates", "cashbox", "log", "pnl", "close", "register", "withdraw", "costs", "count", "pcount", "reports", "settings", "more"]) {
    await nav(pa, sec);
    await pa.waitForTimeout(60);
    if (await pa.evaluate(function () { return document.documentElement.scrollWidth > window.innerWidth + 1; })) wide.push(sec);
}
check("لا تمرير أفقي على الجوال في كل الأقسام", !wide.length, wide.join(","));
if (process.env.SHOTS) {
    for (const theme of ["dark", "light"]) {
    if (theme === "light") { await nav(pa, "more"); await pa.click('#main [data-act="theme"]'); }
    for (const sec of ["dashboard", "exchange", "log", "more", "close", "register", "count", "settings", "cashbox", "costs", "pnl", "withdraw"]) {
        await nav(pa, sec);
        await pa.waitForTimeout(150);
        await pa.screenshot({ path: process.env.SHOTS + "/m-" + theme + "-" + sec + ".png", fullPage: true });
    }
    }
    await pa.setViewportSize({ width: 1366, height: 900 });
    for (const sec of ["dashboard", "exchange", "more", "reports"]) {
        await nav(pa, sec);
        await pa.waitForTimeout(150);
        await pa.screenshot({ path: process.env.SHOTS + "/d-" + sec + ".png", fullPage: true });
    }
}

/* كل أيقونة مستخدمة موجودة في الخط المحلي (وإلا شغّل tools/build-fonts.py) */
const root = new URL("..", import.meta.url), read = function (f) { return fs.readFileSync(new URL(f, root), "utf8"); };
const iconCss = read("vendor/fonts/fonts.css"), icons = new Set();
for (const m of (read("script.js") + read("index.html")).matchAll(/\bti-([a-z][a-z0-9-]*[a-z0-9])|icon: "([a-z0-9-]+)"/g)) icons.add(m[1] || m[2]);
const missingIcons = Array.from(icons).filter(function (i) { return iconCss.indexOf(".ti-" + i + "::before") < 0; });
check("كل الأيقونات متوفرة محلياً", icons.size > 30 && !missingIcons.length, missingIcons.join(","));
check("لا أخطاء JavaScript أثناء الاختبار", errors.length === 0, errors.join(" | "));
await browser.close();
server.close();
console.log(failed ? "\nفشل " + failed + " اختبار" : "\nكل الاختبارات ناجحة");
process.exit(failed ? 1 : 0);
