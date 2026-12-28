/* اختبارات الحسابات المالية الأساسية — بيانات تجريبية فقط.
   التشغيل: node tests/engine.test.js */
"use strict";
const E = require("../engine.js");
const D = E.Decimal;

let failed = 0, passed = 0;
function check(name, ok, detail) {
    if (ok) { passed++; console.log("PASS " + name); }
    else { failed++; console.log("FAIL " + name + (detail !== undefined ? " — " + detail : "")); }
}
function near(a, b, eps) { return new D(a).minus(new D(b)).abs().lte(eps || "0.0000001"); }

function settings(extra) {
    return Object.assign({
        base: "USD", display: "SYP", valuation: "reference", rounding: "half-up",
        currencies: [
            { code: "SYP", name: "الليرة السورية الجديدة", decimals: 0, strength: 1, enabled: true },
            { code: "USD", name: "الدولار", decimals: 2, strength: 3, enabled: true },
            { code: "TRY", name: "الليرة التركية", decimals: 2, strength: 2, enabled: true },
            { code: "EUR", name: "اليورو", decimals: 2, strength: 4, enabled: true }
        ],
        rates: {
            "USD/SYP": { buy: "110", sell: "112" },
            "USD/TRY": { buy: "38", sell: "39" },
            "EUR/USD": { buy: "1.14", sell: "1.16" },
            "TRY/SYP": { buy: "2.8", sell: "2.9" },
            "EUR/SYP": { buy: "125", sell: "130" },
            "EUR/TRY": { buy: "44", sell: "45" }
        },
        refOverride: {}
    }, extra || {});
}
let seq = 0;
function ex(inCur, outCur, inAmt, outAmt, extra) {
    seq++;
    return Object.assign({
        id: "x" + seq, type: "exchange", no: "T-" + seq, day: "2026-11-01",
        at: "2026-11-01T10:" + String(seq).padStart(2, "0") + ":00Z", createdAt: "c" + String(seq).padStart(4, "0"),
        inCur: inCur, outCur: outCur, inAmt: String(inAmt), outAmt: String(outAmt), costMethod: "avg"
    }, extra || {});
}
function opening(bal) {
    return { id: "opening", type: "opening", balances: bal, at: "2026-10-31T00:00:00Z", day: "2026-10-31" };
}
const S = settings();
const open = opening({
    SYP: { qty: "1000000", unitCost: new D(1).div(111).toFixed() },
    USD: { qty: "5000", unitCost: "1" },
    TRY: { qty: "20000", unitCost: "0.025" },
    EUR: { qty: "2000", unitCost: "1.15" }
});

/* --- الأسعار والأزواج --- */
check("اتجاه الزوج USD/SYP", E.pairOf(S, "SYP", "USD").key === "USD/SYP");
check("اتجاه الزوج EUR/USD", E.pairOf(S, "USD", "EUR").key === "EUR/USD");
check("عدد الأزواج لأربع عملات = 6", E.allPairs(S).length === 6);
check("السعر الافتراضي عند استلام الدولار = سعر الشراء", E.defaultRate(S, "USD", "SYP").eq(110));
check("السعر الافتراضي عند تسليم الدولار = سعر البيع", E.defaultRate(S, "SYP", "USD").eq(112));
check("المبلغ الناتج 100$ × 110", E.computeOut(S, "USD", "SYP", "100", "110").eq(11000));
check("المبلغ الناتج 11200 ل.س ÷ 112", E.computeOut(S, "SYP", "USD", "11200", "112").eq(100));
check("السعر الفعلي من مبلغ معدّل 13950/100", E.rateFromAmounts(S, "USD", "SYP", "100", "13950").eq("139.5"));
const refs = E.refRates(S);
check("سعر التقييم المرجعي لليرة = منتصف 110 و112", refs.SYP.eq(111));
check("سعر التقييم المرجعي لليورو = 1 ÷ 1.15", near(refs.EUR, new D(1).div("1.15")));
check("قراءة أرقام عربية وفواصل", E.parse("١٢٬٥٠٠٫٥").eq("12500.5") && E.parse("1,000").eq(1000) && E.parse("abc") === null);
check("دقة عشرية 0.1 + 0.2 = 0.3", E.dec("0.1").plus("0.2").eq("0.3"));
check("تقريب الليرة لعدد صحيح", E.roundAmount(S, "SYP", "13950.5").eq(13951));

/* --- عمليات رابحة وخاسرة --- */
{
    const buy = ex("USD", "SYP", 100, 11000);              /* شراء دولار بـ110 */
    const sell = ex("SYP", "USD", 11200, 100);             /* بيع دولار بـ112 */
    const loss = ex("SYP", "USD", 10900, 100);             /* بيع دولار بـ109 (خاسر) */
    const flat = ex("SYP", "USD", 11100, 100);             /* بيع بسعر المرجع = بلا ربح */
    const st = E.replay([open, buy, sell, loss, flat], S);
    check("ربح شراء دولار مقابل ليرة", near(st.results[buy.id].profit, new D(100).minus(new D(11000).div(111))));
    check("ربح بيع دولار مقابل ليرة", near(st.results[sell.id].profit, new D(11200).div(111).minus(100)));
    check("عملية خاسرة سالبة", st.results[loss.id].profit.lt(0));
    check("عملية دون ربح أو خسارة", near(st.results[flat.id].profit, 0));
    check("رصيد الدولار بعد العمليات", st.curs.USD.qty.eq(5000 + 100 - 300));
    check("رصيد الليرة بعد العمليات", st.curs.SYP.qty.eq(1000000 - 11000 + 11200 + 10900 + 11100));
    const day = st.days["2026-11-01"];
    check("عدد عمليات اليوم = 4", day.count === 4);
    check("صافي اليوم = الأرباح − الخسائر", near(day.net, day.profit.minus(day.loss)));
    check("المقابل بالليرة = الصافي × 111", near(day.sypEquivalent, day.net.times(111), "0.00001"));
    /* توازن: تغير إجمالي القيمة الدفترية = مجموع الأرباح (لا رأس مال ولا تسويات هنا) */
    const bookTotal = Object.keys(st.curs).reduce(function (s, k) { return s.plus(st.curs[k].book); }, E.ZERO);
    const openBook = new D(1000000).div(111).plus(5000).plus(new D(20000).times("0.025")).plus(new D(2000).times("1.15"));
    check("المعادلة متوازنة: الدفتري = الافتتاحي + صافي الأرباح", near(bookTotal, openBook.plus(day.net)));
}

