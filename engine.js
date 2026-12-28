/* =========================================================
   محرك المحاسبة — نظام الصرافة الذكي
   ---------------------------------------------------------
   منطق نقي بلا واجهة ولا تخزين: يعمل في المتصفح وفي Node (للاختبارات).

   المبدأ: كل الأرصدة والتكاليف والأرباح «مشتقة» من إعادة تشغيل دفتر
   الحركات بالترتيب الزمني (opening ← exchange / cash / withdrawal / count).
   لذلك تعديل عملية قديمة أو حذفها يعيد احتساب كل ما بعدها تلقائياً،
   ولا يمكن أن تنشأ قيمة مالية أو تختفي دون حركة مسجلة.

   عملة القياس المحاسبي: الدولار (settings.base = "USD").
   لكل عملة: الكمية qty والقيمة الدفترية book (بالدولار) ← متوسط التكلفة = book / qty.
   nonCash: جزء من الكمية أضيف «دون نقد» (رصيد دفتري). النقد الفعلي = qty − nonCash،
   وهو وحده المتاح للصرف والسحب والجرد.

   بنود النتيجة منفصلة: net (صرافة) + income (رسوم/مبالغ إضافية) = الربح المحقق.
   valuation وcostAdj وcoverage وwithdrawFx تسويات تكلفة: لا تدخل في الربح ولا في المتاح للسحب.
   ========================================================= */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory(require("./vendor/decimal.js"));
    else root.SXEngine = factory(root.Decimal);
})(typeof self !== "undefined" ? self : this, function (DecimalLib) {
    "use strict";

    const D = DecimalLib.clone({ precision: 40, rounding: DecimalLib.ROUND_HALF_UP, toExpNeg: -30, toExpPos: 40 });
    const ZERO = new D(0);
    const ONE = new D(1);

    const ROUNDING = {
        "half-up": DecimalLib.ROUND_HALF_UP,
        "half-even": DecimalLib.ROUND_HALF_EVEN,
        "down": DecimalLib.ROUND_DOWN,
        "up": DecimalLib.ROUND_UP
    };

    /* ---------- الأرقام ---------- */

    /* تحويل نص المستخدم إلى رقم دقيق؛ null إن كان فارغاً أو غير صالح أو ملتبساً.
       الفاصلة العشرية: . أو ٫ أو , أو ،  — والآلاف: , أو ، أو ٬ أو مسافة، بشرط مجموعات صحيحة من 3 أرقام.
         35,5 = 35.5 | 1,234 = 1234 | 1,234.5 = 1.234,5 = 1234.5 | 0,028 = 0.028 | 1,23,4 = مرفوض */
    function parse(v) {
        if (v instanceof D) return v;
        if (v === null || v === undefined) return null;
        if (typeof v === "number") return isFinite(v) ? new D(v) : null;
        let s = String(v).trim();
        if (!s) return null;
        s = s.replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
            .replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
            .replace(/،/g, ",").replace(/٬/g, "\u0001").replace(/\s/g, "\u0001");
        s = normalizeSeparators(s);
        if (s === null || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s)) return null;
        try { return new D(s); } catch (e) { return null; }
    }
    /* النص بفاصلة عشرية واحدة «.» دون فواصل آلاف؛ null إن كان الترتيب غير مفهوم */
    function normalizeSeparators(s) {
        const m = /^([-+]?)([\d.,٫\u0001]*)(e[-+]?\d+)?$/i.exec(s);
        if (!m) return null;
        let body = m[2], frac = null;
        const grouped = function (t, sep) { return t.split(sep).every(function (g, i) { return i ? /^\d{3}$/.test(g) : /^\d{1,3}$/.test(g); }); };
        const count = function (c) { return body.split(c).length - 1; };
        const cut = function (i) { frac = body.slice(i + 1); body = body.slice(0, i); };
        const dots = count("."), commas = count(",");
        if (count("٫")) { if (count("٫") > 1) return null; cut(body.indexOf("٫")); }
        else if (dots && commas) {
            const i = Math.max(body.lastIndexOf("."), body.lastIndexOf(","));
            if (count(body.charAt(i)) > 1) return null;
            cut(i);
        } else if (dots === 1) cut(body.indexOf("."));
        else if (commas === 1) {
            const i = body.indexOf(","), left = body.slice(0, i), right = body.slice(i + 1);
            /* ثلاثة أرقام بعد الفاصلة = آلاف (هكذا يعرضها النظام)، إلا بعد صفر أو أكثر من 3 أرقام */
            if (!(/^[1-9]\d{0,2}$/.test(left.split("\u0001").pop()) && /^\d{3}$/.test(right))) cut(i);
        }
        if (frac !== null && !/^\d*$/.test(frac)) return null;
        const seps = [",", ".", "\u0001"].filter(function (c) { return body.indexOf(c) >= 0; });
        if (seps.length > 1) return null;
        if (seps.length) { if (!grouped(body, seps[0])) return null; body = body.split(seps[0]).join(""); }
        return m[1] + body + (frac === null ? "" : "." + frac) + (m[3] || "");
    }
    function dec(v) { const p = parse(v); return p === null ? ZERO : p; }
    function str(d) { return d === null || d === undefined ? "" : (d instanceof D ? d : dec(d)).toFixed(); }

    function roundMode(settings) { return ROUNDING[(settings && settings.rounding) || "half-up"] || DecimalLib.ROUND_HALF_UP; }
    function decimalsOf(settings, code) {
        const c = curInfo(settings, code);
        return c && Number.isInteger(c.decimals) ? c.decimals : 2;
    }
    function roundAmount(settings, code, x) {
        return dec(x).toDecimalPlaces(decimalsOf(settings, code), roundMode(settings));
    }

    /* ---------- العملات والأزواج ---------- */

    function curInfo(settings, code) {
        return (settings.currencies || []).find(function (c) { return c.code === code; }) || null;
    }
    function enabledCurrencies(settings) {
        return (settings.currencies || []).filter(function (c) { return c.enabled; });
    }
    /* الزوج دائماً «العملة الأقوى / الأضعف»: 1 أساس = r مقابل */
    function pairOf(settings, a, b) {
        const A = curInfo(settings, a) || { strength: 0 }, B = curInfo(settings, b) || { strength: 0 };
        const aBase = A.strength > B.strength || (A.strength === B.strength && a < b);
        const base = aBase ? a : b, quote = aBase ? b : a;
        return { base: base, quote: quote, key: base + "/" + quote };
    }
    function allPairs(settings) {
        const list = enabledCurrencies(settings), out = [];
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
            out.push(pairOf(settings, list[i].code, list[j].code));
        }
        return out;
    }
    /* السعر الافتراضي للعملية: إن استلم الصراف الأساس فهو «يشتري» ← سعر الشراء، وإلا «يبيع» ← سعر البيع */
    function defaultRate(settings, inCur, outCur) {
        const p = pairOf(settings, inCur, outCur);
        const r = (settings.rates || {})[p.key];
        if (!r) return null;
        return parse(inCur === p.base ? r.buy : r.sell);
    }
    function computeOut(settings, inCur, outCur, inAmt, rate) {
        const p = pairOf(settings, inCur, outCur);
        const a = parse(inAmt), r = parse(rate);
        if (!a || !r || r.lte(0)) return null;
        return inCur === p.base ? a.times(r) : a.div(r);
    }
    function rateFromAmounts(settings, inCur, outCur, inAmt, outAmt) {
        const p = pairOf(settings, inCur, outCur);
        const a = parse(inAmt), b = parse(outAmt);
        if (!a || !b || a.lte(0) || b.lte(0)) return null;
        return inCur === p.base ? b.div(a) : a.div(b);
    }

    /* أسعار التقييم المرجعية: كم وحدة من العملة تساوي دولاراً واحداً.
       الافتراضي: منتصف سعري الشراء والبيع لزوج العملة مع الدولار؛ ويمكن تجاوزه من الإعدادات. */
    function refRates(settings) {
        const out = {}, base = settings.base || "USD";
        (settings.currencies || []).forEach(function (c) {
            if (c.code === base) { out[c.code] = ONE; return; }
            const o = parse((settings.refOverride || {})[c.code]);
            if (o && o.gt(0)) { out[c.code] = o; return; }
            const p = pairOf(settings, base, c.code);
            const r = (settings.rates || {})[p.key];
            const buy = r && parse(r.buy), sell = r && parse(r.sell);
            if (!buy || !sell || buy.lte(0) || sell.lte(0)) { out[c.code] = null; return; }
            const mid = buy.plus(sell).div(2);
            out[c.code] = p.base === base ? mid : ONE.div(mid);
        });
        return out;
    }
    function refRatesToStrings(refs) {
        const o = {};
        Object.keys(refs).forEach(function (k) { if (refs[k]) o[k] = refs[k].toFixed(); });
        return o;
    }

    /* ---------- فحص الأسعار ---------- */

    const RATE_LIMITS = { warnPct: 10, blockPct: 50, trianglePct: 3 };
    function rateLimit(settings) { const p = parse(settings.maxRateDev); return p && p.gt(0) ? p : new D(RATE_LIMITS.warnPct); }

    /* سعر الزوج المفترض من الأسعار المرجعية (وحدات المقابل لكل 1 أساس)، أو null */
    function referenceRate(settings, a, b, refs) {
        const p = pairOf(settings, a, b), r = refs || refRates(settings), base = settings.base || "USD";
        const rb = p.base === base ? ONE : r[p.base], rq = p.quote === base ? ONE : r[p.quote];
        return rb && rq && rb.gt(0) && rq.gt(0) ? rq.div(rb) : null;
    }
    /* مقارنة سعر مكتوب بمرجعه: level = ok | warn (يتجاوز الحد) | block (خطأ شبه مؤكد)، وinverted إن بدا مقلوباً */
    function compareRate(settings, rate, reference) {
        const r = parse(rate), ref = parse(reference);
        if (!r || r.lte(0) || !ref || ref.lte(0)) return { level: "ok", pct: null, reference: ref, inverted: false };
        const pct = r.div(ref).minus(1).times(100), abs = pct.abs();
        const far = maxOf(r.div(ref), ref.div(r)).minus(1).times(100).gt(RATE_LIMITS.blockPct);
        const inverted = far && ONE.div(r).div(ref).minus(1).abs().lt("0.25");
        return { level: far ? "block" : abs.gt(rateLimit(settings)) ? "warn" : "ok", pct: pct, reference: ref, inverted: inverted };
    }
    function maxOf(a, b) { return a.gt(b) ? a : b; }
    function checkExchangeRate(settings, inCur, outCur, rate, refs) {
        return compareRate(settings, rate, referenceRate(settings, inCur, outCur, refs));
    }
    /* تكلفة الوحدة بالدولار مقابل قيمتها المرجعية */
    function checkUnitCost(settings, code, unitCost, refs) {
        const ref = (refs || refRates(settings))[code];
        if (code === (settings.base || "USD") || !ref) return { level: "ok", pct: null, reference: null, inverted: false };
        return compareRate(settings, unitCost, ONE.div(ref));
    }

    /* فحص جدول الأسعار كاملاً قبل الحفظ.
       errors: شراء ≥ بيع. warnings: triangle (سعر لا يتفق مع السعرين الآخرين)، arbitrage (الزبون يربح بالدوران)، jump (تغيّر كبير عن المحفوظ) */
    function checkRates(settings, rates, prevRates) {
        const errors = [], warnings = [];
        const s = Object.assign({}, settings, { rates: rates });
        const mid = function (key, src) {
            const r = (src || rates)[key], b = r && parse(r.buy), x = r && parse(r.sell);
            return b && x && b.gt(0) && x.gt(0) ? b.plus(x).div(2) : null;
        };
        allPairs(s).forEach(function (p) {
            const m = mid(p.key); if (!m) return;
            if (parse(rates[p.key].buy).gte(parse(rates[p.key].sell))) errors.push({ kind: "order", pair: p.key });
            const old = prevRates && mid(p.key, prevRates);
            if (old) { const c = compareRate({ maxRateDev: "20" }, m, old); if (c.level !== "ok") warnings.push({ kind: "jump", pair: p.key, pct: c.pct, reference: old, rate: m, inverted: c.inverted }); }
        });
        /* المقارنة بأسعار السوق نفسها (دون التجاوز اليدوي للمرجع) */
        const refs = refRates(Object.assign({}, s, { refOverride: {} })), base = s.base || "USD";
        allPairs(s).forEach(function (p) {
            if (p.base === base || p.quote === base) return;
            const m = mid(p.key), implied = referenceRate(s, p.base, p.quote, refs);
            if (!m || !implied) return;
            const pct = m.div(implied).minus(1).times(100);
            if (pct.abs().gt(RATE_LIMITS.trianglePct)) warnings.push({ kind: "triangle", pair: p.key, pct: pct, reference: implied, rate: m, inverted: compareRate(s, m, implied).inverted });
        });
        const cs = enabledCurrencies(s).map(function (c) { return c.code; });
        for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) for (let k = j + 1; k < cs.length; k++) {
            [[cs[i], cs[j], cs[k]], [cs[i], cs[k], cs[j]]].forEach(function (path) {
                let x = ONE;
                for (let n = 0; n < 3 && x; n++) x = computeOut(s, path[n], path[(n + 1) % 3], x, defaultRate(s, path[n], path[(n + 1) % 3]));
                if (x && x.gt("1.0001")) warnings.push({ kind: "arbitrage", path: path.concat(path[0]), pct: x.minus(1).times(100) });
            });
        }
        return { errors: errors, warnings: warnings };
    }

    /* ---------- اليوم المحاسبي ---------- */

    const dtfCache = {};
    function partsIn(ms, tz) {
        const key = tz || "UTC";
        if (!dtfCache[key]) {
            dtfCache[key] = new Intl.DateTimeFormat("en-CA", {
                timeZone: key, year: "numeric", month: "2-digit", day: "2-digit",
                hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
            });
        }
        const o = {};
        dtfCache[key].formatToParts(new Date(ms)).forEach(function (p) { o[p.type] = p.value; });
        return o;
    }
    /* اليوم المحاسبي يبدأ عند الساعة startHour بتوقيت المنطقة tz */
    function dayOf(ms, tz, startHour) {
        const p = partsIn(ms - (Number(startHour) || 0) * 3600000, tz);
        return p.year + "-" + p.month + "-" + p.day;
    }
    function clockOf(ms, tz) {
        const p = partsIn(ms, tz);
        return { date: p.year + "-" + p.month + "-" + p.day, time: p.hour + ":" + p.minute + ":" + p.second };
    }
    function addDays(day, n) {
        const d = new Date(day + "T00:00:00Z");
        d.setUTCDate(d.getUTCDate() + n);
        return d.toISOString().slice(0, 10);
    }

    /* ---------- إعادة تشغيل الدفتر ---------- */

    const LEDGER_TYPES = { opening: 1, exchange: 1, cash: 1, withdrawal: 1, count: 1, costadj: 1 };

    function sortLedger(a, b) {
        const ao = a.type === "opening" ? 0 : 1, bo = b.type === "opening" ? 0 : 1;
        if (ao !== bo) return ao - bo;
        if ((a.day || "") !== (b.day || "")) return (a.day || "") < (b.day || "") ? -1 : 1;
        if ((a.at || "") !== (b.at || "")) return (a.at || "") < (b.at || "") ? -1 : 1;
        if ((a.createdAt || "") !== (b.createdAt || "")) return (a.createdAt || "") < (b.createdAt || "") ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    }

    const DAY_SUMS = ["profit", "loss", "net", "valuation", "inventory", "withdrawals", "capitalIn", "capitalOut", "sypEquivalent", "income", "costAdj", "nonCashIn", "coverage", "withdrawFx", "profitSyp", "lossSyp", "incomeSyp"];
    function emptyDay(day) {
        return {
            day: day, count: 0, profit: ZERO, loss: ZERO, net: ZERO, valuation: ZERO,
            inventory: ZERO, withdrawals: ZERO, withdrawalCount: 0, capitalIn: ZERO, capitalOut: ZERO,
            cashCount: 0, pairs: {}, curCount: {}, sypEquivalent: ZERO,
            income: ZERO, costAdj: ZERO, nonCashIn: ZERO,
            coverage: ZERO, /* فرق تغطية رصيد سالب */ withdrawFx: ZERO, /* قيمة السحب − تكلفته الدفترية */
            profitSyp: ZERO, lossSyp: ZERO, incomeSyp: ZERO /* مقابل الأرباح والخسائر والرسوم بالليرة، كل عملية بسعرها */
        };
    }
    /* جمع نتيجة يوم a على المجموع t */
    function addDay(t, a) {
        DAY_SUMS.forEach(function (f) { t[f] = t[f].plus(a[f]); });
        t.count += a.count; t.withdrawalCount += a.withdrawalCount; t.cashCount += a.cashCount;
        Object.keys(a.pairs).forEach(function (p) { t.pairs[p] = (t.pairs[p] || 0) + a.pairs[p]; });
        Object.keys(a.curCount).forEach(function (p) { t.curCount[p] = (t.curCount[p] || 0) + a.curCount[p]; });
        return t;
    }
    /* تقبل نتيجة يوم أو ملخص إقفال محفوظاً (القديم بلا income) */
    function realized(t) { return dec(t.net).plus(dec(t.income)); }
    function adjustments(t) { return dec(t.valuation).plus(dec(t.costAdj)).plus(dec(t.coverage)).plus(dec(t.withdrawFx)); }
    function withdrawable(t) { return realized(t).plus(dec(t.inventory)).minus(dec(t.withdrawals)); }
    function cashOf(c) { return c ? c.qty.minus(c.nonCash || ZERO) : ZERO; }

    /* سعر تحويل الدولار إلى عملة العرض = متوسط تكلفتها في الصندوق (وحدات لكل 1$)، لا منتصف سعري الشراء والبيع:
       هكذا تكون القيمة الدفترية لليرة = كميتها تماماً. دون متوسط معروف يُستخدم السعر المرجعي. */
    function costRate(c, ref) {
        if (c && c.qty.gt(0) && c.book.gt(0)) return c.qty.div(c.book);
        if (c && c.lastAvg && c.lastAvg.gt(0)) return ONE.div(c.lastAvg);
        return ref && ref.gt(0) ? ref : null;
    }
    function displayRate(state, settings) {
        const d = settings.display || "SYP";
        return costRate(state.curs[d], state.refs[d]);
    }
    /* سعر تحويل ربح عملية بعينها إلى عملة العرض، فيكون الربح بها = المستلم − المسلَّم بلا فرق:
       - تسليم الليرة: التكلفة المستخدمة (100$ × 142.89 − 13800 = 489).
       - استلام الليرة: السعر الذي قُيّدت به الليرة المستلمة.
       - غير ذلك: متوسط تكلفة الليرة قبل العملية (avgRate). */
    function opDisplayRate(display, inCur, outCur, inA, outA, valueIn, effCost, avgRate) {
        if (outCur === display && effCost.gt(0)) return outA.div(effCost);
        if (inCur === display && valueIn.gt(0)) return inA.div(valueIn);
        return avgRate;
    }

    function opRefs(record, fallback) {
        const out = {};
        Object.keys(fallback).forEach(function (k) { out[k] = fallback[k]; });
        const r = record.refRates || {};
        Object.keys(r).forEach(function (k) { const v = parse(r[k]); if (v && v.gt(0)) out[k] = v; });
        return out;
    }

    function replay(records, settings) {
        const base = settings.base || "USD", display = settings.display || "SYP";
        const currentRefs = refRates(settings);
        const curs = {};
        function ensure(code) {
            if (!curs[code]) curs[code] = { qty: ZERO, book: ZERO, nonCash: ZERO, lastAvg: null, lastAt: null, lastMove: null };
            return curs[code];
        }
        (settings.currencies || []).forEach(function (c) { ensure(c.code); });

        const results = {}, days = {}, dayEnd = {}, moves = [], negatives = [], warnings = [];
        let currentDay = null, openingBook = ZERO;

        function unitOf(code, refs) {
            if (code === base) return ONE;
            const c = ensure(code);
            if (c.qty.gt(0)) return c.book.div(c.qty);
            if (c.lastAvg) return c.lastAvg;
            const r = refs[code];
            return r && r.gt(0) ? ONE.div(r) : ZERO;
        }
        function snapshot() {
            const s = {};
            Object.keys(curs).forEach(function (k) { s[k] = { qty: curs[k].qty, book: curs[k].book, nonCash: curs[k].nonCash }; });
            return s;
        }
        function agg(day) { return days[day] || (days[day] = emptyDay(day)); }
        function move(r, code, before, delta, kind, reason, bookDelta, nonCashDelta) {
            const c = ensure(code);
            c.lastAt = r.at || c.lastAt; c.lastMove = kind;
            moves.push({
                id: r.id, type: r.type, kind: kind, day: r.day, at: r.at, cur: code,
                before: before, delta: delta, after: cashOf(c), reason: reason || "", bookDelta: bookDelta, nonCashDelta: nonCashDelta || ZERO, no: r.no || ""
            });
        }
        /* إخراج كمية بتكلفتها الدفترية (المتوسط المرجح).
           القاعدة: ما دام الرصيد ≤ 0 تبقى القيمة الدفترية = الكمية × آخر متوسط (لا يفسد المتوسط) */
        function removeQty(r, code, q, refs) {
            const c = ensure(code), unit = unitOf(code, refs);
            const cost = code !== base && c.qty.gt(0) && q.eq(c.qty) ? c.book : q.times(unit);
            c.lastAvg = unit;
            c.qty = c.qty.minus(q);
            c.book = c.qty.isZero() ? ZERO : c.book.minus(cost);
            if (cashOf(c).lt(0)) negatives.push({ id: r.id, no: r.no || "", day: r.day, cur: code, qty: cashOf(c) });
            return cost;
        }
        /* إدخال كمية بقيمتها. إن غطّت عجزاً سابقاً: الجزء المغطّى كان قد سُلّم بآخر متوسط، والباقي يدخل بتكلفته الجديدة،
           والفرق يُسجَّل بنداً مستقلاً (coverage) بدل أن يختلط بالمتوسط. */
        function addQty(code, q, valueUSD, day) {
            const c = ensure(code), before = c.book, wasNegative = c.qty.lt(0);
            c.qty = c.qty.plus(q);
            c.book = before.plus(valueUSD);
            if (code === base) { c.book = c.qty; c.lastAvg = ONE; return; }
            if (wasNegative) {
                const full = c.book;
                c.book = c.qty.gt(0) ? c.qty.times(valueUSD.div(q)) : c.qty.times(c.lastAvg || ZERO);
                const gap = c.book.minus(full);
                if (day && !gap.isZero()) { const a = agg(day); a.coverage = a.coverage.plus(gap); }
            }
            if (c.qty.gt(0)) c.lastAvg = c.book.div(c.qty);
        }
        /* تعديل القيمة الدفترية دون كمية؛ يعيد الأثر الفعلي (صفر للدولار أو لرصيد غير موجب) */
        function adjustBook(code, valueUSD) {
            const c = ensure(code);
            if (code === base || !c.qty.gt(0)) return ZERO;
            c.book = c.book.plus(valueUSD);
            c.lastAvg = c.book.div(c.qty);
            return valueUSD;
        }

        const ledger = records.filter(function (r) { return r && !r.deleted && LEDGER_TYPES[r.type]; }).sort(sortLedger);

        /* الأسعار المرجعية محفوظة داخل كل سجل. السجلات القديمة بلا أسعار تأخذ أسعار أقرب سجل سابق (وإلا اللاحق)،
           لا أسعار اليوم، حتى لا تتغير نتائجها كلما عُدّل سعر. */
        const hasRefs = function (r) { return !!r.refRates && Object.keys(r.refRates).length > 0; };
        const firstWithRefs = ledger.find(hasRefs);
        let nearRefs = firstWithRefs ? firstWithRefs.refRates : null;

        ledger.forEach(function (r) {
            if (r.type !== "opening" && r.day !== currentDay) {
                if (currentDay) dayEnd[currentDay] = snapshot();
                currentDay = r.day;
            }
            if (hasRefs(r)) nearRefs = r.refRates;
            const refs = opRefs({ refRates: nearRefs }, currentRefs);

            if (r.type === "opening") {
                Object.keys(r.balances || {}).forEach(function (code) {
                    const b = r.balances[code];
                    const q = dec(b.qty);
                    if (q.isZero()) return;
                    const given = parse(b.unitCost);
                    const unit = code === base ? ONE : (given && given.gt(0) ? given : unitOf(code, refs));
                    if (code !== base && !(given && given.gt(0))) warnings.push({ id: r.id, cur: code, kind: "opening-cost", message: "رصيد افتتاحي بلا تكلفة للعملة " + code + (unit.gt(0) ? "؛ احتُسب بالسعر المرجعي" : "؛ ولا يوجد سعر مرجعي") });
                    const before = ensure(code).qty;
                    addQty(code, q, q.times(unit));
                    openingBook = openingBook.plus(q.times(unit));
                    move(r, code, before, q, "opening", "الرصيد الافتتاحي", q.times(unit));
                });
                return;
            }

            const a = agg(r.day);

            if (r.type === "exchange") {
                const inA = dec(r.inAmt), outA = dec(r.outAmt);
                const unitOut = unitOf(r.outCur, refs);
                const avgRate = costRate(curs[display], refs[display]);
                const outBefore = cashOf(ensure(r.outCur)), inBefore = cashOf(ensure(r.inCur));
                const bookCost = removeQty(r, r.outCur, outA, refs);
                const manual = r.costMethod === "manual" ? parse(r.manualUnitCost) : null;
                const effCost = manual && manual.gte(0) ? (r.outCur === base ? outA : outA.times(manual)) : bookCost;

                let valueIn, refMissing = false;
                if (r.inCur === base) valueIn = inA;
                else if ((settings.valuation || "reference") === "cost") valueIn = effCost;
                else if (refs[r.inCur] && refs[r.inCur].gt(0)) valueIn = inA.div(refs[r.inCur]);
                else { valueIn = effCost; refMissing = true; }
                if (refMissing) warnings.push({ id: r.id, no: r.no, message: "لا يوجد سعر تقييم مرجعي للعملة " + r.inCur + "؛ احتُسب الربح صفراً" });

                addQty(r.inCur, inA, valueIn, r.day);
                move(r, r.outCur, outBefore, outA.neg(), "exchange-out", "صرافة: تسليم", bookCost.neg());
                move(r, r.inCur, inBefore, inA, "exchange-in", "صرافة: استلام", valueIn);

                const profit = valueIn.minus(effCost);
                const valuation = effCost.minus(bookCost);
                const refIn = r.inCur === base ? ONE : refs[r.inCur];
                const refOut = r.outCur === base ? ONE : refs[r.outCur];
                const margin = refIn && refOut ? inA.div(refIn).minus(outA.div(refOut)) : null;
                const sypRate = opDisplayRate(display, r.inCur, r.outCur, inA, outA, valueIn, effCost, avgRate);
                const profitSyp = sypRate ? profit.times(sypRate) : ZERO;

                results[r.id] = {
                    profit: profit, valuation: valuation, bookCost: bookCost, effCost: effCost, valueIn: valueIn,
                    unitCostOut: unitOut, manualUnitCost: manual, margin: margin, sypRate: sypRate,
                    profitDisplay: sypRate ? profitSyp : null,
                    outAfter: cashOf(ensure(r.outCur)), inAfter: cashOf(ensure(r.inCur))
                };

                a.count++;
                if (profit.gt(0)) { a.profit = a.profit.plus(profit); a.profitSyp = a.profitSyp.plus(profitSyp); }
                else if (profit.lt(0)) { a.loss = a.loss.plus(profit.neg()); a.lossSyp = a.lossSyp.minus(profitSyp); }
                a.net = a.net.plus(profit);
                a.valuation = a.valuation.plus(valuation);
                a.sypEquivalent = a.sypEquivalent.plus(profitSyp);
                const pk = pairOf(settings, r.inCur, r.outCur).key;
                a.pairs[pk] = (a.pairs[pk] || 0) + 1;
                a.curCount[r.inCur] = (a.curCount[r.inCur] || 0) + 1;
                a.curCount[r.outCur] = (a.curCount[r.outCur] || 0) + 1;
                return;
            }

            if (r.type === "cash") {
                const code = r.cur, c = ensure(code), before = cashOf(c);
                let delta;
                if (r.kind === "zero") delta = before.neg();
                else if (r.kind === "replace") delta = dec(r.target).minus(before);
                else if (r.kind === "withdraw") delta = dec(r.amount).neg();
                else delta = dec(r.amount);
                const nonCash = r.nonCash === true && (r.kind || "add") === "add";
                let bookDelta = ZERO;
                if (delta.gt(0)) {
                    const given = parse(r.unitCost);
                    const unit = code === base ? ONE : (given && given.gt(0) ? given : unitOf(code, refs));
                    bookDelta = delta.times(unit);
                    addQty(code, delta, bookDelta, r.day);
                    if (nonCash) { c.nonCash = c.nonCash.plus(delta); a.nonCashIn = a.nonCashIn.plus(bookDelta); }
                    else a.capitalIn = a.capitalIn.plus(bookDelta);
                } else if (delta.lt(0)) {
                    bookDelta = removeQty(r, code, delta.neg(), refs).neg();
                    a.capitalOut = a.capitalOut.plus(bookDelta.neg());
                }
                a.cashCount++;
                move(r, code, before, nonCash ? ZERO : delta, nonCash ? "cash-noncash" : "cash-" + (r.kind || "add"), r.reason, bookDelta, nonCash ? delta : ZERO);
                const res = { delta: delta, bookDelta: bookDelta, before: before, after: cashOf(c), nonCash: nonCash, extraUSD: ZERO, extraClass: "" };
                results[r.id] = res;
                /* المبلغ الإضافي: income دخل محقق | capital رأس مال | costadj تسوية تكلفة (بلا كمية) */
                const ex = (r.kind || "add") === "add" ? parse(r.extraAmt) : null;
                if (ex && ex.gt(0)) {
                    const xc = r.extraCur || code, xu = parse(r.extraUnitCost);
                    const value = ex.times(xc === base ? ONE : (xu && xu.gt(0) ? xu : unitOf(xc, refs)));
                    res.extraClass = r.extraClass; res.extraUSD = value;
                    if (r.extraClass === "costadj") {
                        const b0 = cashOf(c);
                        res.extraUSD = adjustBook(code, value);
                        a.costAdj = a.costAdj.plus(res.extraUSD);
                        move(r, code, b0, ZERO, "extra-costadj", r.reason, res.extraUSD);
                    } else {
                        const x = ensure(xc), b0 = cashOf(x), xr = costRate(curs[display], refs[display]);
                        addQty(xc, ex, value, r.day);
                        if (nonCash) x.nonCash = x.nonCash.plus(ex);
                        if (r.extraClass === "income") {
                            a.income = a.income.plus(value);
                            const vs = xc === display ? ex : xr ? value.times(xr) : ZERO;
                            a.incomeSyp = a.incomeSyp.plus(vs);
                            a.sypEquivalent = a.sypEquivalent.plus(vs);
                        } else if (nonCash) a.nonCashIn = a.nonCashIn.plus(value);
                        else a.capitalIn = a.capitalIn.plus(value);
                        move(r, xc, b0, nonCash ? ZERO : ex, r.extraClass === "income" ? "extra-income" : "extra-capital", r.reason, value, nonCash ? ex : ZERO);
                    }
                }
                return;
            }

            /* تسوية تكلفة: تضبط متوسط التكلفة على قيمة محددة ابتداءً من موضعها، دون نقد أو كمية */
            if (r.type === "costadj") {
                const c = ensure(r.cur), before = cashOf(c), target = parse(r.unitCost);
                const avgBefore = c.qty.gt(0) ? c.book.div(c.qty) : null;
                const eff = target && target.gt(0) ? adjustBook(r.cur, c.qty.times(target).minus(c.book)) : ZERO;
                a.costAdj = a.costAdj.plus(eff);
                move(r, r.cur, before, ZERO, "cost-adjust", r.reason, eff);
                results[r.id] = { bookDelta: eff, avgBefore: avgBefore };
                return;
            }

            if (r.type === "withdrawal") {
                const code = r.cur, c = ensure(code), before = cashOf(c);
                const q = dec(r.amount);
                const bookCost = removeQty(r, code, q, refs);
                const usd = parse(r.usdValue) || (code === base ? q : (parse(r.rate) && parse(r.rate).gt(0) ? q.div(parse(r.rate)) : bookCost));
                a.withdrawals = a.withdrawals.plus(usd);
                a.withdrawFx = a.withdrawFx.plus(usd.minus(bookCost));
                a.withdrawalCount++;
                move(r, code, before, q.neg(), "profit-withdrawal", r.note || "سحب أرباح", bookCost.neg());
                results[r.id] = { usd: usd, bookCost: bookCost, before: before, after: cashOf(c) };
                return;
            }

            if (r.type === "count") {
                const res = { lines: {}, bookEffect: ZERO, refEffect: ZERO };
                const from = r.fromCount ? results[r.fromCount] : null;
                (r.lines || []).forEach(function (l) {
                    const saved = dec(l.diff), actual = parse(l.actual), before = cashOf(ensure(l.cur));
                    /* الفرق يُعاد حسابه من الرصيد المعاد تشغيله: الهدف أن يصير الرصيد = المعدود فعلاً،
                       ولو عُدّلت عملية سابقة بعد الجرد. تسوية جرد سابق تأخذ فرقه عند لحظة العدّ. */
                    let live = saved;
                    if (from) { if (from.lines[l.cur]) live = from.lines[l.cur].live; }
                    else if (actual) live = actual.minus(before);
                    const diff = r.settled ? live : saved;
                    if (r.settled && !live.eq(saved)) {
                        res.drift = true;
                        warnings.push({ id: r.id, no: r.no || "", cur: l.cur, kind: "count-drift", day: r.day, saved: saved, live: live, message: "تغيّر فرق تسوية الجرد " + (r.no || "") + " للعملة " + l.cur });
                    }
                    const ref = l.cur === base ? ONE : refs[l.cur];
                    const atRef = ref && ref.gt(0) ? diff.div(ref) : ZERO;
                    let bookDelta = ZERO;
                    if (r.settled && !diff.isZero()) {
                        if (diff.gt(0)) {
                            bookDelta = diff.times(unitOf(l.cur, refs));
                            addQty(l.cur, diff, bookDelta, r.day);
                        } else {
                            bookDelta = removeQty(r, l.cur, diff.neg(), refs).neg();
                        }
                        move(r, l.cur, before, diff, "count-settlement", r.reason || "تسوية جرد", bookDelta);
                    }
                    res.lines[l.cur] = { diff: diff, saved: saved, live: live, recorded: before, bookDelta: bookDelta, atRef: atRef };
                    res.bookEffect = res.bookEffect.plus(bookDelta);
                    res.refEffect = res.refEffect.plus(atRef);
                });
                if (r.settled) a.inventory = a.inventory.plus(res.bookEffect);
                results[r.id] = res;
            }
        });
        if (currentDay) dayEnd[currentDay] = snapshot();

        return {
            curs: curs, results: results, days: days, dayEnd: dayEnd, moves: moves,
            negatives: negatives, warnings: warnings, refs: currentRefs, openingBook: openingBook
        };
    }

    /* مطابقة الصندوق: القيمة الدفترية لكل العملات = رأس المال + الأرباح + التسويات + الجرد − السحوبات.
       كل بند يظهر مرة واحدة؛ diff يجب أن يكون صفراً دائماً. */
    function identity(state) {
        const t = emptyDay("");
        Object.keys(state.days).forEach(function (d) { addDay(t, state.days[d]); });
        let book = ZERO;
        Object.keys(state.curs).forEach(function (k) { book = book.plus(state.curs[k].book); });
        const capital = state.openingBook.plus(t.capitalIn).minus(t.capitalOut).plus(t.nonCashIn);
        const expected = capital.plus(realized(t)).plus(adjustments(t)).plus(t.inventory).minus(t.withdrawals);
        const diff = book.minus(expected);
        return { book: book, opening: state.openingBook, capital: capital, totals: t, expected: expected, diff: diff, ok: diff.abs().lt("0.000001") };
    }

    /* أرصدة نهاية يوم معين (أو آخر يوم قبله فيه حركة) */
    function balancesAt(state, day) {
        if (state.dayEnd[day]) return state.dayEnd[day];
        const keys = Object.keys(state.dayEnd).filter(function (k) { return k <= day; }).sort();
        return keys.length ? state.dayEnd[keys[keys.length - 1]] : null;
    }

    /* ملخص إقفال يوم: يُحفظ كما هو في سجل الإقفال */
    function closeSnapshot(state, day, settings) {
        const a = state.days[day] || emptyDay(day);
        const display = settings.display || "SYP";
        const bal = balancesAt(state, day) || {};
        const rate = costRate(bal[display], state.refs[display]);
        const balances = {};
        Object.keys(bal).forEach(function (k) {
            const q = bal[k].qty, b = bal[k].book;
            balances[k] = { qty: q.toFixed(), book: b.toFixed(), avg: q.gt(0) ? b.div(q).toFixed() : "" };
            if (bal[k].nonCash.gt(0)) balances[k].nonCash = bal[k].nonCash.toFixed();
        });
        return {
            day: day, count: a.count,
            profit: a.profit.toFixed(), loss: a.loss.toFixed(), net: a.net.toFixed(),
            valuation: a.valuation.toFixed(), inventory: a.inventory.toFixed(),
            income: a.income.toFixed(), costAdj: a.costAdj.toFixed(),
            withdrawals: a.withdrawals.toFixed(), coverage: a.coverage.toFixed(), withdrawFx: a.withdrawFx.toFixed(),
            displayRate: rate ? rate.toDecimalPlaces(10).toFixed() : "",
            /* بالليرة: مجموع العمليات كلٌّ بسعرها. الإقفالات القديمة بلا هذه الحقول تُعرض بسعر إقفالها */
            netDisplay: rate ? a.sypEquivalent.toFixed() : "",
            profitDisplay: rate ? a.profitSyp.toFixed() : "", lossDisplay: rate ? a.lossSyp.toFixed() : "", incomeDisplay: rate ? a.incomeSyp.toFixed() : "",
            balances: balances
        };
    }

    /* هل تغيّرت نتائج يوم مقفل بعد الإقفال (بسبب تعديل يوم سابق مثلاً)؟ */
    function snapshotDiffers(saved, fresh) {
        if (!saved || !fresh) return true;
        const fix = function (v) { return dec(v).toDecimalPlaces(6).toFixed(); };
        if (Number(saved.count) !== Number(fresh.count)) return true;
        const fields = ["profit", "loss", "net", "valuation", "inventory", "withdrawals", "income", "costAdj"];
        for (let i = 0; i < fields.length; i++) if (fix(saved[fields[i]]) !== fix(fresh[fields[i]])) return true;
        const keys = Object.keys(Object.assign({}, saved.balances || {}, fresh.balances || {}));
        for (let i = 0; i < keys.length; i++) {
            const s = (saved.balances || {})[keys[i]] || {}, f = (fresh.balances || {})[keys[i]] || {};
            if (fix(s.qty || 0) !== fix(f.qty || 0) || fix(s.nonCash || 0) !== fix(f.nonCash || 0)) return true;
            if (fix(s.book || 0) !== fix(f.book || 0)) return true; /* تغيّر متوسط التكلفة */
        }
        return false;
    }

    /* هل يُنشئ التغيير المقترح عجزاً (رصيداً سالباً) أو يزيد عجزاً موجوداً؟ (يُرفض الحفظ)
       لكل عملة: أسوأ رصيد في أي لحظة من الدفتر. يُرفض إن صار أسوأ، أو ظهر سالب في
       موضع جديد دون أن يتحسن أسوأ رصيد. التغييرات التي تقلل العجز مسموحة. */
    function worstByCur(state) {
        const w = {};
        state.negatives.forEach(function (n) { if (!w[n.cur] || n.qty.lt(w[n.cur].qty)) w[n.cur] = n; });
        return w;
    }
    function newNegatives(before, after) {
        const seen = {}, out = [];
        before.negatives.forEach(function (n) { seen[n.id + "|" + n.cur] = true; });
        const wb = worstByCur(before), wa = worstByCur(after);
        Object.keys(wa).forEach(function (cur) {
            const a = wa[cur], b = wb[cur];
            const worse = !b || a.qty.lt(b.qty);
            const improved = b && a.qty.gt(b.qty);
            const fresh = after.negatives.filter(function (n) { return n.cur === cur && !seen[n.id + "|" + n.cur]; });
            if (worse) out.push(a);
            else if (fresh.length && !improved) out.push(fresh[0]);
        });
        return out;
    }

    /* الأرباح غير المحققة: فرق القيمة بالسعر المرجعي الحالي عن القيمة الدفترية */
    function unrealized(state, settings) {
        const out = { total: ZERO, byCur: {} };
        Object.keys(state.curs).forEach(function (k) {
            const c = state.curs[k];
            const ref = k === (settings.base || "USD") ? ONE : state.refs[k];
            if (!ref || !ref.gt(0)) { out.byCur[k] = null; return; }
            const v = c.qty.div(ref).minus(c.book);
            out.byCur[k] = v;
            out.total = out.total.plus(v);
        });
        return out;
    }

    return {
        Decimal: D, ZERO: ZERO, ONE: ONE,
        parse: parse, dec: dec, str: str, roundAmount: roundAmount, decimalsOf: decimalsOf, roundMode: roundMode,
        curInfo: curInfo, enabledCurrencies: enabledCurrencies, pairOf: pairOf, allPairs: allPairs,
        defaultRate: defaultRate, computeOut: computeOut, rateFromAmounts: rateFromAmounts,
        refRates: refRates, refRatesToStrings: refRatesToStrings, opRefs: opRefs,
        referenceRate: referenceRate, checkExchangeRate: checkExchangeRate, checkUnitCost: checkUnitCost, checkRates: checkRates, compareRate: compareRate,
        RATE_LIMITS: RATE_LIMITS, identity: identity,
        dayOf: dayOf, clockOf: clockOf, addDays: addDays,
        replay: replay, sortLedger: sortLedger, balancesAt: balancesAt, closeSnapshot: closeSnapshot,
        snapshotDiffers: snapshotDiffers, newNegatives: newNegatives, unrealized: unrealized, emptyDay: emptyDay,
        addDay: addDay, realized: realized, adjustments: adjustments, withdrawable: withdrawable, cashOf: cashOf,
        displayRate: displayRate, opDisplayRate: opDisplayRate
    };
});
