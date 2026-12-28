/* الربح بالليرة متطابق على جهازين مختلفي الأسعار (بلاغ 28/12/2026) — بيانات تجريبية فقط.
   التشغيل: node tests/profit-lira.mjs   (مستقل عن smoke.mjs ويمكن تشغيلهما معاً) */
import { createRequire } from "module";
import { createServer } from "./serve.mjs";
const require = createRequire(import.meta.url);
let pw; try { pw = require("playwright"); } catch (e) { pw = require("/opt/node22/lib/node_modules/playwright"); }
const server = createServer();
await new Promise(function (r) { server.listen(0, "127.0.0.1", r); });
const BASE = "http://127.0.0.1:" + server.address().port + "/index.html";
let failed = 0;
function check(name, ok, detail) { console.log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : " — " + detail)); if (!ok) failed++; }
const browser = await pw.chromium.launch();
async function device(name, buy, sell) {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const errors = []; page.on("pageerror", function (e) { errors.push(e.message); });
    const ok = async function () { await page.waitForSelector('.modal [data-modal="ok"]'); await page.click('.modal [data-modal="ok"]'); };
    const go = function (sec) { return page.evaluate(function (s) { go(s); }, sec); };
    const has = async function (label, sel, text) { const t = await page.textContent(sel); check(name + ": " + label, t.indexOf(text) >= 0, t.slice(0, 300)); };
    await page.goto(BASE);
    await page.fill("#loginUser", "admin"); await page.fill("#loginPass", "1234"); await page.click("#loginForm button[type=submit]");
    await page.click('[data-act="s-next"]');
    const rates = { "USD/SYP": [buy, sell], "USD/TRY": ["38", "39"], "TRY/SYP": ["3.6", "3.8"] };
    for (const k of Object.keys(rates)) for (const i of [0, 1]) await page.fill('[data-rate="' + k + '"][data-side="' + ["buy", "sell"][i] + '"]', rates[k][i]);
    await page.click('[data-act="s-next"]');
    await page.fill('[data-o="qty"][data-cur="SYP"]', "100000"); await page.fill('[data-o="rate"][data-cur="SYP"]', "142.89");
    await page.click('[data-act="s-save"]'); await ok();
    await page.waitForSelector("#pwNew"); await page.fill("#pwNew", "Halab-2026"); await page.fill("#pwNew2", "Halab-2026"); await ok();
    await page.waitForFunction(function () { return !document.querySelector(".modal"); });
    await go("exchange");
    let n = 0;
    for (const o of [["100", "13800", "489 "], ["50", "6750", "395 "]]) {
        await page.fill("#exInAmt", o[0]); await page.fill("#exOutAmt", o[1]);
        await has("المعاينة " + o[0] + "$ مقابل " + o[1], "#exSide .big", o[2]);
        if (!n) { await has("قيمة المستلم بالليرة", "#exSide dl", "14,289 "); await has("تكلفة المسلَّم بالليرة", "#exSide dl", "13,800 "); }
        if (process.env.SHOT && !n) await page.waitForTimeout(2500), await page.screenshot({ path: process.env.SHOT + "/" + name + ".png" });
        await page.click('[data-act="save"]'); n++;
        await page.waitForFunction(function (k) { return byType("exchange").length === k; }, n);
    }
    /* 489 + 394.5 = 883.5 */
    await go("dashboard"); await has("لوحة التحكم", ".hero-value", "884 ");
    await go("log"); await has("مجموع السجل", ".page-title", "884 ");
    await go("pnl"); await has("الأرباح والخسائر", "#main", "884 ");
    await go("withdraw"); await has("سحب الأرباح", "#main", "884 ");
    await go("close"); await has("ملخص الإقفال", "#main", "884 ");
    await page.click('[data-act="close-today"]'); await ok();
    await page.waitForFunction(function () { return byType("close").length === 1; });
    const day = await page.evaluate(function () { return byType("close")[0].day; });
    await go("register"); await has("السجل المرحّل", "#main", "884 ");
    const rep = await page.evaluate(function (d) { return JSON.stringify([reportDayClose(d).summary, buildReport("carried", "", "").totals, buildReport("monthly", "", "").totals]); }, day);
    check(name + ": التقارير", rep.split("884").length >= 5, rep);
    /* إقفال قديم بلا الحقول الجديدة يُعرض بسعره المحفوظ */
    const old = await page.evaluate(function () { return snapSyp({ profit: "10", loss: "4", net: "6", displayRate: "111" }, "net").toFixed(); });
    check(name + ": إقفال قديم يبقى بسعره", old === "666", old);
    check(name + ": لا أخطاء JavaScript", !errors.length, errors.join(" | "));
}
await Promise.all([device("A", "138", "139.889"), device("B", "144", "146")]);
await browser.close(); server.close();
console.log(failed ? failed + " فاشل" : "كل الاختبارات ناجحة");
process.exit(failed ? 1 : 0);