/* --- المتوسط المرجح (مثال الوثيقة بعملة غير الدولار) --- */
{
    const S2 = settings({ valuation: "cost" });
    const st0 = [opening({ USD: { qty: "10000", unitCost: "1" } })];
    /* شراء 1000 يورو بـ1.10 ثم 500 بـ1.12 ثم 300 بـ1.15 (الصراف يستلم يورو ويسلّم دولار) */
    const a = ex("EUR", "USD", 1000, 1100), b = ex("EUR", "USD", 500, 560), c = ex("EUR", "USD", 300, 345);
    const st = E.replay(st0.concat([a, b, c]), S2);
    const expected = new D(1000 * 1.10 + 500 * 1.12 + 300 * 1.15).div(1800);
    check("متوسط التكلفة المرجح = (1000×1.10 + 500×1.12 + 300×1.15) ÷ 1800", near(st.curs.EUR.book.div(st.curs.EUR.qty), expected));
    /* بيع جزء من الرصيد: 600 يورو بـ1.20 */
    const s = ex("USD", "EUR", 720, 600);
    const st2 = E.replay(st0.concat([a, b, c, s]), S2);
    check("بيع جزء من الرصيد: الربح = 720 − 600 × المتوسط", near(st2.results[s.id].profit, new D(720).minus(expected.times(600))));
    check("المتوسط لا يتغير بعد البيع", near(st2.curs.EUR.book.div(st2.curs.EUR.qty), expected));
    check("بيع كامل الرصيد يصفّر القيمة الدفترية", (function () {
        const all = ex("USD", "EUR", 1300, 1200);
        const st3 = E.replay(st0.concat([a, b, c, s, all]), S2);
        return st3.curs.EUR.qty.isZero() && st3.curs.EUR.book.isZero();
    })());
}

/* --- تبديل عملتين غير الدولار: لا ازدواج للربح --- */
{
    const S2 = settings({ valuation: "cost" });
    const t = ex("TRY", "SYP", 1000, 2800);
    const st = E.replay([open, t], S2);
    check("سياسة التكلفة: تبديل ليرة تركية بسورية ربحه صفر حتى العودة للدولار", near(st.results[t.id].profit, 0));
    const stR = E.replay([open, t], S);
    const expected = new D(1000).div("38.5").minus(new D(2800).div(111));
    check("سياسة المرجع: ربح التبديل = فرق القيمتين بالسعر المرجعي (مرة واحدة)", near(stR.results[t.id].profit, expected));
    const bookAll = function (x) { return Object.keys(x.curs).reduce(function (s, k) { return s.plus(x.curs[k].book); }, E.ZERO); };
    const before = bookAll(E.replay([open], S));
    check("التوازن بعد تبديل غير الدولار", near(bookAll(stR).minus(before), stR.results[t.id].profit));
}

/* --- التكلفة اليدوية: لا أرباح وهمية --- */
{
    const m = ex("SYP", "USD", 11200, 100);
    const t = ex("USD", "TRY", 100, 3800, { costMethod: "manual", manualUnitCost: "0.03" }); /* تكلفة يدوية أعلى من 0.025 */
    const st = E.replay([open, m, t], S);
    const r = st.results[t.id];
    check("التكلفة اليدوية تُستخدم في ربح الصرافة", near(r.profit, new D(100).minus(new D(3800).times("0.03"))));
    check("فرق التكلفة اليدوية يظهر كتسوية تقييم منفصلة", near(r.valuation, new D(3800).times("0.03").minus(new D(3800).times("0.025"))));
    check("ربح الصرافة + تسوية التقييم = الأثر الدفتري الفعلي", near(r.profit.plus(r.valuation), r.valueIn.minus(r.bookCost)));
}

