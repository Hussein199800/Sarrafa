/* توافق البيانات: نسخة احتياطية وهمية أُنشئت بالإصدار 1.3.0 مع نتائجه، تُستعاد في الإصدار الحالي ويجب أن تتطابق كل الأرقام.
   التشغيل: node tests/compat.mjs */
import { createRequire } from "module";
import fs from "fs";
import { createServer, ROOT } from "./serve.mjs";
const require = createRequire(import.meta.url);
let pw; try { pw = require("playwright"); } catch (e) { pw = require("/opt/node22/lib/node_modules/playwright"); }
/* كل ما يهم المستخدم: الأرصدة والتكاليف، وربح كل عملية وليرتها، وكل يوم، واللقطات، والتقارير */
export const signature = function () {
    const nums = function (o) { const r = {}; Object.keys(o).sort().forEach(function (k) { if (o[k] && typeof o[k].toFixed === "function") r[k] = E.dec(o[k]).toFixed(); }); return r; };
    const map = function (o, f) { const r = {}; Object.keys(o).sort().forEach(function (k) { r[k] = f(o[k]); }); return r; };
    const all = sumDays(function () { return true; });
    return {
        balances: map(ST.curs, nums), ops: map(ST.results, nums), days: map(ST.days, nums), total: nums(all),
        realized: E.realized(all).toFixed(), withdrawable: E.withdrawable(all).toFixed(), adjustments: E.adjustments(all).toFixed(), identity: E.identity(ST).ok, stale: staleCloses(),
        closes: byType("close").map(function (c) { return [c.day, c.status, JSON.stringify(c.snapshot)]; }).sort(),
        reports: Object.keys(REPORTS).filter(function (k) { return k !== "balances"; }).map(function (k) { const r = buildReport(k, "", ""); return [k, r.rows.concat([r.totals || []]).map(function (x) { return x.map(function (c) { return c && typeof c === "object" ? c.n : c; }); }), r.summary || []]; })
    };
};
if (process.argv[1] && process.argv[1].endsWith("compat.mjs")) {
    const fx = JSON.parse(fs.readFileSync(ROOT + "/tests/fixtures/backup-1.3.0.json", "utf8"));
    const server = createServer(); await new Promise(function (r) { server.listen(0, "127.0.0.1", r); });
    const browser = await pw.chromium.launch(), page = await browser.newPage(), errs = [];
    page.on("pageerror", function (e) { errs.push(e.message); });
    let failed = 0; const check = function (n, ok, d) { console.log((ok ? "PASS " : "FAIL ") + n + (ok ? "" : " — " + d)); if (!ok) failed++; };
    await page.goto("http://127.0.0.1:" + server.address().port + "/index.html"); await page.waitForSelector("#loginScreen:not(.hidden)");
    /* الاستعادة بالطريق الحقيقي: الملف ثم نافذة التأكيد */
    await page.evaluate(function (b) { window.__done = restoreFromFile(new File([JSON.stringify(b)], "b.json", { type: "application/json" })); }, fx.backup);
    await page.waitForSelector(".modal.is-danger"); await page.click('.modal [data-modal="ok"]'); await page.evaluate(function () { return window.__done; });
    const now = JSON.parse(JSON.stringify(await page.evaluate(signature)));
    Object.keys(fx.expected).forEach(function (k) { check("نسخة 1.3.0: " + k + " مطابق", JSON.stringify(now[k]) === JSON.stringify(fx.expected[k]), JSON.stringify(now[k]).slice(0, 300) + " ≠ " + JSON.stringify(fx.expected[k]).slice(0, 300)); });
    const same = await page.evaluate(function (l) { const a = Array.from(records.values()).sort(function (x, y) { return x.id < y.id ? -1 : 1; }); return JSON.stringify(a) === JSON.stringify(l); }, fx.backup.records);
    check("السجلات نفسها لم يتغير فيها حرف", same, "اختلفت");
    check("لا أخطاء", !errs.length, errs.join(" | "));
    await browser.close(); server.close(); console.log(failed ? "فشل " + failed : "كل الاختبارات ناجحة"); process.exit(failed ? 1 : 0);
}