/* --- الصندوق: إضافة وسحب وتصفير واستبدال لا تُحتسب أرباحاً --- */
{
    const base = { type: "cash", day: "2026-11-01" };
    const add = Object.assign({ id: "c1", kind: "add", cur: "TRY", amount: "1000", unitCost: "0.026", at: "2026-11-01T09:00:00Z" }, base);
    const wd = Object.assign({ id: "c2", kind: "withdraw", cur: "USD", amount: "500", at: "2026-11-01T09:01:00Z" }, base);
    const rep = Object.assign({ id: "c3", kind: "replace", cur: "USD", target: "4000", at: "2026-11-01T09:02:00Z" }, base);
    const zero = Object.assign({ id: "c4", kind: "zero", cur: "EUR", at: "2026-11-01T09:03:00Z" }, base);
    const st = E.replay([open, add, wd, rep, zero], S);
    check("إضافة رصيد", st.curs.TRY.qty.eq(21000));
    check("سحب رصيد", st.results.c2.after.eq(4500));
    check("استبدال الرصيد يسجل الفرق", st.results.c3.delta.eq(-500) && st.curs.USD.qty.eq(4000));
    check("تصفير رصيد", st.curs.EUR.qty.isZero() && st.curs.EUR.book.isZero());
    const d = st.days["2026-11-01"];
    check("حركات الصندوق ليست أرباحاً", d.net.isZero() && d.count === 0);
    check("سجل حركات الصندوق: الرصيد السابق والتغيير والجديد", st.moves.some(function (m) { return m.id === "c3" && m.before.eq(4500) && m.delta.eq(-500) && m.after.eq(4000); }));
}

/* --- تجاوز الرصيد --- */
{
    const big = ex("SYP", "USD", 600000, 5001);
    const before = E.replay([open], S), after = E.replay([open, big], S);
    check("محاولة صرف مبلغ أكبر من الرصيد تُكتشف", E.newNegatives(before, after).length === 1);
}

/* --- B03: لا يُسمح بتفاقم عجز موجود، ويُسمح بتقليله --- */
{
    const o = opening({ SYP: { qty: "1000000", unitCost: new D(1).div(111).toFixed() }, USD: { qty: "0", unitCost: "1" } });
    const a = ex("USD", "SYP", 8108.11, 900000), b = ex("USD", "SYP", 8108.11, 900000);
    const st0 = E.replay([o, a], S), st1 = E.replay([o, a, b], S);
    check("عمليتان من جهازين تنتجان عجز -800,000", st1.curs.SYP.qty.eq(-800000) && E.newNegatives(st0, st1).length === 1);
    const worse = E.replay([o, a, Object.assign({}, b, { outAmt: "950000" })], S);
    check("رفض تفاقم العجز من -800,000 إلى -850,000", E.newNegatives(st1, worse).length === 1);
    const better = E.replay([o, a, Object.assign({}, b, { outAmt: "850000" })], S);
    check("السماح بتقليل العجز إلى -750,000", E.newNegatives(st1, better).length === 0);
    const fixed = E.replay([o, a, Object.assign({}, b, { outAmt: "100000" })], S);
    check("السماح بإصلاح العجز إلى صفر أو أكثر", E.newNegatives(better, fixed).length === 0 && fixed.negatives.length === 0);
    const deleted = E.replay([o, a, Object.assign({}, b, { deleted: true })], S);
    check("حذف العملية المسببة للعجز مسموح", E.newNegatives(st1, deleted).length === 0);
    const olderEdit = E.replay([o, Object.assign({}, a, { outAmt: "950000" }), b], S);
    check("رفض تعديل عملية أقدم يزيد العجز اللاحق", E.newNegatives(st1, olderEdit).length === 1);
}

/* --- تعديل عملية قديمة يعيد احتساب ما بعدها --- */
{
    const S2 = settings({ valuation: "cost" });
    const o = opening({ USD: { qty: "1000", unitCost: "1" } });
    const a = ex("EUR", "USD", 100, 110), b = ex("USD", "EUR", 60, 50);
    const st1 = E.replay([o, a, b], S2);
    const a2 = Object.assign({}, a, { outAmt: "120" });
    const st2 = E.replay([o, a2, b], S2);
    check("تعديل تكلفة الشراء يغيّر ربح البيع اللاحق", near(st1.results[b.id].profit, 5) && near(st2.results[b.id].profit, 0));
    const st3 = E.replay([o, Object.assign({}, a, { deleted: true }), b], S2);
    check("حذف عملية منطقياً يستبعدها ويكشف الرصيد السالب الناتج", st3.negatives.length === 1);
}

/* --- سحب الأرباح --- */
{
    const s1 = ex("SYP", "USD", 11200, 100);
    const w = { id: "w1", type: "withdrawal", day: "2026-11-01", at: "2026-11-01T23:00:00Z", cur: "SYP", amount: "5550", rate: "111", usdValue: "50" };
    const st = E.replay([open, s1, w], S);
    const d = st.days["2026-11-01"];
    check("سحب الأرباح لا يُحتسب خسارة", near(d.net, st.results[s1.id].profit) && d.loss.isZero());
    check("سحب الأرباح يخفض الرصيد ويُسجل بالدولار", st.curs.SYP.qty.eq(1000000 + 11200 - 5550) && d.withdrawals.eq(50));
}

/* --- الجرد --- */
{
    const lines = [
        { cur: "USD", recorded: "5000", actual: "4980", diff: "-20" },
        { cur: "SYP", recorded: "1000000", actual: "1000000", diff: "0" }
    ];
    const c1 = { id: "k1", type: "count", day: "2026-11-01", at: "2026-11-01T12:00:00Z", lines: lines, settled: false };
    const st = E.replay([open, c1], S);
    check("حفظ الجرد دون تسوية لا يغيّر الأرصدة", st.curs.USD.qty.eq(5000));
    const c2 = Object.assign({}, c1, { settled: true, reason: "نقص" });
    const s1 = ex("SYP", "USD", 11200, 100, { at: "2026-11-01T11:00:00Z" });
    const st2 = E.replay([open, s1, Object.assign({}, c2, { lines: [{ cur: "USD", recorded: "4900", actual: "4880", diff: "-20" }] })], S);
    const d = st2.days["2026-11-01"];
    check("تسوية الجرد تعدل الرصيد", st2.curs.USD.qty.eq(4880));
    check("فرق الجرد منفصل عن ربح الصرافة", near(d.inventory, -20) && near(d.net, st2.results[s1.id].profit));
    const surplus = { id: "k3", type: "count", day: "2026-11-01", at: "2026-11-01T13:00:00Z", settled: true, lines: [{ cur: "SYP", diff: "50000" }] };
    const st3 = E.replay([open, surplus], S);
    check("جرد فيه زيادة يضيفها بمتوسط التكلفة", st3.curs.SYP.qty.eq(1050000) && near(st3.days["2026-11-01"].inventory, new D(50000).div(111)));
}

/* --- مقابل الربح بالليرة = تكلفة الليرة لا منتصف السعر (بلاغ 28/12/2026: ظهر 475 بدل 489) --- */
{
    const op = opening({ SYP: { qty: "100000", unitCost: new D(1).div("142.89").toFixed() } });
    const withRates = function (buy, sell) { return settings({ rates: { "USD/SYP": { buy: buy, sell: sell }, "USD/TRY": { buy: "38", sell: "39" } } }); };
    const lira = function (st, r) { return st.results[r.id].profitDisplay; };
    const b = ex("USD", "SYP", 100, 13800);
    ["138", "145"].forEach(function (buy) {
        const st = E.replay([op, b], withRates(buy, String(Number(buy) + 2)));
        check("100$ بـ13800 وتكلفة 142.89 = ربح 489 ل.س مهما كان سعر الجهاز (" + buy + ")", near(lira(st, b), 489), lira(st, b).toFixed(4));
    });
    /* صفوف ملف المستخدم */
    const rows = [[50, 6750, "394.5"], [60, 8150, "423.4"], [20, 2700, "157.8"], [100, 13600, "689"], [50, 6900, "244.5"], [20, 2700, "157.8"], [100, 14000, "289"], [45, 6200, "230.05"], [100, 13800, "489"]];
    const s = withRates("138", "139.889"), ops = rows.map(function (x) { return ex("USD", "SYP", x[0], x[1]); });
    const st = E.replay([op].concat(ops), s), day = st.days["2026-11-01"];
    check("كل صف في ملف الإكسل يطابق", ops.every(function (o, i) { return near(lira(st, o), rows[i][2]); }));
    check("مجموع اليوم بالليرة = مجموع الصفوف", near(day.sypEquivalent, "3075.05") && near(day.profitSyp, "3075.05") && day.lossSyp.isZero(), day.sypEquivalent.toFixed(4));
    check("سعر العرض = متوسط تكلفة الليرة", near(E.displayRate(st, s), "142.89"));
    const snap = E.closeSnapshot(st, "2026-11-01", s);
    check("الإقفال يحفظ صافي الليرة نفسه", near(snap.netDisplay, "3075.05") && snap.displayRate === "142.89", snap.netDisplay + " " + snap.displayRate);
    /* تكلفة يدوية، وبيع دولار، وصرافة بلا ليرة، وخسارة، ورسم بالليرة */
    const man = ex("USD", "SYP", 100, 13800, { costMethod: "manual", manualUnitCost: new D(1).div(140).toFixed() });
    const other = ex("USD", "TRY", 100, 3800), bad = ex("USD", "SYP", 100, 14500);
    const sell = ex("SYP", "USD", 14100, 100, { refRates: { SYP: "139", TRY: "38.5" } });
    const fee = { id: "fee", type: "cash", kind: "add", cur: "SYP", amount: "1000", unitCost: new D(1).div(130).toFixed(), extraAmt: "500", extraCur: "SYP", extraClass: "income", day: "2026-11-01", at: "2026-11-01T23:00:00Z" };
    const op2 = opening({ SYP: { qty: "100000", unitCost: new D(1).div("142.89").toFixed() }, USD: { qty: "1000" }, TRY: { qty: "5000", unitCost: "0.025" } });
    const s2 = E.replay([op2, man, other, bad, sell, fee], s), d2 = s2.days["2026-11-01"];
    check("تكلفة يدوية 140: الربح 200 ل.س", near(lira(s2, man), 200));
    check("بيع 100$ بـ14100 ومرجع 139: الربح 200 ل.س", near(lira(s2, sell), 200));
    check("دولار/تركي: يُحوَّل بمتوسط تكلفة الليرة", near(lira(s2, other), s2.results[other.id].profit.times("142.89")));
    check("الخسارة بالليرة: 14289 − 14500 = −211", near(lira(s2, bad), -211) && near(d2.lossSyp, 211));
    check("رسم 500 ل.س يبقى 500", near(d2.incomeSyp, 500));
    check("صافي الليرة = الأرباح − الخسائر + الرسوم", near(d2.sypEquivalent, d2.profitSyp.minus(d2.lossSyp).plus(d2.incomeSyp)));
    check("الصندوق متوازن بعد التغيير", E.identity(s2).ok);
}

/* --- الإقفال --- */
{
    const a = ex("SYP", "USD", 11200, 100, { day: "2026-11-02", at: "2026-11-02T10:00:00Z" });
    const st = E.replay([open, a], S);
    const snap = E.closeSnapshot(st, "2026-11-02", S);
    check("ملخص الإقفال يحفظ العدد والأرصدة وسعر الليرة", snap.count === 1 && snap.balances.USD.qty === "4900" && snap.displayRate === "111");
    check("اليوم التالي يحتفظ بالأرصدة كما هي", E.balancesAt(st, "2026-11-05").USD.qty.eq(4900));
    const a2 = Object.assign({}, a, { inAmt: "11300" });
    const snap2 = E.closeSnapshot(E.replay([open, a2], S), "2026-11-02", S);
    check("كشف تغيّر نتيجة يوم مقفل بعد تعديل", E.snapshotDiffers(snap, snap2) && !E.snapshotDiffers(snap, snap));
}

/* --- اليوم المحاسبي والمنطقة الزمنية --- */
{
    const t = Date.parse("2026-11-01T22:30:00Z"); /* دمشق UTC+3 ← 01:30 يوم 2 */
    check("اليوم المحاسبي بتوقيت دمشق", E.dayOf(t, "Asia/Damascus", 0) === "2026-11-02");
    check("بداية اليوم الساعة 2 صباحاً تُبقي العملية في اليوم السابق", E.dayOf(t, "Asia/Damascus", 2) === "2026-11-01");
    check("اليوم التالي", E.addDays("2026-12-31", 1) === "2027-01-01");
}

/* --- آلية الأرباح المعتمدة (23/12/2026): إضافات الرصيد، المبالغ الإضافية، تسويات التكلفة --- */
{
    const day = "2026-11-01";
    const o = opening({ USD: { qty: "5000", unitCost: "1" }, EUR: { qty: "1000", unitCost: "0.9" }, SYP: { qty: "1000000", unitCost: new D(1).div(111).toFixed() } });
    const add = { id: "ca1", type: "cash", kind: "add", cur: "EUR", amount: "500", unitCost: "1.1", day: day, at: "2026-11-01T08:00:00Z" };
    const sell = ex("USD", "EUR", 1000, 900);
    const run = function (list) { return E.replay(list, S); };
    const book = function (st) { return Object.keys(st.curs).reduce(function (s, k) { return s.plus(st.curs[k].book); }, E.ZERO); };
    /* الدفتري = الافتتاحي + المحقق + التسويات + الجرد + رأس المال (لا سحوبات أرباح هنا) */
    const balanced = function (st) {
        const d = E.emptyDay(""); Object.keys(st.days).forEach(function (k) { E.addDay(d, st.days[k]); });
        return near(book(st), book(run([o])).plus(E.realized(d)).plus(E.adjustments(d)).plus(d.inventory).plus(d.capitalIn).plus(d.nonCashIn).minus(d.capitalOut));
    };

    const s0 = run([o, add]);
    check("قبول 1: إضافة رصيد نقدي لا تنتج ربحاً", E.realized(s0.days[day]).isZero() && s0.days[day].capitalIn.eq(550));
    check("قبول 3: مثال الوثيقة 1450 ÷ 1500 = 0.9666666667", s0.curs.EUR.book.div(s0.curs.EUR.qty).toFixed(10) === "0.9666666667");
    const s1 = run([o, add, sell]);
    check("قبول 4: الصرف بمتوسط ما قبل العملية", near(s1.results[sell.id].profit, new D(1000).minus(new D(900).times(1450).div(1500))));
    check("التوازن مع إضافة نقدية", balanced(s1));

    const nc = Object.assign({}, add, { nonCash: true });
    const s2 = run([o, nc]);
    check("قبول 2: الإضافة غير النقدية لا تزيد نقد الصندوق وتدخل المتوسط", E.cashOf(s2.curs.EUR).eq(1000) && s2.curs.EUR.qty.eq(1500) && s2.curs.EUR.book.eq(1450) && s2.days[day].capitalIn.isZero() && s2.days[day].nonCashIn.eq(550));
    const big = ex("USD", "EUR", 1300, 1200);
    check("لا يُصرف من الرصيد غير النقدي", E.newNegatives(s2, run([o, nc, big])).length === 1 && E.newNegatives(s0, run([o, add, big])).length === 0);
    const zero = { id: "cz", type: "cash", kind: "zero", cur: "EUR", day: day, at: "2026-11-01T20:00:00Z" };
    const sz = run([o, nc, zero]);
    check("التصفير يصفّر النقد ويُبقي الرصيد الدفتري", E.cashOf(sz.curs.EUR).isZero() && sz.curs.EUR.qty.eq(500) && balanced(sz));
    const rp = run([o, nc, Object.assign({}, zero, { kind: "replace", target: "1200" })]);
    check("الاستبدال يقارن بالنقد الفعلي", E.cashOf(rp.curs.EUR).eq(1200) && rp.results.cz.delta.eq(200));

    const fee = Object.assign({}, add, { extraAmt: "25", extraCur: "USD", extraClass: "income" });
    const s3 = run([o, fee]);
    check("المبلغ الإضافي (ربح/رسم) بند دخل مستقل", s3.days[day].income.eq(25) && s3.days[day].net.isZero() && s3.curs.USD.qty.eq(5025) && E.withdrawable(s3.days[day]).eq(25) && balanced(s3));
    const cap = run([o, Object.assign({}, fee, { extraClass: "capital" })]);
    check("المبلغ الإضافي (رأس مال) ليس ربحاً", E.realized(cap.days[day]).isZero() && cap.days[day].capitalIn.eq(575) && balanced(cap));
    const ca = run([o, Object.assign({}, fee, { extraClass: "costadj" })]);
    check("المبلغ الإضافي (تسوية تكلفة) يرفع التكلفة دون كمية أو ربح أو متاح للسحب", ca.curs.EUR.book.eq(1475) && ca.curs.EUR.qty.eq(1500) && ca.curs.USD.qty.eq(5000) && ca.days[day].costAdj.eq(25) && E.withdrawable(ca.days[day]).isZero() && balanced(ca));

    const dear = run([o, Object.assign({}, add, { unitCost: "1.4" }), sell]);
    check("قبول 5: تعديل تكلفة تاريخية يعيد حساب المتوسط والعمليات اللاحقة", near(dear.results[sell.id].profit, new D(1000).minus(new D(900).times(1600).div(1500))));

    const adj = { id: "t1", type: "costadj", cur: "EUR", unitCost: "1", day: day, at: "" };
    const s4 = run([o, sell, adj]);
    check("تسوية بداية اليوم تسبق عملياته وتظهر مستقلة", near(s4.results[sell.id].profit, 100) && near(s4.days[day].costAdj, 100) && near(E.realized(s4.days[day]), 100) && balanced(s4));
    const usdAdj = run([o, Object.assign({}, adj, { cur: "USD", unitCost: "2" })]);
    check("لا تسوية لتكلفة الدولار", usdAdj.curs.USD.book.eq(5000) && usdAdj.days[day].costAdj.isZero());

    /* قبول 8: إعادة احتساب يوم مقفل */
    const snap = E.closeSnapshot(s1, day, S), snap2 = E.closeSnapshot(dear, day, S);
    check("قبول 8: إعادة الاحتساب لا تضاعف الحركات أو الأرباح", snap.count === 1 && snap2.count === 1 && !E.snapshotDiffers(E.closeSnapshot(run([o, add, sell]), day, S), snap) && E.snapshotDiffers(snap, snap2));
    const old = JSON.parse(JSON.stringify(snap)); delete old.income; delete old.costAdj;
    check("ملخص إقفال قديم (بلا الحقول الجديدة) لا يُعد متغيراً", !E.snapshotDiffers(old, snap) && E.realized(old).eq(E.realized(snap)));
    const costOnly = E.closeSnapshot(run([o, Object.assign({}, add, { unitCost: "1.4" })]), day, S);
    check("تغيّر التكلفة وحدها في يوم مقفل يُكتشف", E.snapshotDiffers(E.closeSnapshot(s0, day, S), costOnly));
}

/* ================= إصلاحات فحص 23/12/2026 (v1.2.0) ================= */
{
    const day = "2026-11-01";
    const at = function (h) { return "2026-11-01T" + h + ":00:00Z"; };
    const run = function (list, s) { return E.replay(list, s || S); };
    const op = function (b, extra) { return Object.assign({ id: "opening", type: "opening", day: "", balances: b }, extra || {}); };
    const cash = function (id, cur, amount, h, extra) { return Object.assign({ id: id, type: "cash", kind: "add", cur: cur, amount: String(amount), day: day, at: at(h) }, extra || {}); };
    const e = function (id, i, o, ia, oa, h, extra) { return Object.assign({ id: id, type: "exchange", no: id, day: day, at: at(h), inCur: i, outCur: o, inAmt: String(ia), outAmt: String(oa), costMethod: "avg" }, extra || {}); };

    /* 1 */
    const cases = { "35,5": "35.5", "1500,50": "1500.5", "0,028": "0.028", "1,16": "1.16", "1،5": "1.5", "٣٥٫٥": "35.5", "١٬٢٣٤٫٥": "1234.5", "1.234,56": "1234.56", "1,234.56": "1234.56",
        "1,000,000": "1000000", "35,500": "35500", "1234,567": "1234.567", "1 234,5": "1234.5", "-1,234": "-1234", "35.5": "35.5", "35,": "35", "1,234٫5": "1234.5" };
    const wrong = Object.keys(cases).filter(function (k) { const p = E.parse(k); return !p || p.toFixed() !== cases[k]; });
    check("1: الفاصلة العشرية تُقرأ صحيحة بكل أشكالها", !wrong.length, wrong.join(" | "));
    const ambiguous = ["1,23,4", "1.2.3", "12,3456,789", "1,,5", "35,5,", "1,234.5,6", "abc", "1٫2٫3", ",", "."].filter(function (k) { return E.parse(k) !== null; });
    check("1: النص الملتبس يُرفض ولا يُخمَّن", !ambiguous.length, ambiguous.join(" | "));

    /* 2 */
    ["", "0", undefined, "-5"].forEach(function (u) {
        const st = run([op({ TRY: { qty: "3850", unitCost: u } }), e("a", "USD", "TRY", 100, 3850, "10")]);
        check("2: رصيد افتتاحي بتكلفة «" + u + "» يُحسب بالسعر المرجعي لا بصفر", near(st.results.a.profit, 0) && st.warnings.some(function (w) { return w.kind === "opening-cost"; }), st.results.a.profit.toFixed(4));
    });

    /* 3 */
    const count = { id: "k", type: "count", no: "K-1", settled: true, day: day, at: at("12"), lines: [{ cur: "USD", recorded: "900", actual: "890", diff: "-10" }] };
    const base = op({ USD: { qty: "1000", unitCost: "1" } });
    const c1 = run([base, e("a", "SYP", "USD", 11100, 100, "10"), count]), c2 = run([base, e("a", "SYP", "USD", 11100, 110, "10"), count]), c3 = run([base, count]);
    check("3: بعد تعديل أو حذف عملية قبل الجرد يبقى الرصيد = المعدود", c1.curs.USD.qty.eq(890) && c2.curs.USD.qty.eq(890) && c3.curs.USD.qty.eq(890));
    check("3: تنبيه عند اختلاف الفرق المحفوظ فقط", !c1.warnings.length && c2.warnings.some(function (w) { return w.kind === "count-drift" && w.live.isZero(); }) && c2.results.k.drift === true);
    const k0 = Object.assign({}, count, { id: "k0", settled: false }), k1 = Object.assign({}, count, { id: "k1", at: at("15"), fromCount: "k0" });
    const later = [base, e("a", "SYP", "USD", 11100, 110, "10"), k0, cash("m", "USD", 50, "13"), k1];
    check("3: التسوية اللاحقة تأخذ الفرق عند لحظة العدّ لا الرصيد الحالي", run(later).curs.USD.qty.eq(940), run(later).curs.USD.qty.toFixed());
    const legacy = { id: "k", type: "count", settled: true, day: day, at: at("12"), lines: [{ cur: "USD", diff: "-10" }] };
    check("3: سجل قديم بلا «الفعلي» يبقى على فرقه المحفوظ", run([base, legacy]).curs.USD.qty.eq(990));

    /* 4 */
    const neg = run([base, e("a", "USD", "TRY", 100, 3900, "10"), cash("m", "TRY", 3901, "11", { unitCost: "0.03" })]);
    check("4: متوسط التكلفة بعد تغطية رصيد سالب = تكلفة المضاف", neg.curs.TRY.qty.eq(1) && near(neg.curs.TRY.book, "0.03"), neg.curs.TRY.book.toFixed(6));
    check("4: فرق التغطية بند مستقل خارج الربح", !neg.days[day].coverage.isZero() && E.adjustments(neg.days[day]).eq(neg.days[day].coverage) && E.identity(neg).ok);
    const part = run([base, e("a", "USD", "TRY", 100, 3900, "10"), cash("m", "TRY", 1000, "11", { unitCost: "0.05" })]);
    check("4: التغطية الجزئية تُبقي المتوسط السابق", part.curs.TRY.qty.eq(-2900) && near(part.curs.TRY.book.div(part.curs.TRY.qty), new D(1).div("38.5")) && E.identity(part).ok);

    /* 5 */
    const old = [op({ USD: { qty: "1000" }, SYP: { qty: "100000", unitCost: "0.009" } }), e("a", "TRY", "USD", 385, 9, "10", { refRates: { TRY: "38.5", SYP: "111" } }), e("b", "TRY", "USD", 385, 9, "11")];
    const S2 = settings(); S2.rates["USD/TRY"] = { buy: "50", sell: "52" };
    check("5: تغيير الأسعار لا يغيّر أرباح العمليات القديمة", run(old).results.a.profit.eq(1) && run(old, S2).results.a.profit.eq(1));
    check("5: عملية قديمة بلا أسعار محفوظة تأخذ أسعار أقرب سجل", run(old, S2).results.b.profit.eq(1));
    check("5: رصيد افتتاحي بلا تكلفة لا يتبدل مع أسعار اليوم", near(E.identity(run([op({ TRY: { qty: "385", unitCost: "0" } }), old[1]], S2)).opening, 10));

    /* 6 */
    const clean = E.checkRates(S, S.rates, S.rates);
    check("6: الأسعار المتسقة بلا أخطاء ولا تحذيرات", !clean.errors.length && !clean.warnings.length, JSON.stringify(clean));
    const kinds = function (over, prev) { return E.checkRates(S, Object.assign({}, S.rates, over), prev); };
    const tri = kinds({ "TRY/SYP": { buy: "3.6", sell: "3.7" } });
    check("6: تركي/سوري لا يتفق مع الدولار ← تحذير وفرصة مراجحة", tri.warnings.some(function (w) { return w.kind === "triangle" && w.pair === "TRY/SYP" && near(w.reference, "2.8831", "0.0001"); }) && tri.warnings.some(function (w) { return w.kind === "arbitrage"; }));

    /* 7 */
    check("7: شراء ≥ بيع خطأ", kinds({ "USD/SYP": { buy: "112", sell: "110" } }).errors[0].pair === "USD/SYP" && kinds({ "USD/SYP": { buy: "111", sell: "111" } }).errors.length === 1);
    check("7: قفزة عن السعر المحفوظ (355 بدل 35.5) تُنبَّه", kinds({ "USD/TRY": { buy: "355", sell: "390" } }, S.rates).warnings.some(function (w) { return w.kind === "jump" && w.pair === "USD/TRY"; }));
    const lv = function (i, o, r, s) { return E.checkExchangeRate(s || S, i, o, r).level; };
    check("7: انحراف سعر العملية: عادي ثم تحذير ثم منع", lv("USD", "TRY", "38") === "ok" && lv("USD", "TRY", "44") === "warn" && lv("USD", "TRY", "380") === "block" && lv("USD", "TRY", "3.8") === "block" && lv("EUR", "TRY", "44.5") === "ok");
    check("7: حد الانحراف قابل للضبط", lv("USD", "TRY", "44", settings({ maxRateDev: "20" })) === "ok");

    /* 8 */
    check("8: التقريب حسب منازل كل عملة", E.roundAmount(S, "SYP", "10.5").eq(11) && E.roundAmount(S, "TRY", "1.005").eq("1.01") && E.roundAmount(S, "USD", new D(10).div(3)).toFixed() === "3.33");

    /* 9 */
    const w = run([op({ USD: { qty: "1000" }, TRY: { qty: "3850", unitCost: "0.02" } }), { id: "w", type: "withdrawal", day: day, at: at("12"), cur: "TRY", amount: "385", usdValue: "10" }]);
    check("9: فرق قيمة السحب عن تكلفته مسجل بنداً مستقلاً", near(w.days[day].withdrawFx, "2.3") && near(E.withdrawable(w.days[day]), -10) && E.identity(w).ok);
    /* دفاتر عشوائية بكل أنواع الحركات (ومنها أرصدة سالبة) */
    let x = 11, broken = 0;
    const rnd = function (n) { x = (x + 0x6D2B79F5) | 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
    const C = ["SYP", "USD", "TRY", "EUR"];
    for (let t = 0; t < 60; t++) {
        const L = [op({ SYP: { qty: "90000", unitCost: "0.009" }, USD: { qty: "900" }, TRY: { qty: "9000", unitCost: t % 3 ? "0.026" : "" }, EUR: { qty: "300", unitCost: "1.1" } })];
        for (let i = 0; i < 50; i++) {
            const a = C[rnd(4)], b = C[(C.indexOf(a) + 1 + rnd(3)) % 4], k = rnd(10), h = { day: "2026-11-0" + (1 + (i / 10 | 0)), at: "T" + (100 + i) };
            if (k < 4) L.push(e("r" + i, a, b, 1 + rnd(900), 1 + rnd(900), "10", Object.assign(h, rnd(4) ? {} : { costMethod: "manual", manualUnitCost: "0.4" })));
            else if (k < 7) L.push(cash("r" + i, a, 1 + rnd(900), "10", Object.assign(h, { kind: ["add", "add", "withdraw", "zero", "replace"][rnd(5)], target: String(rnd(2000)), unitCost: rnd(2) ? "0.7" : "" }, rnd(3) ? {} : { extraAmt: "5", extraCur: b, extraClass: ["income", "capital", "costadj"][rnd(3)], extraUnitCost: "0.5", nonCash: !rnd(2) })));
            else if (k === 7) L.push(Object.assign({ id: "r" + i, type: "withdrawal", cur: a, amount: String(1 + rnd(90)), usdValue: "3" }, h));
            else if (k === 8) L.push(Object.assign({ id: "r" + i, type: "costadj", cur: a, unitCost: "0.6" }, h));
            else L.push(Object.assign({ id: "r" + i, type: "count", settled: true, lines: [{ cur: a, actual: String(rnd(2000)), diff: "7" }] }, h));
        }
        if (!E.identity(run(L)).ok) broken++;
    }
    check("9: الصندوق = رأس المال + الأرباح + التسويات + الجرد − السحوبات في 3000 حركة عشوائية", broken === 0, broken);

    /* 10 */
    check("10: اتجاه السعر واحد: 1 دولار = 38 تركي، 1 تركي = 2.8 سوري", E.pairOf(S, "TRY", "USD").key === "USD/TRY" && E.pairOf(S, "SYP", "TRY").key === "TRY/SYP" &&
        E.computeOut(S, "USD", "TRY", "100", "38").eq(3800) && E.computeOut(S, "TRY", "USD", "3900", "39").eq(100) && E.computeOut(S, "TRY", "SYP", "100", "2.8").eq(280) && E.computeOut(S, "SYP", "TRY", "290", "2.9").eq(100));
    check("10: السعر والتكلفة المقلوبان يُكشفان", E.checkExchangeRate(S, "USD", "TRY", new D(1).div("38.5")).inverted && E.checkExchangeRate(S, "TRY", "SYP", "0.35").inverted && E.checkUnitCost(S, "TRY", "38.5").inverted && E.checkUnitCost(S, "TRY", "0.026").level === "ok");
}

/* 11: كلمات المرور */
(async function () {
    const A = require("../auth.js"), nodeCrypto = require("crypto");
    check("11: SHA-256 يطابق المرجع", A.sha256("سرّي 123") === nodeCrypto.createHash("sha256").update("سرّي 123").digest("hex"));
    const h1 = await A.hash("كلمة-سر9"), h2 = await A.hash("كلمة-سر9");
    check("11: ملح عشوائي: الكلمة نفسها لا تعطي التجزئة نفسها", h1 !== h2 && /^pbkdf2\$150000\$/.test(h1));
    check("11: التحقق يقبل الصحيحة ويرفض الخاطئة", await A.verify("u", "كلمة-سر9", h1) && !(await A.verify("u", "كلمة-سر8", h1)));
    check("11: التجزئة القديمة ما زالت تفتح الحساب", A.isLegacy(A.legacyHash("u-admin", "1234")) && await A.verify("u-admin", "1234", A.legacyHash("u-admin", "1234")));
    const ref = nodeCrypto.pbkdf2Sync("abc", Buffer.from("00ff10", "hex"), 1000, 32, "sha256").toString("hex");
    check("11: البديل دون WebCrypto يعطي النتيجة نفسها", await A.derive("abc", "00ff10", 1000, true) === ref && await A.derive("abc", "00ff10", 1000) === ref);
    check("11: 1234 والكلمات السهلة مرفوضة", A.weakness("1234") && A.weakness("123456") && A.weakness("aaaaaa") && A.weakness("manager1", "manager1") && !A.weakness("Halab-2026"));

    console.log("\n" + passed + " ناجح، " + failed + " فاشل");
    process.exit(failed ? 1 : 0);
})();
