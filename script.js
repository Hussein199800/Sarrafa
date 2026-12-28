/* =========================================================
   نظام الصرافة الذكي — الواجهة والتخزين والمزامنة
   ---------------------------------------------------------
   - الحسابات كلها في engine.js (SXEngine) بدقة عشرية (Decimal.js).
   - التخزين المحلي: IndexedDB (قاعدة smart_exchange: مخزن records ومخزن meta).
   - كل شيء «سجل» له id: الإعدادات، الأسعار، الرصيد الافتتاحي، العمليات،
     حركات الصندوق، سحوبات الأرباح، الجرد، الإقفال، سجل التدقيق.
     الأرصدة والأرباح لا تُخزَّن بل تُشتق من السجلات (انظر engine.js).
   - المزامنة (اختيارية) عبر Firebase بين أكثر من جوال بالحساب نفسه.
   ========================================================= */
"use strict";

const E = window.SXEngine;
const D = E.Decimal;
const APP_VERSION = "1.6.0";
const DB_NAME = "smart_exchange";
const DB_VERSION = 1;
const BACKUP_FORMAT = "smart-exchange-backup";
const BACKUP_VERSION = 1;

/* =========================================================
   أدوات عامة
   ========================================================= */
const $ = function (s, r) { return (r || document).querySelector(s); };
const $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
function esc(s) {
    return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) {
        return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
}
function uid(prefix) { return (prefix || "r") + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8); }
function nowISO() { return new Date().toISOString(); }
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function UserError(msg) { this.message = msg; this.user = true; }
UserError.prototype = Object.create(Error.prototype);

const sha256 = window.SXAuth.sha256; /* auth.js */

/* ---------- تنسيق الأرقام ---------- */
function group(s) {
    let neg = false;
    if (s.charAt(0) === "-") { neg = true; s = s.slice(1); }
    const parts = s.split(".");
    const i = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const out = (neg ? "-" : "") + i + (parts[1] ? "." + parts[1] : "");
    return out === "-0" ? "0" : out;
}
/* بقايا القسمة (394.49999… = 394.5) تُزال قبل تقريب العرض */
function clean(x) { return E.dec(x).toDecimalPlaces(20); }
function fmt(x, dp) {
    const d = dp === undefined ? E.dec(x) : clean(x);
    return group(dp === undefined ? d.toFixed() : d.toFixed(dp));
}
function fmtTrim(x, maxDp) { return group(E.dec(x).toDecimalPlaces(maxDp === undefined ? 8 : maxDp).toFixed()); }
function sym(code) { const c = E.curInfo(S, code); return c ? (c.symbol || c.code) : code; }
function curName(code) { const c = E.curInfo(S, code); return c ? c.name : code; }
function fmtCur(x, code, dp) {
    return '<span class="num">' + fmt(x, dp === undefined ? E.decimalsOf(S, code) : dp) + "</span> " + esc(sym(code));
}
function fmtUSD(x) { return fmtCur(x, S.base, 2); }
function cls(x) { const d = E.dec(x); return d.gt(0) ? "pos" : d.lt(0) ? "neg" : ""; }
/* سعر تحويل الدولار إلى الليرة في العرض: متوسط تكلفة الليرة في الصندوق (engine.js) */
function dispRate() { return ST && E.displayRate(ST, S); }
/* السعر المرجعي (منتصف الشراء والبيع): لقيم السوق فقط، مثل الأرباح غير المحققة وهامش السعر */
function marketRate() { return ST && ST.refs[S.display]; }
/* المبالغ المحاسبية (بالدولار) تُعرض بالليرة أولاً ثم الدولار */
function money(usd, rate, opts) {
    const r = rate === undefined ? dispRate() : (rate ? E.dec(rate) : null);
    const d = E.dec(usd);
    const c = opts && opts.noColor ? "" : cls(d);
    if (!r) return '<span class="' + c + '">' + fmtUSD(d) + "</span>";
    return '<span class="' + c + '">' + fmtCur(d.times(r), S.display) + '</span> <span class="muted small">(' + fmtUSD(d) + ")</span>";
}
/* ربح معروف بالعملتين: مجموع العمليات بالليرة كما هو، دون إعادة تحويل */
function moneyBoth(usd, syp, opts) {
    const d = E.dec(usd), y = E.dec(syp);
    return '<span class="' + (opts && opts.noColor ? "" : cls(d)) + '">' + (dispRate() ? fmtCur(y, S.display) + '</span> <span class="muted small">(' + fmtUSD(d) + ")</span>" : fmtUSD(d) + "</span>");
}
function moneyBothText(usd, syp) {
    return (dispRate() ? fmt(syp, E.decimalsOf(S, S.display)) + " " + sym(S.display) + " / " : "") + fmt(usd, 2) + " " + sym(S.base);
}
/* مبلغ محفوظ في ملخص إقفال: بالليرة كما حُفظ، والإقفالات القديمة بسعر إقفالها */
function snapSyp(s, field) {
    const saved = E.parse(s[field + "Display"]), rate = E.parse(s.displayRate);
    return saved || (rate ? (field === "net" ? E.realized(s) : E.dec(s[field])).times(rate) : null);
}
function snapMoney(s, field, opts) {
    const usd = field === "net" ? E.realized(s) : E.dec(s[field]), y = snapSyp(s, field);
    return y ? moneyBoth(usd, y, opts) : money(usd, null, opts);
}
function snapMoneyText(s, field) {
    const usd = field === "net" ? E.realized(s) : E.dec(s[field]), y = snapSyp(s, field);
    return y ? moneyBothText(usd, y) : moneyText(usd, null);
}
function moneyText(usd, rate) {
    const r = rate === undefined ? dispRate() : (rate ? E.dec(rate) : null);
    const d = E.dec(usd);
    return (r ? fmt(d.times(r), E.decimalsOf(S, S.display)) + " " + sym(S.display) + " / " : "") + fmt(d, 2) + " " + sym(S.base);
}
function numOut(x, dp) { return Number(clean(x).toFixed(dp === undefined ? 2 : dp)); }
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function fmtDay(day) { if (!day) return ""; if (!DAY_RE.test(day)) return esc(day); const p = day.split("-"); return p[2] + "/" + p[1] + "/" + p[0]; }
function fmtTime(iso) { return iso ? E.clockOf(Date.parse(iso), S.timeZone).time : ""; }
function fmtDateTime(iso) {
    if (!iso) return "";
    const c = E.clockOf(Date.parse(iso), S.timeZone);
    return fmtDay(c.date) + " " + c.time.slice(0, 5);
}
function monthName(ym) {
    const names = ["كانون الثاني", "شباط", "آذار", "نيسان", "أيار", "حزيران", "تموز", "آب", "أيلول", "تشرين الأول", "تشرين الثاني", "كانون الأول"];
    const p = ym.split("-");
    return names[Number(p[1]) - 1] + " " + p[0];
}

/* حقول الأرقام: عند الخروج من الحقل يُكتب الرقم كما فهمه النظام (35,5 ← 35.5)،
   وإن كان ملتبساً تظهر رسالة واضحة بدل تخمينه. */
document.addEventListener("focusout", function (e) {
    const el = e.target;
    if (!el || !el.classList || !el.classList.contains("num-in") || el.readOnly) return;
    const v = el.value.trim(); if (!v) return;
    const p = E.parse(v);
    el.classList.toggle("invalid", !p);
    if (!p) { toast("الرقم «" + esc(v) + "» غير واضح. اكتب الكسور بنقطة أو فاصلة واحدة، مثل 35.5", "bad", 6000); return; }
    if (/[,،٬٫\s]/.test(v)) el.value = p.toFixed();
});

/* ---------- فحص الأسعار والتكاليف قبل الحفظ (الحساب في engine.js) ---------- */
function pctText(p) { return (p.gt(0) ? "أعلى" : "أقل") + " بـ " + fmt(p.abs(), p.abs().lt(10) ? 1 : 0) + "%"; }
function rateIssueText(c, label) {
    return "السعر " + pctText(c.pct) + " من " + (label || "السعر المرجعي") + " (" + fmtTrim(c.reference, 4) + ")" + (c.inverted ? "، ويبدو أنه مكتوب بالمقلوب" : "") + ".";
}
function rateIssuesHTML(list, s) {
    const seen = {};
    const items = list.filter(function (w) {
        if (w.kind !== "arbitrage") return true;
        const k = w.path.slice(0, 3).sort().join(); if (seen[k]) return false; seen[k] = 1; return true;
    }).map(function (w) {
        if (w.kind === "jump") return "<li><b class=\"ltr\">" + esc(w.pair) + "</b>: " + pctText(w.pct) + " من السعر المحفوظ (" + fmtTrim(w.reference, 4) + ")" + (w.inverted ? "، ويبدو مقلوباً" : "") + ".</li>";
        if (w.kind === "triangle") return "<li><b class=\"ltr\">" + esc(w.pair) + "</b>: لا يتفق مع سعري العملتين مقابل الدولار؛ المتوقع نحو <b class=\"num\">" + fmtTrim(w.reference, 4) + "</b> والمكتوب وسطياً <b class=\"num\">" + fmtTrim(w.rate, 4) + "</b>.</li>";
        return "<li>يستطيع الزبون أن يربح نحو " + fmt(w.pct, 1) + "% بالتبديل دائرياً: <span class=\"ltr\">" + w.path.map(esc).join(" → ") + "</span>.</li>";
    });
    return '<ul class="issues">' + items.join("") + "</ul>";
}
/* يعيد true إن كانت الأسعار سليمة أو أكّدها المستخدم */
async function confirmRates(s, rates, prev) {
    const c = E.checkRates(uiS(s), rates, prev);
    if (c.errors.length) { toast("سعر الشراء يجب أن يكون أقل من سعر البيع في: " + c.errors.map(function (x) { return esc(x.pair); }).join("، "), "bad", 7000); return false; }
    if (!c.warnings.length) return true;
    return confirmBox("راجع الأسعار قبل الحفظ", "<p>وجدنا فروقاً كبيرة:</p>" + rateIssuesHTML(c.warnings, s), "الأسعار صحيحة، احفظ", "save");
}
/* تكلفة بعيدة عن السعر المرجعي: نص تنبيه أو "" (التكلفة التاريخية قد تختلف فعلاً، لذلك تأكيد لا منع) */
function costIssueHTML(s, code, unitCost, refs) {
    const c = E.checkUnitCost(s, code, unitCost, refs);
    if (c.level !== "block") return "";
    const p = E.pairOf(s, s.base, code), usdBase = p.base === s.base, info = E.curInfo(s, code);
    const show = function (u) { return fmtTrim(usdBase ? E.ONE.div(u) : u, 4); };
    return '<div class="alert warn" style="margin-top:8px"><b>' + esc(info ? info.name : code) + "</b>: التكلفة <b class=\"num\">" + show(E.dec(unitCost)) + "</b> بعيدة جداً عن السعر المرجعي <b class=\"num\">" + show(c.reference) + "</b>" + (c.inverted ? "، ويبدو أنها مكتوبة بالمقلوب" : "") + ".</div>";
}
async function confirmCost(code, unitCost) {
    const h = costIssueHTML(S, code, unitCost);
    return !h || confirmBox("تأكد من سعر التكلفة", h, "التكلفة صحيحة", "save");
}

/* سعر الزوج بالنسبة للدولار بصيغة مفهومة: «ل.س لكل 1$» */
function costOrient(code) {
    const p = E.pairOf(S, S.base, code);
    return { usdIsBase: p.base === S.base, label: p.base === S.base ? sym(code) + " لكل 1\u00a0" + sym(S.base) : sym(S.base) + " لكل 1\u00a0" + sym(code) };
}
function unitCostToRate(unitCost, code) {
    const u = E.dec(unitCost);
    if (code === S.base) return E.ONE;
    if (u.lte(0)) return null;
    return costOrient(code).usdIsBase ? E.ONE.div(u) : u;
}
function rateToUnitCost(rate, code) {
    const r = E.parse(rate);
    if (code === S.base) return E.ONE;
    if (!r || r.lte(0)) return null;
    return costOrient(code).usdIsBase ? E.ONE.div(r) : r;
}
function fmtCostRate(unitCost, code) {
    if (code === S.base) return "1";
    const r = unitCostToRate(unitCost, code);
    return r ? fmtTrim(r, 4) + " " + costOrient(code).label : "—";
}

/* =========================================================
   IndexedDB
   ========================================================= */
const DB = {
    db: null,
    open: function () {
        return new Promise(function (resolve, reject) {
            if (!window.indexedDB) { reject(new Error("المتصفح لا يدعم IndexedDB")); return; }
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = function () {
                const db = req.result;
                if (!db.objectStoreNames.contains("records")) db.createObjectStore("records", { keyPath: "id" });
                if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
            };
            req.onsuccess = function () {
                DB.db = req.result;
                DB.db.onversionchange = function () { DB.db.close(); location.reload(); };
                /* بعض المتصفحات (iOS خصوصاً) تغلق الاتصال في الخلفية: يُعاد فتحه عند أول استعمال */
                DB.db.onclose = function () { DB.db = null; };
                resolve(DB.db);
            };
            req.onerror = function () { reject(req.error); };
            req.onblocked = function () { reject(new Error("قاعدة البيانات مقفلة من تبويب آخر")); };
        });
    },
    /* معاملة واحدة؛ إن وُجد الاتصال مغلقاً يُفتح من جديد مرة واحدة قبل أن يبدأ أي عمل */
    tx: async function (stores, mode) {
        if (!DB.db) await DB.open();
        try { return DB.db.transaction(stores, mode); }
        catch (e) {
            if (!e || e.name !== "InvalidStateError") throw e;
            await DB.open();
            return DB.db.transaction(stores, mode);
        }
    },
    read: async function (store, ask) {
        const tx = await DB.tx(store, "readonly");
        return new Promise(function (resolve, reject) {
            const req = ask(tx.objectStore(store));
            req.onsuccess = function () { resolve(req.result); };
            req.onerror = function () { reject(req.error); };
            tx.onabort = function () { reject(tx.error || new Error("أُلغيت القراءة")); };
        });
    },
    all: async function (store) { return (await DB.read(store, function (o) { return o.getAll(); })) || []; },
    get: async function (store, key) { return (await DB.read(store, function (o) { return o.get(key); })) || null; },
    /* كتابة ذرية: كل السجلات (والميتا) في معاملة واحدة؛ clear = استبدال كامل (الاستعادة) */
    write: async function (records, metas, clear) {
        const tx = await DB.tx(["records", "meta"], "readwrite");
        return new Promise(function (resolve, reject) {
            const rs = tx.objectStore("records"), ms = tx.objectStore("meta");
            tx.oncomplete = function () { resolve(); };
            tx.onerror = function () { reject(tx.error); };
            tx.onabort = function () { reject(tx.error || new Error("أُلغيت عملية الحفظ")); };
            if (clear) rs.clear();
            (records || []).forEach(function (r) { rs.put(r); });
            (metas || []).forEach(function (m) { ms.put(m); });
        });
    }
};

/* =========================================================
   الحالة العامة
   ========================================================= */
let records = new Map();   /* id → سجل */
let S = null;              /* الإعدادات الفعلية (مع الأسعار) */
let ST = null;             /* نتيجة إعادة تشغيل الدفتر */
let me = null;             /* المستخدم الحالي */
let syncMeta = { key: "sync", enabled: false, workspace: "exchange", lastPull: 0, dirty: {}, lastSyncAt: 0, config: "" };
const ui = { section: "dashboard", ex: null, logFilter: {}, cashTab: "add", reportType: "daily", reportFrom: "", reportTo: "", registerFilter: {}, pnlPeriod: "today", moveFilter: "", moveLimit: 200 };
const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("smart-exchange") : null;

function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* وضع خاص */ } }

function deviceCode() {
    let c = lsGet("sx_device");
    if (!c || !/^[A-Z]{1,3}$/.test(c)) {
        const L = "ABCDEFGHJKLMNPQRSTUVWXYZ";
        /* ثلاثة أحرف للأجهزة الجديدة: احتمال تطابق جهازين (وتكرار أرقام العمليات) ضئيل */
        c = [0, 0, 0].map(function () { return L[Math.floor(Math.random() * L.length)]; }).join("");
        lsSet("sx_device", c);
    }
    return c;
}

function defaultSettings() {
    return {
        id: "settings", type: "settings", updatedAt: "", /* فارغ = لم يُعدَّل بعد؛ لا يكتب فوق إعدادات جهاز آخر عند المزامنة */
        base: "USD", display: "SYP",
        shopName: "محل الصرافة",
        currencies: [
            { code: "SYP", name: "الليرة السورية الجديدة", symbol: "ل.س", decimals: 0, strength: 1, enabled: true },
            { code: "USD", name: "الدولار الأمريكي", symbol: "$", decimals: 2, strength: 3, enabled: true },
            { code: "TRY", name: "الليرة التركية", symbol: "₺", decimals: 2, strength: 2, enabled: true }
        ],
        refOverride: {},
        costMethod: "avg", rounding: "half-up", valuation: "reference",
        closeMode: "manual", dayStartHour: 0, timeZone: "Asia/Damascus",
        users: [{ id: "u-admin", username: "admin", name: "المدير", role: "manager", hash: SXAuth.legacyHash("u-admin", "1234"), mustChange: false }]
    };
}
function settingsRec() { const r = records.get("settings"); return r && !r.deleted ? r : defaultSettings(); }
function effectiveSettings(map) {
    const src = (map || records).get("settings");
    const s = clone(src && !src.deleted ? src : defaultSettings());
    s.rates = {};
    (map || records).forEach(function (r) {
        if (r.type === "rate" && !r.deleted) s.rates[r.pair] = { buy: r.buy, sell: r.sell, updatedAt: r.updatedAt, by: r.by };
    });
    return s;
}
/* عملات أُلغيت من النظام (قرار المستخدم 23/12/2026): لا تظهر في أي شاشة. سجلاتها القديمة تبقى محفوظة وتُحسب كما هي،
   وإن بقي لها رصيد فعلي تظهر فقط حتى يُصرف أو يُصفّر، لكي لا يختفي مال من الصندوق. */
const RETIRED = ["EUR"];
function isGone(code) { const x = ST && ST.curs[code]; return RETIRED.indexOf(code) >= 0 && !(x && !x.qty.isZero()); }
function curs(s) { return E.enabledCurrencies(s).filter(function (c) { return !isGone(c.code); }); }
function uiS(s) { return Object.assign({}, s, { currencies: s.currencies.filter(function (c) { return !isGone(c.code); }) }); }
function uiPairs(s) { return E.allPairs(uiS(s)); }
function recompute() {
    S = effectiveSettings();
    ST = E.replay(Array.from(records.values()), S);
}
function hasOpening() { const o = records.get("opening"); return !!(o && !o.deleted); }
function ledgerOps() {
    return Array.from(records.values()).filter(function (r) { return !r.deleted && (r.type === "exchange" || r.type === "cash" || r.type === "withdrawal" || r.type === "count" || r.type === "costadj"); });
}
function byType(type, includeDeleted) {
    return Array.from(records.values()).filter(function (r) { return r.type === type && (includeDeleted || !r.deleted); });
}

/* =========================================================
   الحفظ: قفل بين التبويبات ← قراءة أحدث نسخة ← تحقق ← معاملة واحدة
   ========================================================= */
function withLock(fn) {
    if (navigator.locks && navigator.locks.request) return navigator.locks.request("smart-exchange-write", fn);
    /* متصفح بلا أقفال: طابور داخل التبويب حتى لا تتداخل عمليتا حفظ */
    const run = lockQueue.then(fn);
    lockQueue = run.catch(function () { /* الخطأ يصل إلى صاحبه عبر run */ });
    return run;
}
let lockQueue = Promise.resolve();
async function reloadRecords() {
    const list = await DB.all("records");
    records = new Map(list.map(function (r) { return [r.id, r]; }));
}
/* عدد صحيح (يقبل الأرقام العربية)؛ الفارغ وغير الصحيح NaN ليُرفض عند الحفظ بدل أن يصبح 0 بصمت */
function wholeNumber(v) { const n = E.parse(v); return n && n.isInteger() ? n.toNumber() : NaN; }
function stamp(r, isNew) {
    let t = nowISO();
    /* الأحدث يفوز عند المزامنة: إن كانت ساعة جهاز آخر متقدمة لا يجوز أن يبدو هذا التعديل أقدم من النسخة التي عدّلها */
    const old = records.get(r.id), was = old && old.updatedAt ? Date.parse(old.updatedAt) : NaN;
    if (was >= Date.parse(t)) t = new Date(was + 1).toISOString();
    r.updatedAt = t;
    r.updatedBy = me ? me.username : "system";
    if (isNew || !r.createdAt) { r.createdAt = r.createdAt || t; r.createdBy = r.createdBy || (me ? me.username : "system"); r.device = r.device || deviceCode(); }
    return r;
}
function negMessage(list) {
    const n = list[0];
    return "لا يمكن الحفظ: سيصبح رصيد " + curName(n.cur) + " سالباً (" + fmt(n.qty, E.decimalsOf(S, n.cur)) + ")" +
        (n.no ? " عند العملية " + n.no : "") + (list.length > 1 ? " وفي " + (list.length - 1) + " موضع آخر" : "") + ".";
}
/* سجل جديد للدفتر: لا يدخل يوماً أُقفل بعد فتح النموذج، ولا يأخذ رقماً حجزه تبويب آخر للتو */
const DAY_LOCKED_TYPES = { exchange: 1, cash: 1, withdrawal: 1, count: 1 };
const NO_PREFIX = { exchange: "", cash: "C", withdrawal: "W", count: "K", costadj: "T", profitcount: "P" };
function prepareNew(r) {
    if (DAY_LOCKED_TYPES[r.type] && isClosedIn(records, r.day)) throw new UserError("أُقفل هذا اليوم للتو من جهاز أو تبويب آخر. أعد المحاولة.");
    if (!r.no || NO_PREFIX[r.type] === undefined) return;
    for (const x of records.values()) if (x.type === r.type && x.no === r.no) { r.no = nextNo(NO_PREFIX[r.type], r.type); return; }
}
/* changes: سجلات كاملة، أو دالة (أحدث السجلات) ← سجلات تُحسب داخل القفل على أحدث نسخة
   (تمنع استبدال تعديل تبويب/جهاز آخر بنسخة نموذج قديمة).
   opts.check(nextMap, nextState, nextSettings, prevMap) يعيد رسالة خطأ أو لا شيء */
function commit(changes, opts) {
    opts = opts || {};
    return withLock(async function () {
        await reloadRecords();
        const savedSync = await DB.get("meta", "sync");
        if (savedSync) syncMeta = savedSync;
        recompute(); /* الدوال التالية (الإقفال مثلاً) تقرأ أحدث نسخة لا نسخة الشاشة */
        const prevState = ST;
        if (typeof changes === "function") changes = changes(records);
        const next = new Map(records);
        changes.forEach(function (r) { if (!records.has(r.id)) prepareNew(r); stamp(r, !records.has(r.id)); next.set(r.id, r); });
        const nextSettings = effectiveSettings(next);
        const nextState = E.replay(Array.from(next.values()), nextSettings);
        if (opts.check) {
            const msg = opts.check(next, nextState, nextSettings, records);
            if (msg) throw new UserError(msg);
        }
        if (opts.validate !== false) {
            const neg = E.newNegatives(prevState, nextState);
            if (neg.length) throw new UserError(negMessage(neg));
        }
        changes.forEach(function (r) { if (syncMeta.enabled) syncMeta.dirty[r.id] = true; });
        await DB.write(changes, syncMeta.enabled ? [syncMeta] : []);
        /* الحالة الجديدة حُسبت للتو على السجلات نفسها */
        records = next; S = nextSettings; ST = nextState;
        if (channel) channel.postMessage({ t: "changed" });
        fbSchedulePush();
        markChange(prevState, nextState, changes);
        queueAutoBackup(changes);
        return nextState;
    });
}
function audit(action, record, before, reason, impact) {
    return {
        impact: impact || undefined,
        id: uid("a"), type: "audit", action: action, refId: record.id, refType: record.type, refNo: record.no || "",
        before: before ? JSON.stringify(before) : "", after: JSON.stringify(record), reason: reason || "", at: nowISO()
    };
}
function failText(e) { return esc(failMsg(e)); } /* للرسائل التي تُعرض كـ HTML */
function failMsg(e) {
    if (e && e.user) return e.message;
    console.error(e);
    return "حدث خطأ غير متوقع ولم تُحفظ التغييرات: " + (e && e.message ? e.message : e);
}

/* =========================================================
   الرسائل والنوافذ
   ========================================================= */
/* النجاح والمعلومة يختفيان وحدهما؛ الخطأ والتحذير يبقيان حتى يغلقهما المستخدم */
function toast(html, kind, ms) {
    const sticky = kind === "bad" || kind === "warn";
    const el = document.createElement("div");
    el.className = "toast " + (kind || "info");
    if (sticky) el.setAttribute("role", "alert");
    const icon = { ok: "circle-check", bad: "alert-circle", warn: "alert-triangle" }[kind] || "info-circle";
    el.innerHTML = '<i class="ti ti-' + icon + ' toast-icon" aria-hidden="true"></i><div class="toast-text">' + html + '</div><button type="button" class="toast-x" aria-label="إغلاق الرسالة"><i class="ti ti-x" aria-hidden="true"></i></button>' +
        (sticky ? "" : '<i class="toast-bar" style="animation-duration:' + (ms || 4500) + 'ms" aria-hidden="true"></i>');
    /* الرسالة نفسها لا تتكرر فوق بعضها */
    $$("#toasts .toast").forEach(function (t) { if (t.innerHTML === el.innerHTML) t.remove(); });
    el.addEventListener("click", function (e) { if (!sticky || e.target.closest(".toast-x")) el.remove(); });
    $("#toasts").appendChild(el);
    if (!sticky) setTimeout(function () { el.remove(); }, ms || 4500);
}
function modal(html, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
        const opener = document.activeElement;
        const back = document.createElement("div");
        back.className = "modal-back";
        back.innerHTML = '<div class="modal ' + (opts.wide ? "wide" : "") + (opts.kind ? " is-" + opts.kind : "") + '" role="dialog" aria-modal="true" tabindex="-1">' + html + "</div>";
        $("#modalRoot").appendChild(back);
        const box = back.firstChild;
        const h = box.querySelector("h3");
        if (h) { h.id = uid("mt"); box.setAttribute("aria-labelledby", h.id); }
        /* الخلفية غير قابلة للتفاعل أثناء النافذة، والتركيز محصور داخلها */
        const behind = ["#app", "#loginScreen", ".skip-link"].map(function (q) { return $(q); }).filter(Boolean);
        const wasInert = behind.map(function (el) { return el.inert; });
        behind.forEach(function (el) { el.inert = true; });
        function focusables() {
            return $$('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', box)
                .filter(function (el) { return el.getClientRects().length > 0; });
        }
        function done(v) {
            back.remove();
            document.removeEventListener("keydown", onKey, true);
            behind.forEach(function (el, i) { el.inert = wasInert[i]; });
            if (opener && document.contains(opener) && typeof opener.focus === "function") { try { opener.focus(); } catch (e) { /* */ } }
            resolve(v);
        }
        function onKey(e) {
            if (!document.contains(back)) return;
            if (e.key === "Escape" && !opts.noEscape) { e.preventDefault(); done(null); return; }
            if (e.key !== "Tab") return;
            const list = focusables();
            if (!list.length) { e.preventDefault(); box.focus(); return; }
            const first = list[0], last = list[list.length - 1];
            if (e.shiftKey && (document.activeElement === first || !box.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && (document.activeElement === last || !box.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
        }
        document.addEventListener("keydown", onKey, true);
        back.addEventListener("click", function (e) { if (e.target === back && !opts.noEscape) done(null); });
        box.addEventListener("click", function (e) {
            const b = e.target.closest("[data-modal]");
            if (!b) return;
            const v = b.getAttribute("data-modal");
            if (v === "cancel") { done(null); return; }
            if (opts.collect) {
                const res = opts.collect(box, v);
                if (res === false) return;
                done(res);
            } else done(v);
        });
        if (opts.onOpen) opts.onOpen(box);
        /* الفعل الحساس: التركيز الأول على «إلغاء» حتى لا يُنفَّذ بضغطة Enter */
        const f = (opts.kind === "danger" && box.querySelector('[data-modal="cancel"]')) || box.querySelector("[autofocus], input, select, textarea, button.primary, button.success");
        /* لا نسحب التركيز من حقل بدأ المستخدم الكتابة فيه */
        if (f) setTimeout(function () { if (!box.contains(document.activeElement)) f.focus({ preventScroll: !!f.closest(".actions") }); }, 30); /* النافذة الطويلة تفتح من أولها */
    });
}
/* نوع الفعل: danger حذف أو تصفير أو سحب، edit تعديل، save حفظ واعتماد */
const OK_BTN = { danger: ["danger", "trash"], edit: ["act-edit", "edit"], save: ["success", "check"] };
function okButton(kind, text, icon) {
    const k = OK_BTN[kind];
    return '<button class="btn ' + (k ? k[0] : "primary") + '" data-modal="ok">' + (k ? '<i class="ti ti-' + (icon || k[1]) + '" aria-hidden="true"></i>' : "") + esc(text) + "</button>";
}
function confirmBox(title, body, okText, kind, icon) {
    return modal("<h3>" + esc(title) + "</h3><div>" + body + '</div><div class="actions">' + okButton(kind, okText, icon) +
        '<button class="btn" data-modal="cancel">إلغاء</button></div>', { kind: kind }).then(function (v) { return v === "ok"; });
}
function promptBox(title, body, label, opts) {
    opts = opts || {};
    return modal("<h3>" + esc(title) + "</h3>" + (body ? "<div>" + body + "</div>" : "") +
        '<label class="field" style="margin-top:12px"><span>' + esc(label) + '</span><textarea id="pbVal" autofocus>' + esc(opts.value || "") + '</textarea></label>' +
        '<p class="error-text" id="pbErr"></p><div class="actions">' + okButton(opts.kind, opts.okText, opts.icon) + '<button class="btn" data-modal="cancel">إلغاء</button></div>', {
        kind: opts.kind,
        collect: function (box) {
            const v = box.querySelector("#pbVal").value.trim();
            if (opts.required !== false && !v) { box.querySelector("#pbErr").textContent = "هذا الحقل مطلوب."; return false; }
            return v;
        }
    });
}
/* تفاصيل السجل المقصود داخل نافذة التأكيد: الرقم والمبلغ والتاريخ والأثر */
function recordFacts(r) {
    const rows = [["الرقم", '<b class="ltr">' + esc(r.no || "—") + "</b>"], ["التاريخ", fmtDay(r.day) + ' <span class="num">' + esc(fmtTime(r.at)) + "</span>"]];
    const x = ST.results[r.id];
    if (r.type === "exchange") {
        rows.push(["استلم الصراف", "<b>" + fmtCur(r.inAmt, r.inCur) + "</b>"], ["سلّم الصراف", "<b>" + fmtCur(r.outAmt, r.outCur) + "</b>"], ["السعر", '<span class="num">' + fmtTrim(r.rate, 6) + "</span>"]);
        if (x) rows.push(["ربح العملية", money(x.profit, x.sypRate)]);
    } else if (r.type === "withdrawal") rows.push(["المبلغ المسحوب", "<b>" + fmtCur(r.amount, r.cur) + "</b> <span class=\"muted small\">(" + fmtUSD(r.usdValue) + ")</span>"]);
    else rows.push(["الحركة", "<b>" + esc(describeRecord(r)) + "</b>"]);
    const why = r.reason || r.note;
    if (why) rows.push(["ملاحظة", esc(why)]);
    return '<div class="kv facts">' + rows.map(function (k) { return "<div>" + k[0] + "</div><div>" + k[1] + "</div>"; }).join("") + "</div>";
}

/* =========================================================
   المستخدمون والجلسة
   ========================================================= */
const ROLES = { manager: "مدير", cashier: "صرّاف", viewer: "مشاهد" };
const CASHIER_CAN = { exchange: 1, countSave: 1 };
function can(action) {
    if (!me) return false;
    if (me.role === "manager") return true;
    if (me.role === "cashier") return !!CASHIER_CAN[action];
    return false;
}
function users() { return settingsRec().users || []; }
function findSessionUser() {
    let s = null;
    try { s = JSON.parse(lsGet("sx_session") || "null"); } catch (e) { s = null; }
    if (!s) return null;
    const u = users().find(function (x) { return x.id === s.id && x.hash === s.hash; });
    return u || null;
}
function showLogin() {
    $("#boot").classList.add("hidden");
    $("#app").classList.add("hidden");
    $("#loginScreen").classList.remove("hidden");
    $("#loginError").textContent = "";
    /* لا ننقل المؤشر إن بدأ المستخدم الكتابة في النموذج */
    setTimeout(function () { if (!$("#loginForm").contains(document.activeElement)) $("#loginUser").focus(); }, 50);
}
/* عدّاد المحاولات محفوظ على الجهاز: إعادة تحميل الصفحة لا تلغي الانتظار */
function loginGuard() { let g = null; try { g = JSON.parse(lsGet("sx_login") || "null"); } catch (e) { /* */ } return { fails: Number(g && g.fails) || 0, until: Math.min(Number(g && g.until) || 0, Date.now() + 30000) }; }
async function login(username, password) {
    const guard = loginGuard();
    const wait = Math.ceil((guard.until - Date.now()) / 1000);
    if (wait > 0) return "محاولات كثيرة خاطئة. انتظر " + wait + " ثانية ثم أعد المحاولة.";
    const u = users().find(function (x) { return x.username.toLowerCase() === username.trim().toLowerCase(); });
    if (!u || !(await SXAuth.verify(u.id, password, u.hash))) {
        const locked = guard.fails + 1 >= 5;
        lsSet("sx_login", JSON.stringify({ fails: locked ? 0 : guard.fails + 1, until: locked ? Date.now() + 30000 : 0 }));
        return "اسم المستخدم أو كلمة المرور غير صحيحة.";
    }
    lsSet("sx_login", null);
    me = u;
    /* جلسة لكل جهاز: الدخول بالحساب نفسه من أكثر من جوال مسموح في الوقت نفسه */
    saveSession();
    if (SXAuth.isLegacy(u.hash) && !hasDefaultPassword(u) && hasOpening()) upgradeHash(u, await SXAuth.hash(password));
    return null;
}
function saveSession() { lsSet("sx_session", JSON.stringify({ id: me.id, hash: me.hash, at: nowISO() })); }
function hasDefaultPassword(u) { return !!u && (u.mustChange || u.hash === SXAuth.legacyHash(u.id, "1234")); }
/* ترقية التجزئة القديمة بصمت. مع المزامنة ننتظر الاتصال أولاً حتى لا تُكتب إعدادات قديمة فوق أحدث منها */
function upgradeHash(u, fresh, tries) {
    setTimeout(async function () {
        if (!me || me.id !== u.id || me.hash !== u.hash) return;
        if (syncMeta.enabled && u.role !== "manager") return; /* قواعد السحابة: الإعدادات للمدير */
        if (syncMeta.enabled && fb.status !== "online") { if ((tries || 0) < 20) upgradeHash(u, fresh, (tries || 0) + 1); return; }
        try {
            await saveUsers(function (list) {
                const t = list.find(function (x) { return x.id === u.id; });
                if (!t || t.hash !== u.hash) return "skip";
                t.hash = fresh;
            });
            me = users().find(function (x) { return x.id === u.id; });
            saveSession();
        } catch (e) { if (!e || e.message !== "skip") console.warn("hash upgrade", e); }
    }, 8000);
}
/* كلمة المرور الافتراضية لا تُستعمل مع بيانات حقيقية: تغييرها إلزامي بعد إعداد الصندوق */
async function enforcePassword() {
    if (!me || !hasOpening() || !hasDefaultPassword(me) || $(".modal")) return;
    await changePassword(me.id, true);
    if (me && hasDefaultPassword(me)) { toast("يجب تغيير كلمة المرور الافتراضية للمتابعة.", "warn", 7000); logout(); }
}
function logout() {
    lsSet("sx_session", null);
    me = null;
    showLogin();
}

/* =========================================================
   اليوم المحاسبي والإقفال
   ========================================================= */
function clockDay(ms) { return E.dayOf(ms === undefined ? Date.now() : ms, S.timeZone, S.dayStartHour); }
function closeOf(day) { const r = records.get("close-" + day); return r && !r.deleted ? r : null; }
function isClosed(day) { const c = closeOf(day); return !!(c && c.status === "closed"); }
function openDay() {
    let d = clockDay(), guard = 0;
    while (isClosed(d) && guard++ < 1000) d = E.addDays(d, 1);
    return d;
}
function activityDays() { return Object.keys(ST.days).sort(); }
function unclosedDays(upTo) {
    return activityDays().filter(function (d) { return d <= upTo && !isClosed(d); });
}
function staleCloses() {
    return byType("close").filter(function (c) {
        return c.status === "closed" && E.snapshotDiffers(c.snapshot, E.closeSnapshot(ST, c.day, S));
    }).map(function (c) { return c.day; }).sort();
}
function buildClose(day, auto, note) {
    const existing = closeOf(day);
    const history = existing ? (existing.history || []).slice() : [];
    if (existing && existing.snapshot) {
        history.push({
            snapshot: existing.snapshot, closedAt: existing.closedAt, closedBy: existing.closedBy,
            reopenedAt: existing.reopenedAt || "", reopenedBy: existing.reopenedBy || "", reopenReason: existing.reopenReason || "", note: note || "", replacedAt: nowISO(), replacedBy: me ? me.username : "system"
        });
    }
    return {
        id: "close-" + day, type: "close", day: day, status: "closed", snapshot: E.closeSnapshot(ST, day, S),
        closedAt: nowISO(), closedBy: me ? me.username : "system", auto: !!auto, history: history,
        createdAt: existing ? existing.createdAt : undefined
    };
}
async function closeUpTo(day, auto) {
    let n = 0;
    /* الملخصات تُبنى داخل القفل على أحدث السجلات */
    await commit(function () {
        if (isClosed(day)) throw new UserError("اليوم " + fmtDay(day) + " مقفل مسبقاً (ربما من جهاز أو تبويب آخر).");
        const list = unclosedDays(day);
        if (list.indexOf(day) < 0) list.push(day);
        n = list.length;
        return list.map(function (d) { return buildClose(d, auto); });
    }, { validate: false });
    return n;
}
async function autoCloseTick() {
    if (!S || !me || S.closeMode !== "auto") return;
    if (syncMeta.enabled && me.role !== "manager") return; /* الإقفال يرفعه جهاز المدير؛ قواعد السحابة ترفضه من غيره */
    const today = clockDay();
    /* الإقفال التلقائي لا يعيد إقفال يوم أُعيد فتحه يدوياً */
    const pick = function () { return activityDays().filter(function (d) { return d < today && !closeOf(d); }); };
    let targets = pick();
    if (!targets.length) return;
    try {
        await commit(function () {
            targets = pick();
            if (!targets.length) throw new UserError("skip");
            return targets.map(function (d) { return buildClose(d, true); });
        }, { validate: false });
        toast("أُقفل تلقائياً: " + targets.map(fmtDay).join("، "), "info");
        renderSoft();
    } catch (e) { if (!(e && e.message === "skip")) console.warn("auto close", e); }
}

/* =========================================================
   التنقل والإطار
   ========================================================= */
/* على الجوال تتحول الجداول العريضة إلى بطاقات (style.css) — كل خلية تحمل اسم عمودها */
function labelTables(root) {
    $$("table", root).forEach(function (t) {
        if (t.dataset.cards || !t.tHead) return;
        const heads = $$("th", t.tHead).map(function (h) { return h.textContent.trim(); });
        t.dataset.cards = heads.length > 3 ? "1" : "0";
        if (heads.length <= 3) return;
        $$("tbody tr", t).forEach(function (tr) {
            let i = 0;
            Array.prototype.forEach.call(tr.cells, function (td) {
                if (td.colSpan > 1) td.classList.add("full");
                else if (heads[i]) td.dataset.label = heads[i];
                i += td.colSpan;
            });
        });
    });
}
["#main", "#modalRoot"].forEach(function (q) {
    new MutationObserver(function () { labelTables($(q)); }).observe($(q), { childList: true, subtree: true });
});
const SECTIONS = {
    dashboard: renderDashboard, exchange: renderExchange, rates: renderRates, cashbox: renderCashbox,
    log: renderLog, pnl: renderPnl, close: renderClose, register: renderRegister, withdraw: renderWithdraw, costs: renderCosts,
    count: renderCount, pcount: renderProfitCount, reports: renderReports, settings: renderSettings, more: renderMore
};
function go(sec) {
    if (!SECTIONS[sec]) sec = "dashboard";
    ui.section = sec;
    ui.settingsBase = null;
    lsSet("sx_section", sec);
    const tab = TAB_OF[sec] || "more";
    $$("#tabbar [data-sec]").forEach(function (b) {
        b.classList.toggle("on", b.dataset.sec === tab);
        if (b.dataset.sec === tab) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    /* صفحة فرعية من «المزيد»: زر رجوع واسم الصفحة في الشريط العلوي */
    const sub = tab === "more" && sec !== "more";
    $("#backBtn").classList.toggle("hidden", !sub);
    $("#topTitle").textContent = sub ? SECTION_NAMES[sec] : "نظام الصرافة الذكي";
    $("#tabbar").style.setProperty("--i", $$("#tabbar [data-sec]").findIndex(function (b) { return b.dataset.sec === tab; }));
    render();
    /* دخول هادئ للقسم الجديد */
    const main = $("#main");
    main.classList.remove("enter"); void main.offsetWidth; main.classList.add("enter");
    window.scrollTo(0, 0);
}
function render() {
    if (!me) return;
    renderTop();
    const main = $("#main");
    if (!hasOpening() && ui.section !== "settings" && ui.section !== "more") { renderSetup(main); return; }
    try { SECTIONS[ui.section](main); flashRow(); }
    catch (e) { console.error(e); main.innerHTML = '<div class="alert bad">تعذر عرض هذا القسم: ' + esc(e.message) + "</div>"; }
}
/* تحديث بعد تغيير من تبويب/جهاز آخر دون مسح نموذج قيد الإدخال */
function renderSoft() {
    if (!me) return;
    const u = users().find(function (x) { return x.id === me.id; });
    if (!u) { toast("حُذف حسابك أو تغيّر من جهاز آخر؛ سجّل الدخول من جديد.", "warn"); logout(); return; }
    if (u.hash !== me.hash) { toast("تغيّرت كلمة المرور من جهاز آخر؛ سجّل الدخول من جديد.", "warn"); logout(); return; }
    me = u;
    renderTop();
    if (ui.section === "exchange" && hasOpening()) { exUpdatePreview(); renderExSide(); return; }
    const active = document.activeElement;
    if (active && $("#main").contains(active) && /INPUT|TEXTAREA|SELECT/.test(active.tagName)) return;
    /* إعادة الرسم بالأرقام الجديدة مع الإبقاء على كل ما كتبه المستخدم ولم يحفظه بعد */
    const draft = snapshotFields();
    render();
    restoreFields(draft);
}
function fieldKey(el) {
    if (el.id) return "#" + el.id;
    const ds = Object.keys(el.dataset).sort().map(function (k) { return k + "=" + el.dataset[k]; }).join("&");
    return ds ? el.tagName + "?" + ds : null;
}
function fieldChanged(el) {
    if (el.type === "checkbox" || el.type === "radio") return el.checked !== el.defaultChecked;
    if (el.tagName === "SELECT") return Array.prototype.some.call(el.options, function (o) { return o.selected !== o.defaultSelected; });
    return el.value !== el.defaultValue;
}
/* مسودة النموذج الظاهر: الحقول التي غيّرها المستخدم فقط */
function snapshotFields() {
    const out = [];
    $$("input, select, textarea", $("#main")).forEach(function (el) {
        const k = fieldKey(el);
        if (!k || el.type === "file" || el.readOnly || el.disabled || !fieldChanged(el)) return;
        out.push({ k: k, v: el.value, c: el.checked });
    });
    return out;
}
function restoreFields(list) {
    list.forEach(function (f) {
        const el = $$("input, select, textarea", $("#main")).find(function (x) { return fieldKey(x) === f.k; });
        if (!el || el.disabled) return;
        if (el.type === "checkbox" || el.type === "radio") { if (el.checked === f.c) return; el.checked = f.c; }
        else { if (el.value === f.v) return; el.value = f.v; }
        el.dispatchEvent(new Event("input", { bubbles: true }));
        if (el.tagName === "SELECT" || el.type === "checkbox") el.dispatchEvent(new Event("change", { bubbles: true }));
    });
}
function renderTop() {
    $("#dayBadge span").innerHTML = '<span class="wide-text">اليوم المحاسبي </span>' + fmtDay(openDay()) + '<span class="wide-text"> · ' + esc(me.name || me.username) + "</span>";
    const alerts = moreAlerts();
    $("#moreBadge").classList.toggle("hidden", !alerts);
    $("#moreBadge").textContent = alerts ? String(alerts) : "";
    renderSyncBadge();
    renderBoard();
    document.body.className = document.body.className.replace(/\bs-\S+/g, "").trim() + " s-" + ui.section; /* نغمة القسم */
}
const TAB_OF = { dashboard: "dashboard", exchange: "exchange", log: "log", cashbox: "cashbox", more: "more" };
const SECTION_NAMES = {
    dashboard: "لوحة التحكم", exchange: "عملية صرافة جديدة", rates: "أسعار الصرف", cashbox: "إدارة الصندوق", log: "سجل العمليات",
    pnl: "الأرباح والخسائر", close: "إقفال اليوم", register: "سجل الأرباح المرحّلة", withdraw: "سحب الأرباح", costs: "التكلفة والتسويات", count: "جرد ومطابقة الصندوق", pcount: "جرد الأرباح",
    reports: "التقارير", settings: "الإعدادات", more: "المزيد"
};
const SECTION_ICONS = {
    dashboard: "layout-dashboard", exchange: "arrows-exchange", rates: "chart-candle", cashbox: "cash-register", log: "list-details",
    pnl: "trending-up", close: "lock", register: "notebook", withdraw: "moneybag", costs: "scale", count: "clipboard-check", pcount: "report-money", reports: "report-analytics", settings: "settings", more: "dots-circle-horizontal"
};
function pageHead(title, sub, actions) {
    return '<div class="page-title"><span class="page-art" aria-hidden="true">' + SXArt.mini(ui.section) + "</span>" +
        '<div class="page-text"><h2>' + esc(title) + "</h2>" + (sub ? "<p>" + sub + "</p>" : "") + "</div>" +
        (actions ? '<div class="row">' + actions + "</div>" : "") + "</div>";
}
function curOptions(selected, onlyEnabled) {
    /* العملة الملغاة لا تُستلم من جديد؛ وتبقى خياراً فقط إن كانت محددة في سجل قديم أو لها رصيد */
    return S.currencies.filter(function (c) {
        if (c.code === selected) return true;
        if (isGone(c.code) || (onlyEnabled === "in" && RETIRED.indexOf(c.code) >= 0)) return false;
        return onlyEnabled === false || c.enabled;
    }).map(function (c) {
        return '<option value="' + esc(c.code) + '"' + (c.code === selected ? " selected" : "") + ">" + esc(c.name) + " (" + esc(c.code) + ")</option>";
    }).join("");
}
/* تنبيه بلونه مع زر يحلّ المشكلة مباشرة: fix اسم الإجراء في runFix */
function alertBox(kind, html, fix, label, arg) {
    return '<div class="alert ' + kind + (fix ? " has-act" : "") + '"><div>' + html + "</div>" +
        (fix ? '<button type="button" class="btn sm alert-act" data-fix="' + fix + '" data-arg="' + esc(arg || "") + '">' + esc(label) + "</button>" : "") + "</div>";
}
const BACKUP_MAX_DAYS = 7;
/* عمر آخر نسخة بالأيام (أو عمر الصندوق إن لم تُنزَّل نسخة)؛ null حين لا حاجة إلى تنبيه */
function staleBackup() {
    if (!can("backup") || !ledgerOps().length) return null;
    const last = lsGet("sx_last_backup"), opening = records.get("opening");
    const from = Date.parse(last || (opening && (opening.createdAt || opening.at)) || "");
    const days = Math.floor((Date.now() - from) / 864e5);
    return days >= BACKUP_MAX_DAYS ? { days: days, last: last } : null;
}
function globalAlerts() {
    const out = [];
    const mgr = can("cash");
    const below = curs(S).filter(function (c) { return E.cashOf(ST.curs[c.code]).lt(0); });
    below.forEach(function (c) {
        out.push(alertBox("bad", "<b>رصيد سالب:</b> " + esc(c.name) + " الآن <b>" + fmtCur(E.cashOf(ST.curs[c.code]), c.code) + "</b>، غالباً بسبب بيع من جهازين في اللحظة نفسها. أضف الرصيد الناقص أو راجع العمليات.",
            mgr ? "cash-add" : "log-cur", mgr ? "إضافة رصيد" : "عرض العمليات", c.code));
    });
    if (ST.negatives.length && !below.length) {
        const n = ST.negatives[ST.negatives.length - 1];
        out.push(alertBox("bad", "<b>رصيد سالب سابق:</b> نزل " + esc(curName(n.cur)) + " إلى <b>" + fmtCur(n.qty, n.cur) + '</b> عند <b class="ltr">' + esc(n.no || "—") + "</b> يوم " + fmtDay(n.day) + ". الرصيد الآن سليم؛ راجع ترتيب عمليات ذلك اليوم.", "log-cur", "عرض العمليات", n.cur));
    }
    ST.warnings.filter(function (w) { return w.kind === "opening-cost"; }).forEach(function (w) {
        out.push(alertBox("warn", "<b>رصيد افتتاحي بلا تكلفة (" + esc(curName(w.cur)) + "):</b> احتُسب بالسعر المرجعي بدل صفر حتى لا يظهر ربح وهمي. أدخل تكلفته الحقيقية.", can("cost") ? "opening-cost" : "", "إدخال التكلفة", w.cur));
    });
    const drift = ST.warnings.filter(function (w) { return w.kind === "count-drift"; });
    if (drift.length) out.push(alertBox("info", "<b>تسوية جرد أُعيد حسابها:</b> عُدّلت عمليات تسبق الجرد، فضُبط الفرق ليبقى الرصيد مطابقاً لما عددته: " + drift.slice(-3).map(function (w) {
        const dp = E.decimalsOf(S, w.cur);
        return '<span class="ltr">' + esc(w.no) + "</span> " + esc(curName(w.cur)) + " (كان " + fmt(w.saved, dp) + "، صار " + fmt(w.live, dp) + ")";
    }).join("، ")));
    const idn = E.identity(ST);
    if (!idn.ok) out.push(alertBox("bad", "<b>الصندوق غير متوازن:</b> فرق " + fmtUSD(idn.diff) + " بين الأرصدة ومصادرها. نزّل نسخة احتياطية وراجع «الأرباح والخسائر».", can("backup") ? "backup" : "", "تنزيل نسخة الآن"));
    if (syncMeta.enabled && fb.error) {
        const wait = Object.keys(syncMeta.dirty || {}).length;
        out.push(alertBox("bad", "<b>فشلت المزامنة:</b> " + esc(fb.error) + " " + (wait ? "بقي " + wait + " سجل على هذا الجهاز فقط." : "") + " عملك محفوظ هنا.", fb.user ? "sync-now" : "sync-in", fb.user ? "مزامنة الآن" : "الدخول بحساب Google"));
    }
    const stale = staleCloses(), canClose = can("close");
    if (stale.length) out.push(alertBox("warn", "<b>نتائج غير معتمدة:</b> تغيّرت نتائج أيام مقفلة بعد إقفالها (" + stale.map(fmtDay).join("، ") + ").", canClose ? "reapprove" : "", "إعادة الاعتماد"));
    const reopened = byType("close").filter(function (c) { return c.status === "reopened"; }).map(function (c) { return c.day; }).sort();
    if (reopened.length) out.push(alertBox("warn", "<b>أيام معاد فتحها</b> بانتظار إعادة الإقفال: " + reopened.map(fmtDay).join("، ") + ".", canClose ? "reclose" : "", "إعادة الإقفال", reopened[0]));
    RETIRED.filter(function (k) { return !isGone(k); }).forEach(function (k) {
        out.push(alertBox("warn", "<b>أُلغيت عملة " + esc(curName(k)) + ":</b> بقي منها في الصندوق " + fmtCur(ST.curs[k].qty, k) + ". سلّمها في عملية صرافة أو صفّرها، فتختفي من كل الشاشات.", mgr ? "cash-zero" : "", "فتح التصفير", k));
    });
    const missing = curs(S).filter(function (c) { return !ST.refs[c.code]; });
    if (missing.length) out.push(alertBox("warn", "<b>لا يوجد سعر مرجعي</b> لـ " + missing.map(function (c) { return esc(c.name); }).join("، ") + ". أدخل أسعار زوجها مع الدولار.", can("rates") ? "rates" : "", "إدخال الأسعار"));
    const rc = E.checkRates(uiS(S), S.rates, null);
    if (rc.errors.length || rc.warnings.length) out.push(alertBox(rc.errors.length ? "bad" : "warn", "<b>أسعار تحتاج مراجعة:</b>" + (rc.errors.length ? " الشراء ليس أقل من البيع في " + rc.errors.map(function (x) { return esc(x.pair); }).join("، ") + "." : "") + rateIssuesHTML(rc.warnings, S), can("rates") ? "rates" : "", "مراجعة الأسعار"));
    const past = unclosedDays(E.addDays(clockDay(), -1)).filter(function (d) { return !closeOf(d); });
    if (past.length && S.closeMode === "manual") out.push(alertBox("warn", "<b>أيام سابقة غير مقفلة:</b> " + (past.length > 3 ? past.length + " يوماً، من " + fmtDay(past[0]) + " إلى " + fmtDay(past[past.length - 1]) : past.map(fmtDay).join("، ")) + ".", canClose ? "close-past" : "", "إقفالها الآن", past[past.length - 1]));
    const old = staleBackup();
    if (old) out.push(alertBox("warn", old.last ? "<b>آخر نسخة احتياطية قديمة:</b> قبل " + old.days + " يوماً من هذا الجهاز." : "<b>لا توجد نسخة احتياطية</b> من هذا الجهاز بعد " + old.days + " يوماً من العمل.", "backup", "تنزيل نسخة الآن"));
    return out.join("");
}
async function runFix(fix, arg) {
    if (fix === "cash-add" || fix === "cash-zero") { ui.cashTab = fix === "cash-add" ? "add" : "zero"; ui.cbCur = arg; go("cashbox"); return; }
    if (fix === "log-cur") { ui.logFilter = { cur: arg }; go("log"); return; }
    if (fix === "opening-cost") { editCostFlow("opening:" + arg); return; }
    if (fix === "rates") { go("rates"); return; }
    if (fix === "backup") { downloadBackup(); render(); return; }
    if (fix === "sync-now") { syncAction("now"); return; }
    if (fix === "sync-in") { syncAction("signin"); return; }
    if (fix === "reapprove" || fix === "reclose") {
        if (ui.section !== "close") go("close");
        const b = $(fix === "reclose" ? '[data-reclose="' + arg + '"]' : '[data-act="reapprove"]');
        if (b) b.click();
        return;
    }
    if (fix === "close-past") {
        const list = unclosedDays(arg);
        const ok = await confirmBox("إقفال الأيام السابقة", "<p>ستُقفل بالترتيب وتُرحَّل أرباحها:</p><ul class=\"issues\">" + list.map(function (d) {
            const a = ST.days[d] || E.emptyDay(d);
            return "<li>" + fmtDay(d) + " — " + a.count + " عملية، الصافي <b>" + moneyBoth(E.realized(a), a.sypEquivalent) + "</b></li>";
        }).join("") + "</ul>", "إقفال " + (list.length > 1 ? list.length + " أيام" : "اليوم"), "save", "lock");
        if (!ok) return;
        try { const n = await closeUpTo(arg, false); toast("أُقفل " + n + " يوم حتى " + fmtDay(arg) + " ورُحّلت الأرباح.", "ok"); render(); }
        catch (er) { toast(failText(er), "bad"); }
    }
}
document.addEventListener("click", function (e) {
    const b = e.target.closest("[data-fix]");
    if (b) runFix(b.dataset.fix, b.dataset.arg);
});

/* =========================================================
   الإعداد الأول: العملات ← الأسعار ← الصندوق الافتتاحي
   ========================================================= */
let setupDraft = null;
function renderSetup(main) {
    if (!can("settings")) {
        main.innerHTML = pageHead("بانتظار إعداد الصندوق", "") + '<div class="alert info">لم يُعدّ الصندوق الافتتاحي بعد. يجب أن يدخل المدير لإعداده (أو تفعيل المزامنة لجلب البيانات من جهاز آخر).</div>';
        return;
    }
    if (!setupDraft) {
        const s = clone(settingsRec());
        s.currencies = s.currencies.filter(function (c) { return !isGone(c.code); });
        setupDraft = { step: 1, currencies: s.currencies, rates: clone(S.rates || {}), opening: {} };
        s.currencies.forEach(function (c) { setupDraft.opening[c.code] = { qty: "", rate: c.code === "USD" ? "1" : "" }; });
    }
    const d = setupDraft;
    const steps = ["العملات", "أسعار الشراء والبيع", "الصندوق الافتتاحي"];
    let html = '<div class="setup">' + pageHead("إعداد الصندوق الافتتاحي", "خطوة " + d.step + " من 3 — يمكن تعديل هذه البيانات لاحقاً قبل أول عملية فقط.") +
        '<div class="steps">' + steps.map(function (t, i) { return '<span class="' + (i + 1 === d.step ? "on" : "") + '">' + (i + 1) + ". " + t + "</span>"; }).join("") + "</div>";

    if (d.step === 1) {
        html += '<div class="card"><h3>العملات</h3><p class="muted small">العملة الرسمية في العرض: الليرة السورية الجديدة، ثم الدولار، ثم الليرة التركية. الدولار هو عملة القياس المحاسبي للأرباح ولا يمكن تعطيله.</p>' +
            '<div class="table-wrap"><table><thead><tr><th>مفعّلة</th><th>الاسم</th><th>الرمز (Code)</th><th>العلامة</th><th>المنازل العشرية</th><th>القوة في التسعير</th></tr></thead><tbody>' +
            d.currencies.map(function (c, i) {
                const fixed = c.code === "USD" || c.code === "SYP";
                return "<tr><td><input type=\"checkbox\" data-c=\"enabled\" data-i=\"" + i + "\"" + (c.enabled ? " checked" : "") + (fixed ? " disabled" : "") + ' style="width:22px;min-height:22px"></td>' +
                    '<td><input data-c="name" aria-label="اسم العملة" data-i="' + i + '" value="' + esc(c.name) + '"></td>' +
                    '<td><input data-c="code" aria-label="رمز العملة" data-i="' + i + '" value="' + esc(c.code) + '"' + (fixed ? " readonly" : "") + ' maxlength="5" style="width:90px"></td>' +
                    '<td><input data-c="symbol" aria-label="علامة العملة" data-i="' + i + '" value="' + esc(c.symbol) + '" style="width:80px"></td>' +
                    '<td><input data-c="decimals" aria-label="المنازل العشرية" data-i="' + i + '" value="' + esc(c.decimals) + '" class="num-in" style="width:70px"></td>' +
                    '<td><input data-c="strength" aria-label="القوة في التسعير" data-i="' + i + '" value="' + esc(c.strength) + '" class="num-in" style="width:70px"></td></tr>';
            }).join("") + "</tbody></table></div>" +
            '<p class="muted small">«القوة في التسعير» تحدد اتجاه السعر: العملة الأقوى تكون أساس الزوج (مثلاً 1 دولار = 112 ليرة).</p></div>' +
            '<div class="row"><button class="btn primary big" data-act="s-next">التالي</button><span class="spacer"></span>' +
            '<button class="btn" data-act="s-sync">لدي بيانات على جهاز آخر (المزامنة)</button><button class="btn danger" data-act="s-restore"><i class="ti ti-restore" aria-hidden="true"></i>استعادة نسخة احتياطية</button></div>';
    } else if (d.step === 2) {
        const tmp = Object.assign({}, S, { currencies: d.currencies });
        html += '<div class="card"><h3>أسعار الشراء والبيع</h3><p class="muted small">سعر الشراء: حين يستلم الصراف العملة الأساس من الزبون. سعر البيع: حين يسلّمها. أسعار أزواج الدولار مطلوبة لأنها تحدد سعر التقييم المرجعي.</p>' +
            ratesTable(uiPairs(tmp), d.rates, tmp, true) + "</div>" +
            '<div class="row"><button class="btn" data-act="s-back">السابق</button><button class="btn primary big" data-act="s-next">التالي</button></div>';
    } else {
        const tmp = Object.assign({}, S, { currencies: d.currencies, rates: d.rates });
        const refs = E.refRates(tmp);
        html += '<div class="card"><h3>الرصيد الافتتاحي وتكلفته</h3><p class="muted small">أدخل الرصيد الموجود فعلاً لكل عملة وتكلفته (بالسعر الذي اشتريته به). يمكن إدخال صفر. تكلفة الدولار = 1 دائماً.</p>' +
            '<div class="table-wrap"><table><thead><tr><th>العملة</th><th>الرصيد الافتتاحي</th><th>متوسط التكلفة</th><th>تكلفة الوحدة بالدولار</th><th>القيمة الإجمالية بالدولار</th></tr></thead><tbody>' +
            curs(tmp).map(function (c) {
                const o = d.opening[c.code] || (d.opening[c.code] = { qty: "", rate: "" });
                const orient = E.pairOf(tmp, "USD", c.code).base === "USD" ? c.symbol + " لكل 1 $" : "$ لكل 1 " + c.symbol;
                const suggest = refs[c.code] ? (E.pairOf(tmp, "USD", c.code).base === "USD" ? refs[c.code] : E.ONE.div(refs[c.code])) : null;
                return "<tr><td><b>" + esc(c.name) + "</b> <span class=\"muted\">" + esc(c.code) + "</span></td>" +
                    '<td><input class="num-in" inputmode="decimal" data-o="qty" data-cur="' + c.code + '" aria-label="رصيد ' + esc(c.name) + '" value="' + esc(o.qty) + '" placeholder="0"></td>' +
                    "<td>" + (c.code === "USD" ? "1" : '<input class="num-in" inputmode="decimal" data-o="rate" data-cur="' + c.code + '" aria-label="تكلفة ' + esc(c.name) + '" value="' + esc(o.rate) + '" placeholder="' + (suggest ? fmtTrim(suggest, 4) : "") + '"><span class="hint muted small">' + esc(orient) + "</span>") + "</td>" +
                    '<td class="num" data-unit="' + c.code + '"></td><td class="num" data-total="' + c.code + '"></td></tr>';
            }).join("") + '<tr class="total"><td colspan="4">إجمالي قيمة الصندوق الافتتاحي</td><td class="num" id="openTotal"></td></tr></tbody></table></div>' +
            '<p class="error-text" id="setupErr"></p></div>' +
            '<div class="row"><button class="btn" data-act="s-back">السابق</button><button class="btn success big" data-act="s-save"><i class="ti ti-device-floppy" aria-hidden="true"></i>حفظ وبدء العمل</button></div>';
    }
    html += "</div>";
    main.innerHTML = html;

    $$("[data-c]", main).forEach(function (el) {
        el.addEventListener("input", function () {
            const c = d.currencies[Number(el.dataset.i)], k = el.dataset.c;
            if (k === "enabled") c.enabled = el.checked;
            else if (k === "decimals" || k === "strength") c[k] = wholeNumber(el.value);
            else if (k === "code") c.code = el.value.trim().toUpperCase();
            else c[k] = el.value;
        });
        el.addEventListener("change", function () { el.dispatchEvent(new Event("input")); });
    });
    bindRateInputs(main, d.rates);
    function calcOpening() {
        const tmp = Object.assign({}, S, { currencies: d.currencies, rates: d.rates });
        let total = E.ZERO;
        curs(tmp).forEach(function (c) {
            const o = d.opening[c.code];
            const q = E.parse(o.qty) || E.ZERO;
            let unit = null;
            if (c.code === "USD") unit = E.ONE;
            else {
                const r = E.parse(o.rate || ($('[data-o="rate"][data-cur="' + c.code + '"]', main) || {}).placeholder);
                if (r && r.gt(0)) unit = E.pairOf(tmp, "USD", c.code).base === "USD" ? E.ONE.div(r) : r;
            }
            const uEl = $('[data-unit="' + c.code + '"]', main), tEl = $('[data-total="' + c.code + '"]', main);
            if (uEl) uEl.textContent = unit ? fmtTrim(unit, 8) : "—";
            if (tEl) tEl.textContent = unit ? fmt(q.times(unit), 2) + " $" : "—";
            if (unit) total = total.plus(q.times(unit));
        });
        const t = $("#openTotal", main);
        if (t) t.textContent = fmt(total, 2) + " $";
    }
    $$("[data-o]", main).forEach(function (el) {
        el.addEventListener("input", function () { d.opening[el.dataset.cur][el.dataset.o] = el.value; calcOpening(); });
    });
    if (d.step === 3) calcOpening();

    main.onclick = async function (e) {
        const b = e.target.closest("[data-act]");
        if (!b) return;
        const act = b.dataset.act;
        if (act === "s-sync") { openSettings("sync"); return; }
        if (act === "s-restore") { pickRestoreFile(); return; }
        if (act === "s-back") { d.step--; render(); return; }
        if (act === "s-next") {
            if (d.step === 1) {
                const codes = {};
                for (const c of d.currencies) {
                    if (!/^[A-Z]{2,5}$/.test(c.code)) { toast("رمز العملة يجب أن يكون من 2 إلى 5 أحرف إنجليزية: " + esc(c.code || "فارغ"), "bad"); return; }
                    if (codes[c.code]) { toast("رمز العملة مكرر: " + esc(c.code), "bad"); return; }
                    codes[c.code] = 1;
                    if (!c.name.trim()) { toast("اسم العملة مطلوب", "bad"); return; }
                    if (!(c.decimals >= 0 && c.decimals <= 8)) { toast("المنازل العشرية لـ " + esc(c.name) + ": عدد صحيح بين 0 و8", "bad"); return; }
                    if (!(c.strength >= 0)) { toast("القوة في التسعير لـ " + esc(c.name) + ": عدد صحيح", "bad"); return; }
                }
            }
            if (d.step === 2) {
                const tmp = Object.assign({}, S, { currencies: d.currencies, rates: d.rates });
                const err = validateRates(tmp, d.rates, true);
                if (err) { toast(err, "bad"); return; }
                if (!(await confirmRates(tmp, d.rates, null))) return;
            }
            d.step++; render(); return;
        }
        if (act === "s-save") {
            const tmp = Object.assign({}, S, { currencies: d.currencies, rates: d.rates });
            const balances = {};
            let costWarn = "";
            for (const c of curs(tmp)) {
                const o = d.opening[c.code];
                const q = o.qty === "" ? E.ZERO : E.parse(o.qty);
                if (q === null) { $("#setupErr").textContent = "رصيد غير صالح لـ " + c.name; return; }
                if (q.lt(0)) { $("#setupErr").textContent = "لا يجوز إدخال رصيد سالب (" + c.name + ")"; return; }
                if (q.decimalPlaces() > c.decimals) { $("#setupErr").textContent = "عدد المنازل العشرية لرصيد " + c.name + " أكبر من المسموح (" + c.decimals + ")."; return; }
                let unit = E.ONE;
                if (c.code !== "USD") {
                    const ph = ($('[data-o="rate"][data-cur="' + c.code + '"]', main) || {}).placeholder;
                    const r = E.parse(o.rate || ph);
                    if (q.gt(0) && (!r || r.lte(0))) { $("#setupErr").textContent = "أدخل تكلفة صحيحة لرصيد " + c.name; return; }
                    unit = r && r.gt(0) ? (E.pairOf(tmp, "USD", c.code).base === "USD" ? E.ONE.div(r) : r) : E.ZERO;
                    if (q.gt(0)) costWarn += costIssueHTML(tmp, c.code, unit);
                }
                balances[c.code] = { qty: q.toFixed(), unitCost: unit.toFixed() };
            }
            const ok = await confirmBox("حفظ الإعداد الافتتاحي", "سيُحفظ الصندوق الافتتاحي والأسعار. يمكن تعديلها لاحقاً من الإعدادات قبل أول عملية فقط." + costWarn, costWarn ? "التكلفة صحيحة، احفظ" : "حفظ وبدء العمل", "save", "device-floppy");
            if (!ok) return;
            try {
                const set = clone(settingsRec());
                set.currencies = d.currencies;
                const changes = [set].concat(rateRecords(d.rates, tmp));
                changes.push({ id: "opening", type: "opening", day: "", at: nowISO(), balances: balances, refRates: E.refRatesToStrings(E.refRates(tmp)) });
                await commit(changes, { check: function (next, st, s2, prev) { const o = prev.get("opening"); return o && !o.deleted ? "وصل صندوق افتتاحي من جهاز أو تبويب آخر. أعد فتح الصفحة لاستعماله." : null; } });
                setupDraft = null;
                toast("تم إعداد الصندوق. يمكنك البدء بالعمليات.", "ok");
                go("dashboard");
                enforcePassword();
            } catch (err) { $("#setupErr").textContent = failMsg(err); }
        }
    };
}

/* =========================================================
   لوحة التحكم
   ========================================================= */
function sumDays(filterFn) {
    const t = E.emptyDay("");
    Object.keys(ST.days).forEach(function (k) {
        if (!filterFn(k)) return;
        E.addDay(t, ST.days[k]);
    });
    return t;
}
/* رسم الصندوق: ارتفاع كل عمود = حصة العملة من القيمة الدفترية */
function vaultArt() {
    const list = curs(S).slice(0, 4).map(function (c) { const x = ST.curs[c.code]; return { c: c, v: x && x.book.gt(0) ? x.book : E.ZERO }; });
    const total = list.reduce(function (t, x) { return t.plus(x.v); }, E.ZERO);
    const shares = list.map(function (x) { return { code: x.c.code, name: x.c.name, sym: x.c.code === "SYP" ? "ل.س" : x.c.symbol || x.c.code, pct: total.gt(0) ? numOut(x.v.div(total).times(100), 0) : 0 }; });
    return SXArt.vault(shares, "توزيع قيمة الصندوق: " + shares.map(function (x) { return x.name + " " + x.pct + "%"; }).join("، ")) +
        '<ul class="shares">' + shares.map(function (x) { return '<li class="t-' + esc(x.code) + '"><i></i>' + esc(x.code) + ' <b class="num">' + x.pct + "%</b></li>"; }).join("") + "</ul>";
}
function curCard(c) {
    const st = ST.curs[c.code] || { qty: E.ZERO, book: E.ZERO, nonCash: E.ZERO };
    const avg = st.qty.gt(0) ? st.book.div(st.qty) : null;
    const cash = E.cashOf(st);
    return '<div class="kpi cur-card t-' + esc(c.code) + (cash.lt(0) ? " negative" : "") + '"><span class="code">' + esc(c.code) + '</span><div class="label">' + esc(c.name) + deltaTag(c.code) + "</div>" +
        '<div class="value ' + (cash.lt(0) ? "neg" : "") + '">' + fmtCur(cash, c.code) + "</div>" +
        (st.nonCash.isZero() ? "" : '<div class="sub">+ رصيد غير نقدي: ' + fmtCur(st.nonCash, c.code) + "</div>") +
        (c.code === S.base ? "" : '<div class="sub">التكلفة: ' + (avg ? esc(fmtCostRate(avg, c.code)) : "—") + "</div>") +
        (c.code === S.base ? "" : '<div class="sub">القيمة: ' + fmtUSD(st.book) + "</div>") + "</div>";
}
function barChart(items, opts) {
    opts = opts || {};
    const small = window.innerWidth <= 640;
    const W = small ? 340 : 640, H = small ? 180 : 200, pad = 26, n = Math.max(items.length, 1);
    const series = opts.series || [{ key: "value", color: null }];
    let max = 0, min = 0;
    items.forEach(function (it) { series.forEach(function (s) { max = Math.max(max, it[s.key] || 0); min = Math.min(min, it[s.key] || 0); }); });
    if (max === min) max = min + 1;
    const span = max - min, plotH = H - pad * 2;
    const y = function (v) { return pad + (max - v) / span * plotH; };
    const bw = (W - pad * 2) / n;
    let svg = '<svg class="chart" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(opts.title || "رسم بياني") + '">';
    svg += '<line class="axis" x1="' + pad + '" x2="' + (W - pad) + '" y1="' + y(0) + '" y2="' + y(0) + '"/>';
    items.forEach(function (it, i) {
        const x0 = W - pad - (i + 1) * bw; /* من اليمين لليسار */
        const inner = bw * 0.7 / series.length;
        series.forEach(function (s, j) {
            const v = it[s.key] || 0;
            const color = s.color || (v >= 0 ? "var(--success)" : "var(--danger)");
            const top = Math.min(y(v), y(0)), h = Math.max(Math.abs(y(v) - y(0)), v ? 1 : 0);
            svg += '<rect x="' + (x0 + bw * 0.15 + j * inner).toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + inner.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="2" fill="' + color + '"><title>' + esc(it.label + ": " + (opts.fmt ? opts.fmt(v) : v)) + "</title></rect>";
        });
        if (n <= 16 || i % Math.ceil(n / 12) === 0) svg += '<text x="' + (x0 + bw / 2).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(it.short || it.label) + "</text>";
    });
    svg += '<text x="2" y="14">' + esc(opts.fmt ? opts.fmt(max) : max) + "</text>";
    if (min < 0) svg += '<text x="2" y="' + (H - pad) + '">' + esc(opts.fmt ? opts.fmt(min) : min) + "</text>";
    return svg + "</svg>";
}
function renderDashboard(main) {
    const today = openDay();
    const a = ST.days[today] || E.emptyDay(today);
    const all = sumDays(function () { return true; });
    const exOps = byType("exchange").sort(E.sortLedger);
    const last = exOps[exOps.length - 1];
    let topPair = "—", topN = 0;
    Object.keys(all.pairs).forEach(function (p) { if (all.pairs[p] > topN) { topN = all.pairs[p]; topPair = p; } });
    const unreal = E.unrealized(ST, S);
    const withdrawn = all.withdrawals;
    const available = E.withdrawable(all);
    const net = E.realized(a);
    const month = sumDays(function (k) { return k.slice(0, 7) === today.slice(0, 7); });
    const lastUpdate = Array.from(records.values()).reduce(function (m, r) { return r.updatedAt > m ? r.updatedAt : m; }, "");

    /* بيانات الرسوم */
    const days30 = [];
    for (let i = 0; i < 30; i++) {
        const d = E.addDays(today, -i), x = ST.days[d];
        days30.push({ label: fmtDay(d), short: d.slice(8), value: x ? numOut(E.realized(x)) : 0, profit: x ? numOut(x.profit) : 0, loss: x ? numOut(x.loss) : 0 });
    }
    const months = [];
    for (let i = 0; i < 12; i++) {
        const dt = new Date(today.slice(0, 7) + "-01T00:00:00Z");
        dt.setUTCMonth(dt.getUTCMonth() - i);
        const ym = dt.toISOString().slice(0, 7);
        const m = sumDays(function (k) { return k.slice(0, 7) === ym; });
        months.push({ label: monthName(ym), short: ym.slice(5), value: numOut(E.realized(m)) });
    }
    const curCounts = curs(S).map(function (c) { return { label: c.name, short: c.code, value: all.curCount[c.code] || 0 }; });
    const fmtUsd = function (v) { return fmt(v, 2) + " $"; };

    const chip = function (label, val, c) { return '<span class="hero-chip ' + (c || "") + '"><small>' + label + "</small><b>" + val + "</b></span>"; };
    const quick = function (sec, sub) { return '<button type="button" class="quick s-' + sec + '" data-go="' + sec + '"><span class="l-ic"><i class="ti ti-' + SECTION_ICONS[sec] + '"></i></span><span class="l-txt"><b>' + SECTION_NAMES[sec] + "</b><small>" + sub + "</small></span></button>"; };
    /* ترتيب الأولويات: ربح اليوم والأرصدة ← ما يحتاج إجراءً ← الأرباح ← الاختصارات ← الرسوم */
    main.innerHTML = '<div class="bento"><section class="hero"><div class="hero-text"><div class="hero-top"><h2>صافي أرباح اليوم</h2><span class="hero-day">' + fmtDay(today) + "</span></div>" +
        '<div class="hero-value ' + cls(net) + '">' + (dispRate() ? fmtCur(a.sypEquivalent, S.display) : fmtUSD(net)) + "</div>" +
        (dispRate() ? '<div class="hero-sub">' + fmtUSD(net) + "</div>" : "") +
        '<div class="hero-chips">' + chip("أرباح", fmtUSD(a.profit), "pos") + chip("خسائر", fmtUSD(a.loss), "neg") + (a.income.isZero() ? "" : chip("رسوم وإضافات", fmtUSD(a.income), "pos")) + chip("العمليات", a.count) + "</div>" +
        (can("exchange") ? '<button class="btn hero-cta big" data-go="exchange"><i class="ti ti-arrows-exchange"></i>عملية صرافة جديدة</button>' : "") + '</div><div class="hero-art">' + vaultArt() + "</div></section>" +
        '<section class="bal-col" aria-label="أرصدة الصندوق"><h3 class="sec-title">أرصدة الصندوق</h3>' + curs(S).map(curCard).join("") + "</section></div>" +
        '<div class="alerts" id="alerts">' + globalAlerts() + "</div>" +
        '<h3 class="sec-title">الأرباح</h3><div class="grid g4 keep2 dash">' +
        '<div class="kpi gold"><div class="label">المتاح للسحب</div><div class="value">' + money(available) + '</div><div class="sub">سُحب ' + fmtUSD(withdrawn) + "</div></div>" +
        '<div class="kpi profit"><div class="label">هذا الشهر</div><div class="value">' + moneyBoth(E.realized(month), month.sypEquivalent) + '</div><div class="sub">' + month.count + " عملية</div></div>" +
        '<div class="kpi profit"><div class="label">الإجمالي التراكمي</div><div class="value">' + moneyBoth(E.realized(all), all.sypEquivalent) + '</div><div class="sub">' + all.count + " عملية</div></div>" +
        '<div class="kpi info"><div class="label">غير محققة</div><div class="value">' + money(unreal.total, marketRate()) + '</div><div class="sub">بالسعر المرجعي، ليست ربحاً</div></div></div>' +
        '<h3 class="sec-title">اختصارات</h3><div class="quicks">' + quick("rates", "الشراء والبيع") + quick("count", "الفعلي مقابل المسجل") + quick("close", "ترحيل النتيجة") + quick("reports", "طباعة وExcel") + "</div>" +
        (last ? '<div class="card last-op"><span class="l-ic s-log"><i class="ti ti-history"></i></span><div><small>آخر عملية <span class="ltr">' + esc(last.no) + "</span> · " + esc(fmtDateTime(last.at)) + "</small><b>استلام " + fmtCur(last.inAmt, last.inCur) + " · تسليم " + fmtCur(last.outAmt, last.outCur) + "</b></div></div>" : "") +
        '<div class="card" id="actCard">' + activityHTML() + "</div>" +
        '<details class="card" id="dashMore"' + (ui.dashMore ? " open" : "") + '><summary><i class="ti ti-chart-bar"></i>رسوم وإحصائيات إضافية</summary><div class="grid g2" style="margin-top:16px">' +
        '<div><h4>الأرباح الشهرية (آخر 12 شهراً)</h4>' + barChart(months, { fmt: fmtUsd, title: "الأرباح الشهرية" }) + "</div>" +
        '<div><h4>الأرباح والخسائر (آخر 14 يوماً)</h4>' + barChart(days30.slice(0, 14), { fmt: fmtUsd, title: "الأرباح والخسائر", series: [{ key: "profit", color: "var(--success)" }, { key: "loss", color: "var(--danger)" }] }) +
        '<div class="legend"><span><i style="background:var(--success)"></i>أرباح</span><span><i style="background:var(--danger)"></i>خسائر</span></div></div>' +
        '<div><h4>عدد العمليات حسب العملات</h4>' + barChart(curCounts, { title: "العمليات حسب العملات", series: [{ key: "value", color: "var(--accent)" }] }) + "</div>" +
        '<div class="kv" style="align-content:start"><div>أكثر زوج تداولاً</div><div><b class="ltr">' + esc(topPair) + "</b>" + (topN ? " (" + topN + " عملية)" : "") + "</div><div>آخر تحديث</div><div>" + esc(fmtDateTime(lastUpdate)) + "</div></div></div></details>";
    bindActivity($("#actCard"));
    $("#dashMore").addEventListener("toggle", function (e) { ui.dashMore = e.target.open; });
    main.onclick = function (e) { const b = e.target.closest("[data-go]"); if (b) go(b.dataset.go); };
}

/* =========================================================
   صفحة «المزيد» (بأسلوب تطبيق «طاقتي»)
   بطاقات قائمة ملونة تفتح بقية الأقسام، وبطاقة المستخدم في الأعلى.
   ========================================================= */
/* عدد ما يحتاج انتباهاً داخل «المزيد» (يظهر شارةً على التبويب) */
function moreAlerts() {
    if (!ST || !S) return 0;
    let n = 0;
    if (staleCloses().length) n++;
    if (byType("close").some(function (c) { return c.status === "reopened"; })) n++;
    if (unclosedDays(E.addDays(clockDay(), -1)).length) n++;
    if (syncMeta.enabled && fb.error) n++;
    return n;
}
function listCards(items) {
    return '<div class="lcards">' + items.map(function (it) {
        return '<button type="button" class="lcard" ' + (it.sec ? 'data-sec="' + it.sec + '"' : 'data-act="' + it.act + '"') + ">" +
            '<span class="l-ic s-' + (it.sec || it.act) + '"><i class="ti ti-' + it.icon + '"></i></span>' +
            '<span class="l-txt"><b>' + esc(it.title) + "</b><small>" + esc(it.sub || "") + "</small></span>" +
            (it.badge ? '<span class="l-badge">' + esc(it.badge) + "</span>" : "") +
            '<span class="l-go"><i class="ti ti-chevron-left"></i></span></button>';
    }).join("") + "</div>";
}
function renderMore(main) {
    const today = openDay();
    const a = ST.days[today] || E.emptyDay(today);
    const pendingDays = unclosedDays(E.addDays(clockDay(), -1));
    const stale = staleCloses();
    const closedCount = byType("close").filter(function (c) { return c.status === "closed"; }).length;
    const pending = Object.keys(syncMeta.dirty || {}).length;
    const syncSub = !syncMeta.enabled ? "غير مفعّلة — البيانات على هذا الجهاز فقط" :
        fb.error ? fb.error : fb.status === "online" ? (pending ? "بانتظار رفع " + pending + " سجل" : "متزامن مع الأجهزة الأخرى") : "بانتظار دخول Google";
    const lastRate = byType("rate").reduce(function (m, r) { return r.updatedAt > m ? r.updatedAt : m; }, "");
    const dark = document.documentElement.getAttribute("data-theme") === "dark";
    const hasOpen = hasOpening();
    const items = [
        { sec: "rates", title: "أسعار الصرف", sub: lastRate ? "آخر تعديل " + fmtDateTime(lastRate) : "أسعار الشراء والبيع لكل زوج", icon: "chart-candle" },
        { sec: "pnl", title: "الأرباح والخسائر", sub: "صافي اليوم: " + moneyBothText(E.realized(a), a.sypEquivalent), icon: "trending-up" },
        { sec: "close", title: "إقفال اليوم", sub: "اليوم المفتوح " + fmtDay(today) + " · ترحيل الأرباح", icon: "lock", badge: stale.length ? "إعادة اعتماد" : (pendingDays.length ? pendingDays.length + " غير مقفل" : "") },
        { sec: "register", title: "سجل الأرباح المرحّلة", sub: closedCount ? closedCount + " يوماً مقفلاً · الإجمالي الشهري والسنوي" : "نتائج الأيام المقفلة", icon: "notebook" },
        { sec: "withdraw", title: "سحب الأرباح", sub: "السحوبات والأرباح المتبقية", icon: "moneybag" },
        { sec: "costs", title: "التكلفة والتسويات", sub: "متوسط التكلفة · تعديل تكلفة سابقة · تسويات", icon: "scale" },
        { sec: "count", title: "جرد ومطابقة الصندوق", sub: "اختياري · مقارنة الفعلي بالمسجل", icon: "clipboard-check" },
        { sec: "pcount", title: "جرد الأرباح", sub: "الافتتاحي والنهائي بأسعار تحددها يدوياً · مستقل عن الحسابات", icon: "report-money" },
        { sec: "reports", title: "التقارير", sub: Object.keys(REPORTS).length + " تقريراً · طباعة و PDF و Excel", icon: "report-analytics" },
        { sec: "settings", title: "الإعدادات", sub: "العملات والمستخدمون والنسخ الاحتياطي", icon: "settings" },
        { act: "board", title: "لوحة أسعار للزبائن", sub: "شاشة كاملة للشراء والبيع · مشاركة كصورة", icon: "device-tv" },
        { act: "sync", title: "المزامنة بين الأجهزة", sub: syncSub, icon: "cloud", badge: syncMeta.enabled && fb.error ? "!" : "" },
        { act: "theme", title: dark ? "الوضع النهاري" : "الوضع الليلي", sub: dark ? "التبديل إلى الألوان الفاتحة" : "التبديل إلى الألوان الداكنة", icon: dark ? "sun" : "moon" }
    ].filter(function (it) { return hasOpen || it.sec === "settings" || (it.act && it.act !== "board"); });
    const groups = [["العمل اليومي", ["rates", "board", "close", "count", "pcount"]], ["الأرباح والتكلفة", ["pnl", "costs", "register", "withdraw", "reports"]], ["النظام", ["settings", "sync", "theme"]]];
    main.innerHTML = '<section class="dev-card">' +
        '<div class="dev-av"><i class="ti ti-user-shield"></i></div>' +
        "<div class=\"dev-txt\"><small>" + esc(ROLES[me.role] || me.role) + " · مسجّل الدخول</small><b>" + esc(me.name || me.username) + '</b><span class="ltr">' + esc(me.username) + "</span></div>" +
        '<button type="button" class="dev-more" data-act="pw" aria-label="تغيير كلمة المرور" title="تغيير كلمة المرور"><i class="ti ti-key"></i></button></section>' +
        '<div class="groups">' + groups.map(function (g) {
            const list = g[1].map(function (k) { return items.find(function (it) { return (it.sec || it.act) === k; }); }).filter(Boolean);
            return list.length ? '<section><h3 class="sec-title">' + g[0] + "</h3>" + listCards(list) + "</section>" : "";
        }).join("") + "</div>" +
        '<button type="button" class="btn big wide-btn" data-act="logout"><i class="ti ti-logout"></i>تسجيل الخروج</button>' +
        '<p class="foot">نظام الصرافة الذكي · الإصدار ' + APP_VERSION + " · رمز الجهاز " + esc(deviceCode()) + "</p>";
    main.onclick = async function (e) {
        const c = e.target.closest("[data-sec]");
        if (c) { go(c.dataset.sec); return; }
        const b = e.target.closest("[data-act]");
        if (!b) return;
        if (b.dataset.act === "theme") { toggleTheme(); renderMore(main); }
        if (b.dataset.act === "pw") changePassword(me.id);
        if (b.dataset.act === "board") openBoard();
        if (b.dataset.act === "sync") { openSettings("sync"); }
        if (b.dataset.act === "logout") { if (await confirmBox("تسجيل الخروج", "هل تريد تسجيل الخروج من هذا الجهاز؟ تبقى البيانات محفوظة.", "تسجيل الخروج", "edit", "logout")) logout(); }
    };
}

/* =========================================================
   أسعار الشراء والبيع
   ========================================================= */
function rateId(key) { return "rate-" + key.replace("/", "-"); }
function pairText(p, s) {
    const b = E.curInfo(s || S, p.base), q = E.curInfo(s || S, p.quote);
    return "1 " + (b ? b.name : p.base) + " = ؟ " + (q ? q.name : p.quote);
}
function ratesTable(pairs, rates, s, editable) {
    if (!pairs.length) return '<p class="empty">لا توجد أزواج (فعّل عملتين على الأقل).</p>';
    return '<div class="table-wrap"><table><thead><tr><th>الزوج</th><th>اتجاه التسعير</th><th>سعر الشراء</th><th>سعر البيع</th><th>الفرق</th><th>آخر تعديل</th></tr></thead><tbody>' +
        pairs.map(function (p) {
            const r = rates[p.key] || {};
            const b = E.parse(r.buy), sl = E.parse(r.sell);
            return "<tr><td class=\"ltr\"><b>" + esc(p.key) + "</b></td><td class=\"small muted\">" + esc(pairText(p, s)) + "</td>" +
                '<td><input class="num-in" inputmode="decimal" data-rate="' + esc(p.key) + '" data-side="buy" aria-label="سعر شراء ' + esc(p.key) + '" value="' + esc(r.buy || "") + '"' + (editable ? "" : " readonly") + ' style="min-width:110px"></td>' +
                '<td><input class="num-in" inputmode="decimal" data-rate="' + esc(p.key) + '" data-side="sell" aria-label="سعر بيع ' + esc(p.key) + '" value="' + esc(r.sell || "") + '"' + (editable ? "" : " readonly") + ' style="min-width:110px"></td>' +
                '<td class="num" data-spread="' + esc(p.key) + '">' + (b && sl ? fmtTrim(sl.minus(b), 6) : "—") + "</td>" +
                '<td class="small muted">' + (r.updatedAt ? esc(fmtDateTime(r.updatedAt)) + (r.by ? " — " + esc(r.by) : "") : "—") + "</td></tr>";
        }).join("") + "</tbody></table></div>";
}
function bindRateInputs(root, rates) {
    $$("[data-rate]", root).forEach(function (el) {
        el.addEventListener("input", function () {
            const k = el.dataset.rate;
            rates[k] = Object.assign({}, rates[k] || {}, { [el.dataset.side]: el.value.trim() });
            const b = E.parse(rates[k].buy), s = E.parse(rates[k].sell);
            const sp = $('[data-spread="' + k + '"]', root);
            if (sp) sp.textContent = b && s ? fmtTrim(s.minus(b), 6) : "—";
            el.classList.toggle("invalid", el.value.trim() !== "" && (!E.parse(el.value) || E.parse(el.value).lte(0)));
        });
    });
}
function validateRates(s, rates, requireUsd) {
    const pairs = uiPairs(s);
    for (const p of pairs) {
        const r = rates[p.key] || {};
        const any = (r.buy || "") !== "" || (r.sell || "") !== "";
        const usdPair = p.base === s.base || p.quote === s.base;
        if (!any && !(requireUsd && usdPair)) continue;
        const b = E.parse(r.buy), sl = E.parse(r.sell);
        if (!b || b.lte(0) || !sl || sl.lte(0)) return "أدخل سعري شراء وبيع موجبين للزوج " + p.key + (usdPair ? " (مطلوب للتقييم المرجعي)" : "");
    }
    return null;
}
function rateRecords(rates, s) {
    const out = [];
    uiPairs(s).forEach(function (p) {
        const r = rates[p.key];
        if (!r || !E.parse(r.buy) || !E.parse(r.sell)) return;
        const old = records.get(rateId(p.key));
        if (old && !old.deleted && E.dec(old.buy).eq(E.dec(r.buy)) && E.dec(old.sell).eq(E.dec(r.sell))) return;
        out.push({ id: rateId(p.key), type: "rate", pair: p.key, buy: E.dec(r.buy).toFixed(), sell: E.dec(r.sell).toFixed(), createdAt: old ? old.createdAt : undefined });
    });
    return out;
}
/* حفظ ما غيّره المستخدم فقط: سعر زوج آخر وصل من جهاز ثانٍ لا يعود لقيمته القديمة، والزوج نفسه ← تعارض */
function changedRates(draft, base, latest) {
    const same = function (a, b) { return !!a === !!b && (!a || (E.dec(a.buy).eq(E.dec(b.buy)) && E.dec(a.sell).eq(E.dec(b.sell)))); };
    const out = {};
    Object.keys(draft).forEach(function (k) {
        if (same(draft[k], base[k])) return;
        if (latest && !same(latest[k], base[k]) && !same(latest[k], draft[k])) throw new UserError("تغيّر سعر " + k + " من جهاز أو تبويب آخر بعد فتح هذه الصفحة. أعد فتح الأسعار وراجع السعر ثم احفظ.");
        out[k] = draft[k];
    });
    return out;
}
function renderRates(main) {
    const draft = clone(S.rates), base = clone(S.rates);
    const editable = can("rates");
    const refs = ST.refs;
    main.innerHTML = pageHead("أسعار الشراء والبيع", "تُستدعى تلقائياً عند اختيار العملات، ويمكن تعديل السعر داخل العملية دون تغيير السعر الافتراضي. العمليات المحفوظة تحتفظ بسعرها الفعلي.", '<button type="button" class="btn" data-act="board"><i class="ti ti-device-tv" aria-hidden="true"></i>لوحة للزبائن</button>') +
        '<div id="ratesIssues"></div><div class="card">' + ratesTable(uiPairs(S), draft, S, editable) +
        '<p class="muted small">الاتجاه: «1 أساس = س مقابل». إذا استلم الصراف العملة الأساس فهو يشتريها بسعر الشراء، وإذا سلّمها فهو يبيعها بسعر البيع.</p>' +
        (editable ? '<div class="row"><button class="btn success big" data-act="save-rates"><i class="ti ti-device-floppy" aria-hidden="true"></i>حفظ الأسعار</button><span class="muted small" id="ratesMsg"></span></div>' : '<div class="alert info">عرض فقط — تعديل الأسعار للمدير.</div>') + "</div>" +
        '<div class="card"><h3>أسعار التقييم المرجعية</h3><p class="muted small">تُستخدم لتقييم العملات بالدولار. أما تحويل الأرباح إلى الليرة فبمتوسط تكلفة الليرة، لا بهذه الأسعار. الافتراضي: منتصف سعري الشراء والبيع مع الدولار (يمكن تجاوزه من الإعدادات). يُحفظ السعر المرجعي مع كل عملية فلا تتغير نتائجها لاحقاً.</p>' +
        '<div class="table-wrap"><table><thead><tr><th>العملة</th><th>وحدات لكل 1 دولار</th><th>المصدر</th></tr></thead><tbody>' +
        curs(S).map(function (c) {
            const r = refs[c.code];
            const src = c.code === S.base ? "عملة القياس" : (E.parse((S.refOverride || {})[c.code]) ? "محدد يدوياً" : "منتصف الشراء والبيع");
            return "<tr><td>" + esc(c.name) + '</td><td class="num">' + (r ? fmtTrim(r, 6) : '<span class="neg">غير متوفر</span>') + "</td><td>" + src + "</td></tr>";
        }).join("") + "</tbody></table></div></div>" + priceLogCard();
    const bindLog = function () { $("#plBox").addEventListener("toggle", function (e) { ui.plOpen = e.target.open; }); };
    bindLog();
    bindRateInputs(main, draft);
    const saved = E.checkRates(uiS(S), S.rates, null);
    if (saved.warnings.length || saved.errors.length) $("#ratesIssues").innerHTML = '<div class="alert warn"><b>الأسعار المحفوظة تحتاج مراجعة:</b>' + (saved.errors.length ? " الشراء ليس أقل من البيع في " + saved.errors.map(function (x) { return esc(x.pair); }).join("، ") + "." : "") + rateIssuesHTML(saved.warnings, S) + "</div>";
    main.onclick = async function (e) {
        const pl = e.target.closest("[data-pl]");
        if (pl) { ui.plPair = pl.dataset.pl; ui.plOpen = true; $("#plBox").outerHTML = priceLogCard(); bindLog(); $('[data-pl="' + ui.plPair + '"]').focus(); return; }
        const b = e.target.closest("[data-act]");
        if (b && b.dataset.act === "board") { openBoard(); return; }
        if (!b || b.dataset.act !== "save-rates") return;
        const err = validateRates(S, draft, true);
        if (err) { toast(err, "bad"); return; }
        const changes = rateRecords(changedRates(draft, base), S);
        if (!changes.length) { toast("لا تغييرات للحفظ", "info"); return; }
        if (!(await confirmRates(S, draft, S.rates))) return;
        b.disabled = true;
        try { await commit(function (latest) { const ch = rateRecords(changedRates(draft, base, S.rates), S); return ch.concat(priceLogOf(ch, latest)); }, { validate: false }); toast("تم حفظ الأسعار (" + changes.length + " زوج)", "ok"); render(); }
        catch (er) { toast(failText(er), "bad"); b.disabled = false; }
    };
}

/* =========================================================
   عملية صرافة جديدة
   ========================================================= */
function nextNo(prefix, type) {
    const dev = deviceCode(), re = new RegExp("^" + (prefix || "") + dev + "-(\\d+)$");
    let max = 0;
    records.forEach(function (r) {
        if (r.type !== type) return;
        const m = re.exec(r.no || "");
        if (m) max = Math.max(max, Number(m[1]));
    });
    return (prefix || "") + dev + "-" + (max + 1);
}
function newExForm(keep) {
    const en = curs(S).map(function (c) { return c.code; });
    const inCur = keep && en.indexOf(keep.inCur) >= 0 ? keep.inCur : (en.indexOf("USD") >= 0 ? "USD" : en[0]);
    let outCur = keep && en.indexOf(keep.outCur) >= 0 ? keep.outCur : (en.indexOf(S.display) >= 0 ? S.display : en[1]);
    if (outCur === inCur) outCur = en.find(function (c) { return c !== inCur; });
    const f = { id: uid("x"), editId: null, inCur: inCur, outCur: outCur, inAmt: "", rate: "", outAmt: "", basis: "rate", costMethod: S.costMethod || "avg", manualRate: "", note: "", saving: false };
    const r = E.defaultRate(S, inCur, outCur);
    f.rate = r ? r.toFixed() : "";
    return f;
}
function exCalc(f) {
    /* حساب العملية الحالية مقابل الأرصدة الحالية (للمعاينة) */
    const inA = E.parse(f.inAmt), outA = E.parse(f.outAmt), rate = E.parse(f.rate);
    const res = { ok: false, inA: inA, outA: outA, rate: rate };
    const c = ST.curs[f.outCur] || { qty: E.ZERO, book: E.ZERO };
    let available = E.cashOf(c);
    if (f.editId) {
        const orig = records.get(f.editId);
        if (orig && orig.outCur === f.outCur) available = available.plus(E.dec(orig.outAmt));
        if (orig && orig.inCur === f.outCur) available = available.minus(E.dec(orig.inAmt));
    }
    res.available = available;
    /* تعديل عملية: المعاينة بأسعارها المرجعية المحفوظة ومتوسطها وقتها، كما سيُحفظ فعلاً */
    const orig0 = f.editId ? records.get(f.editId) : null, res0 = f.editId ? ST.results[f.editId] : null;
    const refs = orig0 && orig0.refRates ? E.opRefs(orig0, ST.refs) : ST.refs;
    res.refs = refs;
    const unit = f.outCur === S.base ? E.ONE : res0 && orig0.outCur === f.outCur ? res0.unitCostOut : (c.qty.gt(0) ? c.book.div(c.qty) : (c.lastAvg || (refs[f.outCur] ? E.ONE.div(refs[f.outCur]) : E.ZERO)));
    res.unit = unit;
    if (!inA || !outA || inA.lte(0) || outA.lte(0)) return res;
    const bookCost = outA.times(unit);
    const manualUnit = f.costMethod === "manual" && f.outCur !== S.base ? rateToUnitCost(f.manualRate, f.outCur) : null;
    const effCost = manualUnit ? outA.times(manualUnit) : bookCost;
    let valueIn;
    if (f.inCur === S.base) valueIn = inA;
    else if (S.valuation === "cost") valueIn = effCost;
    else valueIn = refs[f.inCur] ? inA.div(refs[f.inCur]) : effCost;
    const refIn = f.inCur === S.base ? E.ONE : refs[f.inCur], refOut = f.outCur === S.base ? E.ONE : refs[f.outCur];
    res.ok = true;
    res.bookCost = bookCost; res.effCost = effCost; res.valueIn = valueIn; res.manualUnit = manualUnit;
    res.profit = valueIn.minus(effCost);
    res.valuation = effCost.minus(bookCost);
    res.sypRate = E.opDisplayRate(S.display, f.inCur, f.outCur, inA, outA, valueIn, effCost, (res0 && res0.sypRate) || dispRate());
    res.margin = refIn && refOut ? inA.div(refIn).minus(outA.div(refOut)) : null;
    res.effRate = E.rateFromAmounts(S, f.inCur, f.outCur, inA, outA);
    res.overdraw = outA.gt(available);
    res.rateCheck = E.checkExchangeRate(S, f.inCur, f.outCur, res.effRate, refs);
    return res;
}
function renderExchange(main) {
    if (!ui.ex) ui.ex = newExForm();
    const f = ui.ex;
    const editing = !!f.editId;
    const orig = editing ? records.get(f.editId) : null;
    const p = E.pairOf(S, f.inCur, f.outCur);
    const no = editing ? orig.no : nextNo("", "exchange");
    const day = editing ? orig.day : openDay();
    const chips = '<div class="meta-chips"><span><i class="ti ti-hash"></i><b class="ltr">' + esc(no) + '</b></span><span><i class="ti ti-calendar"></i><b class="num">' + esc(fmtDay(day)) + '</b></span><span><i class="ti ti-clock"></i><b class="num" id="exClock">' + esc(editing ? fmtTime(orig.at) : fmtTime(nowISO())) + "</b></span></div>";
    /* أزواج سريعة في الترويسة على الشاشات الواسعة فقط: لا تزيد ارتفاع الصفحة */
    const quickPairs = '<div class="seg ex-pairs" role="group" aria-label="زوج العملات">' + uiPairs(S).slice(0, 9).map(function (x, i) {
        const on = x.key === p.key;
        return '<button type="button" data-pair="' + esc(x.key) + '" aria-pressed="' + on + '" class="' + (on ? "on" : "") + '"><span class="ltr">' + esc(x.key) + "</span> <kbd>Alt " + (i + 1) + "</kbd></button>";
    }).join("") + "</div>";
    main.innerHTML = pageHead(editing ? "تعديل العملية " + orig.no : "عملية صرافة جديدة", "", quickPairs + chips) +
        (editing ? '<div class="alert warn">أنت تعدّل عملية محفوظة. ستُحفظ نسختها السابقة في سجل التدقيق ويعاد احتساب الأرصدة والأرباح اللاحقة. <button class="btn sm" data-act="cancel-edit">إلغاء التعديل</button></div>' : "") +
        (!can("exchange") ? '<div class="alert info">حسابك للعرض فقط.</div>' : "") +
        '<div class="ex-layout"><div class="card ex-card">' +
        '<div class="ex-flow"><div class="ex-side in t-' + esc(f.inCur) + '"><label class="field"><span><i class="ti ti-arrow-down-left"></i>يستلم الصراف</span><select id="exInCur">' + curOptions(f.inCur, "in") + "</select></label>" +
        '<label class="amt"><span class="sr-only">المبلغ المستلم</span><input id="exInAmt" class="num-in big-in" inputmode="decimal" autocomplete="off" value="' + esc(f.inAmt) + '" placeholder="0"><b>' + esc(sym(f.inCur)) + "</b></label></div>" +
        '<button class="swap-btn" data-act="swap" title="تبديل الاتجاه (Alt+S)" aria-label="تبديل الاتجاه" aria-keyshortcuts="Alt+S"><i class="ti ti-arrows-exchange"></i></button>' +
        '<div class="ex-side out t-' + esc(f.outCur) + '"><label class="field"><span><i class="ti ti-arrow-up-right"></i>يسلّم الصراف</span><select id="exOutCur">' + curOptions(f.outCur) + "</select></label>" +
        '<label class="amt"><span class="sr-only">المبلغ الناتج</span><input id="exOutAmt" class="num-in big-in" inputmode="decimal" autocomplete="off" value="' + esc(f.outAmt) + '" placeholder="0"><b>' + esc(sym(f.outCur)) + "</b></label></div></div>" +
        '<label class="field rate-field"><span>سعر الصرف <span class="hint-in">(كم ' + esc(sym(p.quote)) + " لكل 1\u00a0" + esc(sym(p.base)) + ')</span></span><input id="exRate" class="num-in big-in" inputmode="decimal" autocomplete="off" value="' + esc(f.rate) + '"></label>' +
        '<div class="rate-line" id="exRateLine"></div><div id="exQuick" class="quick-profit" aria-live="polite"></div>' +
        /* زر الحفظ مباشرة بعد الربح المتوقع؛ والخيارات النادرة تحته حتى لا تدفعه خارج الشاشة */
        '<p class="error-text" id="exErr" role="alert"></p>' +
        '<div class="row ex-actions"><button class="btn success big" data-act="save"' + (can("exchange") ? "" : " disabled") + '><i class="ti ti-device-floppy" aria-hidden="true"></i>' + (editing ? "حفظ التعديل" : "حفظ العملية") + '</button>' +
        '<button class="btn big" data-act="reset"><i class="ti ti-eraser" aria-hidden="true"></i>مسح الخانات</button>' + (!editing && lastExchange() ? '<button type="button" class="btn big" data-act="repeat" title="عملتا آخر عملية واتجاهها، دون مبلغها" aria-keyshortcuts="Alt+R"><i class="ti ti-repeat" aria-hidden="true"></i>مثل الأخيرة <kbd>Alt R</kbd></button>' : "") + "</div>" +
        '<details class="fold" id="exMore"' + (ui.exMore || f.costMethod === "manual" || f.note ? " open" : "") + '><summary>خيارات إضافية <small>التكلفة اليدوية والملاحظات</small></summary><div class="grid g2" style="margin-top:12px">' +
        '<div class="field"><span>طريقة حساب التكلفة</span><div class="seg" id="exCost"><button data-cm="avg" class="' + (f.costMethod !== "manual" ? "on" : "") + '">المتوسط المرجح</button><button data-cm="manual" class="' + (f.costMethod === "manual" ? "on" : "") + '"' + (f.outCur === S.base ? " disabled" : "") + '>تكلفة يدوية</button></div></div>' +
        '<label class="field' + (f.costMethod === "manual" && f.outCur !== S.base ? "" : " hidden") + '" id="exManualWrap"><span>سعر التكلفة اليدوي (' + esc(f.outCur !== S.base ? costOrient(f.outCur).label : "") + ')</span><input id="exManual" class="num-in" inputmode="decimal" value="' + esc(f.manualRate) + '"><span class="hint">يُوثَّق الفرق عن المتوسط كتسوية تقييم منفصلة.</span></label></div>' +
        '<label class="field" style="margin-top:12px"><span>ملاحظات</span><input id="exNote" value="' + esc(f.note) + '" maxlength="300"></label><p class="muted small" style="margin-top:10px">آخر حقل تعدّله (السعر أو المبلغ الناتج) هو أساس الحساب.</p></details></div>' +
        '<div class="card preview" id="exSide"></div></div>';

    $("#exMore").addEventListener("toggle", function (e) { ui.exMore = e.target.open; });
    const inAmt = $("#exInAmt"), rateEl = $("#exRate"), outAmt = $("#exOutAmt");
    function recalcOut() {
        const o = E.computeOut(S, f.inCur, f.outCur, f.inAmt, f.rate);
        f.outAmt = o ? E.roundAmount(S, f.outCur, o).toFixed() : "";
        outAmt.value = f.outAmt;
    }
    function recalcRate() {
        const r = E.rateFromAmounts(S, f.inCur, f.outCur, f.inAmt, f.outAmt);
        f.rate = r ? r.toDecimalPlaces(8).toFixed() : f.rate;
        rateEl.value = f.rate;
    }
    inAmt.addEventListener("input", function () {
        f.inAmt = inAmt.value;
        if (f.basis === "out" && E.parse(f.outAmt)) recalcRate(); else recalcOut();
        exUpdatePreview();
    });
    rateEl.addEventListener("input", function () { f.rate = rateEl.value; f.basis = "rate"; recalcOut(); exUpdatePreview(); });
    outAmt.addEventListener("input", function () { f.outAmt = outAmt.value; f.basis = "out"; recalcRate(); exUpdatePreview(); });
    function changeCur(which, val) {
        const prevIn = f.inCur, prevOut = f.outCur;
        f[which] = val;
        if (f.inCur === f.outCur) { if (which === "inCur") f.outCur = prevIn; else f.inCur = prevOut; }
        const r = E.defaultRate(S, f.inCur, f.outCur);
        f.rate = r ? r.toFixed() : "";
        f.basis = "rate";
        if (f.outCur === S.base) f.costMethod = "avg";
        const o = E.computeOut(S, f.inCur, f.outCur, f.inAmt, f.rate);
        f.outAmt = o ? E.roundAmount(S, f.outCur, o).toFixed() : "";
        renderExchange(main);
        const el = $("#exInAmt"); if (el) el.focus();
    }
    $("#exInCur").addEventListener("change", function (e) { changeCur("inCur", e.target.value); });
    $("#exOutCur").addEventListener("change", function (e) { changeCur("outCur", e.target.value); });
    $("#exManual").addEventListener("input", function (e) { f.manualRate = e.target.value; exUpdatePreview(); });
    $("#exNote").addEventListener("input", function (e) { f.note = e.target.value; });
    [inAmt, rateEl, outAmt].forEach(function (el) {
        el.addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); exSave(); } });
    });
    main.onclick = function (e) {
        const pr = e.target.closest("[data-pair]");
        if (pr) { const p2 = pr.dataset.pair.split("/"); exSetPair(p2[0], p2[1], true); return; }
        const cm = e.target.closest("[data-cm]");
        if (cm && !cm.disabled) { f.costMethod = cm.dataset.cm; renderExchange(main); return; }
        const b = e.target.closest("[data-act]");
        if (!b) return;
        if (b.dataset.act === "swap") {
            exSetPair(f.outCur, f.inCur, false);
        } else if (b.dataset.act === "repeat") {
            exRepeatLast();
        } else if (b.dataset.act === "reset") {
            /* لا يمس الأرصدة ولا العمليات السابقة */
            ui.ex = newExForm();
            renderExchange(main);
            $("#exInAmt").focus();
        } else if (b.dataset.act === "use-default") {
            rateEl.value = E.defaultRate(S, f.inCur, f.outCur).toFixed();
            rateEl.dispatchEvent(new Event("input"));
            rateEl.focus();
        } else if (b.dataset.act === "cancel-edit") {
            ui.ex = newExForm(); renderExchange(main);
        } else if (b.dataset.act === "save") exSave();
    };
    exUpdatePreview();
    renderExSide();
}
function exUpdatePreview() {
    const f = ui.ex;
    if (!f || !$("#exRateLine")) return;
    const r = exCalc(f);
    const def = E.defaultRate(S, f.inCur, f.outCur);
    let line = "";
    if (def) line += "السعر الافتراضي: <b class=\"num\">" + fmtTrim(def) + "</b>";
    else line += '<span class="warn-c">لا يوجد سعر افتراضي لهذا الزوج — أدخل السعر يدوياً أو من «أسعار الصرف».</span>';
    if (r.effRate) line += " — السعر الفعلي: <b class=\"num\">" + fmtTrim(r.effRate, 6) + "</b>";
    const rc = r.rateCheck || E.checkExchangeRate(S, f.inCur, f.outCur, f.rate, r.refs);
    if (rc.level !== "ok") line += '<br><span class="' + (rc.level === "block" ? "neg" : "warn-c") + '"><i class="ti ti-alert-triangle"></i> ' + rateIssueText(rc) + "</span>" + (def && !E.dec(def).eq(E.parse(f.rate) || 0) ? ' <button type="button" class="btn sm act-edit" data-act="use-default">استخدم السعر الافتراضي</button>' : "");
    $("#exRateLine").innerHTML = line;
    const q = $("#exQuick");
    if (q) {
        q.className = "quick-profit " + (r.ok ? cls(r.profit) : "");
        q.innerHTML = r.ok ? "<span>الربح المتوقع</span> " + money(r.profit, r.sypRate) + (r.overdraw ? ' — <span class="neg">الرصيد غير كافٍ</span>' : "") : "";
    }
    ["#exInAmt", "#exRate", "#exOutAmt"].forEach(function (id) {
        const el = $(id), v = el.value.trim();
        el.classList.toggle("invalid", v !== "" && (!E.parse(v) || E.parse(v).lte(0)));
    });
    renderExSide(r);
}
function renderExSide(r) {
    const box = $("#exSide");
    if (!box || !ui.ex) return;
    const f = ui.ex;
    r = r || exCalc(f);
    const prof = r.ok ? r.profit : null;
    box.innerHTML = "<h3>المعاينة الفورية</h3>" +
        '<div class="profit-box ' + (prof ? cls(prof) : "") + '"><div class="muted small">الربح أو الخسارة المتوقعة</div><div class="big">' + (prof ? money(prof, r.sypRate) : "—") + "</div></div>" +
        "<dl>" +
        "<dt>رصيد " + esc(curName(f.outCur)) + " المتاح" + deltaTag(f.outCur) + "</dt><dd class=\"" + (r.overdraw ? "neg" : "") + '">' + fmt(r.available, E.decimalsOf(S, f.outCur)) + " " + esc(sym(f.outCur)) + "</dd>" +
        "<dt>رصيد " + esc(curName(f.inCur)) + " الحالي" + deltaTag(f.inCur) + "</dt><dd>" + fmt(E.cashOf(ST.curs[f.inCur]), E.decimalsOf(S, f.inCur)) + " " + esc(sym(f.inCur)) + "</dd>" +
        "<dt>متوسط تكلفة " + esc(curName(f.outCur)) + "</dt><dd>" + esc(fmtCostRate(r.unit, f.outCur)) + "</dd>" +
        (r.ok ? "<dt>سعر التكلفة المستخدم</dt><dd>" + esc(r.manualUnit ? fmtCostRate(r.manualUnit, f.outCur) + " (يدوي)" : fmtCostRate(r.unit, f.outCur)) + "</dd>" +
            "<dt>التكلفة الدفترية للمسلَّم</dt><dd>" + money(r.bookCost, r.sypRate, { noColor: true }) + "</dd>" +
            "<dt>قيمة المستلم</dt><dd>" + money(r.valueIn, r.sypRate, { noColor: true }) + "</dd>" +
            (r.manualUnit ? "<dt>تسوية تقييم (منفصلة)</dt><dd>" + money(r.valuation, r.sypRate) + "</dd>" : "") +
            (r.margin ? "<dt>هامش السعر مقابل المرجع</dt><dd>" + money(r.margin, r.refs[S.display] || null, { noColor: true }) + "</dd>" : "") : "") +
        "</dl>" +
        (r.overdraw ? '<div class="alert bad" style="margin-top:10px">المبلغ الناتج أكبر من الرصيد المتاح.</div>' : "") +
        (r.ok && r.margin && !r.margin.minus(r.profit).abs().lt("0.01") ? '<p class="muted small">الفرق بين هامش السعر والربح المحاسبي سببه أن تكلفة العملة المسلَّمة (متوسط شرائها) تختلف عن سعرها المرجعي.</p>' : "") +
        '<p class="muted small">الأرباح بالدولار (عملة القياس)، ومقابلها بالليرة بسعر ' + (r.ok && r.sypRate ? fmtTrim(r.sypRate, 4) : dispRate() ? fmtTrim(dispRate(), 4) : "—") +
        (f.outCur === S.display ? " (تكلفة الليرة المسلَّمة)" : f.inCur === S.display && r.ok ? " (سعر تقييم الليرة المستلمة)" : " (متوسط تكلفة الليرة)") + ".</p>";
}
async function exSave() {
    const f = ui.ex;
    const err = $("#exErr");
    if (!f || f.saving) return;
    if (!can("exchange")) return;
    err.textContent = "";
    const inA = E.parse(f.inAmt), rate = E.parse(f.rate);
    const outA = E.parse(f.outAmt);
    if (f.inCur === f.outCur) { err.textContent = "لا يجوز اختيار العملة نفسها في طرفي العملية."; return; }
    if (!inA || inA.lte(0)) { err.textContent = "أدخل مبلغاً مستلماً أكبر من صفر."; $("#exInAmt").focus(); return; }
    if (!rate || rate.lte(0)) { err.textContent = "سعر الصرف يجب أن يكون أكبر من صفر."; $("#exRate").focus(); return; }
    if (!outA || outA.lte(0)) { err.textContent = "المبلغ الناتج يجب أن يكون أكبر من صفر."; $("#exOutAmt").focus(); return; }
    const roundedOut = E.roundAmount(S, f.outCur, outA), roundedIn = E.roundAmount(S, f.inCur, inA);
    if (!roundedOut.eq(outA) || !roundedIn.eq(inA)) { err.textContent = "عدد المنازل العشرية أكبر من المسموح للعملة."; return; }
    if (f.costMethod === "manual" && f.outCur !== S.base && !rateToUnitCost(f.manualRate, f.outCur)) { err.textContent = "أدخل سعر تكلفة يدوياً صحيحاً."; return; }
    if (S.valuation !== "cost" && f.inCur !== S.base && !ST.refs[f.inCur]) { err.textContent = "لا يوجد سعر تقييم مرجعي لـ " + curName(f.inCur) + ". أدخل أسعار زوجها مع الدولار أولاً."; return; }
    const editing = !!f.editId;
    const orig = editing ? records.get(f.editId) : null;
    if (editing && (!orig || orig.deleted)) { err.textContent = "العملية الأصلية غير موجودة أو محذوفة."; return; }
    if (editing && isClosed(orig.day)) { err.textContent = "يوم هذه العملية مقفل. أعد فتح اليوم أولاً."; return; }
    if (!editing && records.has(f.id)) { err.textContent = "حُفظت هذه العملية مسبقاً."; return; }
    const r = exCalc(f);
    if (r.rateCheck && r.rateCheck.level === "block") { err.textContent = rateIssueText(r.rateCheck) + " صحّح السعر، أو حدّث «أسعار الصرف» إن تغيّر السوق."; $("#exRate").focus(); return; }
    if (r.rateCheck && r.rateCheck.level === "warn" && !(await confirmBox("سعر بعيد عن المرجع", rateIssueText(r.rateCheck), "السعر صحيح، احفظ العملية", "edit", "device-floppy"))) return;
    if (f.costMethod === "manual" && f.outCur !== S.base && !(await confirmCost(f.outCur, rateToUnitCost(f.manualRate, f.outCur)))) return;
    if (f !== ui.ex || f.saving) return;
    const manualUnit = f.costMethod === "manual" && f.outCur !== S.base ? rateToUnitCost(f.manualRate, f.outCur) : null;
    const now = nowISO();
    const rec = Object.assign(editing ? clone(orig) : {}, {
        id: editing ? orig.id : f.id, type: "exchange",
        no: editing ? orig.no : nextNo("", "exchange"),
        day: editing ? orig.day : openDay(), at: editing ? orig.at : now,
        inCur: f.inCur, outCur: f.outCur, inAmt: roundedIn.toFixed(), outAmt: roundedOut.toFixed(),
        rate: rate.toFixed(), pair: E.pairOf(S, f.inCur, f.outCur).key,
        defaultRate: (E.defaultRate(S, f.inCur, f.outCur) || "").toString(), basis: f.basis,
        costMethod: manualUnit ? "manual" : "avg", manualUnitCost: manualUnit ? manualUnit.toFixed() : "", manualRate: manualUnit ? f.manualRate : "",
        refRates: editing && orig.refRates ? orig.refRates : E.refRatesToStrings(ST.refs),
        note: f.note.trim()
    });
    if (r.overdraw && !editing) { err.textContent = "الرصيد غير كافٍ: المتاح " + fmt(r.available, E.decimalsOf(S, f.outCur)) + " " + sym(f.outCur) + "."; return; }
    const changes = [rec];
    if (editing) changes.push(audit("edit", rec, orig, ""));
    f.saving = true;
    const btn = $('[data-act="save"]');
    if (btn) btn.disabled = true;
    try {
        const nextState = await commit(changes, {
            check: function (next, st, s, prev) {
                if (!editing && prev.has(rec.id)) return "حُفظت هذه العملية مسبقاً.";
                if (editing && prev.get(rec.id) && (prev.get(rec.id).updatedAt || "") !== (f.baseUpdatedAt || "")) return "عُدّلت هذه العملية من جهاز أو تبويب آخر بعد أن فتحتها للتعديل. ألغِ التعديل وافتحها من جديد.";
                if (editing && prev.get(rec.id) && prev.get(rec.id).deleted) return "حُذفت هذه العملية من جهاز أو تبويب آخر.";
                if (editing && isClosedIn(prev, rec.day)) return "أُقفل يوم هذه العملية من جهاز أو تبويب آخر. أعد فتح اليوم أولاً.";
                return null;
            }
        });
        const res = nextState.results[rec.id];
        toast("تم حفظ العملية <b class=\"ltr\">" + esc(rec.no) + "</b>: استلام <b>" + fmtCur(rec.inAmt, rec.inCur) + "</b> · تسليم <b>" + fmtCur(rec.outAmt, rec.outCur) + "</b>" + (res ? "<br>" + (res.profit.lt(0) ? "الخسارة " : "الربح ") + money(res.profit, res.sypRate) : ""), "ok", 6000);
        buzz();
        if (editing) {
            const stale = staleCloses();
            if (stale.length) toast("تأثرت أيام مقفلة لاحقة وتحتاج إعادة اعتماد: " + stale.map(fmtDay).join("، "), "warn", 8000);
            ui.ex = newExForm();
            go("log");
            return;
        }
        ui.ex = newExForm(f);
        renderExchange($("#main"));
        $("#exInAmt").focus();
    } catch (e2) {
        f.saving = false;
        if (btn) btn.disabled = false;
        err.textContent = failMsg(e2);
    }
}
function isClosedIn(map, day) { const c = map.get("close-" + day); return !!(c && !c.deleted && c.status === "closed"); }

/* =========================================================
   إدارة الصندوق
   ========================================================= */
const CASH_KINDS = { add: "إضافة رصيد", withdraw: "سحب رصيد", zero: "تصفير رصيد", replace: "استبدال الرصيد" };
/* لون الزر بوظيفته: الإضافة بلون القسم، والسحب والتصفير أحمر، والاستبدال تعديل */
const CASH_BTN = { add: ["primary", "plus"], withdraw: ["danger", "cash-minus"], zero: ["danger", "eraser"], replace: ["act-edit", "replace"] };
const MOVE_NAMES = {
    "opening": "رصيد افتتاحي", "exchange-in": "صرافة: استلام", "exchange-out": "صرافة: تسليم",
    "cash-add": "إضافة رصيد", "cash-withdraw": "سحب رصيد", "cash-zero": "تصفير رصيد", "cash-replace": "استبدال رصيد", "cash-noncash": "إضافة غير نقدية",
    "extra-income": "رسم / ربح إضافي", "extra-capital": "رأس مال إضافي", "extra-costadj": "تسوية تكلفة (مبلغ إضافي)", "cost-adjust": "تسوية تكلفة",
    "profit-withdrawal": "سحب أرباح", "count-settlement": "تسوية جرد"
};
function renderCashbox(main) {
    const tab = ui.cashTab;
    const allowed = can("cash");
    const moves = ST.moves.filter(function (m) { return !ui.moveFilter || m.cur === ui.moveFilter; }).slice().reverse();
    const shown = moves.slice(0, ui.moveLimit);
    const unitHint = function (code) { return code === S.base ? "" : costOrient(code).label; };
    const firstCur = curs(S)[0].code;
    main.innerHTML = pageHead("إدارة الصندوق", "إضافات رأس المال والسحوبات والتسويات لا تُحتسب أرباحاً أو خسائر صرافة.") +
        '<div class="alerts" id="alerts">' + globalAlerts() + "</div>" +
        '<div class="bal-row">' + curs(S).map(curCard).join("") + "</div>" +
        '<div class="card"><div class="seg" style="margin-bottom:14px">' + Object.keys(CASH_KINDS).map(function (k) {
            return '<button data-tab="' + k + '" class="' + (tab === k ? "on" : "") + '">' + CASH_KINDS[k] + "</button>";
        }).join("") + "</div>" +
        (allowed ? "" : '<div class="alert info">حركات الصندوق للمدير فقط.</div>') +
        '<div class="grid ' + (tab === "add" ? "g4" : "g3") + '">' +
        '<label class="field"><span>العملة</span><select id="cbCur">' + curOptions(ui.cbCur || firstCur) + "</select></label>" +
        (tab === "add" || tab === "withdraw" ? '<label class="field"><span>المبلغ</span><input id="cbAmt" class="num-in" inputmode="decimal"></label>' : "") +
        (tab === "replace" ? '<label class="field"><span>الرصيد الجديد</span><input id="cbTarget" class="num-in" inputmode="decimal"></label>' : "") +
        (tab === "add" || tab === "replace" ? '<label class="field"><span>سعر التكلفة <span id="cbUnitHint"></span></span><input id="cbCost" class="num-in" inputmode="decimal" placeholder="فارغ = متوسط التكلفة الحالي"></label>' : "") +
        (tab === "add" ? '<label class="field"><span>إجمالي التكلفة ($)</span><input id="cbTotal" class="num-in" inputmode="decimal" placeholder="يُحسب تلقائياً"><span class="hint">اكتب سعر الوحدة أو الإجمالي؛ الآخر يُحسب.</span></label>' : "") +
        "</div>" +
        (tab === "add" ? '<div class="reveals">' + revealHTML("cbNcBox", "لا تدخل نقد الصندوق", '<p class="muted small">تُسجَّل كرصيد دفتري منفصل: تدخل في متوسط التكلفة، ولا يمكن صرفها أو سحبها ولا تظهر في الجرد.</p>') +
            revealHTML("cbExBox", "مبلغ إضافي مع الإضافة", extraFields("cb", null)) + "</div>" : "") +
        '<label class="field" style="margin-top:12px"><span>السبب</span><input id="cbReason" maxlength="200" placeholder="' + (tab === "add" ? "مثال: إضافة رأس مال" : "مثال: مصروف / سحب شخصي") + '"></label>' +
        '<div id="cbInfo" class="muted small" style="margin-top:8px"></div><p class="error-text" id="cbErr"></p>' +
        '<button class="btn ' + CASH_BTN[tab][0] + ' big" data-act="cash-save"' + (allowed ? "" : " disabled") + '><i class="ti ti-' + CASH_BTN[tab][1] + '" aria-hidden="true"></i>' + CASH_KINDS[tab] + "</button></div>" +
        '<div class="card"><div class="row" style="margin-bottom:10px"><h3 style="margin:0">سجل حركات الصندوق</h3><span class="spacer"></span>' +
        '<select id="mvCur" aria-label="تصفية الحركات حسب العملة" style="width:auto"><option value="">كل العملات</option>' + curOptions(ui.moveFilter, false) + "</select></div>" +
        '<div class="table-wrap"><table><thead><tr><th>التاريخ</th><th>الوقت</th><th>العملة</th><th>الرصيد السابق</th><th>التغيير</th><th>الرصيد الجديد</th><th>نوع الحركة</th><th>السبب</th><th>المرجع</th><th></th></tr></thead><tbody>' +
        (shown.length ? shown.map(function (m) {
            const rec = records.get(m.id);
            const own = rec && rec.type === "cash" && /^cash-/.test(m.kind);
            const canDel = allowed && own && !isClosed(rec.day);
            const canCost = allowed && own && ((rec.kind || "add") === "add" || (rec.kind === "replace" && m.delta.gt(0)));
            return '<tr data-rec="' + esc(m.id) + '"><td>' + fmtDay(m.day) + '</td><td class="num">' + esc(fmtTime(m.at)) + "</td><td>" + esc(m.cur) + '</td><td class="num">' + fmt(m.before, E.decimalsOf(S, m.cur)) +
                '</td><td class="num ' + cls(m.delta) + '">' + (m.delta.gt(0) ? "+" : "") + fmt(m.delta, E.decimalsOf(S, m.cur)) + '</td><td class="num">' + fmt(m.after, E.decimalsOf(S, m.cur)) +
                "</td><td>" + esc(MOVE_NAMES[m.kind] || m.kind) + (m.nonCashDelta.isZero() ? "" : "<br><b class=\"num\">" + fmtCur(m.nonCashDelta, m.cur) + "</b>") + (/costadj|cost-adjust/.test(m.kind) ? "<br><b class=\"num\">" + fmtUSD(m.bookDelta) + "</b>" : "") + '</td><td class="wrap">' + esc(m.reason) + '</td><td class="ltr">' + esc(m.no || "") + "</td><td>" +
                (canCost ? '<button class="btn sm act-edit" data-cost="cash:' + esc(m.id) + '"><i class="ti ti-edit" aria-hidden="true"></i>تعديل التكلفة</button>' : "") +
                (canDel ? '<button class="btn sm act-danger" data-del="' + esc(m.id) + '"><i class="ti ti-trash" aria-hidden="true"></i>حذف</button>' : "") + "</td></tr>";
        }).join("") : '<tr><td colspan="10" class="empty">لا توجد حركات</td></tr>') + "</tbody></table></div>" +
        (moves.length > shown.length ? '<div class="row" style="margin-top:10px"><button class="btn" data-act="more">عرض المزيد (' + (moves.length - shown.length) + ")</button></div>" : "") + "</div>";

    function info() {
        const code = $("#cbCur").value;
        ui.cbCur = code;
        const c = ST.curs[code] || { qty: E.ZERO, book: E.ZERO };
        const avg = c.qty.gt(0) ? c.book.div(c.qty) : null;
        const h = $("#cbUnitHint"); if (h) h.textContent = unitHint(code) ? "(" + unitHint(code) + ")" : "";
        const cost = $("#cbCost"); if (cost) cost.disabled = code === S.base;
        const tot = $("#cbTotal"); if (tot) tot.disabled = code === S.base;
        $("#cbInfo").innerHTML = "النقد الحالي: <b>" + fmtCur(E.cashOf(c), code) + "</b>" + (c.nonCash && !c.nonCash.isZero() ? " (+ " + fmtCur(c.nonCash, code) + " غير نقدي)" : "") + " — متوسط التكلفة: " + esc(avg ? fmtCostRate(avg, code) : "—");
    }
    $("#cbCur").addEventListener("change", info);
    info();
    if (tab === "add") { bindReveals(main); bindExtra(main, "cb"); bindCostPair($("#cbAmt"), $("#cbCost"), $("#cbTotal"), function () { return $("#cbCur").value; }); $("#cbCur").addEventListener("change", function () { $("#cbCost").value = ""; $("#cbTotal").value = ""; }); }
    $("#mvCur").addEventListener("change", function (e) { ui.moveFilter = e.target.value; render(); });
    main.onclick = async function (e) {
        const t = e.target.closest("[data-tab]");
        if (t) { ui.cashTab = t.dataset.tab; render(); return; }
        const del = e.target.closest("[data-del]");
        if (del) { deleteRecordFlow(del.dataset.del); return; }
        const ce = e.target.closest("[data-cost]");
        if (ce) { editCostFlow(ce.dataset.cost); return; }
        const b = e.target.closest("[data-act]");
        if (!b) return;
        if (b.dataset.act === "more") { ui.moveLimit += 300; render(); return; }
        if (b.dataset.act !== "cash-save") return;
        const err = $("#cbErr"); err.textContent = "";
        const code = $("#cbCur").value, reason = $("#cbReason").value.trim();
        const cs = ST.curs[code] || { qty: E.ZERO }, c = { qty: E.cashOf(cs) };
        const rec = { id: uid("c"), type: "cash", kind: tab, cur: code, day: openDay(), at: nowISO(), reason: reason, no: nextNo("C", "cash"), refRates: E.refRatesToStrings(ST.refs) };
        let amount = null;
        if (tab === "add" || tab === "withdraw") {
            amount = E.parse($("#cbAmt").value);
            if (!amount || amount.lte(0)) { err.textContent = "أدخل مبلغاً أكبر من صفر."; return; }
            if (!E.roundAmount(S, code, amount).eq(amount)) { err.textContent = "عدد المنازل العشرية أكبر من المسموح."; return; }
            if (tab === "withdraw" && amount.gt(c.qty)) { err.textContent = "المبلغ أكبر من الرصيد المتاح."; return; }
            rec.amount = amount.toFixed();
        }
        if (tab === "replace") {
            const tg = E.parse($("#cbTarget").value);
            if (!tg || tg.lt(0)) { err.textContent = "أدخل رصيداً جديداً صحيحاً (صفر أو أكثر)."; return; }
            if (!E.roundAmount(S, code, tg).eq(tg)) { err.textContent = "عدد المنازل العشرية أكبر من المسموح لـ " + curName(code) + " (" + E.decimalsOf(S, code) + ")."; return; }
            rec.target = tg.toFixed();
            rec.prevBalance = c.qty.toFixed();
        }
        if (tab === "zero") rec.prevBalance = c.qty.toFixed();
        const costEl = $("#cbCost");
        if (costEl && costEl.value.trim() && code !== S.base) {
            const u = rateToUnitCost(costEl.value, code);
            if (!u) { err.textContent = "سعر التكلفة غير صالح."; return; }
            rec.unitCost = u.toFixed(); rec.costRate = costEl.value.trim();
            /* الإجمالي هو آخر ما كُتب ← تكلفة الوحدة منه دون تقريب */
            const totEl = $("#cbTotal"), tv = totEl && totEl.dataset.last === "1" ? E.parse(totEl.value) : null;
            if (tv && tv.gt(0) && amount) rec.unitCost = tv.div(amount).toFixed();
        }
        if (tab === "add") {
            if (revealOn("cbNcBox")) rec.nonCash = true;
            if (revealOn("cbExBox")) {
                const x = readExtra(document, "cb", code);
                if (x.error) { err.textContent = x.error; return; }
                Object.assign(rec, x.fields);
            }
        }
        const needsCost = code !== S.base && (tab === "add" || (tab === "replace" && E.dec(rec.target).gt(c.qty))) && !rec.unitCost && !(cs.qty.gt(0) || ST.refs[code]);
        if (needsCost) { err.textContent = "أدخل سعر التكلفة (لا يوجد متوسط تكلفة حالي)."; return; }
        if (!reason) { err.textContent = "اكتب سبب الحركة."; return; }
        if (rec.unitCost && !(await confirmCost(code, rec.unitCost))) return;
        if (rec.extraAmt && rec.extraCur !== S.base && !(await confirmCost(rec.extraCur, rec.extraUnitCost))) return;
        const desc = tab === "zero" ? "تصفير رصيد " + curName(code) + " (" + fmt(c.qty, E.decimalsOf(S, code)) + ")" :
            tab === "replace" ? "استبدال رصيد " + curName(code) + " من " + fmt(c.qty, E.decimalsOf(S, code)) + " إلى " + fmt(rec.target, E.decimalsOf(S, code)) + " (الفرق " + fmt(E.dec(rec.target).minus(c.qty), E.decimalsOf(S, code)) + ")" :
                CASH_KINDS[tab] + (rec.nonCash ? " (غير نقدية)" : "") + ": " + fmt(amount, E.decimalsOf(S, code)) + " " + sym(code) + (rec.extraAmt ? " + " + EXTRA_CLASSES[rec.extraClass] + " " + fmtCur(rec.extraAmt, rec.extraCur) : "");
        if (!(await confirmBox(CASH_KINDS[tab], esc(desc) + "<br><span class=\"muted small\">" + (rec.extraClass === "income" ? "المبلغ الإضافي وحده يُحتسب ربحاً." : "لن تُحتسب هذه الحركة ربحاً أو خسارة.") + "</span>", CASH_KINDS[tab], tab === "add" ? "" : tab === "replace" ? "edit" : "danger", CASH_BTN[tab][1]))) return;
        try { await commit([rec]); toast("تم: " + esc(desc), "ok"); render(); }
        catch (er) { err.textContent = failMsg(er); }
    };
}

/* =========================================================
   التكلفة والتسويات
   ---------------------------------------------------------
   كل تعديل تكلفة: نموذج ← معاينة الأثر (قبل/بعد) ← اعتماد مع سجل تدقيق.
   مسموح في الأيام المقفلة أيضاً؛ اليوم المتأثر يظهر بعدها «يحتاج إعادة اعتماد».
   ========================================================= */
const EXTRA_CLASSES = { income: "ربح / رسم", capital: "رأس مال", costadj: "تسوية تكلفة" };

/* مفتاح يُظهر خيارات نادرة (نفس أسلوب Work_1) */
function revealHTML(id, label, inner, open) {
    return '<div class="reveal"><label class="reveal-toggle"><input type="checkbox" data-reveal="' + id + '"' + (open ? " checked" : "") + '><span class="reveal-switch" aria-hidden="true"></span><span>' + esc(label) + "</span></label>" +
        '<div class="reveal-panel" id="' + id + '"' + (open ? "" : " hidden") + ">" + inner + "</div></div>";
}
function bindReveals(root) {
    $$("[data-reveal]", root).forEach(function (el) {
        el.addEventListener("change", function () { const p = root.querySelector("#" + el.dataset.reveal); if (p) p.hidden = !el.checked; });
    });
}
function revealOn(id) { const el = $('[data-reveal="' + id + '"]'); return !!(el && el.checked); }

function costRateText(unitCost, code) { const r = unitCostToRate(unitCost, code); return r ? r.toDecimalPlaces(8).toFixed() : ""; }
/* سعر الوحدة والإجمالي بالدولار: آخر حقل كُتب هو الأساس */
function bindCostPair(amtEl, rateEl, totEl, codeFn) {
    const amt = function () { return amtEl ? E.parse(amtEl.value) : null; };
    function sync() {
        const a = amt(), code = codeFn();
        if (code === S.base) { totEl.value = a ? a.toFixed() : ""; return; }
        if (totEl.dataset.last === "1") {
            const t = E.parse(totEl.value);
            rateEl.value = a && a.gt(0) && t && t.gt(0) ? costRateText(t.div(a), code) : "";
        } else {
            const u = rateToUnitCost(rateEl.value, code);
            totEl.value = a && u ? a.times(u).toDecimalPlaces(2).toFixed() : "";
        }
    }
    if (amtEl) amtEl.addEventListener("input", sync);
    rateEl.addEventListener("input", function () { totEl.dataset.last = ""; rateEl.dataset.touched = "1"; sync(); });
    totEl.addEventListener("input", function () { totEl.dataset.last = "1"; sync(); });
}

/* حقول المبلغ الإضافي: r سجل موجود أو null */
function extraFields(p, r) {
    const cur = (r && r.extraCur) || S.base, cl = (r && r.extraClass) || "income";
    return '<div class="grid g4">' +
        '<label class="field"><span>المبلغ</span><input id="' + p + 'XAmt" class="num-in" inputmode="decimal" value="' + esc((r && r.extraAmt) || "") + '"></label>' +
        '<label class="field"><span>عملته</span><select id="' + p + 'XCur">' + curOptions(cur) + "</select></label>" +
        '<label class="field"><span>تصنيفه</span><select id="' + p + 'XClass">' + Object.keys(EXTRA_CLASSES).map(function (k) { return '<option value="' + k + '"' + (k === cl ? " selected" : "") + ">" + EXTRA_CLASSES[k] + "</option>"; }).join("") + "</select></label>" +
        '<label class="field"><span>سعره مقابل الدولار</span><input id="' + p + 'XRate" class="num-in" inputmode="decimal" value="' + (r && r.extraUnitCost ? esc(costRateText(r.extraUnitCost, cur)) : "") + '"><span class="hint" id="' + p + 'XHint"></span></label></div>' +
        '<p class="muted small" id="' + p + 'XNote"></p>';
}
function bindExtra(root, p) {
    const q = function (k) { return root.querySelector("#" + p + k); };
    function upd() {
        const code = q("XCur").value, base = code === S.base;
        q("XRate").disabled = base;
        q("XRate").placeholder = base ? "1" : (ST.refs[code] ? costRateText(E.ONE.div(ST.refs[code]), code) : "");
        q("XHint").textContent = base ? "" : costOrient(code).label;
        q("XNote").textContent = {
            income: "يُضاف إلى الرصيد وإلى الأرباح المحققة كبند مستقل عن أرباح الصرافة.",
            capital: "يُضاف إلى الرصيد كرأس مال ولا يُحتسب ربحاً.",
            costadj: "يرفع تكلفة العملة المضافة فقط: لا يدخل الصندوق ولا الأرباح."
        }[q("XClass").value];
    }
    q("XCur").addEventListener("change", function () { q("XRate").value = ""; upd(); });
    q("XClass").addEventListener("change", upd);
    upd();
}
/* mainCur: عملة الإضافة نفسها. orig: لإبقاء السعر المحفوظ بدقته إن لم يُلمس */
function readExtra(root, p, mainCur, orig) {
    const q = function (k) { return root.querySelector("#" + p + k); };
    const amt = E.parse(q("XAmt").value), code = q("XCur").value, cl = q("XClass").value;
    if (!amt || amt.lte(0)) return { error: "أدخل المبلغ الإضافي، أو أوقف خياره." };
    if (!E.roundAmount(S, code, amt).eq(amt)) return { error: "منازل المبلغ الإضافي أكثر من المسموح للعملة." };
    if (cl === "costadj" && mainCur === S.base) return { error: "تكلفة الدولار ثابتة (1)؛ اختر تصنيفاً آخر للمبلغ الإضافي." };
    let unit = E.ONE;
    if (code !== S.base) {
        const t = q("XRate").value.trim();
        if (orig && orig.extraUnitCost && orig.extraCur === code && t === costRateText(orig.extraUnitCost, code)) unit = E.dec(orig.extraUnitCost);
        else if (t) unit = rateToUnitCost(t, code);
        else unit = ST.refs[code] ? E.ONE.div(ST.refs[code]) : null;
        if (!unit) return { error: "أدخل سعراً صحيحاً للمبلغ الإضافي مقابل الدولار." };
    }
    return { fields: { extraAmt: amt.toFixed(), extraCur: code, extraClass: cl, extraUnitCost: unit.toFixed() } };
}

function describeRecord(o) {
    if (o.type === "cash") return (CASH_KINDS[o.kind] || "حركة") + (o.nonCash ? " (غير نقدية)" : "") + " " + (o.amount || o.target || "") + " " + o.cur + (o.unitCost ? " بتكلفة " + fmtCostRate(o.unitCost, o.cur) : "") +
        (o.extraAmt ? " + " + EXTRA_CLASSES[o.extraClass] + " " + o.extraAmt + " " + o.extraCur : "");
    if (o.type === "costadj") return "تسوية تكلفة " + o.cur + " إلى " + fmtCostRate(o.unitCost, o.cur);
    if (o.type === "opening") return Object.keys(o.balances || {}).map(function (k) { return k + ": " + fmtCostRate(o.balances[k].unitCost, k); }).join(" · ");
    if (o.type === "withdrawal") return "سحب " + o.amount + " " + o.cur;
    if (o.type === "close" && o.snapshot) return "إقفال " + fmtDay(o.day) + ": صافي " + fmt(E.realized(o.snapshot), 2) + " $";
    return o.no || o.type;
}

/* أثر تغيير مقترح دون حفظه */
function impactOf(rec) {
    const next = new Map(records);
    next.set(rec.id, rec);
    const st = E.replay(Array.from(next.values()), effectiveSettings(next));
    const sum = function (x) { const t = E.emptyDay(""); Object.keys(x.days).forEach(function (d) { E.addDay(t, x.days[d]); }); return t; };
    const eq = function (a, b) { return E.dec(a).minus(E.dec(b)).abs().lt("0.000001"); };
    const days = Object.keys(Object.assign({}, ST.days, st.days)).sort().filter(function (d) {
        return E.snapshotDiffers(E.closeSnapshot(ST, d, S), E.closeSnapshot(st, d, S));
    });
    const ops = byType("exchange").sort(E.sortLedger).filter(function (r) {
        const a = ST.results[r.id], b = st.results[r.id];
        return a && b && !eq(a.profit, b.profit);
    });
    return { state: st, before: sum(ST), after: sum(st), days: days, ops: ops };
}
function impactHTML(im, oldText, newText) {
    const row = function (label, a, b) {
        const d = b.minus(a);
        return "<tr><td>" + label + '</td><td class="num">' + fmt(a, 2) + '</td><td class="num">' + fmt(b, 2) + '</td><td class="num ' + cls(d) + '"><b>' + (d.gt(0) ? "+" : "") + fmt(d, 2) + "</b></td></tr>";
    };
    return '<div class="kv"><div>القيمة السابقة</div><div>' + esc(oldText) + "</div><div>القيمة الجديدة</div><div><b>" + esc(newText) + "</b></div></div>" +
        '<div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>البند ($)</th><th>قبل</th><th>بعد</th><th>الفرق</th></tr></thead><tbody>' +
        row("صافي الأرباح المحققة", E.realized(im.before), E.realized(im.after)) +
        row("تسويات التكلفة", E.adjustments(im.before), E.adjustments(im.after)) +
        row("المتاح للسحب", E.withdrawable(im.before), E.withdrawable(im.after)) + "</tbody></table></div>" +
        (im.days.length ? '<p style="margin-top:12px"><b>الأيام المتأثرة (' + im.days.length + "):</b> " + im.days.slice(0, 31).map(function (d) { return '<span class="badge ' + (isClosed(d) ? "warn" : "") + '">' + fmtDay(d) + (isClosed(d) ? " · مقفل" : "") + "</span>"; }).join(" ") + (im.days.length > 31 ? " و" + (im.days.length - 31) + " يوماً آخر" : "") + "</p>" : '<p class="muted small" style="margin-top:12px">لا تتأثر نتائج أي يوم.</p>') +
        (im.ops.length ? '<details class="fold"><summary>العمليات المتأثرة (' + im.ops.length + ')</summary><div class="table-wrap"><table><thead><tr><th>العملية</th><th>التاريخ</th><th>الربح قبل $</th><th>بعد $</th></tr></thead><tbody>' +
            im.ops.slice(0, 100).map(function (r) { return '<tr><td class="ltr">' + esc(r.no) + "</td><td>" + fmtDay(r.day) + '</td><td class="num">' + fmt(ST.results[r.id].profit, 2) + '</td><td class="num">' + fmt(im.state.results[r.id].profit, 2) + "</td></tr>"; }).join("") +
            "</tbody></table></div>" + (im.ops.length > 100 ? '<p class="muted small">تظهر أول 100 عملية.</p>' : "") + "</details>" : "") +
        (im.days.some(isClosed) ? '<div class="alert warn" style="margin-top:12px">ستحتاج الأيام المقفلة المتأثرة إلى إعادة اعتماد من «إقفال اليوم»، ونتائجها السابقة تبقى محفوظة.</div>' : "");
}

/* معاينة ثم اعتماد. before = null لتسوية جديدة */
async function applyCostChange(title, rec, before, oldText, newText, reason) {
    const im = impactOf(rec);
    if (!(await modal("<h3>" + esc(title) + "</h3>" + impactHTML(im, oldText, newText) + '<div class="actions"><button class="btn success" data-modal="ok"><i class="ti ti-check" aria-hidden="true"></i>اعتماد التعديل</button><button class="btn" data-modal="cancel">إلغاء</button></div>', { wide: true }))) return;
    const impact = { netBefore: E.realized(im.before).toFixed(), netAfter: E.realized(im.after).toFixed(), old: oldText, new: newText, days: im.days.length, ops: im.ops.length };
    try {
        await commit([rec, audit("cost", rec, before, reason, impact)], {
            check: function (next, st, s, prev) {
                const p = prev.get(rec.id);
                if (before ? (!p || p.deleted || (p.updatedAt || "") !== (before.updatedAt || "")) : !!p) return "تغيّر هذا السجل من جهاز أو تبويب آخر. افتحه من جديد.";
                return null;
            }
        });
        const stale = staleCloses();
        toast("تم اعتماد التعديل وإعادة الاحتساب", "ok");
        if (stale.length) toast("أيام مقفلة تحتاج إعادة اعتماد: " + stale.map(fmtDay).join("، "), "warn", 8000);
        render();
    } catch (e) { toast(failText(e), "bad", 9000); }
}

/* key: "cash:id" | "manual:id" | "opening:CUR" | "new" */
async function editCostFlow(key) {
    if (!can("cost")) { toast("لم يتغير شيء: تعديل التكلفة للمدير فقط. اطلبه من المدير.", "bad"); return; }
    const kind = key.split(":")[0], ref = key.slice(kind.length + 1);
    const orig = kind === "new" ? null : records.get(kind === "opening" ? "opening" : ref);
    if (kind !== "new" && (!orig || orig.deleted)) return;
    const code = kind === "opening" ? ref : kind === "manual" ? orig.outCur : kind === "cash" ? orig.cur : null;
    const res = kind === "cash" ? ST.results[ref] : null;
    const isAdd = kind === "cash" && (orig.kind || "add") === "add";
    const curUnit = kind === "opening" ? E.dec(orig.balances[code].unitCost) : kind === "manual" ? E.dec(orig.manualUnitCost) : kind === "cash" ? (orig.unitCost ? E.dec(orig.unitCost) : res.delta.gt(0) ? res.bookDelta.div(res.delta) : E.ONE) : null;
    const qty = kind === "opening" ? E.dec(orig.balances[code].qty) : kind === "manual" ? E.dec(orig.outAmt) : kind === "cash" ? res.delta : null;
    const base = code === S.base, start = curUnit ? costRateText(curUnit, code) : "";
    const others = curs(S).filter(function (c) { return c.code !== S.base; });
    const titles = { opening: "تكلفة الرصيد الافتتاحي", cash: "تعديل إضافة " + ((orig && orig.no) || ""), manual: "التكلفة اليدوية للعملية " + ((orig && orig.no) || ""), new: "تسوية تكلفة جديدة" };

    const v = await modal("<h3>" + esc(titles[kind]) + "</h3>" +
        (kind === "new" ? '<p class="muted small">تضبط متوسط تكلفة العملة ابتداءً من تاريخ معين دون أي حركة نقدية. لا تغيّر أسعار الشراء والبيع.</p><div class="grid g2"><label class="field"><span>العملة</span><select id="ecCur">' + others.map(function (c) { return '<option value="' + c.code + '">' + esc(c.name) + "</option>"; }).join("") + "</select></label>" +
            '<label class="field"><span>ابتداءً من</span><input type="date" id="ecDay" value="' + openDay() + '" max="' + openDay() + '"><span class="hint">تاريخ سابق = من بداية ذلك اليوم. اليوم الحالي = من الآن.</span></label></div>'
            : '<p class="muted small">' + esc(curName(code)) + " · الكمية " + fmtCur(qty, code) + (orig.day ? " · " + fmtDay(orig.day) + (isClosed(orig.day) ? " (يوم مقفل)" : "") : "") + "</p>") +
        '<div class="grid g2" style="margin-top:12px"><label class="field"><span>سعر التكلفة <span id="ecHint"></span></span><input id="ecRate" class="num-in" inputmode="decimal" value="' + esc(start) + '"' + (base ? " disabled" : "") + "></label>" +
        '<label class="field"><span>إجمالي التكلفة ($)</span><input id="ecTotal" class="num-in" inputmode="decimal" value="' + (qty ? qty.times(curUnit).toDecimalPlaces(2).toFixed() : "") + '"' + (base || kind === "new" ? " disabled" : "") + "></label></div>" +
        (isAdd ? '<div class="reveals" style="margin-top:12px">' + (isClosed(orig.day) ? "" : revealHTML("ecNcBox", "لا تدخل نقد الصندوق", '<p class="muted small">رصيد دفتري منفصل عن النقد.</p>', orig.nonCash)) + revealHTML("ecExBox", "مبلغ إضافي مع الإضافة", extraFields("ec", orig), !!orig.extraAmt) + "</div>" : "") +
        '<label class="field" style="margin-top:12px"><span>سبب التعديل</span><input id="ecReason" maxlength="200"></label><p class="error-text" id="ecErr"></p>' +
        '<div class="actions"><button class="btn primary" data-modal="ok">معاينة الأثر</button><button class="btn" data-modal="cancel">إلغاء</button></div>', {
        wide: true,
        onOpen: function (box) {
            const q = function (id) { return box.querySelector(id); };
            const codeNow = function () { return code || q("#ecCur").value; };
            const hint = function () { q("#ecHint").textContent = codeNow() === S.base ? "" : "(" + costOrient(codeNow()).label + ")"; };
            hint();
            if (isAdd) { bindReveals(box); bindExtra(box, "ec"); }
            if (kind === "new") {
                const fill = function () { const c = ST.curs[q("#ecCur").value]; hint(); q("#ecRate").value = ""; q("#ecRate").placeholder = c && c.qty.gt(0) ? "الحالي " + costRateText(c.book.div(c.qty), q("#ecCur").value) : ""; };
                q("#ecCur").addEventListener("change", fill); fill();
            } else bindCostPair({ value: qty.toFixed(), addEventListener: function () {} }, q("#ecRate"), q("#ecTotal"), codeNow);
        },
        collect: function (box) {
            const q = function (id) { return box.querySelector(id); };
            const fail = function (m) { q("#ecErr").textContent = m; return false; };
            const out = { cur: code || q("#ecCur").value, reason: q("#ecReason").value.trim() };
            if (base) out.unit = E.ONE;
            else if (q("#ecTotal").dataset.last === "1") { const t = E.parse(q("#ecTotal").value); out.unit = t && t.gt(0) ? t.div(qty) : null; }
            else out.unit = q("#ecRate").value.trim() === start && curUnit ? curUnit : rateToUnitCost(q("#ecRate").value, out.cur);
            if (!out.unit) return fail("أدخل تكلفة صحيحة أكبر من صفر.");
            if (kind === "new") {
                out.day = q("#ecDay").value;
                if (!/^\d{4}-\d{2}-\d{2}$/.test(out.day) || out.day > openDay()) return fail("اختر تاريخاً صحيحاً لا يتجاوز اليوم المحاسبي المفتوح.");
            }
            if (isAdd) {
                const nc = q('[data-reveal="ecNcBox"]'); if (nc) out.nonCash = nc.checked;
                if (q('[data-reveal="ecExBox"]').checked) {
                    const x = readExtra(box, "ec", code, orig);
                    if (x.error) return fail(x.error);
                    out.extra = x.fields;
                }
            }
            if (!out.reason) return fail("اكتب سبب التعديل.");
            return out;
        }
    });
    if (!v) return;
    if (v.unit && !base && !(await confirmCost(v.cur, v.unit))) return;

    if (kind === "new") {
        const c = ST.curs[v.cur], today = openDay();
        const rec = { id: uid("t"), type: "costadj", no: nextNo("T", "costadj"), cur: v.cur, unitCost: v.unit.toFixed(), day: v.day, at: v.day === today ? nowISO() : "", reason: v.reason, refRates: E.refRatesToStrings(ST.refs) };
        const probe = impactOf(rec).state.results[rec.id];
        if (!probe || !probe.avgBefore) { toast("لا يوجد رصيد من " + esc(curName(v.cur)) + " في ذلك التاريخ لتعديل تكلفته.", "bad", 7000); return; }
        return applyCostChange("معاينة أثر التسوية", rec, null, fmtCostRate(probe.avgBefore, v.cur) + (c && v.day !== today ? " (في " + fmtDay(v.day) + ")" : ""), fmtCostRate(v.unit, v.cur), v.reason);
    }
    const rec = clone(orig);
    if (kind === "opening") rec.balances[code].unitCost = v.unit.toFixed();
    else if (kind === "manual") { rec.manualUnitCost = v.unit.toFixed(); rec.manualRate = costRateText(v.unit, code); }
    else {
        if (!base && !(v.unit.eq(curUnit) && !orig.unitCost)) { rec.unitCost = v.unit.toFixed(); rec.costRate = costRateText(v.unit, code); }
        if (isAdd) {
            ["extraAmt", "extraCur", "extraClass", "extraUnitCost"].forEach(function (k) { delete rec[k]; });
            if (v.extra) Object.assign(rec, v.extra);
            if (v.nonCash !== undefined) { if (v.nonCash) rec.nonCash = true; else delete rec.nonCash; }
        }
    }
    const text = function (r) { return kind === "opening" ? fmtCostRate(r.balances[code].unitCost, code) : kind === "manual" ? fmtCostRate(r.manualUnitCost, code) : describeRecord(r) + (r.unitCost || base ? "" : " (بالمتوسط)"); };
    if (JSON.stringify(rec) === JSON.stringify(orig)) { toast("لم يتغير شيء.", "info"); return; }
    return applyCostChange("معاينة أثر التعديل", rec, clone(orig), text(orig), text(rec), v.reason);
}

function renderCosts(main) {
    const allowed = can("cost");
    const op = records.get("opening");
    const adds = byType("cash").filter(function (r) { const x = ST.results[r.id]; return (r.kind || "add") === "add" || (r.kind === "replace" && x && x.delta.gt(0)); }).sort(E.sortLedger).reverse();
    const manual = byType("exchange").filter(function (r) { return r.costMethod === "manual"; }).sort(E.sortLedger).reverse();
    const adjs = byType("costadj").sort(E.sortLedger).reverse();
    const lim = ui.costLimit || 50;
    const btn = function (key) { return allowed ? '<button class="btn sm act-edit" data-cost="' + esc(key) + '"><i class="ti ti-edit" aria-hidden="true"></i>تعديل</button>' : ""; };
    const hist = function (id) { return '<button class="btn sm ghost" data-hist="' + esc(id) + '" aria-label="سجل التدقيق" title="سجل التدقيق"><i class="ti ti-history"></i></button>'; };
    const t = sumDays(function () { return true; });
    main.innerHTML = pageHead("التكلفة والتسويات", "متوسط التكلفة المرجّح لكل عملة، وتعديل أي تكلفة سابقة مع معاينة أثرها قبل الاعتماد.", allowed ? '<button class="btn primary" data-cost="new"><i class="ti ti-plus"></i>تسوية تكلفة</button>' : "") +
        '<div class="card"><h3>متوسط التكلفة الحالي</h3><div class="table-wrap"><table><thead><tr><th>العملة</th><th>نقد الصندوق</th><th>رصيد غير نقدي</th><th>متوسط التكلفة</th><th>القيمة الدفترية $</th></tr></thead><tbody>' +
        curs(S).map(function (c) {
            const x = ST.curs[c.code];
            return "<tr><td><b>" + esc(c.name) + '</b></td><td class="num">' + fmtCur(E.cashOf(x), c.code) + '</td><td class="num">' + fmtCur(x.nonCash, c.code) + "</td><td>" + (x.qty.gt(0) ? esc(fmtCostRate(x.book.div(x.qty), c.code)) : "—") + '</td><td class="num">' + fmt(x.book, 2) + "</td></tr>";
        }).join("") + "</tbody></table></div>" +
        '<p class="muted small" style="margin-top:10px">مجموع تسويات التكلفة: <b class="num">' + fmtUSD(t.costAdj) + "</b> — تظهر منفصلة ولا تدخل في صافي الأرباح ولا في المتاح للسحب.</p></div>" +
        (adjs.length ? '<div class="card"><h3>تسويات التكلفة</h3><div class="table-wrap"><table><thead><tr><th>رقم</th><th>التاريخ</th><th>العملة</th><th>التكلفة قبلها</th><th>التكلفة الجديدة</th><th>الأثر $</th><th>السبب</th><th></th></tr></thead><tbody>' +
            adjs.map(function (r) { const x = ST.results[r.id]; return '<tr><td class="ltr">' + esc(r.no) + "</td><td>" + fmtDay(r.day) + "</td><td>" + esc(r.cur) + "</td><td>" + (x && x.avgBefore ? esc(fmtCostRate(x.avgBefore, r.cur)) : "—") + "</td><td>" + esc(fmtCostRate(r.unitCost, r.cur)) + '</td><td class="num">' + (x ? fmt(x.bookDelta, 2) : "—") + '</td><td class="wrap">' + esc(r.reason || "") + "</td><td>" + hist(r.id) + (allowed ? '<button class="btn sm act-danger" data-del="' + esc(r.id) + '"><i class="ti ti-trash" aria-hidden="true"></i>حذف</button>' : "") + "</td></tr>"; }).join("") + "</tbody></table></div></div>" : "") +
        '<div class="card"><h3>إضافات الرصيد</h3><div class="table-wrap"><table><thead><tr><th>رقم</th><th>التاريخ</th><th>الكمية</th><th>سعر التكلفة</th><th>إجمالي التكلفة $</th><th>المبلغ الإضافي</th><th>السبب</th><th></th></tr></thead><tbody>' +
        (adds.length ? adds.slice(0, lim).map(function (r) {
            const x = ST.results[r.id];
            return '<tr><td class="ltr">' + esc(r.no || "") + "</td><td>" + fmtDay(r.day) + '</td><td class="num">' + fmtCur(x.delta, r.cur) + (r.nonCash ? '<br><span class="badge info">غير نقدية</span>' : "") + "</td><td>" + (x.delta.isZero() ? "—" : esc(fmtCostRate(x.bookDelta.div(x.delta), r.cur))) + '</td><td class="num">' + fmt(x.bookDelta, 2) + "</td><td>" +
                (r.extraAmt ? '<span class="num">' + fmtCur(r.extraAmt, r.extraCur) + '</span><br><span class="badge ' + (r.extraClass === "income" ? "ok" : "") + '">' + EXTRA_CLASSES[r.extraClass] + "</span>" : "—") + '</td><td class="wrap">' + esc(r.reason || "") + "</td><td>" + btn("cash:" + r.id) + hist(r.id) + "</td></tr>";
        }).join("") : '<tr><td colspan="8" class="empty">لا توجد إضافات رصيد</td></tr>') + "</tbody></table></div>" +
        (adds.length > lim ? '<button class="btn" data-act="more" style="margin-top:10px">عرض المزيد (' + (adds.length - lim) + ")</button>" : "") + "</div>" +
        '<div class="card"><div class="row"><h3 style="margin:0">الرصيد الافتتاحي</h3><span class="spacer"></span>' + hist("opening") + '</div><div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>العملة</th><th>الكمية</th><th>سعر التكلفة</th><th>إجمالي التكلفة $</th><th></th></tr></thead><tbody>' +
        Object.keys((op && op.balances) || {}).filter(function (k) { return E.curInfo(S, k) && E.dec(op.balances[k].qty).gt(0); }).map(function (k) {
            const b = op.balances[k];
            return "<tr><td>" + esc(curName(k)) + '</td><td class="num">' + fmtCur(b.qty, k) + "</td><td>" + esc(fmtCostRate(b.unitCost, k)) + '</td><td class="num">' + fmt(E.dec(b.qty).times(E.dec(b.unitCost)), 2) + "</td><td>" + (k === S.base ? "" : btn("opening:" + k)) + "</td></tr>";
        }).join("") + "</tbody></table></div></div>" +
        (manual.length ? '<details class="card"><summary>عمليات بتكلفة يدوية (' + manual.length + ')</summary><div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>رقم</th><th>التاريخ</th><th>المسلَّم</th><th>التكلفة اليدوية</th><th>الربح $</th><th></th></tr></thead><tbody>' +
            manual.slice(0, 200).map(function (r) { const x = ST.results[r.id]; return '<tr><td class="ltr">' + esc(r.no) + "</td><td>" + fmtDay(r.day) + '</td><td class="num">' + fmtCur(r.outAmt, r.outCur) + "</td><td>" + esc(fmtCostRate(r.manualUnitCost, r.outCur)) + '</td><td class="num ' + cls(x.profit) + '">' + fmt(x.profit, 2) + "</td><td>" + btn("manual:" + r.id) + hist(r.id) + "</td></tr>"; }).join("") + "</tbody></table></div></details>" : "");
    main.onclick = function (e) {
        const c = e.target.closest("[data-cost]"); if (c) { editCostFlow(c.dataset.cost); return; }
        const d = e.target.closest("[data-del]"); if (d) { deleteRecordFlow(d.dataset.del); return; }
        const h = e.target.closest("[data-hist]"); if (h) { showAuditFor(h.dataset.hist); return; }
        if (e.target.closest('[data-act="more"]')) { ui.costLimit = lim + 100; render(); }
    };
}

/* حذف منطقي لأي سجل دفتري (يبقى أثره في سجل التدقيق) */
async function deleteRecordFlow(id) {
    const rec = records.get(id);
    if (!rec || rec.deleted) return;
    if (!can("editOp")) { toast("لم يُحذف شيء: الحذف للمدير فقط. اطلبه من المدير.", "bad"); return; }
    if (rec.type !== "costadj" && isClosed(rec.day)) { toast("يوم هذه الحركة مقفل. أعد فتح اليوم أولاً.", "bad"); return; }
    const what = { exchange: "العملية", cash: "الحركة", withdrawal: "السحب", costadj: "التسوية" }[rec.type] || "السجل";
    const reason = await promptBox("حذف " + what + " " + (rec.no || ""), "<p>سيُحذف هذا السجل ويُعاد احتساب الأرصدة والأرباح:</p>" + recordFacts(rec) + '<p class="muted small">يبقى أثره في سجل التدقيق.</p>', "سبب الحذف", { kind: "danger", okText: "حذف " + what });
    if (!reason) return;
    const before = clone(rec);
    const upd = Object.assign(clone(rec), { deleted: true, deletedAt: nowISO(), deletedBy: me.username, deleteReason: reason });
    try {
        await commit([upd, audit("delete", upd, before, reason)], {
            check: function (next, st, s2, prev) {
                const p = prev.get(id);
                if (!p || p.deleted || (p.updatedAt || "") !== (before.updatedAt || "")) return "تغيّرت هذه الحركة من جهاز أو تبويب آخر. راجعها ثم أعد المحاولة.";
                return rec.type !== "costadj" && isClosedIn(prev, rec.day) ? "أُقفل يوم هذه الحركة للتو من جهاز أو تبويب آخر." : null;
            }
        });
        toast("حُذفت الحركة <b>" + esc(rec.no || "") + "</b> وأُعيد احتساب الأرصدة والأرباح.", "ok");
        const stale = staleCloses();
        if (stale.length) toast("تأثرت أيام مقفلة لاحقة: " + stale.map(fmtDay).join("، "), "warn", 8000);
        render();
    } catch (e) { toast(failText(e), "bad", 8000); }
}

/* =========================================================
   سجل العمليات
   ========================================================= */
function filteredOps() {
    const f = ui.logFilter;
    let list = byType("exchange", !!f.deleted).sort(E.sortLedger).reverse();
    if (f.no) list = list.filter(function (r) { return fold(r.no).indexOf(fold(f.no)) >= 0; });
    if (f.by) list = list.filter(function (r) { return r.createdBy === f.by; });
    /* مدى المبلغ: على طرف العملة المختارة، وإلا على أي طرف من العملية */
    const min = f.min ? E.parse(f.min) : null, max = f.max ? E.parse(f.max) : null;
    if (min || max) list = list.filter(function (r) {
        return [[r.inCur, r.inAmt], [r.outCur, r.outAmt]].some(function (x) { return (!f.cur || x[0] === f.cur) && (!min || E.dec(x[1]).gte(min)) && (!max || E.dec(x[1]).lte(max)); });
    });
    if (f.from) list = list.filter(function (r) { return r.day >= f.from; });
    if (f.to) list = list.filter(function (r) { return r.day <= f.to; });
    if (f.cur) list = list.filter(function (r) { return r.inCur === f.cur || r.outCur === f.cur; });
    if (f.pair) list = list.filter(function (r) { return E.pairOf(S, r.inCur, r.outCur).key === f.pair; });
    if (f.result === "profit") list = list.filter(function (r) { const x = ST.results[r.id]; return x && x.profit.gt(0); });
    if (f.result === "loss") list = list.filter(function (r) { const x = ST.results[r.id]; return x && x.profit.lt(0); });
    return list;
}
const LOG_PERIODS = { today: "اليوم", yesterday: "أمس", week: "آخر 7 أيام", month: "هذا الشهر" };
function logPeriod(k) {
    if (k === "yesterday") { const d = E.addDays(openDay(), -1); return { from: d, to: d }; }
    const r = periodRange(k); return { from: r.from, to: r.to };
}
/* كل شرط مطبَّق شريحة تُزال وحدها */
function logChips(f) {
    const out = [], add = function (keys, text) { out.push('<button type="button" class="chip" data-unset="' + keys + '" aria-label="إزالة الشرط: ' + esc(text) + '">' + esc(text) + '<i class="ti ti-x" aria-hidden="true"></i></button>'); };
    if (f.no) add("no", "رقم " + f.no);
    if (f.period) add("period,from,to", LOG_PERIODS[f.period]);
    else { if (f.from) add("from", "من " + fmtDay(f.from)); if (f.to) add("to", "إلى " + fmtDay(f.to)); }
    if (f.cur) add("cur", curName(f.cur));
    if (f.pair) add("pair", f.pair);
    if (f.min) add("min", "المبلغ من " + f.min);
    if (f.max) add("max", "المبلغ إلى " + f.max);
    if (f.by) add("by", "المستخدم " + f.by);
    if (f.result) add("result", f.result === "profit" ? "الرابحة" : "الخاسرة");
    if (f.deleted) add("deleted", "مع المحذوفة");
    return out.length ? '<div class="chips">' + out.join("") + (out.length > 1 ? '<button type="button" class="btn sm" data-act="clear"><i class="ti ti-eraser" aria-hidden="true"></i>إزالة الكل</button>' : "") + "</div>" : "";
}
function renderLog(main) {
    const f = ui.logFilter;
    const list = filteredOps();
    const limit = f.limit || 300;
    let total = E.ZERO, totalSyp = E.ZERO;
    list.forEach(function (r) { const x = ST.results[r.id]; if (x && !r.deleted) { total = total.plus(x.profit); totalSyp = totalSyp.plus(x.profitDisplay || E.ZERO); } });
    main.innerHTML = pageHead("سجل العمليات", list.length + " عملية — صافي النتيجة: " + moneyBoth(total, totalSyp)) +
        '<div class="row log-quick"><div class="seg" role="group" aria-label="الفترة">' + [["", "الكل"]].concat(Object.keys(LOG_PERIODS).map(function (k) { return [k, LOG_PERIODS[k]]; })).map(function (p) { const on = p[0] ? f.period === p[0] : !f.period && !f.from && !f.to; return '<button type="button" data-period="' + p[0] + '" aria-pressed="' + on + '" class="' + (on ? "on" : "") + '">' + p[1] + "</button>"; }).join("") + "</div>" + logChips(f) + "</div>" +
        '<details class="card" id="lfBox"' + (ui.logOpen !== undefined ? (ui.logOpen ? " open" : "") : window.innerWidth > 860 || Object.keys(f).some(function (k) { return f[k] && k !== "limit" && k !== "period"; }) ? " open" : "") + '><summary>البحث والتصفية</summary><div class="grid g4" style="margin-top:10px">' +
        '<label class="field"><span>رقم العملية</span><input id="lfNo" value="' + esc(f.no || "") + '"></label>' +
        '<label class="field"><span>من تاريخ</span><input id="lfFrom" type="date" value="' + esc(f.from || "") + '"></label>' +
        '<label class="field"><span>إلى تاريخ</span><input id="lfTo" type="date" value="' + esc(f.to || "") + '"></label>' +
        '<label class="field"><span>العملة</span><select id="lfCur"><option value="">الكل</option>' + curOptions(f.cur, false) + "</select></label>" +
        '<label class="field"><span>زوج العملات</span><select id="lfPair"><option value="">الكل</option>' + uiPairs(S).map(function (p) { return '<option' + (f.pair === p.key ? " selected" : "") + ">" + esc(p.key) + "</option>"; }).join("") + "</select></label>" +
        '<label class="field"><span>النتيجة</span><select id="lfRes"><option value="">الكل</option><option value="profit"' + (f.result === "profit" ? " selected" : "") + '>الرابحة</option><option value="loss"' + (f.result === "loss" ? " selected" : "") + ">الخاسرة</option></select></label>" +
        '<label class="field"><span>المبلغ من</span><input id="lfMin" class="num-in" inputmode="decimal" value="' + esc(f.min || "") + '"></label>' +
        '<label class="field"><span>المبلغ إلى</span><input id="lfMax" class="num-in" inputmode="decimal" value="' + esc(f.max || "") + '"></label>' +
        '<label class="field"><span>المستخدم</span><select id="lfBy"><option value="">الكل</option>' + Array.from(new Set(byType("exchange", true).map(function (r) { return r.createdBy; }).filter(Boolean).concat(f.by || []))).sort().map(function (u) { return "<option" + (f.by === u ? " selected" : "") + ">" + esc(u) + "</option>"; }).join("") + "</select></label>" +
        '<label class="check" style="align-self:end;min-height:44px"><input type="checkbox" id="lfDel"' + (f.deleted ? " checked" : "") + "> إظهار المحذوفة</label>" +
        '<div class="row lf-acts"><button class="btn" data-act="clear"><i class="ti ti-eraser" aria-hidden="true"></i>مسح التصفية</button><button class="btn act-xlsx" data-act="xlsx"><i class="ti ti-table" aria-hidden="true"></i>Excel</button><button class="btn act-print" data-act="print"><i class="ti ti-printer" aria-hidden="true"></i>طباعة</button></div></div></details>' +
        '<div class="table-wrap"><table class="log-table"><thead><tr><th>رقم</th><th>التاريخ</th><th>المبلغ المستلم</th><th>المبلغ المسلّم</th><th>سعر الصرف</th><th>سعر التكلفة</th><th>الربح/الخسارة</th><th>ملاحظات</th><th></th></tr></thead><tbody>' +
        (list.length ? list.slice(0, limit).map(function (r) {
            const x = ST.results[r.id];
            const locked = isClosed(r.day);
            const unitOut = x ? (x.manualUnitCost || x.unitCostOut) : null;
            const amt = function (v, code) { return '<b class="num">' + fmt(v, E.decimalsOf(S, code)) + '</b> <small class="muted">' + esc(sym(code)) + "</small>"; };
            return '<tr data-rec="' + esc(r.id) + '" class="' + (r.deleted ? "deleted" : "") + '"><td class="ltr"><b>' + esc(r.no) + "</b></td><td>" + fmtDay(r.day) + ' <small class="num muted">' + esc(fmtTime(r.at)) +
                "</small></td><td>" + amt(r.inAmt, r.inCur) + "</td><td>" + amt(r.outAmt, r.outCur) + '</td><td class="num">' + fmtTrim(r.rate, 6) +
                '</td><td class="small">' + (unitOut ? esc(fmtCostRate(unitOut, r.outCur)) + (r.costMethod === "manual" ? " (يدوي)" : "") : "—") +
                "</td><td>" + (x ? money(x.profit, x.sypRate || null) : "—") +
                '</td><td class="wrap small">' + esc(r.note || "") + (r.deleted ? '<br><span class="neg">محذوفة: ' + esc(r.deleteReason || "") + "</span>" : "") + '</td><td class="row-acts">' +
                (!r.deleted && locked ? '<span class="badge"><i class="ti ti-lock" aria-hidden="true"></i>مقفل</span>' : "") +
                (!r.deleted && !locked && can("editOp") ? '<button class="btn sm act-edit" data-edit="' + esc(r.id) + '"><i class="ti ti-edit" aria-hidden="true"></i>تعديل</button>' : "") +
                '<button class="btn sm" data-hist="' + esc(r.id) + '" title="سجل التدقيق" aria-label="سجل التدقيق"><i class="ti ti-history"></i></button>' +
                (!r.deleted && !locked && can("editOp") ? '<button class="btn sm act-danger" data-del="' + esc(r.id) + '"><i class="ti ti-trash" aria-hidden="true"></i>حذف</button>' : "") + "</td></tr>";
        }).join("") : '<tr><td colspan="9" class="empty">لا توجد عمليات مطابقة</td></tr>') + "</tbody></table></div>" +
        (list.length > limit ? '<div class="row" style="margin-top:10px"><button class="btn" data-act="more">عرض المزيد (' + (list.length - limit) + ")</button></div>" : "");

    const bindF = function (id, key, ev) {
        $(id).addEventListener(ev || "change", function (e) { f[key] = e.target.type === "checkbox" ? e.target.checked : e.target.value; f.limit = 300; renderLog(main); });
    };
    ["#lfFrom", "#lfTo"].forEach(function (q) { $(q).addEventListener("change", function () { f.period = ""; }); });
    ["min", "max"].forEach(function (k) {
        const el = $(k === "min" ? "#lfMin" : "#lfMax");
        el.addEventListener("change", function () {
            const v = el.value.trim(), n = E.parse(v);
            if (v && !n) { el.classList.add("invalid"); toast("مبلغ غير مفهوم: " + esc(v) + ". اكتب رقماً مثل 1500.", "bad"); return; }
            f[k] = n ? fmtTrim(n) : ""; f.limit = 300; renderLog(main);
        });
    });
    $("#lfBox summary").addEventListener("click", function () { ui.logOpen = !$("#lfBox").open; }); /* ضغطة المستخدم فقط، لا الفتح الأولي */
    bindF("#lfBy", "by");
    bindF("#lfFrom", "from"); bindF("#lfTo", "to"); bindF("#lfCur", "cur"); bindF("#lfPair", "pair"); bindF("#lfRes", "result"); bindF("#lfDel", "deleted");
    $("#lfNo").addEventListener("change", function (e) { f.no = e.target.value.trim(); renderLog(main); });
    main.onclick = function (e) {
        const ed = e.target.closest("[data-edit]");
        if (ed) { startEdit(ed.dataset.edit); return; }
        const del = e.target.closest("[data-del]");
        if (del) { deleteRecordFlow(del.dataset.del); return; }
        const h = e.target.closest("[data-hist]");
        if (h) { showAuditFor(h.dataset.hist); return; }
        const pd = e.target.closest("[data-period]");
        if (pd) { const k = pd.dataset.period; f.period = k; f.from = ""; f.to = ""; if (k) Object.assign(f, logPeriod(k)); f.limit = 300; renderLog(main); $('[data-period="' + k + '"]', main).focus(); return; }
        const un = e.target.closest("[data-unset]");
        if (un) { un.dataset.unset.split(",").forEach(function (k) { f[k] = ""; }); f.limit = 300; renderLog(main); return; }
        const b = e.target.closest("[data-act]");
        if (!b) return;
        if (b.dataset.act === "clear") { ui.logFilter = {}; renderLog(main); }
        if (b.dataset.act === "more") { f.limit = limit + 300; renderLog(main); }
        if (b.dataset.act === "xlsx" || b.dataset.act === "print") {
            const rep = reportOps(list.filter(function (r) { return !r.deleted; }), "سجل العمليات");
            if (b.dataset.act === "xlsx") exportReportXlsx(rep); else printReport(rep);
        }
    };
}
function startEdit(id) {
    const r = records.get(id);
    if (!r || r.deleted) return;
    if (isClosed(r.day)) { toast("يوم هذه العملية مقفل. أعد فتح اليوم أولاً.", "bad"); return; }
    ui.ex = {
        id: r.id, editId: r.id, inCur: r.inCur, outCur: r.outCur, inAmt: r.inAmt, rate: r.rate, outAmt: r.outAmt, basis: "rate",
        costMethod: r.costMethod || "avg", manualRate: r.manualRate || "", note: r.note || "", saving: false, baseUpdatedAt: r.updatedAt || ""
    };
    go("exchange");
}
function showAuditFor(id) {
    const list = byType("audit").filter(function (a) { return a.refId === id; }).sort(function (a, b) { return a.at < b.at ? -1 : 1; });
    const r = records.get(id);
    const names = { edit: "تعديل", delete: "حذف", reopen: "إعادة فتح", settle: "تسوية", cost: "تعديل تكلفة", reapprove: "إعادة اعتماد" };
    const row = function (json) {
        try {
            const o = JSON.parse(json);
            if (o.type !== "exchange") return esc(describeRecord(o));
            return esc(o.inAmt + " " + o.inCur + " ← " + o.outAmt + " " + o.outCur + " @ " + o.rate + (o.note ? " — " + o.note : ""));
        } catch (e) { return ""; }
    };
    modal("<h3>سجل التدقيق " + esc(r ? r.no || "" : "") + "</h3>" +
        (r ? '<p class="small muted">أُنشئت: ' + esc(fmtDateTime(r.createdAt)) + " بواسطة " + esc(r.createdBy || "") + (r.device ? " (جهاز " + esc(r.device) + ")" : "") + "</p>" : "") +
        (list.length ? '<div class="table-wrap"><table><thead><tr><th>الوقت</th><th>الإجراء</th><th>بواسطة</th><th>قبل</th><th>السبب</th></tr></thead><tbody>' +
            list.map(function (a) { return "<tr><td>" + esc(fmtDateTime(a.at)) + "</td><td>" + esc(names[a.action] || a.action) + "</td><td>" + esc(a.createdBy || "") + '</td><td class="wrap small ltr">' + row(a.before) + '</td><td class="wrap">' + esc(a.reason) + (a.impact ? '<br><span class="muted small">الربح: ' + fmt(a.impact.netBefore, 2) + " ← " + fmt(a.impact.netAfter, 2) + " $</span>" : "") + "</td></tr>"; }).join("") +
            "</tbody></table></div>" : '<p class="empty">لا توجد تعديلات على هذا السجل.</p>') +
        '<div class="actions"><button class="btn" data-modal="cancel">إغلاق</button></div>', { wide: true });
}

/* =========================================================
   الأرباح والخسائر
   ========================================================= */
function periodRange(period) {
    const today = openDay();
    if (period === "today") return { from: today, to: today, label: "اليوم " + fmtDay(today) };
    if (period === "week") return { from: E.addDays(today, -6), to: today, label: "آخر 7 أيام" };
    if (period === "month") return { from: today.slice(0, 7) + "-01", to: today.slice(0, 7) + "-31", label: monthName(today.slice(0, 7)) };
    if (period === "year") return { from: today.slice(0, 4) + "-01-01", to: today.slice(0, 4) + "-12-31", label: "سنة " + today.slice(0, 4) };
    return { from: "0000-00-00", to: "9999-12-31", label: "الأرباح التراكمية (كل الفترات)" };
}
/* من أين جاءت قيمة الصندوق؟ كل بند مرة واحدة، والمجموع = القيمة الدفترية للأرصدة */
function identityCard() {
    const x = E.identity(ST), t = x.totals;
    const row = function (l, v, c) { return '<tr class="' + (c || "") + '"><td>' + l + '</td><td class="num">' + (v.lt(0) ? "−" : "") + fmtUSD(v.abs()) + "</td></tr>"; };
    return '<div class="card"><div class="row"><h3 style="margin:0">مطابقة الصندوق (كل الفترات)</h3><span class="spacer"></span><span class="badge ' + (x.ok ? "ok" : "bad") + '">' + (x.ok ? "متوازن" : "فرق " + fmt(x.diff, 2) + " $") + '</span></div><div class="table-wrap" style="margin-top:12px"><table><tbody>' +
        row("الرصيد الافتتاحي", x.opening) + row("+ إضافات رأس المال", t.capitalIn) + (t.nonCashIn.isZero() ? "" : row("+ إضافات غير نقدية", t.nonCashIn)) + row("− سحوبات الصندوق", t.capitalOut.neg()) +
        row("+ صافي الأرباح المحققة", E.realized(t)) + row("+ تسويات التكلفة", E.adjustments(t)) + row("+ فروقات الجرد", t.inventory) + row("− سحوبات الأرباح", t.withdrawals.neg()) +
        row("= القيمة الدفترية للصندوق", x.book, "total") + "</tbody></table></div></div>";
}
function renderPnl(main) {
    const per = ui.pnlPeriod;
    const rg = periodRange(per);
    const t = sumDays(function (k) { return k >= rg.from && k <= rg.to; });
    const ops = byType("exchange").filter(function (r) { return r.day >= rg.from && r.day <= rg.to; });
    const byPair = {};
    let margin = E.ZERO;
    ops.forEach(function (r) {
        const x = ST.results[r.id]; if (!x) return;
        const k = E.pairOf(S, r.inCur, r.outCur).key;
        const b = byPair[k] || (byPair[k] = { n: 0, profit: E.ZERO, loss: E.ZERO, net: E.ZERO, syp: E.ZERO });
        b.n++; b.net = b.net.plus(x.profit); b.syp = b.syp.plus(x.profitDisplay || E.ZERO);
        if (x.profit.gt(0)) b.profit = b.profit.plus(x.profit); else b.loss = b.loss.plus(x.profit.neg());
        if (x.margin) margin = margin.plus(x.margin);
    });
    const lifetime = sumDays(function () { return true; });
    const unreal = E.unrealized(ST, S);
    const periods = { today: "اليوم", week: "الأسبوع", month: "الشهر", year: "السنة", all: "تراكمي" };
    main.innerHTML = pageHead("الأرباح والخسائر", "جميع الأرباح محسوبة بالدولار (عملة القياس) ويظهر مقابلها بالليرة السورية الجديدة.") +
        '<div class="seg" style="margin-bottom:14px">' + Object.keys(periods).map(function (k) { return '<button data-per="' + k + '" class="' + (per === k ? "on" : "") + '">' + periods[k] + "</button>"; }).join("") + "</div>" +
        "<h3>" + esc(rg.label) + "</h3>" +
        '<div class="grid g4" style="margin-bottom:16px">' +
        '<div class="kpi profit"><div class="label">أرباح العمليات الموجبة</div><div class="value pos">' + moneyBoth(t.profit, t.profitSyp, { noColor: true }) + "</div></div>" +
        '<div class="kpi loss"><div class="label">خسائر العمليات السالبة</div><div class="value neg">' + moneyBoth(t.loss, t.lossSyp, { noColor: true }) + "</div></div>" +
        '<div class="kpi ' + (E.realized(t).lt(0) ? "loss" : "profit") + '"><div class="label">صافي الأرباح المحققة</div><div class="value">' + moneyBoth(E.realized(t), t.sypEquivalent) + '</div><div class="sub">' + t.count + " عملية</div></div>" +
        '<div class="kpi info"><div class="label">هامش السعر مقابل المرجع</div><div class="value">' + money(margin, marketRate()) + '</div><div class="sub">للمقارنة مع الربح المحاسبي</div></div></div>' +
        '<div class="card"><h3>النتيجة المفصلة</h3><div class="table-wrap"><table><tbody>' +
        "<tr><td>أرباح عمليات الصرافة</td><td class=\"num\">" + moneyBoth(t.profit, t.profitSyp) + "</td></tr>" +
        "<tr><td>خسائر العمليات</td><td class=\"num\">" + moneyBoth(t.loss.neg(), t.lossSyp.neg()) + "</td></tr>" +
        "<tr><td>أرباح الرسوم والمبالغ الإضافية</td><td class=\"num\">" + moneyBoth(t.income, t.incomeSyp) + "</td></tr>" +
        '<tr class="total"><td>صافي الأرباح المحققة</td><td class="num">' + moneyBoth(E.realized(t), t.sypEquivalent) + "</td></tr>" +
        "<tr><td>فروقات الجرد المعتمدة</td><td class=\"num\">" + money(t.inventory) + "</td></tr>" +
        "<tr><td>تسويات التكلفة (خارج الربح)</td><td class=\"num\">" + money(t.costAdj) + "</td></tr>" +
        "<tr><td>فرق التكلفة اليدوية (خارج الربح)</td><td class=\"num\">" + money(t.valuation) + "</td></tr>" +
        (t.withdrawFx.isZero() ? "" : "<tr><td>فرق قيمة السحوبات عن تكلفتها (خارج الربح)</td><td class=\"num\">" + money(t.withdrawFx) + "</td></tr>") +
        (t.coverage.isZero() ? "" : "<tr><td>فرق تغطية رصيد سالب (خارج الربح)</td><td class=\"num\">" + money(t.coverage) + "</td></tr>") +
        "<tr><td>سحوبات الأرباح (ليست خسارة)</td><td class=\"num\">" + fmtUSD(t.withdrawals) + "</td></tr>" +
        "<tr><td>إضافات رأس المال / سحوبات الصندوق (ليست ربحاً)</td><td class=\"num\">" + fmtUSD(t.capitalIn) + " / " + fmtUSD(t.capitalOut) + "</td></tr>" +
        "<tr><td>إضافات رصيد غير نقدية (ليست ربحاً)</td><td class=\"num\">" + fmtUSD(t.nonCashIn) + "</td></tr>" +
        '<tr class="total"><td>الأرباح المتبقية القابلة للسحب (كل الفترات)</td><td class="num">' + money(E.withdrawable(lifetime)) + "</td></tr>" +
        "<tr><td>أرباح غير محققة حالياً (إعادة تقييم الأرصدة)</td><td class=\"num\">" + money(unreal.total, marketRate()) + "</td></tr>" +
        "</tbody></table></div>" +
        '<p class="muted small">المتبقي للسحب = صافي الأرباح المحققة + فروقات الجرد − السحوبات. تسويات التكلفة لا تدخل فيه، وأثرها يظهر في أرباح العمليات اللاحقة عبر المتوسط الجديد.</p><p class="muted small">سياسة الاعتراف بالأرباح الحالية: ' + (S.valuation === "cost" ? "«عند العودة إلى الدولار» — تبديل عملتين غير الدولار لا يحقق ربحاً حتى تُستبدل العملة بدولار." : "«التقييم المرجعي» — العملة المستلمة تُقيَّم بالسعر المرجعي وقت العملية، والربح = قيمتها − التكلفة الدفترية للعملة المسلّمة.") + " يختلف هامش السعر عن الربح المحاسبي حين تختلف تكلفة شراء العملة المسلّمة عن سعرها المرجعي الحالي.</p></div>" +
        identityCard() +
        '<div class="card"><h3>الأرباح حسب زوج العملات</h3><div class="table-wrap"><table><thead><tr><th>الزوج</th><th>العمليات</th><th>الأرباح</th><th>الخسائر</th><th>الصافي</th></tr></thead><tbody>' +
        (Object.keys(byPair).length ? Object.keys(byPair).sort().map(function (k) {
            const b = byPair[k];
            return '<tr><td class="ltr">' + esc(k) + "</td><td>" + b.n + '</td><td class="num pos">' + fmt(b.profit, 2) + '</td><td class="num neg">' + fmt(b.loss, 2) + '</td><td class="num">' + moneyBoth(b.net, b.syp) + "</td></tr>";
        }).join("") : '<tr><td colspan="5" class="empty">لا توجد عمليات في هذه الفترة</td></tr>') + "</tbody></table></div></div>" +
        '<div class="card"><h3>الأرباح غير المحققة حسب العملة</h3><div class="table-wrap"><table><thead><tr><th>العملة</th><th>الرصيد</th><th>القيمة الدفترية $</th><th>القيمة بالسعر المرجعي $</th><th>الفرق</th></tr></thead><tbody>' +
        curs(S).map(function (c) {
            const st = ST.curs[c.code], u = unreal.byCur[c.code];
            const ref = c.code === S.base ? E.ONE : ST.refs[c.code];
            return "<tr><td>" + esc(c.name) + '</td><td class="num">' + fmtCur(st.qty, c.code) + '</td><td class="num">' + fmt(st.book, 2) + '</td><td class="num">' + (ref ? fmt(st.qty.div(ref), 2) : "—") + '</td><td class="num ' + (u ? cls(u) : "") + '">' + (u ? fmt(u, 2) : "—") + "</td></tr>";
        }).join("") + "</tbody></table></div></div>";
    main.onclick = function (e) { const b = e.target.closest("[data-per]"); if (b) { ui.pnlPeriod = b.dataset.per; renderPnl(main); } };
}

/* =========================================================
   إقفال اليوم وترحيل الأرباح
   ========================================================= */
function snapshotTable(snap) {
    const rate = E.parse(snap.displayRate);
    return '<div class="kv">' +
        "<div>عدد العمليات</div><div>" + snap.count + "</div>" +
        "<div>إجمالي الأرباح</div><div>" + snapMoney(snap, "profit", { noColor: true }) + "</div>" +
        "<div>إجمالي الخسائر</div><div>" + snapMoney(snap, "loss", { noColor: true }) + "</div>" +
        "<div>الرسوم والمبالغ الإضافية</div><div>" + snapMoney(snap, "income") + "</div>" +
        "<div>صافي الأرباح المحققة</div><div>" + snapMoney(snap, "net") + "</div>" +
        "<div>تسويات التكلفة (خارج الربح)</div><div>" + money(E.adjustments(snap), rate) + "</div>" +
        "<div>فروقات الجرد</div><div>" + money(snap.inventory, rate) + "</div>" +
        "<div>سحوبات الأرباح</div><div>" + fmtUSD(snap.withdrawals) + "</div>" +
        "<div>سعر تحويل الدولار وقت الإقفال</div><div class=\"num\">" + (rate ? fmtTrim(rate, 4) + " " + esc(sym(S.display)) : "—") + "</div></div>" +
        '<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>العملة</th><th>الرصيد</th><th>متوسط التكلفة</th><th>القيمة الدفترية $</th></tr></thead><tbody>' +
        Object.keys(snap.balances || {}).filter(function (k) { return E.curInfo(S, k); }).map(function (k) {
            const b = snap.balances[k];
            return "<tr><td>" + esc(curName(k)) + '</td><td class="num">' + fmtCur(b.qty, k) + (b.nonCash ? ' <span class="muted small">(منه غير نقدي ' + fmtCur(b.nonCash, k) + ")</span>" : "") + "</td><td>" + (b.avg ? esc(fmtCostRate(b.avg, k)) : "—") + '</td><td class="num">' + fmt(b.book, 2) + "</td></tr>";
        }).join("") + "</tbody></table></div>";
}
function renderClose(main) {
    const today = openDay();
    const pending = unclosedDays(today);
    const stale = staleCloses();
    const reopened = byType("close").filter(function (c) { return c.status === "reopened"; }).sort(function (a, b) { return a.day < b.day ? -1 : 1; });
    const snap = E.closeSnapshot(ST, today, S);
    const allowed = can("close");
    main.innerHTML = pageHead("إقفال اليوم وترحيل الأرباح", "الإقفال لا يصفّر أرصدة الصندوق: تنتقل الأرصدة والتكاليف إلى اليوم التالي كما هي.") +
        '<div class="alerts" id="alerts">' + globalAlerts() + "</div>" +
        '<div class="grid g2"><div class="card"><h3>اليوم المحاسبي الحالي: ' + fmtDay(today) + "</h3>" + snapshotTable(snap) +
        '<div class="row" style="margin-top:14px"><button class="btn success big" data-act="close-today"' + (allowed ? "" : " disabled") + '><i class="ti ti-lock" aria-hidden="true"></i>' + "إقفال اليوم وترحيل الأرباح</button></div>" +
        (pending.filter(function (d) { return d < today; }).length ? '<p class="muted small">سيتم إقفال الأيام السابقة غير المقفلة أولاً بالترتيب: ' + pending.filter(function (d) { return d < today; }).map(fmtDay).join("، ") + "</p>" : "") +
        "</div>" +
        '<div class="card"><h3>إعدادات الإقفال</h3><div class="kv"><div>الوضع</div><div>' + (S.closeMode === "auto" ? "تلقائي" : "يدوي") + "</div><div>بداية اليوم المحاسبي</div><div>الساعة " + String(S.dayStartHour).padStart(2, "0") + ":00</div><div>المنطقة الزمنية</div><div class=\"ltr\">" + esc(S.timeZone) + "</div></div>" +
        '<p class="muted small">الإقفال التلقائي يعمل والمتصفح مفتوح عند حلول الوقت، وعند فتح النظام من جديد يُقفل الأيام الماضية غير المقفلة. لا يُعد مضموناً والمتصفح مغلق.</p>' +
        '<button class="btn" data-stab="accounting">تغيير الإعدادات</button></div></div>' +
        (stale.length ? '<div class="card"><h3>أيام تحتاج إعادة اعتماد</h3><p class="muted small">تغيّرت نتائج هذه الأيام بعد إقفالها بسبب تعديلات في أيام سابقة. تُعتمد بالترتيب الزمني.</p><div class="row">' + stale.map(function (d) { return '<span class="badge warn">' + fmtDay(d) + "</span>"; }).join("") +
            '<button class="btn success" data-act="reapprove"' + (allowed ? "" : " disabled") + '><i class="ti ti-check" aria-hidden="true"></i>' + "إعادة اعتماد بالترتيب</button></div></div>" : "") +
        (reopened.length ? '<div class="card"><h3>أيام معاد فتحها</h3><div class="table-wrap"><table><thead><tr><th>اليوم</th><th>سبب إعادة الفتح</th><th>بواسطة</th><th>النتيجة السابقة</th><th></th></tr></thead><tbody>' +
            reopened.map(function (c) {
                return "<tr><td>" + fmtDay(c.day) + '</td><td class="wrap">' + esc(c.reopenReason || "") + "</td><td>" + esc(c.reopenedBy || "") + "</td><td>" + snapMoney(c.snapshot, "net") + '</td><td><button class="btn sm success" data-reclose="' + c.day + '"' + (allowed ? "" : " disabled") + '><i class="ti ti-lock" aria-hidden="true"></i>' + "إعادة الإقفال</button></td></tr>";
            }).join("") + "</tbody></table></div></div>" : "") +
        '<div class="card"><h3>إعادة فتح يوم مقفل</h3><div class="row"><select id="reDay" aria-label="اليوم المراد إعادة فتحه" style="width:auto">' +
        byType("close").filter(function (c) { return c.status === "closed"; }).sort(function (a, b) { return a.day < b.day ? 1 : -1; }).map(function (c) { return '<option value="' + c.day + '">' + fmtDay(c.day) + "</option>"; }).join("") +
        '</select><button class="btn act-edit" data-act="reopen"' + (allowed ? "" : " disabled") + '><i class="ti ti-lock-open" aria-hidden="true"></i>' + "إعادة فتح اليوم</button></div>" +
        '<p class="muted small">بعد إعادة الفتح يُسمح بتعديل عمليات اليوم، وتبقى نتيجة الإقفال السابقة محفوظة، ولا تُعرض النتائج المعدلة كمعتمدة حتى إعادة الإقفال.</p></div>';

    main.onclick = async function (e) {
        if (e.target.closest("[data-stab]")) { openSettings("accounting"); return; }
        const g = e.target.closest("[data-go]");
        if (g) { go(g.dataset.go); return; }
        const rc = e.target.closest("[data-reclose]");
        if (rc) {
            const d = rc.dataset.reclose;
            const earlier = unclosedDays(d).filter(function (x) { return x < d; });
            if (earlier.length) { toast("أقفل الأيام السابقة أولاً: " + earlier.map(fmtDay).join("، "), "bad"); return; }
            if (!(await confirmBox("إعادة إقفال " + fmtDay(d), snapshotTable(E.closeSnapshot(ST, d, S)), "إعادة الإقفال", "save", "lock"))) return;
            try { await commit([buildClose(d, false, "إعادة إقفال بعد التعديل")], { validate: false }); toast("أُعيد إقفال " + fmtDay(d), "ok"); render(); }
            catch (er) { toast(failText(er), "bad"); }
            return;
        }
        const b = e.target.closest("[data-act]");
        if (!b) return;
        if (b.dataset.act === "close-today") {
            const list = unclosedDays(today); if (list.indexOf(today) < 0) list.push(today);
            if (!(await confirmBox("إقفال اليوم " + fmtDay(today), (list.length > 1 ? "<p>سيتم إقفال: " + list.map(fmtDay).join("، ") + "</p>" : "") + snapshotTable(snap) + '<p class="muted small">بعد الإقفال تُسجل العمليات الجديدة في اليوم التالي، ولا يمكن تعديل عمليات هذا اليوم إلا بإعادة فتحه.</p>', "إقفال اليوم وترحيل الأرباح", "save", "lock"))) return;
            b.disabled = true;
            try { const n = await closeUpTo(today, false); toast("تم إقفال " + n + " يوم وترحيل الأرباح. اليوم المحاسبي المفتوح الآن: " + fmtDay(openDay()), "ok", 7000); render(); }
            catch (er) { toast(failText(er), "bad"); b.disabled = false; }
        }
        if (b.dataset.act === "reapprove") {
            const list = staleCloses();
            const rows = list.map(function (d) {
                const o = closeOf(d).snapshot, n = E.closeSnapshot(ST, d, S), r0 = E.realized(o), r1 = E.realized(n);
                return "<tr><td>" + fmtDay(d) + '</td><td class="num">' + fmt(r0, 2) + '</td><td class="num">' + fmt(r1, 2) + '</td><td class="num ' + cls(r1.minus(r0)) + '">' + fmt(r1.minus(r0), 2) +
                    '</td><td class="num">' + fmt(E.adjustments(n).minus(E.adjustments(o)), 2) + "</td></tr>";
            }).join("");
            const reason = await promptBox("إعادة اعتماد الأيام المتأثرة", '<div class="table-wrap"><table><thead><tr><th>اليوم</th><th>الربح المعتمد سابقاً $</th><th>الربح الجديد $</th><th>الفرق $</th><th>فرق تسويات التكلفة $</th></tr></thead><tbody>' + rows +
                '</tbody></table></div><p class="muted small">تبقى النتائج السابقة محفوظة في تفاصيل الإقفال.</p>', "سبب إعادة الاعتماد", { kind: "save", okText: "اعتماد النتائج الجديدة" });
            if (!reason) return;
            try {
                const changes = [];
                list.forEach(function (d) {
                    const old = clone(closeOf(d)), c = buildClose(d, false, reason);
                    changes.push(c, audit("reapprove", c, old, reason, { netBefore: E.realized(old.snapshot).toFixed(), netAfter: E.realized(c.snapshot).toFixed() }));
                });
                await commit(changes, { validate: false }); toast("تمت إعادة الاعتماد", "ok"); render();
            }
            catch (er) { toast(failText(er), "bad"); }
        }
        if (b.dataset.act === "reopen") {
            const d = $("#reDay").value;
            if (!d) { toast("لا توجد أيام مقفلة", "info"); return; }
            const reason = await promptBox("إعادة فتح اليوم " + fmtDay(d), "<p>النتيجة المعتمدة الآن: <b>" + snapMoney(closeOf(d).snapshot, "net") + "</b> من " + closeOf(d).snapshot.count + " عملية. تبقى محفوظة، ويحتاج اليوم إلى إعادة إقفال بعد التعديل.</p>", "سبب إعادة الفتح", { kind: "edit", icon: "lock-open", okText: "إعادة فتح اليوم" });
            if (!reason) return;
            const c = clone(closeOf(d));
            const before = clone(c);
            Object.assign(c, { status: "reopened", reopenedAt: nowISO(), reopenedBy: me.username, reopenReason: reason });
            try {
                await commit([c, audit("reopen", c, before, reason)], {
                    validate: false,
                    check: function (next, st, s2, prev) { const p = prev.get("close-" + d); return !p || p.status !== "closed" || (p.updatedAt || "") !== (before.updatedAt || "") ? "تغيّر إقفال هذا اليوم من جهاز أو تبويب آخر. أعد فتح الصفحة." : null; }
                });
                toast("أُعيد فتح " + fmtDay(d), "ok"); render();
            }
            catch (er) { toast(failText(er), "bad"); }
        }
    };
}

/* =========================================================
   سجل الأرباح المرحّلة (الأيام المقفلة)
   ========================================================= */
function closedRows(filter) {
    filter = filter || {};
    return byType("close").filter(function (c) {
        return (!filter.from || c.day >= filter.from) && (!filter.to || c.day <= filter.to);
    }).sort(function (a, b) { return a.day < b.day ? -1 : 1; });
}
function renderRegister(main) {
    const f = ui.registerFilter;
    const rows = closedRows(f);
    const stale = staleCloses();
    let cum = E.ZERO, cumD = E.ZERO;
    const months = {}, years = {};
    const body = rows.map(function (c) {
        const s = c.snapshot, netSyp = snapSyp(s, "net"), net = E.realized(s);
        cum = cum.plus(net); cumD = cumD.plus(netSyp || E.ZERO);
        const m = c.day.slice(0, 7), y = c.day.slice(0, 4);
        [[months, m], [years, y]].forEach(function (pair) {
            const o = pair[0][pair[1]] || (pair[0][pair[1]] = { count: 0, profit: E.ZERO, loss: E.ZERO, net: E.ZERO, disp: E.ZERO });
            o.count += Number(s.count); o.profit = o.profit.plus(s.profit); o.loss = o.loss.plus(s.loss); o.net = o.net.plus(net); o.disp = o.disp.plus(netSyp || E.ZERO);
        });
        const status = c.status === "reopened" ? '<span class="badge warn">معاد فتحه</span>' : (stale.indexOf(c.day) >= 0 ? '<span class="badge warn">يحتاج إعادة اعتماد</span>' : '<span class="badge ok">معتمد</span>');
        return "<tr><td>" + fmtDay(c.day) + "</td><td>" + s.count + '</td><td class="num pos">' + fmt(s.profit, 2) + '</td><td class="num neg">' + fmt(s.loss, 2) + '</td><td class="num ' + cls(net) + '">' + fmt(net, 2) +
            '</td><td class="num ' + cls(net) + '">' + (netSyp ? fmt(netSyp, E.decimalsOf(S, S.display)) : "—") + '</td><td class="num">' + fmt(cum, 2) + "</td><td>" + status + (c.auto ? ' <span class="badge">تلقائي</span>' : "") +
            '</td><td><button class="btn sm" data-detail="' + c.day + '">تفاصيل</button><button class="btn sm act-print" data-print="' + c.day + '"><i class="ti ti-printer" aria-hidden="true"></i>طباعة</button></td></tr>';
    }).join("");
    const aggTable = function (title, obj, labelFn) {
        const keys = Object.keys(obj).sort();
        return '<div class="card"><h3>' + title + '</h3><div class="table-wrap"><table><thead><tr><th>الفترة</th><th>العمليات</th><th>الأرباح $</th><th>الخسائر $</th><th>الصافي $</th><th>الصافي ' + esc(sym(S.display)) + "</th></tr></thead><tbody>" +
            (keys.length ? keys.map(function (k) { const o = obj[k]; return "<tr><td>" + esc(labelFn(k)) + "</td><td>" + o.count + '</td><td class="num pos">' + fmt(o.profit, 2) + '</td><td class="num neg">' + fmt(o.loss, 2) + '</td><td class="num ' + cls(o.net) + '">' + fmt(o.net, 2) + '</td><td class="num ' + cls(o.net) + '">' + fmt(o.disp, E.decimalsOf(S, S.display)) + "</td></tr>"; }).join("") : '<tr><td colspan="6" class="empty">لا يوجد</td></tr>') +
            "</tbody></table></div></div>";
    };
    main.innerHTML = pageHead("سجل الأرباح اليومية", "نتائج الأيام المقفلة محفوظة بصورة مستقلة كما اعتُمدت وقت الإقفال.") +
        '<div class="card"><div class="row"><label class="field"><span>من</span><input type="date" id="rgFrom" value="' + esc(f.from || "") + '"></label><label class="field"><span>إلى</span><input type="date" id="rgTo" value="' + esc(f.to || "") + '"></label>' +
        '<span class="spacer"></span><button class="btn act-xlsx" data-act="xlsx"><i class="ti ti-table" aria-hidden="true"></i>تصدير Excel</button><button class="btn act-print" data-act="print"><i class="ti ti-printer" aria-hidden="true"></i>طباعة</button></div></div>' +
        '<div class="kpi" style="margin-bottom:16px"><div class="label">الأرباح التراكمية المرحّلة</div><div class="value">' + money(cum, null) + ' <span class="muted small">≈ ' + fmtCur(cumD, S.display) + " (كما اعتُمدت عند الإقفال)</span></div></div>" +
        '<div class="table-wrap" style="margin-bottom:16px"><table><thead><tr><th>التاريخ</th><th>العمليات</th><th>الأرباح $</th><th>الخسائر $</th><th>الصافي $</th><th>الصافي ' + esc(sym(S.display)) + "</th><th>التراكمي $</th><th>الحالة</th><th></th></tr></thead><tbody>" +
        (body || '<tr><td colspan="9" class="empty">لا توجد أيام مقفلة بعد</td></tr>') + "</tbody></table></div>" +
        '<div class="grid g2">' + aggTable("الإجمالي الشهري", months, monthName) + aggTable("الإجمالي السنوي", years, function (y) { return "سنة " + y; }) + "</div>";
    $("#rgFrom").addEventListener("change", function (e) { f.from = e.target.value; renderRegister(main); });
    $("#rgTo").addEventListener("change", function (e) { f.to = e.target.value; renderRegister(main); });
    main.onclick = function (e) {
        const d = e.target.closest("[data-detail]");
        if (d) { showCloseDetail(d.dataset.detail); return; }
        const p = e.target.closest("[data-print]");
        if (p) { printReport(reportDayClose(p.dataset.print)); return; }
        const b = e.target.closest("[data-act]");
        if (!b) return;
        const rep = buildReport("carried", f.from || "", f.to || "");
        if (b.dataset.act === "xlsx") exportReportXlsx(rep); else printReport(rep);
    };
}
function showCloseDetail(day) {
    const c = closeOf(day);
    if (!c) return;
    const ops = byType("exchange").filter(function (r) { return r.day === day; }).sort(E.sortLedger);
    modal("<h3>تقرير إقفال " + fmtDay(day) + "</h3>" +
        '<p class="small muted">أُقفل: ' + esc(fmtDateTime(c.closedAt)) + " بواسطة " + esc(c.closedBy || "") + (c.auto ? " (تلقائي)" : "") + (c.status === "reopened" ? ' — <span class="warn-c">معاد فتحه: ' + esc(c.reopenReason || "") + "</span>" : "") + "</p>" +
        snapshotTable(c.snapshot) +
        (c.history && c.history.length ? "<details style=\"margin-top:12px\"><summary>نتائج إقفال سابقة (" + c.history.length + ")</summary>" + c.history.map(function (h) {
            return '<div class="card" style="margin-top:8px"><div class="small muted">أُقفل ' + esc(fmtDateTime(h.closedAt)) + (h.reopenReason ? " — أعيد فتحه: " + esc(h.reopenReason) : "") + (h.note ? " — " + esc(h.note) : "") + "</div>" + snapMoney(h.snapshot, "net") + " — " + h.snapshot.count + " عملية</div>";
        }).join("") + "</details>" : "") +
        "<h4 style=\"margin-top:14px\">عمليات اليوم (" + ops.length + ")</h4>" +
        '<div class="table-wrap"><table><thead><tr><th>رقم</th><th>الوقت</th><th>استلام</th><th>تسليم</th><th>السعر</th><th>الربح $</th></tr></thead><tbody>' +
        ops.map(function (r) { const x = ST.results[r.id]; return '<tr><td class="ltr">' + esc(r.no) + '</td><td class="num">' + esc(fmtTime(r.at)) + "</td><td>" + fmtCur(r.inAmt, r.inCur) + "</td><td>" + fmtCur(r.outAmt, r.outCur) + '</td><td class="num">' + fmtTrim(r.rate, 6) + '</td><td class="num ' + (x ? cls(x.profit) : "") + '">' + (x ? fmt(x.profit, 2) : "") + "</td></tr>"; }).join("") +
        "</tbody></table></div>" +
        '<div class="actions"><button class="btn act-print" data-modal="print"><i class="ti ti-printer" aria-hidden="true"></i>طباعة</button><button class="btn act-xlsx" data-modal="xlsx"><i class="ti ti-table" aria-hidden="true"></i>Excel</button><button class="btn" data-modal="cancel">إغلاق</button></div>', { wide: true })
        .then(function (v) {
            if (v === "print") printReport(reportDayClose(day));
            if (v === "xlsx") exportReportXlsx(reportDayClose(day));
        });
}

/* =========================================================
   سحب الأرباح
   ========================================================= */
/* السعر محفوظ «وحدات لكل دولار»؛ يُعرض باتجاه الزوج المعتاد */
function wdRateText(r) { return r.cur === S.base ? "1" : fmtCostRate(E.ONE.div(E.dec(r.rate || 1)), r.cur); }
function renderWithdraw(main) {
    const allowed = can("withdraw");
    const all = sumDays(function () { return true; });
    const realized = E.realized(all);
    const available = E.withdrawable(all);
    const list = byType("withdrawal", true).sort(E.sortLedger).reverse();
    const firstCur = ui.wdCur || S.display;
    main.innerHTML = pageHead("سحب الأرباح", "السحب يخفض رصيد الصندوق ولا يُعد خسارة تشغيلية ولا يغيّر أرباح الأيام السابقة.") +
        '<div class="grid g3" style="margin-bottom:16px">' +
        '<div class="kpi profit"><div class="label">صافي الأرباح المحققة</div><div class="value">' + moneyBoth(realized, all.sypEquivalent) + '</div><div class="sub">فروقات الجرد: ' + fmtUSD(all.inventory) + " · تسويات التكلفة (خارج الربح): " + fmtUSD(E.adjustments(all)) + "</div></div>" +
        '<div class="kpi info"><div class="label">إجمالي المسحوب</div><div class="value">' + money(all.withdrawals, undefined, { noColor: true }) + "</div></div>" +
        '<div class="kpi ' + (available.lt(0) ? "loss" : "profit") + '"><div class="label">الأرباح المتبقية القابلة للسحب</div><div class="value">' + money(available) + "</div></div></div>" +
        '<div class="alert info">الرصيد النقدي في الصندوق ليس كله أرباحاً: يتضمن رأس المال. اسحب في حدود الأرباح المتبقية.</div>' +
        '<div class="card"><h3>سحب جديد</h3><div class="grid g3">' +
        '<label class="field"><span>التاريخ</span><input value="' + fmtDay(openDay()) + '" readonly></label>' +
        '<label class="field"><span>العملة</span><select id="wdCur">' + curOptions(firstCur) + "</select></label>" +
        '<label class="field"><span>المبلغ</span><input id="wdAmt" class="num-in" inputmode="decimal"></label>' +
        '<label class="field"><span>سعر التحويل إلى الدولار <span id="wdHint" class="muted"></span></span><input id="wdRate" class="num-in" inputmode="decimal"></label>' +
        '<label class="field"><span>المقابل بالدولار</span><input id="wdUsd" readonly class="num-in"></label>' +
        '<label class="field"><span>ملاحظات</span><input id="wdNote" maxlength="200"></label></div>' +
        '<p class="error-text" id="wdErr"></p><button class="btn danger big" data-act="wd-save"' + (allowed ? "" : " disabled") + '><i class="ti ti-cash-minus" aria-hidden="true"></i>' + "تسجيل السحب</button></div>" +
        '<div class="card"><h3>سجل سحوبات الأرباح</h3><div class="table-wrap"><table><thead><tr><th>رقم</th><th>التاريخ</th><th>العملة</th><th>المبلغ</th><th>السعر</th><th>بالدولار</th><th>ملاحظات</th><th>بواسطة</th><th></th></tr></thead><tbody>' +
        (list.length ? list.map(function (r) {
            return '<tr class="' + (r.deleted ? "deleted" : "") + '"><td class="ltr">' + esc(r.no || "") + "</td><td>" + fmtDay(r.day) + "</td><td>" + esc(r.cur) + '</td><td class="num">' + fmt(r.amount, E.decimalsOf(S, r.cur)) + '</td><td class="small">' + esc(wdRateText(r)) + '</td><td class="num">' + fmt(r.usdValue, 2) +
                '</td><td class="wrap">' + esc(r.note || "") + "</td><td>" + esc(r.createdBy || "") + "</td><td>" + (!r.deleted && allowed && !isClosed(r.day) ? '<button class="btn sm act-danger" data-del="' + esc(r.id) + '"><i class="ti ti-trash" aria-hidden="true"></i>حذف</button>' : "") + "</td></tr>";
        }).join("") : '<tr><td colspan="9" class="empty">لا توجد سحوبات</td></tr>') + "</tbody></table></div></div>";

    function setRate() {
        const code = $("#wdCur").value;
        ui.wdCur = code;
        const ref = ST.refs[code];
        const p = E.pairOf(S, S.base, code);
        $("#wdHint").textContent = code === S.base ? "" : "(" + (p.base === S.base ? sym(code) + " لكل 1$" : "$ لكل 1 " + sym(code)) + ")";
        $("#wdRate").value = code === S.base ? "1" : (ref ? (p.base === S.base ? ref : E.ONE.div(ref)).toDecimalPlaces(6).toFixed() : "");
        $("#wdRate").readOnly = code === S.base;
        calc();
    }
    function usdOf() {
        const code = $("#wdCur").value;
        const a = E.parse($("#wdAmt").value), r = E.parse($("#wdRate").value);
        if (!a || !r || r.lte(0)) return null;
        if (code === S.base) return a;
        return E.roundAmount(S, S.base, E.pairOf(S, S.base, code).base === S.base ? a.div(r) : a.times(r));
    }
    function calc() { const u = usdOf(); $("#wdUsd").value = u ? fmt(u, 2) : ""; }
    $("#wdCur").addEventListener("change", setRate);
    $("#wdAmt").addEventListener("input", calc);
    $("#wdRate").addEventListener("input", calc);
    setRate();
    main.onclick = async function (e) {
        const del = e.target.closest("[data-del]");
        if (del) { deleteRecordFlow(del.dataset.del); return; }
        const b = e.target.closest("[data-act]");
        if (!b || b.dataset.act !== "wd-save") return;
        const err = $("#wdErr"); err.textContent = "";
        const code = $("#wdCur").value, a = E.parse($("#wdAmt").value), usd = usdOf();
        if (!a || a.lte(0)) { err.textContent = "أدخل مبلغاً أكبر من صفر."; return; }
        if (!E.roundAmount(S, code, a).eq(a)) { err.textContent = "عدد المنازل العشرية أكبر من المسموح."; return; }
        if (!usd) { err.textContent = "أدخل سعر تحويل صحيحاً."; return; }
        if (usd.lte(0)) { err.textContent = "المبلغ أصغر من سنت واحد بالدولار."; return; }
        const rc = E.checkUnitCost(S, code, rateToUnitCost($("#wdRate").value, code) || E.ONE);
        if (rc.level === "block") { err.textContent = "سعر التحويل بعيد جداً عن السعر المرجعي" + (rc.inverted ? "، ويبدو مقلوباً" : "") + ". راجعه."; return; }
        if (a.gt(E.cashOf(ST.curs[code]))) { err.textContent = "المبلغ أكبر من رصيد " + curName(code) + "."; return; }
        let msg = "سحب " + fmtCur(a, code) + " (≈ " + fmtUSD(usd) + ") من الأرباح.";
        if (usd.gt(available)) msg += '<div class="alert warn" style="margin-top:8px">المبلغ أكبر من الأرباح المتبقية (' + fmtUSD(available) + "). الفرق سيُسحب من رأس المال.</div>";
        if (!(await confirmBox("سحب الأرباح", msg, "تسجيل السحب", "danger", "cash-minus"))) return;
        const r = $("#wdRate").value;
        const rec = {
            id: uid("w"), type: "withdrawal", no: nextNo("W", "withdrawal"), day: openDay(), at: nowISO(), cur: code, amount: a.toFixed(),
            rate: code === S.base ? "1" : (E.pairOf(S, S.base, code).base === S.base ? E.dec(r).toFixed() : E.ONE.div(E.dec(r)).toFixed()),
            usdValue: usd.toFixed(), note: $("#wdNote").value.trim(), refRates: E.refRatesToStrings(ST.refs)
        };
        try { await commit([rec]); toast("سُجّل سحب <b>" + fmtCur(rec.amount, code) + "</b> من الأرباح برقم <b class=\"ltr\">" + esc(rec.no) + "</b>.", "ok"); render(); }
        catch (er) { err.textContent = failMsg(er); }
    };
}

/* =========================================================
   جرد ومطابقة الصندوق (اختياري)
   ========================================================= */
function renderCount(main) {
    if (!ui.countDraft) ui.countDraft = {};
    const dr = ui.countDraft;
    const today = openDay();
    const a = ST.days[today] || E.emptyDay(today);
    const list = byType("count").sort(E.sortLedger).reverse();
    main.innerHTML = pageHead("جرد ومطابقة الصندوق", "اختياري — فتح هذه الصفحة لا يعدّل الأرصدة. اترك خانة «الفعلي» فارغة لاستثناء عملة (جرد عملة واحدة ممكن).") +
        '<div class="card"><div class="table-wrap"><table><thead><tr><th>العملة</th><th>الرصيد المسجل</th><th>الرصيد الفعلي</th><th>الفرق</th><th>الحالة</th><th>الفرق بالدولار (مرجعي)</th></tr></thead><tbody>' +
        curs(S).map(function (c) {
            return "<tr><td><b>" + esc(c.name) + '</b></td><td class="num">' + fmtCur(E.cashOf(ST.curs[c.code]), c.code) + '</td><td><input class="num-in" inputmode="decimal" data-actual="' + c.code + '" aria-label="الرصيد الفعلي — ' + esc(c.name) + '" value="' + esc(dr[c.code] || "") + '" style="min-width:140px"></td>' +
                '<td class="num" data-diff="' + c.code + '"></td><td data-st="' + c.code + '"></td><td class="num" data-usd="' + c.code + '"></td></tr>';
        }).join("") + "</tbody></table></div>" +
        '<div class="reveals">' + notesPanel() + "</div>" +
        '<div id="countSum" style="margin-top:12px"></div>' +
        '<label class="field" style="margin-top:10px"><span>سبب التسوية / ملاحظات</span><input id="countReason" maxlength="300"></label>' +
        '<p class="error-text" id="countErr"></p>' +
        '<div class="row"><button class="btn success big" data-act="count-approve"' + (can("countSave") ? "" : " disabled") + '><i class="ti ti-check" aria-hidden="true"></i>اعتماد الجرد</button><button class="btn" data-act="count-clear"><i class="ti ti-eraser" aria-hidden="true"></i>مسح الإدخال</button></div></div>' +
        '<div class="card"><h3>نتيجة اليوم بعد الجرد</h3><div class="kv"><div>صافي الأرباح المحققة</div><div>' + moneyBoth(E.realized(a), a.sypEquivalent) + "</div><div>فروقات الجرد المعتمدة</div><div>" + money(a.inventory) + "</div><div><b>النتيجة الإجمالية بعد تسوية الجرد</b></div><div><b>" + moneyBoth(E.realized(a).plus(a.inventory), a.sypEquivalent.plus(a.inventory.times(dispRate() || E.ZERO))) + "</b></div></div>" +
        '<p class="muted small">فروقات الجرد منفصلة عن مؤشر أرباح الصرافة.</p></div>' +
        '<div class="card"><h3>سجل الجرد</h3><div class="table-wrap"><table><thead><tr><th>رقم الجرد</th><th>التاريخ</th><th>الوقت</th><th>العملات</th><th>المسجل ← الفعلي (الفرق)</th><th>الحالة</th><th>تمت التسوية؟</th><th>السبب</th><th></th></tr></thead><tbody>' +
        (list.length ? list.map(function (k) {
            const linked = k.settledBy ? records.get(k.settledBy) : null;
            const st = k.settled ? '<span class="badge ok">مسوّى</span>' : (linked ? '<span class="badge info">سُوّي لاحقاً (' + esc(linked.no) + ")</span>" : '<span class="badge">محفوظ دون تسوية</span>');
            const anyDiff = (k.lines || []).some(function (l) { return !E.dec(l.diff).isZero(); });
            return '<tr data-rec="' + esc(k.id) + '"><td class="ltr">' + esc(k.no) + "</td><td>" + fmtDay(k.day) + '</td><td class="num">' + esc(fmtTime(k.at)) + "</td><td>" + (k.lines || []).map(function (l) { return esc(l.cur); }).join("، ") + '</td><td class="wrap small">' +
                (k.lines || []).map(function (l) { return esc(l.cur) + ": " + fmt(l.recorded, E.decimalsOf(S, l.cur)) + " ← " + fmt(l.actual, E.decimalsOf(S, l.cur)) + ' (<span class="' + cls(l.diff) + '">' + fmt(l.diff, E.decimalsOf(S, l.cur)) + "</span>)" + countDriftText(k, l) + (l.notes ? '<br><small class="muted">' + Object.keys(l.notes).sort(function (a, b) { return b - a; }).map(function (n) { return '<span class="num">' + esc(l.notes[n]) + "×" + fmtTrim(n) + "</span>"; }).join("، ") + "</small>" : ""); }).join("<br>") +
                "</td><td>" + (anyDiff ? '<span class="badge warn">فيه فروقات</span>' : '<span class="badge ok">مطابق</span>') + "</td><td>" + st + '</td><td class="wrap">' + esc(k.reason || "") + "</td><td>" +
                (!k.settled && !k.settledBy && anyDiff && can("settle") ? '<button class="btn sm act-edit" data-settle="' + esc(k.id) + '"><i class="ti ti-scale" aria-hidden="true"></i>تسوية الآن</button>' : "") + "</td></tr>";
        }).join("") : '<tr><td colspan="9" class="empty">لا توجد عمليات جرد</td></tr>') + "</tbody></table></div></div>";

    function lines() {
        const out = [];
        curs(S).forEach(function (c) {
            const v = (dr[c.code] || "").trim();
            if (v === "") return;
            const act = E.parse(v);
            out.push({ cur: c.code, recorded: E.cashOf(ST.curs[c.code]), actual: act, valid: act !== null && act.gte(0) && E.roundAmount(S, c.code, act).eq(act) });
        });
        return out;
    }
    function update() {
        let totalUsd = E.ZERO, missingRef = false;
        const groups = { match: [], short: [], over: [] };
        curs(S).forEach(function (c) {
            const l = lines().find(function (x) { return x.cur === c.code; });
            const dEl = $('[data-diff="' + c.code + '"]', main), sEl = $('[data-st="' + c.code + '"]', main), uEl = $('[data-usd="' + c.code + '"]', main);
            if (!l) { dEl.textContent = ""; sEl.innerHTML = '<span class="muted small">غير مشمولة</span>'; uEl.textContent = ""; return; }
            if (!l.valid) { dEl.textContent = "—"; sEl.innerHTML = '<span class="neg">قيمة غير صالحة</span>'; uEl.textContent = ""; return; }
            const diff = l.actual.minus(l.recorded);
            const ref = c.code === S.base ? E.ONE : ST.refs[c.code];
            dEl.innerHTML = '<span class="' + cls(diff) + '">' + (diff.gt(0) ? "+" : "") + fmt(diff, E.decimalsOf(S, c.code)) + "</span>";
            sEl.innerHTML = diff.isZero() ? '<span class="badge ok">مطابق</span>' : diff.lt(0) ? '<span class="badge bad">نقص</span>' : '<span class="badge info">زيادة</span>';
            (diff.isZero() ? groups.match : diff.lt(0) ? groups.short : groups.over).push(c.name);
            if (ref) { const u = diff.div(ref); totalUsd = totalUsd.plus(u); uEl.innerHTML = '<span class="' + cls(u) + '">' + fmt(u, 2) + "</span>"; }
            else { missingRef = true; uEl.textContent = "—"; }
        });
        $("#countSum").innerHTML = '<div class="kv"><div>العملات المتطابقة</div><div>' + (groups.match.join("، ") || "—") + "</div><div>عملات فيها نقص</div><div class=\"neg\">" + (groups.short.join("، ") || "—") +
            "</div><div>عملات فيها زيادة</div><div class=\"info-c\">" + (groups.over.join("، ") || "—") + "</div><div>إجمالي فروقات الجرد</div><div>" + money(totalUsd, marketRate()) + (missingRef ? ' <span class="warn-c small">(بعض العملات بلا سعر مرجعي)</span>' : "") + "</div></div>";
    }
    $$("[data-actual]", main).forEach(function (el) { el.addEventListener("input", function () { dr[el.dataset.actual] = el.value; update(); }); });
    bindReveals(main);
    function noteSum(code) { const t = notesTotal(code), el = $('[data-notesum="' + code + '"]', main); if (el) el.innerHTML = t === "bad" ? '<span class="neg">عدد غير صحيح</span>' : t ? fmtCur(t, code) : "—"; return t; }
    curs(S).forEach(function (c) { noteSum(c.code); });
    $$("[data-note]", main).forEach(function (el) {
        el.addEventListener("input", function () {
            const p = el.dataset.note.split("|"), m = ui.countNotes[p[0]] || (ui.countNotes[p[0]] = {});
            m[p[1]] = el.value;
            const t = noteSum(p[0]), v = E.parse(el.value);
            el.classList.toggle("invalid", el.value.trim() !== "" && (!v || v.lt(0) || !v.isInteger()));
            dr[p[0]] = t && t !== "bad" ? t.toFixed() : "";
            $('[data-actual="' + p[0] + '"]', main).value = dr[p[0]];
            update();
        });
    });
    update();

    main.onclick = async function (e) {
        const st = e.target.closest("[data-settle]");
        if (st) { settleLater(st.dataset.settle); return; }
        const b = e.target.closest("[data-act]");
        if (!b) return;
        if (b.dataset.act === "count-clear") { ui.countDraft = {}; ui.countNotes = {}; render(); return; }
        if (b.dataset.act !== "count-approve") return;
        const err = $("#countErr"); err.textContent = "";
        const ls = lines();
        if (!ls.length) { err.textContent = "أدخل الرصيد الفعلي لعملة واحدة على الأقل."; return; }
        if (ls.some(function (l) { return !l.valid; })) { err.textContent = "يوجد رصيد فعلي غير صالح."; return; }
        const anyDiff = ls.some(function (l) { return !l.actual.eq(l.recorded); });
        const reason = $("#countReason").value.trim();
        const choice = await modal("<h3>اعتماد الجرد</h3><p>اختر طريقة الاعتماد:</p>" +
            '<div class="stack"><button class="btn success big" data-modal="save" style="width:100%"><i class="ti ti-device-floppy" aria-hidden="true"></i>حفظ الجرد دون تعديل الأرصدة</button>' +
            (anyDiff && can("settle") ? '<button class="btn act-edit big" data-modal="settle" style="width:100%"><i class="ti ti-scale" aria-hidden="true"></i>تسوية الأرصدة لتطابق المبالغ الفعلية</button>' : "") + "</div>" +
            (anyDiff && !can("settle") ? '<p class="muted small">التسوية للمدير فقط.</p>' : "") +
            '<div class="actions"><button class="btn" data-modal="cancel">إلغاء</button></div>');
        if (!choice) return;
        if (choice === "settle" && !reason) { err.textContent = "اكتب سبب التسوية أولاً."; return; }
        const rec = {
            id: uid("k"), type: "count", no: nextNo("K", "count"), day: openDay(), at: nowISO(), settled: choice === "settle", reason: reason, refRates: E.refRatesToStrings(ST.refs),
            lines: ls.map(function (l) { return { cur: l.cur, recorded: l.recorded.toFixed(), actual: l.actual.toFixed(), diff: l.actual.minus(l.recorded).toFixed() }; })
        };
        /* تفصيل الفئات يُحفظ مع السطر حين يطابق مجموعه المبلغ الفعلي */
        rec.lines.forEach(function (l) {
            const t = notesTotal(l.cur), m = (ui.countNotes || {})[l.cur];
            if (t && t !== "bad" && t.eq(l.actual)) { l.notes = {}; Object.keys(m).forEach(function (n) { const k = E.parse(m[n]); if (k && k.gt(0)) l.notes[n] = k.toNumber(); }); }
        });
        if (rec.settled) rec.settledAt = rec.at;
        try {
            await commit([rec], {
                check: function (next, st2) {
                    /* الرصيد المسجل تغيّر منذ فتح الصفحة (عملية من جهاز آخر)؟ */
                    const prevState = E.replay(Array.from(records.values()), S);
                    for (const l of rec.lines) {
                        const prev = E.cashOf(prevState.curs[l.cur]);
                        if (!prev.eq(E.dec(l.recorded))) return "تغيّر الرصيد المسجل لـ " + curName(l.cur) + " أثناء الجرد. راجع الأرقام وأعد الاعتماد.";
                    }
                    return null;
                }
            });
            ui.countDraft = {}; ui.countNotes = {};
            toast(rec.settled ? "تم اعتماد الجرد وتسوية الأرصدة" : "تم حفظ الجرد دون تعديل الأرصدة", "ok");
            render();
        } catch (er) { err.textContent = failMsg(er); }
    };
}
/* الفرق المطبَّق فعلاً إن اختلف عن المحفوظ وقت الجرد */
function countDriftText(k, l) {
    const x = ((ST.results[k.id] || {}).lines || {})[l.cur];
    return k.settled && x && !x.diff.eq(x.saved) ? ' <span class="warn-c">المطبَّق الآن ' + fmt(x.diff, E.decimalsOf(S, l.cur)) + "</span>" : "";
}
async function settleLater(id) {
    const k = records.get(id);
    if (!k || k.settled || k.settledBy) { toast("لم يتغير شيء: سُوّي هذا الجرد مسبقاً.", "bad"); return; }
    const reason = await promptBox("تسوية الجرد " + k.no, "ستُطبَّق فروقات لحظة العدّ على الأرصدة الحالية كتسوية جديدة بتاريخ اليوم.", "سبب التسوية", { kind: "edit", icon: "scale", okText: "تسوية الأرصدة" });
    if (!reason) return;
    const rec = { id: uid("k"), type: "count", no: nextNo("K", "count"), day: openDay(), at: nowISO(), settled: true, settledAt: nowISO(), reason: reason, fromCount: k.id, refRates: E.refRatesToStrings(ST.refs), lines: clone(k.lines).map(function (l) { const x = ((ST.results[k.id] || {}).lines || {})[l.cur]; if (x) l.diff = x.live.toFixed(); return l; }) };
    const upd = Object.assign(clone(k), { settledBy: rec.id });
    try {
        await commit([rec, upd, audit("settle", upd, k, reason)], {
            check: function (next, st, s, prev) { const p = prev.get(id); return p && (p.settled || p.settledBy) ? "سُوّي هذا الجرد مسبقاً." : null; }
        });
        toast("سُوّيت الأرصدة حسب الجرد <b>" + esc(k.no) + "</b>.", "ok"); render();
    } catch (e) { toast(failText(e), "bad"); }
}

/* =========================================================
   جرد الأرباح (مستقل تماماً)
   ---------------------------------------------------------
   المستخدم يدخل لكل عملة: الرصيد الافتتاحي (صباحاً)، والرصيد النهائي
   (فعلياً آخر اليوم)، وسعر صرف يحدده يدوياً. النظام يحسب القيمة بالدولار
   (العملة الأساسية) والفرق لكل عملة والإجمالي.
   السجل من نوع "profitcount" لا يدخل الدفتر (engine.js يتجاهله)، فلا يمس
   الأرصدة ولا متوسط التكلفة ولا الأرباح المحاسبية، ولا يقرأ صفحة الأسعار.
   ========================================================= */
/* سعر الصرف بصيغة مفهومة: «ل.س لكل 1$» ← قيمة الوحدة بالدولار */
function pcUnitUSD(code, rate) {
    if (code === S.base) return E.ONE;
    const r = E.parse(rate);
    if (!r || r.lte(0)) return null;
    return costOrient(code).usdIsBase ? E.ONE.div(r) : r;
}
/* حساب جرد كامل من بنوده (يُستخدم للعرض والطباعة والسجل) */
function pcCompute(lines) {
    const out = { lines: [], openUSD: E.ZERO, closeUSD: E.ZERO, diffUSD: E.ZERO, complete: true, sypRate: null };
    (lines || []).forEach(function (l) {
        const open = E.parse(l.open), close = E.parse(l.close);
        if (open === null && close === null) return;
        const unit = pcUnitUSD(l.cur, l.rate);
        const o = open || E.ZERO, c = close || E.ZERO;
        const row = { cur: l.cur, rate: l.cur === S.base ? "1" : (l.rate || ""), open: o, close: c, diff: c.minus(o), unit: unit };
        if (unit) {
            row.openUSD = o.times(unit); row.closeUSD = c.times(unit); row.diffUSD = row.closeUSD.minus(row.openUSD);
            out.openUSD = out.openUSD.plus(row.openUSD); out.closeUSD = out.closeUSD.plus(row.closeUSD); out.diffUSD = out.diffUSD.plus(row.diffUSD);
            if (l.cur === S.display) out.sypRate = E.ONE.div(unit);
        } else out.complete = false;
        out.lines.push(row);
    });
    return out;
}
function pcStatus(d) {
    const x = E.dec(d);
    return x.gt(0) ? '<span class="badge ok">زيادة</span>' : x.lt(0) ? '<span class="badge bad">نقص</span>' : '<span class="badge info">متطابق</span>';
}
function pcStatusText(d) { const x = E.dec(d); return x.gt(0) ? "زيادة" : x.lt(0) ? "نقص" : "متطابق"; }
function pcMoney(usd, sypRate, colorFrom) {
    const d = E.dec(usd);
    return '<span class="' + cls(colorFrom === undefined ? d : colorFrom) + '">' + (sypRate ? fmtCur(d.times(sypRate), S.display) + ' <span class="muted small">(' + fmtUSD(d) + ")</span>" : fmtUSD(d)) + "</span>";
}
function pcReport(rec) {
    const c = pcCompute(rec.lines);
    const rows = c.lines.map(function (l) {
        const dp = E.decimalsOf(S, l.cur);
        return [curName(l.cur), cN(l.open, dp), cN(l.close, dp), l.cur === S.base ? "1" : (l.rate ? fmtTrim(l.rate, 6) + " " + costOrient(l.cur).label : "—"),
            l.unit ? cN(l.openUSD, 2) : "—", l.unit ? cN(l.closeUSD, 2) : "—", cN(l.diff, dp, true), l.unit ? cN(l.diffUSD, 2, true) : "—", pcStatusText(l.diff)];
    });
    return {
        key: "profit-count", title: "تقرير جرد الأرباح " + (rec.no || "") + " — " + fmtDay(rec.day),
        head: ["العملة", "الرصيد الافتتاحي", "الرصيد النهائي", "سعر الصرف المعتمد", "الافتتاحي بالدولار", "النهائي بالدولار", "الفرق بالعملة", "الفرق بالدولار", "الحالة"],
        rows: rows, totals: ["الإجمالي", "", "", "", cN(c.openUSD, 2), cN(c.closeUSD, 2), "", cN(c.diffUSD, 2, true), pcStatusText(c.diffUSD)],
        summary: [["إجمالي فرق الصندوق", (c.diffUSD.gt(0) ? "زيادة " : c.diffUSD.lt(0) ? "نقص " : "متطابق ") + fmt(c.diffUSD.abs(), 2) + " " + sym(S.base) +
            (c.sypRate ? " ≈ " + fmt(c.diffUSD.abs().times(c.sypRate), E.decimalsOf(S, S.display)) + " " + sym(S.display) : "")]]
            .concat(rec.note ? [["ملاحظات", rec.note]] : [])
            .concat([["ملاحظة", "جرد مستقل بأسعار محددة يدوياً؛ لا يؤثر على أرصدة النظام ولا أرباحه."]])
    };
}
function renderProfitCount(main) {
    if (!ui.pc) ui.pc = { day: openDay(), lines: {}, note: "" };
    const d = ui.pc;
    const list = byType("profitcount").sort(function (a, b) { return (a.day + a.at) < (b.day + b.at) ? 1 : -1; });
    const last = list[0];
    const allowed = can("countSave");
    main.innerHTML = pageHead("جرد الأرباح", "أدخل الرصيد الافتتاحي (صباحاً) والنهائي (فعلياً آخر اليوم) وسعر الصرف الذي تعتمده لكل عملة. صفحة مستقلة: لا تغيّر أي رصيد أو عملية أو ربح في النظام.") +
        '<div class="card"><div class="grid g3">' +
        '<label class="field"><span>تاريخ الجرد</span><input type="date" id="pcDay" value="' + esc(d.day) + '"></label>' +
        '<label class="field"><span>ملاحظات</span><input id="pcNote" maxlength="300" value="' + esc(d.note) + '"></label>' +
        '<div class="row" style="align-self:end">' + (last ? '<button class="btn" data-act="pc-fill"><i class="ti ti-arrow-back-up"></i>النهائي في آخر جرد ← افتتاحي</button>' : "") +
        '<button class="btn" data-act="pc-clear"><i class="ti ti-eraser"></i>مسح الإدخال</button></div></div>' +
        '<div class="grid g3" style="margin-top:16px">' +
        curs(S).map(function (c) {
            const l = d.lines[c.code] || (d.lines[c.code] = { open: "", close: "", rate: c.code === S.base ? "1" : "" });
            return '<div class="kpi pc-card t-' + esc(c.code) + '"><span class="code">' + esc(c.code) + '</span><div class="label">' + esc(c.name) + "</div>" +
                '<label class="field"><span>الرصيد الافتتاحي (صباحاً)</span><input class="num-in" inputmode="decimal" data-pc="open" data-cur="' + c.code + '" value="' + esc(l.open) + '"></label>' +
                '<label class="field"><span>الرصيد النهائي (فعلياً)</span><input class="num-in" inputmode="decimal" data-pc="close" data-cur="' + c.code + '" value="' + esc(l.close) + '"></label>' +
                (c.code === S.base ? '<div class="field"><span>سعر الصرف</span><input value="1 (العملة الأساسية)" readonly aria-label="سعر الصرف"></div>' :
                    '<label class="field"><span>سعر الصرف المعتمد (' + esc(costOrient(c.code).label) + ')</span><input class="num-in" inputmode="decimal" data-pc="rate" data-cur="' + c.code + '" value="' + esc(l.rate) + '"></label>') +
                '<div class="kv pc-kv"><div>الافتتاحي $</div><div class="num" data-o="' + c.code + '"></div><div>النهائي $</div><div class="num" data-c="' + c.code + '"></div>' +
                '<div>الفرق بالعملة</div><div class="num" data-dq="' + c.code + '"></div><div>الفرق $</div><div class="num" data-du="' + c.code + '"></div><div>الحالة</div><div data-st="' + c.code + '"></div></div></div>';
        }).join("") + "</div>" +
        '<div class="kv pc-total" style="margin-top:16px"><div>إجمالي الافتتاحي $</div><div class="num" id="pcTO"></div><div>إجمالي النهائي $</div><div class="num" id="pcTC"></div><div>إجمالي الفرق $</div><div class="num" id="pcTD"></div><div>الحالة</div><div id="pcTS"></div></div>' +
        '<div id="pcResult" style="margin-top:16px"></div><p class="error-text" id="pcErr"></p>' +
        '<div class="row"><button class="btn success big" data-act="pc-save"' + (allowed ? "" : " disabled") + '><i class="ti ti-device-floppy"></i>حفظ الجرد</button>' +
        '<button class="btn act-print big" data-act="pc-print"><i class="ti ti-printer"></i>طباعة</button></div></div>' +
        '<div class="card"><h3><i class="ti ti-history"></i>سجل جرد الأرباح</h3><div class="table-wrap"><table><thead><tr><th>رقم</th><th>التاريخ</th><th>الوقت</th><th>العملات</th><th>الافتتاحي $</th><th>النهائي $</th><th>إجمالي الفرق</th><th>الحالة</th><th>بواسطة</th><th></th></tr></thead><tbody>' +
        (list.length ? list.map(function (r) {
            const c = pcCompute(r.lines);
            return '<tr><td class="ltr">' + esc(r.no || "") + "</td><td>" + fmtDay(r.day) + '</td><td class="num">' + esc(fmtTime(r.at)) + "</td><td>" + c.lines.map(function (l) { return esc(l.cur); }).join("، ") +
                '</td><td class="num">' + fmt(c.openUSD, 2) + '</td><td class="num">' + fmt(c.closeUSD, 2) + "</td><td>" + pcMoney(c.diffUSD, c.sypRate) + "</td><td>" + pcStatus(c.diffUSD) + "</td><td>" + esc(r.createdBy || "") + "</td><td>" +
                '<button class="btn sm" data-pcview="' + esc(r.id) + '">عرض</button><button class="btn sm act-print" data-pcprint="' + esc(r.id) + '"><i class="ti ti-printer" aria-hidden="true"></i>طباعة</button>' +
                (can("editOp") ? '<button class="btn sm act-danger" data-pcdel="' + esc(r.id) + '"><i class="ti ti-trash" aria-hidden="true"></i>حذف</button>' : "") + "</td></tr>";
        }).join("") : '<tr><td colspan="10" class="empty">لا توجد عمليات جرد محفوظة</td></tr>') + "</tbody></table></div></div>";

    function draftRecord() {
        return { day: d.day, note: d.note, lines: curs(S).map(function (c) { const l = d.lines[c.code]; return { cur: c.code, open: l.open, close: l.close, rate: c.code === S.base ? "1" : l.rate }; }) };
    }
    function update() {
        const c = pcCompute(draftRecord().lines);
        curs(S).forEach(function (cur) {
            const row = c.lines.find(function (l) { return l.cur === cur.code; });
            const dp = E.decimalsOf(S, cur.code);
            const set = function (sel, html) { $(sel, main).innerHTML = html; };
            if (!row) { ["o", "c", "dq", "du", "st"].forEach(function (k) { set("[data-" + k + '="' + cur.code + '"]', ""); }); return; }
            set('[data-o="' + cur.code + '"]', row.unit ? fmt(row.openUSD, 2) : "—");
            set('[data-c="' + cur.code + '"]', row.unit ? fmt(row.closeUSD, 2) : "—");
            set('[data-dq="' + cur.code + '"]', '<span class="' + cls(row.diff) + '">' + (row.diff.gt(0) ? "+" : "") + fmt(row.diff, dp) + "</span>");
            set('[data-du="' + cur.code + '"]', row.unit ? '<span class="' + cls(row.diffUSD) + '">' + (row.diffUSD.gt(0) ? "+" : "") + fmt(row.diffUSD, 2) + "</span>" : '<span class="warn-c small">أدخل السعر</span>');
            set('[data-st="' + cur.code + '"]', pcStatus(row.diff));
        });
        $("#pcTO").textContent = fmt(c.openUSD, 2);
        $("#pcTC").textContent = fmt(c.closeUSD, 2);
        $("#pcTD").innerHTML = '<span class="' + cls(c.diffUSD) + '">' + (c.diffUSD.gt(0) ? "+" : "") + fmt(c.diffUSD, 2) + "</span>";
        $("#pcTS").innerHTML = c.lines.length ? pcStatus(c.diffUSD) : "";
        $("#pcResult").innerHTML = c.lines.length ? '<div class="kpi ' + (c.diffUSD.gt(0) ? "profit" : c.diffUSD.lt(0) ? "loss" : "info") + '"><div class="label">إجمالي فرق الصندوق النهائي</div><div class="value">' +
            (c.diffUSD.isZero() ? "متطابق — لا يوجد فرق" : (c.diffUSD.gt(0) ? "زيادة " : "نقص ") + pcMoney(c.diffUSD.abs(), c.sypRate, c.diffUSD)) +
            '</div><div class="sub">الافتتاحي ' + fmtUSD(c.openUSD) + " ← النهائي " + fmtUSD(c.closeUSD) + (c.complete ? "" : " — بعض العملات بلا سعر صرف ولم تُحسب بالدولار") + "</div></div>" : "";
    }
    $$("[data-pc]", main).forEach(function (el) {
        el.addEventListener("input", function () {
            d.lines[el.dataset.cur][el.dataset.pc] = el.value;
            const v = el.value.trim();
            el.classList.toggle("invalid", v !== "" && (E.parse(v) === null || E.parse(v).lt(0) || (el.dataset.pc === "rate" && E.parse(v).isZero())));
            update();
        });
    });
    $("#pcDay").addEventListener("change", function (e) { d.day = e.target.value || openDay(); });
    $("#pcNote").addEventListener("input", function (e) { d.note = e.target.value; });
    update();

    main.onclick = async function (e) {
        const v = e.target.closest("[data-pcview]");
        if (v) { showProfitCount(v.dataset.pcview); return; }
        const pr = e.target.closest("[data-pcprint]");
        if (pr) { printReport(pcReport(records.get(pr.dataset.pcprint))); return; }
        const del = e.target.closest("[data-pcdel]");
        if (del) {
            const rec = records.get(del.dataset.pcdel);
            const reason = await promptBox("حذف الجرد " + (rec.no || ""), "<p>جرد يوم <b>" + fmtDay(rec.day) + "</b>، إجمالي فرقه <b>" + fmtUSD(pcCompute(rec.lines).diffUSD) + "</b>. يبقى أثره في سجل التدقيق، ولا يؤثر على أي رصيد.</p>", "سبب الحذف", { kind: "danger", okText: "حذف الجرد" });
            if (!reason) return;
            const upd = Object.assign(clone(rec), { deleted: true, deletedAt: nowISO(), deletedBy: me.username, deleteReason: reason });
            try { await commit([upd, audit("delete", upd, rec, reason)], { validate: false }); toast("تم حذف الجرد", "ok"); render(); } catch (er) { toast(failText(er), "bad"); }
            return;
        }
        const b = e.target.closest("[data-act]");
        if (!b) return;
        if (b.dataset.act === "pc-clear") { ui.pc = null; render(); return; }
        if (b.dataset.act === "pc-fill") {
            last.lines.forEach(function (l) { if (d.lines[l.cur]) { d.lines[l.cur].open = l.close || ""; if (l.cur !== S.base && !d.lines[l.cur].rate) d.lines[l.cur].rate = l.rate || ""; } });
            render(); return;
        }
        const rec = Object.assign({ id: uid("pc"), type: "profitcount", no: nextNo("P", "profitcount"), at: nowISO(), base: S.base }, draftRecord());
        const c = pcCompute(rec.lines);
        const err = $("#pcErr"); err.textContent = "";
        if (!c.lines.length) { err.textContent = "أدخل الرصيد الافتتاحي أو النهائي لعملة واحدة على الأقل."; return; }
        for (const l of rec.lines) {
            for (const k of ["open", "close"]) { const x = (l[k] || "").trim(); if (x && (E.parse(x) === null || E.parse(x).lt(0))) { err.textContent = "رصيد غير صالح لـ " + curName(l.cur) + "."; return; }
                if (x && E.parse(x).decimalPlaces() > E.decimalsOf(S, l.cur)) { err.textContent = "عدد المنازل العشرية لـ " + curName(l.cur) + " أكبر من المسموح (" + E.decimalsOf(S, l.cur) + ")."; return; } }
            if ((l.open || l.close) && l.cur !== S.base && !pcUnitUSD(l.cur, l.rate)) { err.textContent = "أدخل سعر صرف صحيحاً لـ " + curName(l.cur) + "."; return; }
        }
        if (b.dataset.act === "pc-print") { printReport(pcReport(Object.assign({}, rec, { no: "" }))); return; }
        if (b.dataset.act !== "pc-save") return;
        rec.lines = rec.lines.filter(function (l) { return (l.open || "").trim() || (l.close || "").trim(); });
        rec.lines.forEach(function (l) {
            ["open", "close"].forEach(function (k) { l[k] = (l[k] || "").trim() ? E.parse(l[k]).toFixed() : "0"; });
            l.rate = l.cur === S.base ? "1" : E.parse(l.rate).toFixed();
        });
        b.disabled = true;
        try {
            /* لا تحقق من الأرصدة: الجرد لا يدخل الدفتر */
            await commit([rec], { validate: false });
            toast("تم حفظ الجرد <b>" + esc(rec.no) + "</b> — " + (c.diffUSD.isZero() ? "متطابق" : (c.diffUSD.gt(0) ? "زيادة " : "نقص ") + fmtUSD(c.diffUSD.abs())), "ok");
            ui.pc = { day: openDay(), lines: {}, note: "" };
            render();
        } catch (er) { err.textContent = failMsg(er); b.disabled = false; }
    };
}
function showProfitCount(id) {
    const rec = records.get(id);
    if (!rec) return;
    const rep = pcReport(rec);
    modal("<h3>" + esc(rep.title) + "</h3>" +
        '<p class="small muted">حُفظ ' + esc(fmtDateTime(rec.createdAt || rec.at)) + " بواسطة " + esc(rec.createdBy || "") + "</p>" +
        reportTableHtml(rep) + summaryHtml(rep) +
        '<div class="actions"><button class="btn act-print" data-modal="print"><i class="ti ti-printer" aria-hidden="true"></i>طباعة</button><button class="btn act-xlsx" data-modal="xlsx"><i class="ti ti-table" aria-hidden="true"></i>Excel</button><button class="btn" data-modal="cancel">إغلاق</button></div>', { wide: true })
        .then(function (v) {
            if (v === "print") printReport(rep);
            if (v === "xlsx") exportReportXlsx(rep);
        });
}

/* =========================================================
   التقارير
   ========================================================= */
const REPORTS = {
    daily: "تقرير العمليات اليومية", monthly: "تقرير العمليات الشهرية", pnl: "تقرير الأرباح والخسائر", carried: "تقرير الأرباح المرحّلة",
    balances: "تقرير أرصدة الصندوق", moves: "تقرير حركات الصندوق", withdrawals: "تقرير سحب الأرباح", counts: "تقرير الجرد والمطابقة",
    countDiffs: "تقرير فروقات الجرد", pairs: "تقرير الأرباح حسب زوج العملات", annual: "تقرير سنوي شامل",
    costs: "تقرير الإضافات وتسويات التكلفة"
};
/* خلية التقرير: {t: نص للعرض، n: رقم لـ Excel، c: صنف لون} */
function cN(x, dp, color) { const d = E.dec(x); return { t: fmt(d, dp), n: numOut(d, dp), c: color ? cls(d) : "" }; }
/* السعر دون أصفار زائدة: 110 بدل 110.000000 */
function cR(x, dp) { return { t: fmtTrim(x, dp), n: numOut(x, dp), c: "" }; }
function reportOps(list, title) {
    const rows = [];
    let p = E.ZERO, l = E.ZERO, pS = E.ZERO, lS = E.ZERO, disp = E.ZERO;
    list.forEach(function (r) {
        const x = ST.results[r.id];
        const pr = x ? x.profit : E.ZERO, prS = (x && x.profitDisplay) || E.ZERO;
        if (pr.gt(0)) { p = p.plus(pr); pS = pS.plus(prS); } else { l = l.plus(pr.neg()); lS = lS.minus(prS); }
        disp = disp.plus(prS);
        rows.push([r.no, fmtDay(r.day), fmtTime(r.at), r.inCur, r.outCur, cN(r.inAmt, E.decimalsOf(S, r.inCur)), cN(r.outAmt, E.decimalsOf(S, r.outCur)), cR(r.rate, 6),
            x ? fmtCostRate(x.manualUnitCost || x.unitCostOut, r.outCur) : "", cN(pr, 2, true), x && x.sypRate ? cN(pr.times(x.sypRate), E.decimalsOf(S, S.display), true) : "", r.note || ""]);
    });
    return {
        title: title, head: ["رقم", "التاريخ", "الوقت", "المستلمة", "المسلّمة", "المبلغ المستلم", "المبلغ المسلّم", "سعر الصرف", "سعر التكلفة", "الربح/الخسارة $", "بالليرة", "ملاحظات"],
        rows: rows, totals: ["الإجمالي (" + rows.length + ")", "", "", "", "", "", "", "", "", cN(p.minus(l), 2, true), cN(disp, E.decimalsOf(S, S.display), true), ""],
        summary: [["الأرباح", moneyBothText(p, pS)], ["الخسائر", moneyBothText(l, lS)], ["الصافي", moneyBothText(p.minus(l), disp)]]
    };
}
function reportDayClose(day) {
    const c = closeOf(day);
    const rep = reportOps(byType("exchange").filter(function (r) { return r.day === day; }).sort(E.sortLedger), "تقرير إقفال يوم " + fmtDay(day));
    if (c) {
        const s = c.snapshot, rate = E.parse(s.displayRate);
        rep.summary = [["عدد العمليات", String(s.count)], ["إجمالي الأرباح", snapMoneyText(s, "profit")], ["إجمالي الخسائر", snapMoneyText(s, "loss")], ["الرسوم والمبالغ الإضافية", snapMoneyText(s, "income")], ["صافي الأرباح المحققة", snapMoneyText(s, "net")], ["تسويات التكلفة (خارج الربح)", moneyText(E.adjustments(s), rate)],
            ["فروقات الجرد", moneyText(s.inventory, rate)], ["سعر الدولار وقت الإقفال", rate ? fmtTrim(rate, 4) : "—"], ["الحالة", c.status === "closed" ? "مقفل" : "معاد فتحه"]]
            .concat(Object.keys(s.balances).filter(function (k) { return E.curInfo(S, k); }).map(function (k) { return ["رصيد " + curName(k), fmt(s.balances[k].qty, E.decimalsOf(S, k)) + " " + sym(k)]; }));
    }
    return rep;
}
function inRange(day, from, to) { return (!from || day >= from) && (!to || day <= to); }
function buildReport(type, from, to) {
    const rep = buildReportInner(type, from, to);
    rep.key = rep.key || type;
    return rep;
}
function buildReportInner(type, from, to) {
    const title = REPORTS[type] + (from || to ? " (" + (from ? fmtDay(from) : "البداية") + " — " + (to ? fmtDay(to) : "اليوم") + ")" : "");
    const dp = E.decimalsOf(S, S.display);
    if (type === "daily") return reportOps(byType("exchange").filter(function (r) { return inRange(r.day, from, to); }).sort(E.sortLedger), title);
    if (type === "monthly" || type === "annual") {
        const groups = {};
        Object.keys(ST.days).forEach(function (d) {
            if (type === "monthly" && !inRange(d, from, to)) return;
            if (type === "annual" && from && d.slice(0, 4) !== from.slice(0, 4)) return;
            const k = d.slice(0, 7), a = ST.days[d];
            const g = groups[k] || (groups[k] = E.emptyDay(k));
            E.addDay(g, a);
        });
        const keys = Object.keys(groups).sort();
        const T = E.emptyDay("");
        const rows = keys.map(function (k) {
            const g = groups[k];
            E.addDay(T, g);
            return type === "monthly" ? [monthName(k), g.count, cN(g.profit, 2), cN(g.loss, 2), cN(g.income, 2), cN(E.realized(g), 2, true), cN(g.sypEquivalent, dp, true)]
                : [monthName(k), g.count, cN(g.profit, 2), cN(g.loss, 2), cN(g.income, 2), cN(E.realized(g), 2, true), cN(E.adjustments(g), 2, true), cN(g.inventory, 2, true), cN(g.withdrawals, 2), cN(g.capitalIn, 2), cN(g.nonCashIn, 2), cN(g.capitalOut, 2), cN(g.sypEquivalent, dp, true)];
        });
        if (type === "monthly") return { title: title, head: ["الشهر", "العمليات", "الأرباح $", "الخسائر $", "رسوم وإضافات $", "الصافي $", "الصافي " + sym(S.display)], rows: rows, totals: ["الإجمالي", T.count, cN(T.profit, 2), cN(T.loss, 2), cN(T.income, 2), cN(E.realized(T), 2, true), cN(T.sypEquivalent, dp, true)] };
        return {
            title: REPORTS.annual + " " + (from ? from.slice(0, 4) : "(كل السنوات)"),
            head: ["الشهر", "العمليات", "الأرباح $", "الخسائر $", "رسوم وإضافات $", "صافي الأرباح المحققة $", "تسويات التكلفة $", "فروقات الجرد $", "سحوبات الأرباح $", "إضافات رأس المال $", "إضافات غير نقدية $", "سحوبات الصندوق $", "الصافي " + sym(S.display)],
            rows: rows, totals: ["الإجمالي", T.count, cN(T.profit, 2), cN(T.loss, 2), cN(T.income, 2), cN(E.realized(T), 2, true), cN(E.adjustments(T), 2, true), cN(T.inventory, 2, true), cN(T.withdrawals, 2), cN(T.capitalIn, 2), cN(T.nonCashIn, 2), cN(T.capitalOut, 2), cN(T.sypEquivalent, dp, true)],
            summary: [["المتبقي من أرباح الفترة بعد فروقات الجرد والسحوبات", moneyText(E.withdrawable(T))]].concat(curs(S).map(function (c) { return ["رصيد " + c.name + " الحالي", fmt(E.cashOf(ST.curs[c.code]), c.decimals) + " " + sym(c.code)]; }))
        };
    }
    if (type === "pnl") {
        const T = E.emptyDay("");
        const rows = Object.keys(ST.days).filter(function (d) { return inRange(d, from, to); }).sort().map(function (d) {
            const a = ST.days[d];
            E.addDay(T, a);
            return [fmtDay(d), a.count, cN(a.profit, 2), cN(a.loss, 2), cN(a.income, 2), cN(E.realized(a), 2, true), cN(a.sypEquivalent, dp, true), cN(a.inventory, 2, true), cN(E.adjustments(a), 2, true), cN(a.withdrawals, 2)];
        });
        return { title: title, head: ["التاريخ", "العمليات", "الأرباح $", "الخسائر $", "رسوم وإضافات $", "صافي الأرباح المحققة $", "الصافي " + sym(S.display), "فروقات الجرد $", "تسويات التكلفة $", "سحوبات الأرباح $"], rows: rows,
            totals: ["الإجمالي", T.count, cN(T.profit, 2), cN(T.loss, 2), cN(T.income, 2), cN(E.realized(T), 2, true), cN(T.sypEquivalent, dp, true), cN(T.inventory, 2, true), cN(E.adjustments(T), 2, true), cN(T.withdrawals, 2)],
            note: "تسويات التكلفة معروضة منفصلة ولا تدخل في صافي الأرباح." };
    }
    if (type === "costs") {
        const rows = ST.moves.filter(function (m) { return /^(cash-add|cash-noncash|extra-|cost-adjust)/.test(m.kind) && inRange(m.day || "", from, to); }).map(function (m) {
            const q = m.nonCashDelta.isZero() ? m.delta : m.nonCashDelta;
            return [m.no || "", fmtDay(m.day), fmtTime(m.at), m.cur, MOVE_NAMES[m.kind], q.isZero() ? "" : cN(q, E.decimalsOf(S, m.cur)), q.isZero() ? "" : fmtCostRate(m.bookDelta.div(q), m.cur), cN(m.bookDelta, 2, true), m.reason];
        });
        return { title: title, head: ["رقم", "التاريخ", "الوقت", "العملة", "النوع", "الكمية", "سعر التكلفة", "القيمة $", "السبب"], rows: rows };
    }
    if (type === "carried") {
        let cnt = 0, p = E.ZERO, l = E.ZERO, n = E.ZERO, dd = E.ZERO;
        const rows = closedRows({ from: from, to: to }).map(function (c) {
            const s = c.snapshot, rate = E.parse(s.displayRate);
            cnt += Number(s.count); p = p.plus(s.profit); l = l.plus(s.loss); n = n.plus(E.realized(s));
            const nd = snapSyp(s, "net") || E.ZERO; dd = dd.plus(nd);
            return [fmtDay(c.day), Number(s.count), cN(s.profit, 2), cN(s.loss, 2), cN(E.realized(s), 2, true), cN(nd, dp, true), rate ? cR(rate, 4) : "", c.status === "closed" ? "مقفل" : "معاد فتحه"];
        });
        return { title: title, head: ["التاريخ", "العمليات", "الأرباح $", "الخسائر $", "الصافي $", "الصافي " + sym(S.display), "سعر الإقفال", "الحالة"], rows: rows, totals: ["الإجمالي", cnt, cN(p, 2), cN(l, 2), cN(n, 2, true), cN(dd, dp, true), "", ""] };
    }
    if (type === "balances") {
        const at = to || openDay();
        const bal = E.balancesAt(ST, at) || {};
        let tb = E.ZERO, tr = E.ZERO;
        const rows = curs(S).map(function (c) {
            const b = to ? (bal[c.code] || { qty: E.ZERO, book: E.ZERO }) : ST.curs[c.code];
            const ref = c.code === S.base ? E.ONE : ST.refs[c.code];
            tb = tb.plus(b.book); if (ref) tr = tr.plus(b.qty.div(ref));
            return [c.name, cN(E.cashOf(b), c.decimals), cN(b.nonCash || E.ZERO, c.decimals), b.qty.gt(0) ? fmtCostRate(b.book.div(b.qty), c.code) : "—", cN(b.book, 2), ref ? cN(b.qty.div(ref), 2) : "", ref ? cN(b.qty.div(ref).minus(b.book), 2, true) : ""];
        });
        return { title: REPORTS.balances + (to ? " في نهاية " + fmtDay(to) : " (الحالية)"), head: ["العملة", "نقد الصندوق", "رصيد غير نقدي", "متوسط التكلفة", "القيمة الدفترية $", "القيمة بالسعر المرجعي الحالي $", "فرق إعادة التقييم $"], rows: rows, totals: ["الإجمالي", "", "", "", cN(tb, 2), cN(tr, 2), cN(tr.minus(tb), 2, true)] };
    }
    if (type === "moves") {
        const rows = ST.moves.filter(function (m) { return m.kind !== "exchange-in" && m.kind !== "exchange-out" && inRange(m.day || "", from, to); }).map(function (m) {
            return [fmtDay(m.day), fmtTime(m.at), m.cur, cN(m.before, E.decimalsOf(S, m.cur)), cN(m.delta, E.decimalsOf(S, m.cur), true), cN(m.after, E.decimalsOf(S, m.cur)), MOVE_NAMES[m.kind] || m.kind, m.reason, m.no || "", cN(m.bookDelta, 2)];
        });
        return { title: title, head: ["التاريخ", "الوقت", "العملة", "الرصيد السابق", "التغيير", "الرصيد الجديد", "نوع الحركة", "السبب", "المرجع", "الأثر الدفتري $"], rows: rows, note: "الأرصدة هنا نقد الصندوق الفعلي. لا يشمل حركات الصرافة (انظر تقرير العمليات)." };
    }
    if (type === "withdrawals") {
        let t = E.ZERO;
        const rows = byType("withdrawal").filter(function (r) { return inRange(r.day, from, to); }).sort(E.sortLedger).map(function (r) {
            t = t.plus(r.usdValue);
            return [r.no || "", fmtDay(r.day), r.cur, cN(r.amount, E.decimalsOf(S, r.cur)), wdRateText(r), cN(r.usdValue, 2), r.note || "", r.createdBy || ""];
        });
        return { title: title, head: ["رقم", "التاريخ", "العملة", "المبلغ", "السعر", "بالدولار", "ملاحظات", "بواسطة"], rows: rows, totals: ["الإجمالي", "", "", "", "", cN(t, 2), "", ""] };
    }
    if (type === "counts" || type === "countDiffs") {
        const rows = [];
        let t = E.ZERO;
        byType("count").filter(function (r) { return inRange(r.day, from, to); }).sort(E.sortLedger).forEach(function (k) {
            const res = ST.results[k.id];
            (k.lines || []).forEach(function (l) {
                const li = res && res.lines[l.cur];
                const diff = li ? li.diff : E.dec(l.diff);
                if (type === "countDiffs" && diff.isZero()) return;
                if (k.settled && li) t = t.plus(li.bookDelta);
                rows.push([k.no, fmtDay(k.day), fmtTime(k.at), l.cur, cN(k.settled && li ? E.dec(l.actual).minus(diff) : l.recorded, E.decimalsOf(S, l.cur)), cN(l.actual, E.decimalsOf(S, l.cur)), cN(diff, E.decimalsOf(S, l.cur), true),
                    diff.isZero() ? "مطابق" : diff.lt(0) ? "نقص" : "زيادة", k.settled ? "نعم" : (k.settledBy ? "لاحقاً" : "لا"), li ? cN(k.settled ? li.bookDelta : li.atRef, 2, true) : "", k.reason || ""]);
            });
        });
        return { title: title, head: ["رقم الجرد", "التاريخ", "الوقت", "العملة", "المسجل", "الفعلي", "الفرق", "الحالة", "تمت التسوية؟", "الأثر بالدولار", "السبب"], rows: rows, totals: ["إجمالي أثر التسويات المعتمدة", "", "", "", "", "", "", "", "", cN(t, 2, true), ""] };
    }
    if (type === "pairs") {
        const g = {};
        byType("exchange").filter(function (r) { return inRange(r.day, from, to); }).forEach(function (r) {
            const x = ST.results[r.id]; if (!x) return;
            const k = E.pairOf(S, r.inCur, r.outCur).key;
            const o = g[k] || (g[k] = { n: 0, p: E.ZERO, l: E.ZERO, net: E.ZERO, d: E.ZERO });
            o.n++; o.net = o.net.plus(x.profit); if (x.profit.gt(0)) o.p = o.p.plus(x.profit); else o.l = o.l.plus(x.profit.neg());
            if (x.sypRate) o.d = o.d.plus(x.profit.times(x.sypRate));
        });
        const T = { n: 0, p: E.ZERO, l: E.ZERO, net: E.ZERO, d: E.ZERO };
        const rows = Object.keys(g).sort().map(function (k) {
            const o = g[k]; T.n += o.n; T.p = T.p.plus(o.p); T.l = T.l.plus(o.l); T.net = T.net.plus(o.net); T.d = T.d.plus(o.d);
            return [k, o.n, cN(o.p, 2), cN(o.l, 2), cN(o.net, 2, true), cN(o.d, dp, true)];
        });
        return { title: title, head: ["الزوج", "العمليات", "الأرباح $", "الخسائر $", "الصافي $", "الصافي " + sym(S.display)], rows: rows, totals: ["الإجمالي", T.n, cN(T.p, 2), cN(T.l, 2), cN(T.net, 2, true), cN(T.d, dp, true)] };
    }
    return { title: "", head: [], rows: [] };
}
function cellText(c) { return c && typeof c === "object" ? c.t : (c === null || c === undefined ? "" : String(c)); }
/* رقم العملية والتاريخ وسعر التكلفة لا تنكسر على سطرين؛ النص الحر وحده يلتف */
const KEEP_LINE = /^[A-Za-z0-9/:.,\- ]{1,24}$|لكل 1/;
function cellHtml(c) {
    if (c && typeof c === "object") return '<span class="num ' + (c.c || "") + '">' + esc(c.t) + "</span>";
    const t = cellText(c);
    return KEEP_LINE.test(t) ? '<span class="nowrap">' + esc(t) + "</span>" : esc(t);
}
function reportTableHtml(rep) {
    return '<div class="table-wrap"><table><thead><tr>' + rep.head.map(function (h) { return "<th>" + esc(h) + "</th>"; }).join("") + "</tr></thead><tbody>" +
        (rep.rows.length ? rep.rows.map(function (r) { return "<tr>" + r.map(function (c) { return "<td>" + cellHtml(c) + "</td>"; }).join("") + "</tr>"; }).join("") : '<tr><td colspan="' + rep.head.length + '" class="empty">لا توجد بيانات في هذه الفترة</td></tr>') +
        (rep.totals && rep.rows.length ? '<tr class="total">' + rep.totals.map(function (c) { return "<td>" + cellHtml(c) + "</td>"; }).join("") + "</tr>" : "") + "</tbody></table></div>";
}
function summaryHtml(rep) {
    return rep.summary ? '<div class="kv sum" style="margin-top:10px">' + rep.summary.map(function (s) { return "<div>" + esc(s[0]) + "</div><div>" + esc(s[1]) + "</div>"; }).join("") + "</div>" : "";
}
function exportReportXlsx(rep) {
    const rows = [[rep.title], [settingsRec().shopName + " — " + fmtDateTime(nowISO())], [], rep.head];
    rep.rows.forEach(function (r) { rows.push(r.map(function (c) { return c && typeof c === "object" ? c.n : c; })); });
    if (rep.totals && rep.rows.length) rows.push(rep.totals.map(function (c) { return c && typeof c === "object" ? c.n : c; }));
    if (rep.summary) { rows.push([]); rep.summary.forEach(function (s) { rows.push([s[0], s[1]]); }); }
    XLSXLite.download("smart-exchange-" + (rep.key || "report") + "-" + openDay() + ".xlsx", "تقرير", rows, { headerRows: 0 });
}
function printReport(rep) {
    const shop = settingsRec().shopName || "";
    const wide = rep.head.length > 7;
    let page = $("#printPage");
    if (!page) { page = document.createElement("style"); page.id = "printPage"; document.head.appendChild(page); }
    page.textContent = "@page { size: A4 " + (wide ? "landscape" : "portrait") + "; margin: 10mm; }";
    $("#printArea").classList.toggle("wide", wide);
    $("#printArea").innerHTML = "<h1>" + esc(rep.title) + '</h1><div class="meta">' + esc(shop) + " — طُبع في " + esc(fmtDateTime(nowISO())) + " — بواسطة " + esc(me ? me.username : "") + "</div>" +
        reportTableHtml(rep) + summaryHtml(rep) + (rep.note ? '<p class="meta">' + esc(rep.note) + "</p>" : "");
    setTimeout(function () { window.print(); }, 50);
}
function renderReports(main) {
    const t = ui.reportType;
    const rep = buildReport(t, ui.reportFrom, ui.reportTo);
    main.innerHTML = pageHead("التقارير", "الأرقام مأخوذة مباشرة من قاعدة البيانات. للتصدير إلى PDF استخدم «طباعة» ثم «حفظ كـ PDF».") +
        '<div class="card"><div class="grid g4">' +
        '<label class="field"><span>نوع التقرير</span><select id="rpType">' + Object.keys(REPORTS).map(function (k) { return '<option value="' + k + '"' + (k === t ? " selected" : "") + ">" + REPORTS[k] + "</option>"; }).join("") + "</select></label>" +
        '<label class="field"><span>' + (t === "annual" ? "السنة (أي تاريخ فيها)" : t === "balances" ? "—" : "من تاريخ") + '</span><input type="date" id="rpFrom" value="' + esc(ui.reportFrom) + '"' + (t === "balances" ? " disabled" : "") + "></label>" +
        '<label class="field"><span>' + (t === "balances" ? "الأرصدة في نهاية يوم (فارغ = الحالية)" : "إلى تاريخ") + '</span><input type="date" id="rpTo" value="' + esc(ui.reportTo) + '"' + (t === "annual" ? " disabled" : "") + "></label>" +
        '<div class="row" style="align-self:end"><button class="btn" data-q="today">اليوم</button><button class="btn" data-q="month">الشهر</button><button class="btn" data-q="year">السنة</button><button class="btn" data-q="all">الكل</button></div></div>' +
        '<div class="row" style="margin-top:12px"><button class="btn act-print" data-act="print"><i class="ti ti-printer" aria-hidden="true"></i>طباعة / PDF</button><button class="btn act-xlsx" data-act="xlsx"><i class="ti ti-table" aria-hidden="true"></i>تصدير Excel</button></div></div>' +
        '<div class="card"><h3>' + esc(rep.title) + "</h3>" + reportTableHtml(rep) + summaryHtml(rep) + (rep.note ? '<p class="muted small">' + esc(rep.note) + "</p>" : "") + "</div>";
    $("#rpType").addEventListener("change", function (e) { ui.reportType = e.target.value; renderReports(main); });
    $("#rpFrom").addEventListener("change", function (e) { ui.reportFrom = e.target.value; renderReports(main); });
    $("#rpTo").addEventListener("change", function (e) { ui.reportTo = e.target.value; renderReports(main); });
    main.onclick = function (e) {
        const q = e.target.closest("[data-q]");
        if (q) {
            const rg = periodRange(q.dataset.q === "all" ? "all" : q.dataset.q);
            ui.reportFrom = q.dataset.q === "all" ? "" : rg.from;
            ui.reportTo = q.dataset.q === "all" ? "" : (q.dataset.q === "today" ? rg.to : "");
            renderReports(main); return;
        }
        const b = e.target.closest("[data-act]");
        if (!b) return;
        if (b.dataset.act === "print") printReport(rep);
        if (b.dataset.act === "xlsx") exportReportXlsx(rep);
    };
}

/* =========================================================
   الإعدادات
   ========================================================= */
/* هل للعملة أي مرجع محفوظ (حتى في السجلات المحذوفة منطقياً)؟ */
function curReferenced(code) {
    let found = false;
    records.forEach(function (r) {
        if (found || !r) return;
        if (r.type === "opening" && r.balances && Object.prototype.hasOwnProperty.call(r.balances, code)) found = true;
        else if (r.type === "rate" && String(r.pair || "").split("/").indexOf(code) >= 0) found = true;
        else if (r.inCur === code || r.outCur === code || r.cur === code || (r.extraAmt && r.extraCur === code)) found = true;
        else if (Array.isArray(r.lines) && r.lines.some(function (l) { return l && l.cur === code; })) found = true;
        else if (r.type === "close" && r.snapshot && r.snapshot.balances && Object.prototype.hasOwnProperty.call(r.snapshot.balances, code)) found = true;
    });
    return found;
}
const TIMEZONES = ["Asia/Damascus", "Europe/Istanbul", "Asia/Beirut", "Asia/Amman", "Asia/Baghdad", "Asia/Riyadh", "Asia/Dubai", "Europe/Berlin", "UTC"];
/* تبويبات الإعدادات (الفكرة من «الإدارة» في Work_1): آخر تبويب مفتوح يُحفظ على الجهاز، وتبويبات المدير لا تظهر لغيره */
const SETTINGS_TABS = [
    { id: "general", icon: "adjustments-horizontal", text: "عام", tone: "settings" },
    { id: "currencies", icon: "coins", text: "العملات", tone: "rates", perm: "settings" },
    { id: "accounting", icon: "calculator", text: "الحساب والإقفال", tone: "exchange", perm: "settings" },
    { id: "users", icon: "users", text: "المستخدمون", tone: "pnl" },
    { id: "sync", icon: "cloud", text: "المزامنة", tone: "log" },
    { id: "backup", icon: "database", text: "النسخ والبيانات", tone: "close", perm: "backup" }
];
const SAVED_TABS = ["general", "currencies", "accounting"];
const SAVED_FIELDS = "[data-sc], [data-ref], [data-notes], #stShop, #stCost, #stRound, #stVal, #stDev2, #stClose, #stHour, #stTz";
function settingsTabs() { return SETTINGS_TABS.filter(function (t) { return !t.perm || can(t.perm); }); }
function settingsTab() {
    const last = lsGet("sx_settings_tab");
    return settingsTabs().some(function (t) { return t.id === last; }) ? last : "general";
}
/* التنقل يُظهر ويُخفي فقط، دون إعادة رسم */
function showSettingsTab(id, focus) {
    if (!settingsTabs().some(function (t) { return t.id === id; })) return;
    lsSet("sx_settings_tab", id);
    $$("[data-stab]").forEach(function (b) {
        const on = b.dataset.stab === id;
        b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1;
        if (on && focus) b.focus();
    });
    $$(".set-panel").forEach(function (p) { p.hidden = p.dataset.panel !== id; p.classList.toggle("in", !p.hidden); });
    if ($("#setSave")) $("#setSave").hidden = SAVED_TABS.indexOf(id) < 0;
}
function openSettings(tab) { lsSet("sx_settings_tab", tab); go("settings"); }
/* نقطة على كل تبويب فيه تعديل لم يُحفظ، واسمه بجانب زر الحفظ */
function markSettingsDirty() {
    const names = [];
    $$("[data-stab]").forEach(function (b) {
        const p = $("#sp-" + b.dataset.stab), dirty = !!p && $$(SAVED_FIELDS, p).some(function (el) { return !el.readOnly && !el.disabled && fieldChanged(el); });
        b.classList.toggle("dirty", dirty);
        if (dirty) names.push(b.textContent);
    });
    if ($("#setDirty")) $("#setDirty").textContent = names.length ? "تعديلات لم تُحفظ في: " + names.join("، ") : "";
}
function renderSettings(main) {
    const set = clone(settingsRec());
    /* نسخة الإعدادات عند فتح الصفحة: يُحفظ الفرق عنها فقط، وتبقى كما هي عند التحديث من تبويب/جهاز آخر
       حتى يُكشف تعارض الحقل نفسه بدل استبداله بصمت */
    const base = ui.settingsBase || (ui.settingsBase = clone(set));
    const opsExist = ledgerOps().length > 0;
    const isMgr = can("settings");
    const opening = records.get("opening");
    const tabs = settingsTabs(), tab = settingsTab();
    const panel = function (id, html) {
        return tabs.some(function (t) { return t.id === id; }) ? '<section class="set-panel" role="tabpanel" id="sp-' + id + '" data-panel="' + id + '" aria-labelledby="st-' + id + '"' + (id === tab ? "" : " hidden") + ">" + html + "</section>" : "";
    };
    /* كل التبويبات في الصفحة معاً والمختار وحده ظاهر: لا يضيع ما كُتب عند التنقل، والحفظ واحد للجميع */
    main.innerHTML = pageHead("الإعدادات", "الإصدار " + APP_VERSION + " — رمز هذا الجهاز: " + esc(deviceCode())) +
        '<div class="set-tabs" role="tablist" aria-label="أقسام الإعدادات">' + tabs.map(function (t) {
            const on = t.id === tab;
            return '<button type="button" role="tab" id="st-' + t.id + '" data-stab="' + t.id + '" aria-controls="sp-' + t.id + '" aria-selected="' + on + '" tabindex="' + (on ? 0 : -1) + '" class="' + (on ? "on" : "") + '"><i class="ti ti-' + t.icon + " s-" + t.tone + '" aria-hidden="true"></i><span>' + t.text + "</span></button>";
        }).join("") + "</div>" +
        (!isMgr ? '<div class="alert info">باقي الإعدادات للمدير. يمكنك هنا تغيير مظهر الجهاز وكلمة مرورك.</div>' : "") +

        panel("general", lookCard() +
        '<div class="card"><h3>هذا الجهاز</h3>' +
        '<label class="field" style="max-width:260px"><span>رمز هذا الجهاز (يظهر في أرقام العمليات)</span><input id="stDev" value="' + esc(deviceCode()) + '" maxlength="3" class="ltr"></label>' +
        "</div>" +
        (isMgr ? '<div class="card"><h3>المحل</h3><label class="field" style="max-width:420px"><span>اسم المحل (للطباعة ولوحة الأسعار)</span><input id="stShop" value="' + esc(set.shopName || "") + '"></label></div>' : "")) +

        panel("currencies",
        /* العملات */
        (isMgr ? '<div class="card"><h3>إعدادات العملات</h3><p class="muted small">الدولار عملة القياس المحاسبي للأرباح، والليرة السورية الجديدة عملة العرض الأولى. ' + (opsExist ? "لا يمكن تغيير رموز العملات بعد بدء العمليات." : "") + "</p>" +
            '<div class="table-wrap"><table><thead><tr><th>مفعّلة</th><th>الاسم</th><th>الرمز</th><th>العلامة</th><th>المنازل العشرية</th><th>القوة في التسعير</th></tr></thead><tbody>' +
            set.currencies.map(function (c, i) {
                if (isGone(c.code)) return "";
                const fixed = c.code === "USD" || c.code === "SYP";
                /* عملة لها أي مرجع محفوظ (رصيد افتتاحي، سعر، عملية، جرد…) لا يتغير رمزها ولا اتجاه تسعيرها */
                const locked = fixed || curReferenced(c.code);
                return '<tr><td><input type="checkbox" data-sc="enabled" data-i="' + i + '"' + (c.enabled ? " checked" : "") + (fixed ? " disabled" : "") + ' style="width:22px;min-height:22px" aria-label="تفعيل ' + esc(c.name) + '"></td>' +
                    '<td><input data-sc="name" data-i="' + i + '" value="' + esc(c.name) + '" aria-label="اسم العملة"></td>' +
                    '<td><input data-sc="code" data-i="' + i + '" value="' + esc(c.code) + '"' + (locked ? ' readonly title="للعملة بيانات محفوظة؛ لا يمكن تغيير رمزها"' : "") + ' style="width:90px" aria-label="رمز ' + esc(c.name) + '"></td>' +
                    '<td><input data-sc="symbol" data-i="' + i + '" value="' + esc(c.symbol) + '" style="width:80px" aria-label="علامة ' + esc(c.name) + '"></td>' +
                    '<td><input data-sc="decimals" data-i="' + i + '" value="' + esc(c.decimals) + '" class="num-in" style="width:70px" aria-label="المنازل العشرية لـ ' + esc(c.name) + '"></td>' +
                    '<td><input data-sc="strength" data-i="' + i + '" value="' + esc(c.strength) + '" class="num-in" style="width:70px"' + (locked || opsExist ? " readonly" : "") + ' aria-label="القوة في التسعير لـ ' + esc(c.name) + '"></td></tr>';
            }).join("") + "</tbody></table></div>" +
            '<p class="muted small">تعطيل عملة يخفيها من الواجهة والأزواج؛ لا يمكن تعطيل عملة لها رصيد. رمز العملة يُقفل بعد حفظ أي بيانات لها (ومنها الرصيد الافتتاحي) حتى لا يختفي رصيدها.</p></div>' : "") +
        (isMgr ? '<div class="card"><h3>الفئات النقدية للجرد</h3><p class="muted small">افصل بين الفئات بمسافة. الفارغ يعيد الفئات الافتراضية.</p><div class="grid g3">' + set.currencies.filter(function (c) { return c.enabled && !isGone(c.code); }).map(function (c) {
                return '<label class="field"><span>' + esc(c.name) + '</span><input class="ltr" data-notes="' + esc(c.code) + '" value="' + esc(notesOf(set, c.code).join(" ")) + '"></label>';
            }).join("") + "</div>" + "</div>" : "") +

        /* الصندوق الافتتاحي */
        (isMgr && opening ? '<div class="card"><h3>الصندوق الافتتاحي</h3>' + (opsExist ? '<p class="muted small">بدأت العمليات: التعديل يتم عبر حركات «إدارة الصندوق» الموثقة (إضافة/سحب/استبدال) بدلاً من تغيير البيانات الافتتاحية.</p>' :
            '<p class="muted small">لم تبدأ العمليات بعد — يمكن إعادة الإعداد الافتتاحي.</p><button class="btn danger" data-act="redo-setup"><i class="ti ti-trash" aria-hidden="true"></i>إعادة إعداد الصندوق الافتتاحي</button>') +
            '<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>العملة</th><th>الرصيد الافتتاحي</th><th>التكلفة</th></tr></thead><tbody>' +
            Object.keys(opening.balances || {}).map(function (k) { const b = opening.balances[k]; return "<tr><td>" + esc(curName(k)) + '</td><td class="num">' + fmtCur(b.qty, k) + "</td><td>" + esc(fmtCostRate(b.unitCost, k)) + "</td></tr>"; }).join("") + "</tbody></table></div></div>" : "")) +

        panel("accounting",
        /* الحساب والأسعار المرجعية */
        (isMgr ? '<div class="card"><h3>إعدادات الحساب والتقييم</h3><div class="grid g3">' +
            '<label class="field"><span>طريقة حساب التكلفة الافتراضية</span><select id="stCost"><option value="avg"' + (set.costMethod !== "manual" ? " selected" : "") + '>المتوسط المرجح التلقائي</option><option value="manual"' + (set.costMethod === "manual" ? " selected" : "") + ">التكلفة اليدوية</option></select></label>" +
            '<label class="field"><span>سياسة التقريب (للمبالغ النهائية فقط)</span><select id="stRound">' + [["half-up", "تقريب نصف للأعلى"], ["half-even", "تقريب مصرفي"], ["down", "قطع (للأسفل)"], ["up", "للأعلى"]].map(function (o) { return '<option value="' + o[0] + '"' + (set.rounding === o[0] ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") + "</select></label>" +
            '<label class="field"><span>سياسة الاعتراف بالأرباح</span><select id="stVal"><option value="reference"' + (set.valuation !== "cost" ? " selected" : "") + '>التقييم المرجعي (ربح كل عملية فوراً)</option><option value="cost"' + (set.valuation === "cost" ? " selected" : "") + ">عند العودة إلى الدولار فقط</option></select><span class=\"hint\">" + (opsExist ? "تغييرها يعيد احتساب كل الأرباح السابقة؛ الأيام المقفلة ستحتاج إعادة اعتماد." : "") + "</span></label>" +
            '<label class="field"><span>أقصى انحراف لسعر العملية عن المرجع (%)</span><input id="stDev2" class="num-in" inputmode="decimal" value="' + esc(set.maxRateDev || "") + '" placeholder="' + E.RATE_LIMITS.warnPct + '"><span class="hint">فوقه يطلب النظام تأكيداً، وفوق ' + E.RATE_LIMITS.blockPct + '% يرفض السعر.</span></label></div>' +
            '<h4 style="margin-top:14px">الأسعار المرجعية المستخدمة في التقييم (اختياري)</h4><p class="muted small">فارغ = منتصف سعري الشراء والبيع مع الدولار. القيمة: عدد الوحدات لكل 1 دولار.</p><div class="grid g4">' +
            set.currencies.filter(function (c) { return c.code !== "USD" && c.enabled && !isGone(c.code); }).map(function (c) {
                return '<label class="field"><span>' + esc(c.name) + '</span><input class="num-in" inputmode="decimal" data-ref="' + c.code + '" value="' + esc((set.refOverride || {})[c.code] || "") + '" placeholder="' + (ST.refs[c.code] ? fmtTrim(ST.refs[c.code], 6) : "") + '"></label>';
            }).join("") + "</div>" +
            '<p class="muted small">أسعار الشراء والبيع وسعر الدولار مقابل الليرة: من صفحة <a href="#" data-go="rates">أسعار الصرف</a>.</p></div>' : "") +
        /* الإقفال */
        (isMgr ? '<div class="card"><h3>إعدادات الإقفال</h3><div class="grid g3">' +
            '<label class="field"><span>طريقة الإقفال</span><select id="stClose"><option value="manual"' + (set.closeMode !== "auto" ? " selected" : "") + '>إقفال يدوي</option><option value="auto"' + (set.closeMode === "auto" ? " selected" : "") + ">إقفال تلقائي</option></select></label>" +
            '<label class="field"><span>ساعة نهاية/بداية اليوم المحاسبي</span><select id="stHour">' + Array.from({ length: 24 }, function (_, h) { return '<option value="' + h + '"' + (Number(set.dayStartHour) === h ? " selected" : "") + ">" + String(h).padStart(2, "0") + ":00" + (h === 0 ? " (منتصف الليل)" : "") + "</option>"; }).join("") + "</select></label>" +
            '<label class="field"><span>المنطقة الزمنية</span><select id="stTz">' + TIMEZONES.map(function (z) { return "<option" + (set.timeZone === z ? " selected" : "") + ">" + z + "</option>"; }).join("") + "</select></label></div>" +
            '<p class="muted small">تغيير الساعة أو المنطقة لا يغيّر يوم العمليات المحفوظة (يُحفظ يوم كل عملية معها).</p></div>' : "")) +

        panel("users",
        /* المستخدمون */
        '<div class="card"><h3>المستخدمون</h3><p class="muted small">يمكن الدخول بالحساب نفسه (مثل admin) من أكثر من جوال في الوقت نفسه. الصلاحيات: المدير (كل شيء)، الصرّاف (العمليات وحفظ الجرد)، المشاهد (عرض فقط).</p>' +
        '<div class="table-wrap"><table><thead><tr><th>اسم المستخدم</th><th>الاسم</th><th>الصلاحية</th><th></th></tr></thead><tbody>' +
        set.users.map(function (u) {
            const self = me && u.id === me.id;
            return "<tr><td class=\"ltr\"><b>" + esc(u.username) + "</b>" + (self ? ' <span class="badge info">أنت</span>' : "") + (hasDefaultPassword(u) ? ' <span class="badge warn">كلمة مرور افتراضية</span>' : "") + "</td><td>" + esc(u.name || "") + "</td><td>" + esc(ROLES[u.role] || u.role) + "</td><td>" +
                (self || isMgr ? '<button class="btn sm act-edit" data-pw="' + esc(u.id) + '"><i class="ti ti-key" aria-hidden="true"></i>كلمة المرور</button>' : "") +
                (isMgr ? '<button class="btn sm act-edit" data-ue="' + esc(u.id) + '"><i class="ti ti-edit" aria-hidden="true"></i>تعديل</button>' + (self ? "" : '<button class="btn sm act-danger" data-ud="' + esc(u.id) + '"><i class="ti ti-trash" aria-hidden="true"></i>حذف</button>') : "") + "</td></tr>";
        }).join("") + "</tbody></table></div>" +
        (isMgr ? '<div class="row" style="margin-top:10px"><button class="btn primary" data-act="add-user"><i class="ti ti-plus" aria-hidden="true"></i>إضافة مستخدم</button></div>' : "") + "</div>") +

        panel("sync",
        /* المزامنة */
        '<div class="card" id="syncCard"><h3>المزامنة بين الأجهزة (أكثر من جوال)</h3><div id="syncPanel"></div></div>') +

        panel("backup",
        /* النظام والنسخ */
        '<div class="card"><h3>النسخ الاحتياطي</h3>' +
        '<p class="muted small">بيانات المتصفح ليست بديلاً عن النسخ: حذفها أو تلف الجهاز قد يُفقدها. احفظ نسخة خارج الجهاز بانتظام.</p>' +
        '<div class="row">' +
        (can("backup") ? '<button class="btn primary" data-act="backup"><i class="ti ti-download" aria-hidden="true"></i>تنزيل نسخة احتياطية (JSON)</button><button class="btn danger" data-act="restore"><i class="ti ti-restore" aria-hidden="true"></i>استعادة نسخة احتياطية</button><button class="btn act-xlsx" data-act="export-xlsx"><i class="ti ti-table" aria-hidden="true"></i>تصدير كل العمليات Excel</button>' : "") +
        "</div>" + (can("backup") ? '<h4 style="margin:18px 0 10px">النسخ التلقائي</h4><div id="backupPanel"></div>' : "") +
        "</div>" +
        (isMgr ? '<div class="card" style="border-color:var(--danger)"><h3 class="neg">منطقة الخطر</h3><p class="muted small">حذف كل البيانات من هذا الجهاز (لا يحذف النسخة على Firebase). نزّل نسخة احتياطية أولاً.</p><button class="btn danger" data-act="wipe"><i class="ti ti-trash" aria-hidden="true"></i>حذف كل البيانات من هذا الجهاز</button></div>' : "")) +

        /* زر واحد يحفظ تعديلات كل التبويبات، ويظهر حيث توجد حقول تُحفظ */
        (isMgr ? '<div class="row" id="setSave"' + (SAVED_TABS.indexOf(tab) < 0 ? " hidden" : "") + '><button class="btn success big" data-act="save-settings"><i class="ti ti-device-floppy" aria-hidden="true"></i>حفظ الإعدادات</button><span class="muted small" id="setDirty" role="status"></span></div>' : "");
    $$(SAVED_FIELDS, main).forEach(function (el) { el.addEventListener("input", markSettingsDirty); el.addEventListener("change", markSettingsDirty); });

    renderSyncPanel();
    renderBackupPanel();
    $$("[data-sc]", main).forEach(function (el) {
        const h = function () {
            const c = set.currencies[Number(el.dataset.i)], k = el.dataset.sc;
            if (k === "enabled") c.enabled = el.checked;
            else if (k === "decimals" || k === "strength") c[k] = wholeNumber(el.value);
            else if (k === "code") c.code = el.value.trim().toUpperCase();
            else c[k] = el.value;
        };
        el.addEventListener("input", h); el.addEventListener("change", h);
    });
    $(".set-tabs", main).addEventListener("keydown", function (e) {
        const ids = tabs.map(function (t) { return t.id; }), i = ids.indexOf(e.target.dataset.stab);
        const n = { ArrowLeft: i + 1, ArrowRight: i - 1, Home: 0, End: ids.length - 1 }[e.key];
        if (i < 0 || n === undefined) return;
        e.preventDefault(); showSettingsTab(ids[(n + ids.length) % ids.length], true);
    });
    /* خطأ في حقل: يُفتح تبويبه ويُحدَّد الحقل */
    const wrong = function (tab, el, text, ms) { showSettingsTab(tab); toast(text, "bad", ms); if (el) el.focus(); };
    const devEl = $("#stDev");
    devEl.addEventListener("change", function () {
        const v = devEl.value.trim().toUpperCase();
        if (!/^[A-Z]{1,3}$/.test(v)) { toast("رمز الجهاز: من حرف إلى 3 أحرف إنجليزية", "bad"); devEl.value = deviceCode(); return; }
        lsSet("sx_device", v); toast("تم تغيير رمز الجهاز إلى " + v, "ok");
    });

    main.onclick = async function (e) {
        const st = e.target.closest("[data-stab]");
        if (st) { showSettingsTab(st.dataset.stab); return; }
        const g = e.target.closest("[data-go]");
        if (g) { e.preventDefault(); go(g.dataset.go); return; }
        const pw = e.target.closest("[data-pw]");
        if (pw) { changePassword(pw.dataset.pw); return; }
        const ue = e.target.closest("[data-ue]");
        if (ue) { editUser(ue.dataset.ue); return; }
        const ud = e.target.closest("[data-ud]");
        if (ud) { deleteUser(ud.dataset.ud); return; }
        const sb = e.target.closest("[data-sync]");
        if (sb) { syncAction(sb.dataset.sync); return; }
        const b = e.target.closest("[data-act]");
        if (!b) return;
        const act = b.dataset.act;
        if (act === "theme") toggleTheme();
        if (act === "backup") downloadBackup();
        if (act === "restore") pickRestoreFile();
        if (act === "export-xlsx") exportReportXlsx(reportOps(byType("exchange").sort(E.sortLedger), "كل العمليات"));
        if (act === "redo-setup") {
            if (opsExist) return;
            if (!(await confirmBox("حذف الإعداد الافتتاحي", "<p>ستُحذف الأرصدة الافتتاحية التالية لتعيد إدخالها:</p>" + Object.keys(opening.balances || {}).map(function (k) { return "<div><b>" + fmtCur(opening.balances[k].qty, k) + "</b></div>"; }).join(""), "حذف وإعادة الإدخال", "danger"))) return;
            const o = Object.assign(clone(opening), { deleted: true, deletedAt: nowISO(), deleteReason: "إعادة الإعداد الافتتاحي" });
            try { await commit([o, audit("delete", o, opening, "إعادة الإعداد الافتتاحي")], { validate: false, check: function () { return ledgerOps().length ? "بدأت العمليات على جهاز أو تبويب آخر؛ لم يعد تغيير الإعداد الافتتاحي ممكناً." : null; } }); setupDraft = null; go("dashboard"); } catch (er) { toast(failText(er), "bad"); }
        }
        if (act === "wipe") wipeAll();
        if (act === "add-user") editUser(null);
        if (act === "save-settings") {
            const codes = {};
            const cf = function (i, k) { return $('[data-sc="' + k + '"][data-i="' + i + '"]', main); };
            for (let i = 0; i < set.currencies.length; i++) {
                const was = base.currencies[i];
                if (was && was.code !== set.currencies[i].code && curReferenced(was.code)) { wrong("currencies", cf(i, "code"), "لا يمكن تغيير رمز " + esc(was.code) + ": للعملة بيانات محفوظة (رصيد أو عمليات)."); return; }
                if (was && was.strength !== set.currencies[i].strength && curReferenced(was.code) && ledgerOps().length) { wrong("currencies", cf(i, "strength"), "لا يمكن تغيير اتجاه تسعير " + esc(was.code) + " بعد بدء العمليات."); return; }
            }
            for (const c of set.currencies) {
                const ci = set.currencies.indexOf(c);
                if (!/^[A-Z]{2,5}$/.test(c.code) || codes[c.code]) { wrong("currencies", cf(ci, "code"), "رمز عملة غير صالح أو مكرر: " + esc(c.code)); return; }
                codes[c.code] = 1;
                if (!c.name.trim()) { wrong("currencies", cf(ci, "name"), "اسم العملة مطلوب"); return; }
                if (!(c.decimals >= 0 && c.decimals <= 8)) { wrong("currencies", cf(ci, "decimals"), "المنازل العشرية لـ " + esc(c.name) + ": عدد صحيح بين 0 و8"); return; }
                    if (!(c.strength >= 0)) { wrong("currencies", cf(ci, "strength"), "القوة في التسعير لـ " + esc(c.name) + ": عدد صحيح"); return; }
                const st = ST.curs[c.code];
                if (!c.enabled && st && !st.qty.isZero()) { wrong("currencies", cf(ci, "enabled"), "لا يمكن تعطيل " + esc(c.name) + " وفيها رصيد. صفّر رصيدها أولاً من إدارة الصندوق."); return; }
            }
            set.costMethod = $("#stCost").value; set.rounding = $("#stRound").value; set.valuation = $("#stVal").value; set.shopName = $("#stShop").value.trim();
            set.closeMode = $("#stClose").value; set.dayStartHour = Number($("#stHour").value); set.timeZone = $("#stTz").value;
            const dv = $("#stDev2").value.trim(), dvN = E.parse(dv);
            if (dv && (!dvN || dvN.lte(0) || dvN.gt(E.RATE_LIMITS.blockPct))) { wrong("accounting", $("#stDev2"), "أقصى انحراف: رقم بين 0 و" + E.RATE_LIMITS.blockPct); return; }
            if (dv || set.maxRateDev) set.maxRateDev = dv ? dvN.toFixed() : "";
            const oldRef = set.refOverride || {};
            set.refOverride = {};
            RETIRED.forEach(function (k) { if (oldRef[k] && !$('[data-ref="' + k + '"]', main)) set.refOverride[k] = oldRef[k]; });
            for (const el of $$("[data-ref]", main)) {
                const v = el.value.trim();
                if (!v) continue;
                const r = E.parse(v);
                if (!r || r.lte(0)) { wrong("accounting", el, "سعر مرجعي غير صالح لـ " + el.dataset.ref); return; }
                set.refOverride[el.dataset.ref] = r.toFixed();
                const mkt = E.refRates(Object.assign({}, S, { refOverride: {} }))[el.dataset.ref], cr = mkt ? E.compareRate(S, r, mkt) : null;
                if (cr && cr.level === "block") { wrong("accounting", el, "السعر المرجعي لـ " + esc(el.dataset.ref) + ": " + rateIssueText(cr, "منتصف الشراء والبيع"), 8000); return; }
            }
            for (const el of $$("[data-notes]", main)) {
                if (el.value.trim() === el.defaultValue.trim()) continue;
                const v = parseNotes(el.value);
                if (!v) { wrong("currencies", el, "فئات " + esc(curName(el.dataset.notes)) + ": اكتب أرقاماً بينها مسافة، مثل 100 50 20."); return; }
                set.denoms = Object.assign({}, set.denoms); set.denoms[el.dataset.notes] = v;
            }
            const old = settingsRec();
            if (opsExist && old.valuation !== set.valuation && !(await confirmBox("تغيير سياسة الاعتراف بالأرباح", "سيعاد احتساب أرباح كل العمليات السابقة وفق السياسة الجديدة، وستحتاج الأيام المقفلة إلى إعادة اعتماد.", "تغيير السياسة", "edit"))) return;
            try {
                await commit(function (latestMap) {
                    const latest = latestMap.get("settings") && !latestMap.get("settings").deleted ? clone(latestMap.get("settings")) : clone(defaultSettings());
                    const merged = mergeSettings(latest, base, set);
                    return [merged, audit("edit", merged, latest, "تعديل الإعدادات")];
                }, { validate: false });
                ui.settingsBase = null; toast("تم حفظ الإعدادات", "ok"); render();
            } catch (er) { toast(failText(er), "bad"); }
        }
    };
}
/* دمج تعديل الإعدادات على أحدث نسخة: يُطبَّق ما غيّره المستخدم فقط.
   إن غيّر تبويب/جهاز آخر الحقل نفسه بعد فتح الصفحة ← تعارض (لا يُستبدل شيء بصمت). */
const SETTINGS_META_KEYS = { id: 1, type: 1, updatedAt: 1, updatedBy: 1, createdAt: 1, createdBy: 1, device: 1, users: 1 };
function mergeSettings(latest, base, edited) {
    const same = function (a, b) { return JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b); };
    const conflicts = [];
    Object.keys(Object.assign({}, base, edited)).forEach(function (k) {
        if (SETTINGS_META_KEYS[k] || same(edited[k], base[k])) return;
        if (!same(latest[k], base[k]) && !same(latest[k], edited[k])) { conflicts.push(k); return; }
        latest[k] = clone(edited[k] === undefined ? null : edited[k]);
    });
    if (conflicts.length) throw new UserError("عُدّلت الإعدادات نفسها من جهاز أو تبويب آخر بعد فتح هذه الصفحة. أعد فتح الإعدادات ثم أدخل تعديلك من جديد.");
    return latest;
}
/* تعديل المستخدمين يُحسب داخل القفل على أحدث قائمة (mutate تعدّل القائمة وتعيد رسالة خطأ أو لا شيء) */
async function saveUsers(mutate) {
    await commit(function (latestMap) {
        const src = latestMap.get("settings");
        const set = clone(src && !src.deleted ? src : defaultSettings());
        set.users = set.users || [];
        const msg = mutate(set.users);
        if (msg) throw new UserError(msg);
        return [set];
    }, { validate: false });
}
function changePassword(id, forced) {
    const u = users().find(function (x) { return x.id === id; });
    if (!u) return;
    const self = me && me.id === id;
    return modal("<h3>تغيير كلمة مرور " + esc(u.username) + "</h3>" +
        (self && hasDefaultPassword(u) ? '<div class="alert warn">كلمة المرور الحالية 1234 معروفة للجميع. اختر كلمة خاصة بك لحماية بيانات الصندوق، واحفظها: لا يمكن استرجاعها.</div>' : "") +
        (self && !forced ? '<label class="field"><span>كلمة المرور الحالية</span><input type="password" id="pwOld" autocomplete="current-password"></label>' : "") +
        '<label class="field" style="margin-top:10px"><span>كلمة المرور الجديدة (6 أحرف أو أرقام على الأقل)</span><input type="password" id="pwNew" autocomplete="new-password"></label>' +
        '<label class="field" style="margin-top:10px"><span>تأكيد كلمة المرور</span><input type="password" id="pwNew2" autocomplete="new-password"></label>' +
        '<p class="error-text" id="pwErr"></p><div class="actions"><button class="btn success" data-modal="ok"><i class="ti ti-device-floppy" aria-hidden="true"></i>حفظ</button><button class="btn" data-modal="cancel">' + (forced ? "تسجيل الخروج" : "إلغاء") + "</button></div>", {
        noEscape: !!forced,
        collect: function (box) {
            const err = box.querySelector("#pwErr");
            const a = box.querySelector("#pwNew").value, b = box.querySelector("#pwNew2").value;
            const weak = SXAuth.weakness(a, u.username);
            if (weak) { err.textContent = weak; return false; }
            if (a !== b) { err.textContent = "كلمتا المرور غير متطابقتين."; return false; }
            return { pw: a, old: self && !forced ? box.querySelector("#pwOld").value : null };
        }
    }).then(async function (v) {
        if (!v) return;
        try {
            if (v.old !== null && !(await SXAuth.verify(u.id, v.old, u.hash))) { toast("كلمة المرور الحالية غير صحيحة. لم يتغير شيء.", "bad", 6000); return; }
            const fresh = await SXAuth.hash(v.pw);
            await saveUsers(function (list) {
                const t = list.find(function (x) { return x.id === id; });
                if (!t) return "المستخدم غير موجود (ربما حُذف من جهاز آخر).";
                t.hash = fresh; t.mustChange = false;
            });
            if (self) { me = users().find(function (x) { return x.id === id; }); saveSession(); }
            toast("تم تغيير كلمة المرور. تُطبَّق على كل الأجهزة بعد المزامنة.", "ok");
            /* الحفظ يتأخر لحظة: لا تُمسح خانات بدأ المستخدم ملأها */
            renderSoft();
        } catch (e) { toast(failText(e), "bad"); }
    });
}
function editUser(id) {
    const u = id ? users().find(function (x) { return x.id === id; }) : null;
    modal("<h3>" + (u ? "تعديل المستخدم" : "مستخدم جديد") + "</h3>" +
        '<label class="field"><span>اسم المستخدم (إنجليزي)</span><input id="ueUser" class="ltr" value="' + esc(u ? u.username : "") + '"></label>' +
        '<label class="field" style="margin-top:10px"><span>الاسم</span><input id="ueName" value="' + esc(u ? u.name || "" : "") + '"></label>' +
        '<label class="field" style="margin-top:10px"><span>الصلاحية</span><select id="ueRole"' + (u && me && u.id === me.id ? " disabled" : "") + ">" + Object.keys(ROLES).map(function (r) { return '<option value="' + r + '"' + (u && u.role === r ? " selected" : "") + ">" + ROLES[r] + "</option>"; }).join("") + "</select></label>" +
        (u ? "" : '<label class="field" style="margin-top:10px"><span>كلمة المرور</span><input id="uePass" type="password" autocomplete="new-password"></label>') +
        '<p class="error-text" id="ueErr"></p><div class="actions"><button class="btn success" data-modal="ok"><i class="ti ti-device-floppy" aria-hidden="true"></i>حفظ</button><button class="btn" data-modal="cancel">إلغاء</button></div>', {
        collect: function (box) {
            const err = box.querySelector("#ueErr");
            const username = box.querySelector("#ueUser").value.trim();
            if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username)) { err.textContent = "اسم المستخدم 3-30 حرفاً إنجليزياً أو رقماً."; return false; }
            if (users().some(function (x) { return x.username.toLowerCase() === username.toLowerCase() && (!u || x.id !== u.id); })) { err.textContent = "اسم المستخدم موجود."; return false; }
            const pass = u ? null : box.querySelector("#uePass").value;
            const weak = u ? null : SXAuth.weakness(pass, username);
            if (weak) { err.textContent = weak; return false; }
            return { username: username, name: box.querySelector("#ueName").value.trim(), role: box.querySelector("#ueRole").value, pass: pass };
        }
    }).then(async function (v) {
        if (!v) return;
        try {
            const nid = uid("u"), fresh = u ? null : await SXAuth.hash(v.pass);
            await saveUsers(function (list) {
                if (list.some(function (x) { return x.username.toLowerCase() === v.username.toLowerCase() && (!u || x.id !== u.id); })) return "اسم المستخدم موجود.";
                if (u) {
                    const t = list.find(function (x) { return x.id === u.id; });
                    if (!t) return "المستخدم غير موجود (ربما حُذف من جهاز آخر).";
                    t.username = v.username; t.name = v.name; if (!(me && u.id === me.id)) t.role = v.role;
                } else list.push({ id: nid, username: v.username, name: v.name, role: v.role, hash: fresh, mustChange: false });
            });
            if (me) me = users().find(function (x) { return x.id === me.id; }) || me; toast("حُفظت بيانات المستخدم <b class=\"ltr\">" + esc(v.username) + "</b>.", "ok"); render(); } catch (e) { toast(failText(e), "bad"); }
    });
}
async function deleteUser(id) {
    const u = users().find(function (x) { return x.id === id; });
    if (!u || (me && me.id === id)) return;
    if (u.role === "manager" && users().filter(function (x) { return x.role === "manager"; }).length < 2) { toast("لم يُحذف المستخدم: يجب أن يبقى مدير واحد على الأقل. أضف مديراً آخر أولاً.", "bad"); return; }
    if (!(await confirmBox("حذف المستخدم", "سيُحذف المستخدم <b class=\"ltr\">" + esc(u.username) + "</b> (" + esc(ROLES[u.role] || u.role) + ") ولن يستطيع الدخول. عملياته السابقة تبقى كما هي.", "حذف المستخدم", "danger"))) return;
    try {
        await saveUsers(function (list) {
            const i = list.findIndex(function (x) { return x.id === id; });
            if (i < 0) return null;
            if (list[i].role === "manager" && list.filter(function (x) { return x.role === "manager"; }).length < 2) return "يجب أن يبقى مدير واحد على الأقل";
            list.splice(i, 1);
        });
        toast("حُذف المستخدم <b class=\"ltr\">" + esc(u.username) + "</b>.", "ok"); render();
    } catch (e) { toast(failText(e), "bad"); }
}
async function wipeAll() {
    const v = await promptBox("حذف كل البيانات", '<div class="alert bad">سيُحذف من هذا الجهاز <b>' + records.size + " سجلاً</b>، منها <b>" + byType("exchange").length + " عملية صرافة</b>، مع كل الأرصدة والإعدادات. لا يمكن التراجع.</div><p>اكتب كلمة <b>حذف</b> للتأكيد.</p>", "التأكيد", { kind: "danger", okText: "حذف كل البيانات" });
    if (v !== "حذف") { if (v) toast("لم يُحذف شيء", "info"); return; }
    try {
        await DB.write([], [{ key: "sync", enabled: false, workspace: syncMeta.workspace, lastPull: 0, dirty: {}, lastSyncAt: 0, config: syncMeta.config || "" }], true);
        lsSet("sx_telegram", null);
        location.reload();
    } catch (e) { toast(failText(e), "bad"); }
}
function toggleTheme() {
    const t = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", t);
    lsSet("sx_theme", t);
}

/* =========================================================
   النسخ الاحتياطي والاستعادة
   ========================================================= */
function backupPayload() {
    const list = Array.from(records.values()).sort(function (a, b) { return a.id < b.id ? -1 : 1; });
    const body = JSON.stringify(list);
    return { format: BACKUP_FORMAT, version: BACKUP_VERSION, dbVersion: DB_VERSION, appVersion: APP_VERSION, exportedAt: nowISO(), device: deviceCode(), count: list.length, checksum: sha256(body), records: list };
}
function downloadBackup() {
    saveBackupFile(backupText());
    const now = nowISO();
    lsSet("sx_last_backup", now); bkSave({ at: now, where: "مجلد التنزيلات" });
    toast("تم تنزيل النسخة الاحتياطية (" + records.size + " سجل). احفظها في مكان آمن خارج الجهاز.", "ok");
    renderBackupPanel();
}
/* فحص شكل سجل قادم من خارج هذا الجهاز (نسخة أو سحابة): يمنع تعطّل النظام أو حقن محتوى في الصفحات */
function recordProblem(r) {
    const code = /^[A-Z]{2,5}$/;
    if (r.day && !DAY_RE.test(r.day)) return "تاريخ غير صالح";
    for (const k of ["at", "createdAt", "updatedAt", "closedAt"]) if (r[k] && (typeof r[k] !== "string" || isNaN(Date.parse(r[k])))) return "وقت غير صالح";
    for (const k of ["cur", "inCur", "outCur", "extraCur"]) if (r[k] && !code.test(r[k])) return "رمز عملة غير صالح";
    for (const k of ["inAmt", "outAmt", "amount", "usdValue", "buy", "sell", "oldBuy", "oldSell", "unitCost"]) if (r[k] !== undefined && r[k] !== null && r[k] !== "" && E.parse(r[k]) === null) return "رقم غير صالح";
    if (r.lines && (!Array.isArray(r.lines) || r.lines.some(function (l) { return !l || !code.test(l.cur); }))) return "سطور غير صالحة";
    if (r.balances && Object.keys(r.balances).some(function (k) { return !code.test(k); })) return "رمز عملة غير صالح";
    if (r.type === "rate" && !/^[A-Z]{2,5}\/[A-Z]{2,5}$/.test(r.pair || "")) return "زوج عملات غير صالح";
    if (r.type === "close" && !r.deleted && (!r.snapshot || typeof r.snapshot !== "object" || !r.day)) return "إقفال غير صالح";
    if (r.type === "settings" && !r.deleted) {
        if (!Array.isArray(r.currencies) || !r.currencies.length || r.currencies.some(function (c) { return !c || !code.test(c.code) || !(Number(c.decimals) >= 0 && Number(c.decimals) <= 8) || !isFinite(Number(c.strength)); })) return "عملات غير صالحة";
        if (!Array.isArray(r.users) || !r.users.length || r.users.some(function (u) { return !u || typeof u.id !== "string" || typeof u.username !== "string"; })) return "مستخدمون غير صالحين";
    }
    return null;
}
function validateBackup(obj) {
    if (!obj || obj.format !== BACKUP_FORMAT) return "الملف ليس نسخة احتياطية لنظام الصرافة الذكي.";
    if (typeof obj.version !== "number" || obj.version > BACKUP_VERSION) return "إصدار النسخة (" + obj.version + ") أحدث من هذا النظام. حدّث النظام أولاً.";
    if ((obj.dbVersion || 1) > DB_VERSION) return "إصدار قاعدة البيانات في النسخة أحدث من هذا النظام.";
    if (!Array.isArray(obj.records)) return "الملف تالف: لا توجد سجلات.";
    const ids = {};
    for (const r of obj.records) {
        if (!r || typeof r !== "object" || typeof r.id !== "string" || !r.id || typeof r.type !== "string") return "الملف تالف: سجل غير صالح.";
        if (ids[r.id]) return "الملف تالف: سجل مكرر " + esc(r.id);
        const bad = recordProblem(r);
        if (bad) return "الملف تالف: " + esc(bad) + " في السجل " + esc(r.id);
        ids[r.id] = 1;
    }
    const sorted = obj.records.slice().sort(function (a, b) { return a.id < b.id ? -1 : 1; });
    if (obj.checksum && obj.checksum !== sha256(JSON.stringify(sorted))) return "بصمة الملف غير مطابقة: الملف معدَّل أو تالف.";
    const set = obj.records.find(function (r) { return r.id === "settings"; });
    if (set && (!Array.isArray(set.currencies) || !Array.isArray(set.users) || !set.users.length)) return "الملف تالف: الإعدادات غير صالحة.";
    try {
        const s = effectiveSettings(new Map(obj.records.map(function (r) { return [r.id, r]; })));
        E.replay(obj.records, s);
    } catch (e) { return "تعذر إعادة بناء الأرصدة من النسخة: " + esc(e.message); }
    return null;
}
function pickRestoreFile() {
    if (!can("backup") && hasOpening()) { toast("لم تُستعد النسخة: الاستعادة للمدير فقط. ادخل بحساب مدير.", "bad"); return; }
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = ".json,.gz,application/json,application/gzip";
    inp.onchange = function () { if (inp.files[0]) restoreFromFile(inp.files[0]); };
    inp.click();
}
async function restoreFromFile(file) {
    let obj;
    try { obj = JSON.parse(await readBackupText(file)); }
    catch (e) { toast(e && e.user ? failText(e) : "تعذرت قراءة الملف ولم تتغير البيانات: ليس نسخة احتياطية صالحة. اختر الملف الذي نزّلته من هذا النظام.", "bad"); return; }
    const err = validateBackup(obj);
    if (err) { toast(err, "bad", 8000); return; }
    const counts = {};
    obj.records.forEach(function (r) { if (!r.deleted) counts[r.type] = (counts[r.type] || 0) + 1; });
    const days = obj.records.filter(function (r) { return r.type === "exchange" && !r.deleted; }).map(function (r) { return r.day; }).sort();
    const names = { exchange: "عمليات صرافة", cash: "حركات صندوق", costadj: "تسويات تكلفة", withdrawal: "سحوبات أرباح", count: "عمليات جرد", close: "أيام مقفلة", rate: "أسعار أزواج", audit: "سجلات تدقيق", pricelog: "تغييرات أسعار", profitcount: "جرد أرباح", opening: "رصيد افتتاحي", settings: "إعدادات" };
    const summary = '<div class="kv">' + "<div>تاريخ النسخة</div><div>" + esc(fmtDateTime(obj.exportedAt)) + "</div><div>عدد السجلات</div><div>" + obj.records.length + "</div>" +
        Object.keys(counts).map(function (k) { return "<div>" + esc(names[k] || k) + "</div><div>" + counts[k] + "</div>"; }).join("") +
        (days.length ? "<div>الفترة</div><div>" + fmtDay(days[0]) + " — " + fmtDay(days[days.length - 1]) + "</div>" : "") + "</div>" +
        '<div class="alert warn" style="margin-top:10px">ستُستبدل كل البيانات الحالية على هذا الجهاز (' + records.size + " سجل) بمحتوى النسخة. يُنصح بتنزيل نسخة من البيانات الحالية أولاً." +
        (syncMeta.enabled ? " المزامنة مفعّلة: ستُرفع السجلات المستعادة وتُدمج مع النسخة المشتركة (الأحدث من كل سجل يبقى)." : "") + "</div>";
    const choice = await modal("<h3>استعادة نسخة احتياطية</h3>" + summary + '<div class="actions"><button class="btn danger" data-modal="ok"><i class="ti ti-restore" aria-hidden="true"></i>استعادة النسخة</button><button class="btn primary" data-modal="backup"><i class="ti ti-download" aria-hidden="true"></i>تنزيل نسخة من الحالي أولاً</button><button class="btn" data-modal="cancel">إلغاء</button></div>', { kind: "danger" });
    if (choice === "backup") { downloadBackup(); return restoreFromFile(file); }
    if (choice !== "ok") return;
    let written = false;
    try {
        await withLock(async function () {
            /* معاملة واحدة: مسح + كتابة؛ أي فشل يلغي كل شيء ويبقي البيانات القديمة */
            const saved = await DB.get("meta", "sync");
            if (saved) syncMeta = saved;
            const meta = clone(syncMeta);
            if (meta.enabled) {
                /* مزامنة من الصفر: يُرفع ما ليس في السحابة، ويعود منها ما ليس في النسخة وما هو أحدث */
                meta.lastPull = 0; meta.joining = true; meta.dirty = {};
                obj.records.forEach(function (r) { if (r.updatedAt) meta.dirty[r.id] = true; });
            }
            fbStopListen();
            await DB.write(obj.records, [meta], true);
            written = true;
            syncMeta = meta;
            await reloadRecords();
        });
        recompute();
        /* التحقق من سلامة البيانات بعد الاستعادة */
        const back = await DB.all("records");
        if (back.length !== obj.records.length) throw new Error("عدد السجلات بعد الاستعادة غير مطابق");
        if (channel) channel.postMessage({ t: "changed" });
        fbStart();
        const u = findSessionUser();
        toast("تمت الاستعادة بنجاح (" + back.length + " سجل)" + (ST.negatives.length ? " — تنبيه: توجد أرصدة سالبة في البيانات المستعادة." : ""), "ok", 7000);
        if (!u) { logout(); return; }
        me = u; setupDraft = null; go("dashboard");
    } catch (e) {
        if (!written) { fbStart(); toast("فشلت الاستعادة ولم تتغير البيانات: " + failText(e), "bad", 9000); }
        else toast("كُتبت النسخة لكن التحقق منها لم يكتمل: " + failText(e) + " — أعد تحميل الصفحة وراجع الأرصدة.", "bad", 12000);
    }
}

/* =========================================================
   المزامنة عبر Firebase (مثل نظام Work_1)
   ---------------------------------------------------------
   - تسجيل الدخول للنظام محلي (admin …) ويعمل على أي عدد من الأجهزة معاً.
   - لمشاركة البيانات بين الجوالات: دخول Google مرة واحدة على كل جهاز،
     وقواعد Firestore تسمح فقط للبريد المسموح (انظر README.md).
   - كل سجل وثيقة: workspaces/{ws}/records/{id} = {id, json, updatedAt, deleted, syncedAt}
   - الرفع مشروط (معاملة): لا يُكتب سجل فوق نسخة أحدث منه في السحابة، بل تُستلم الأحدث.
   - الحسم: الأحدث updatedAt يفوز. البيانات المحلية تعمل دون إنترنت وتُرفع عند عودة الاتصال.
   ========================================================= */
const FB_DEFAULT_CONFIG = {
    apiKey: "AIzaSyD4EqYkOr359yOQ_VDbFadUD_Q6-jT88BM",
    authDomain: "work-1-c2965.firebaseapp.com",
    projectId: "work-1-c2965",
    storageBucket: "work-1-c2965.firebasestorage.app",
    messagingSenderId: "859204415987",
    appId: "1:859204415987:web:2bfccb5c1d56a3eccc6286"
};
const FB_SDK = "https://www.gstatic.com/firebasejs/10.12.2/";
const fb = { backend: null, loading: null, user: null, unsub: null, offUser: null, status: "off", error: "", pushTimer: null, pushing: false, pushAgain: false, retry: false, denied: {}, listenId: 0 };

function fbConfig() {
    if (syncMeta.config) { try { return JSON.parse(syncMeta.config); } catch (e) { /* الافتراضي */ } }
    return FB_DEFAULT_CONFIG;
}
function fbWs() { return syncMeta.workspace || "exchange"; }
function fbDocId(id) { return String(id).replace(/\//g, "_"); }
function fbErrText(e) {
    const code = (e && (e.code || e.message)) || String(e);
    if (/permission-denied|insufficient permissions/i.test(code)) return "حساب Google هذا غير مسموح في قواعد Firestore. أضف بريده إلى القواعد (README.md).";
    if (/unauthorized-domain/.test(code)) return "نطاق الموقع غير مضاف إلى Authorized domains في إعدادات Firebase Authentication.";
    if (/network|unavailable|offline/i.test(code)) return "لا يوجد اتصال بالإنترنت — سيُرفع العمل عند عودة الاتصال.";
    if (/popup-closed|cancelled-popup/.test(code)) return "أُغلقت نافذة الدخول.";
    return "خطأ في المزامنة: " + code;
}
function fbLoadBackend() {
    if (fb.backend) return Promise.resolve(fb.backend);
    if (window.__SX_FB_TEST) { fb.backend = window.__SX_FB_TEST; return Promise.resolve(fb.backend); }
    if (fb.loading) return fb.loading;
    const files = ["firebase-app.js", "firebase-auth.js", "firebase-firestore.js"].map(function (f) { return FB_SDK + f; });
    /* التأكد من وصول الملفات قبل import: المتصفح يتذكر import الفاشل فلا ينجح بعده دون إعادة تحميل الصفحة */
    fb.loading = Promise.all(files.map(function (u) { return fetch(u).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.arrayBuffer(); }); }))
        .then(function () { return Promise.all(files.map(function (u) { return import(u); })); }).then(function (mods) {
        const appMod = mods[0], authMod = mods[1], fs = mods[2];
        const app = appMod.initializeApp(fbConfig(), "smart-exchange");
        const auth = authMod.getAuth(app);
        const db = fs.getFirestore(app);
        const asDoc = function (v) { return { id: v.id, json: v.json || "", updatedAt: v.updatedAt || "", syncedAt: v.syncedAt ? v.syncedAt.toMillis() : 0 }; };
        const ref = function (ws, id) { return fs.doc(db, "workspaces", ws, "records", fbDocId(id)); };
        /* معاملة: تُقرأ نسخة السحابة أولاً ويُكتب فقط الجديد أو الأحدث. رفض القواعد لسجل واحد لا يوقف البقية */
        const pushChunk = async function (ws, chunk) {
            let readDone = false;
            try {
                return await fs.runTransaction(db, async function (tx) {
                    readDone = false;
                    const snaps = await Promise.all(chunk.map(function (r) { return tx.get(ref(ws, r.id)); }));
                    readDone = true;
                    const newer = [];
                    snaps.forEach(function (snap, i) {
                        const r = chunk[i], v = snap.exists() ? snap.data() : null;
                        if (v && v.json === r.json) return;
                        if (v && String(v.updatedAt || "") >= String(r.updatedAt || "")) { newer.push(asDoc(v)); return; }
                        tx.set(ref(ws, r.id), { id: r.id, json: r.json, updatedAt: r.updatedAt, deleted: !!r.deleted, syncedAt: fs.serverTimestamp() });
                    });
                    return { newer: newer, denied: [] };
                });
            } catch (e) {
                if (!readDone || !/permission-denied/.test((e && e.code) || "")) throw e;
                if (chunk.length === 1) return { newer: [], denied: [chunk[0].id] };
                const mid = chunk.length >> 1, a = await pushChunk(ws, chunk.slice(0, mid)), b = await pushChunk(ws, chunk.slice(mid));
                return { newer: a.newer.concat(b.newer), denied: a.denied.concat(b.denied) };
            }
        };
        const col = function (ws) { return fs.collection(db, "workspaces", ws, "records"); };
        fb.backend = {
            onUser: function (cb) {
                authMod.getRedirectResult(auth).catch(function () {});
                return authMod.onAuthStateChanged(auth, function (u) { cb(u ? { uid: u.uid, email: u.email } : null); });
            },
            signIn: function () {
                const provider = new authMod.GoogleAuthProvider();
                provider.setCustomParameters({ prompt: "select_account" });
                return authMod.signInWithPopup(auth, provider).catch(function (error) {
                    if (error && /popup-blocked|operation-not-supported|popup-closed-by-browser/.test(error.code || "")) return authMod.signInWithRedirect(auth, provider);
                    throw error;
                });
            },
            signOut: function () { return authMod.signOut(auth); },
            listen: function (ws, since, onDocs, onError) {
                const q = since ? fs.query(col(ws), fs.where("syncedAt", ">", fs.Timestamp.fromMillis(since))) : col(ws);
                return fs.onSnapshot(q, function (snap) {
                    const docs = [];
                    snap.docChanges().forEach(function (ch) {
                        if (ch.type === "removed") return;
                        const v = ch.doc.data();
                        if (!v.syncedAt) return; /* كتابة محلية لم تؤكَّد بعد */
                        docs.push(asDoc(v));
                    });
                    if (docs.length) onDocs(docs);
                }, onError);
            },
            peek: async function (ws, id) { const snap = await fs.getDocFromServer(ref(ws, id)); return snap.exists() ? asDoc(snap.data()) : null; },
            push: async function (ws, list) {
                const out = { newer: [], denied: [] };
                for (let i = 0; i < list.length; i += 100) {
                    const r = await pushChunk(ws, list.slice(i, i + 100));
                    out.newer.push.apply(out.newer, r.newer); out.denied.push.apply(out.denied, r.denied);
                }
                return out;
            }
        };
        return fb.backend;
    });
    return fb.loading;
}
async function saveSyncMeta() { await DB.write([], [syncMeta]); }
/* مراقبة حساب Google مرة واحدة؛ تشغيل الاستماع والرفع منفصل ويُعاد عند كل تفعيل (B07) */
async function fbOnUser(user) {
    fb.user = user; fb.denied = {};
    if (!syncMeta.enabled) { fbStopListen(); fb.status = "off"; renderSyncUI(); return; }
    if (!user) { fb.status = "signedout"; fbStopListen(); renderSyncUI(); return; }
    if (syncMeta.joining && !(await fbJoin(user))) { renderSyncUI(); return; }
    fb.status = "online"; fb.error = ""; fb.retry = false;
    fbListen(); fbPushNow();
    renderSyncUI();
}
/* أول انضمام إلى مساحة (أو بعد استعادة نسخة): تُفحص السحابة قبل رفع أي شيء.
   - فيها صندوق آخر غير صندوق هذا الجهاز ← توقف دون خلط البيانات.
   - فيها صندوق وهذا الجهاز بلا صندوق ← يستلم كل شيء منها، ولا يرفع إعداداته الأولية فوق إعدادات المحل. */
async function fbJoin(user) {
    let cloud = null;
    try {
        const doc = fb.backend.peek ? await fb.backend.peek(fbWs(), "opening") : null;
        if (doc) cloud = JSON.parse(doc.json);
    } catch (e) {
        if (syncMeta.enabled) { fb.status = "error"; fb.error = fbErrText(e); fb.retry = !/permission-denied/.test((e && e.code) || ""); }
        return false;
    }
    if (!syncMeta.enabled || fb.user !== user) return false;
    if (cloud && cloud.deleted) cloud = null;
    const mine = hasOpening() ? records.get("opening") : null;
    const other = !!(cloud && mine && cloud.createdAt && mine.createdAt && cloud.createdAt !== mine.createdAt);
    await withLock(async function () {
        const saved = await DB.get("meta", "sync");
        if (saved) syncMeta = saved;
        syncMeta.joining = false;
        if (other) { syncMeta.enabled = false; syncMeta.dirty = {}; }
        else if (cloud && !mine) { syncMeta.adopt = true; syncMeta.dirty = {}; }
        await saveSyncMeta();
    });
    if (!other) return true;
    fb.status = "off"; fbStopListen(); render();
    modal('<h3>لم تُفعَّل المزامنة</h3><div class="alert bad">المساحة «' + esc(fbWs()) + "» فيها صندوق آخر مختلف عن صندوق هذا الجهاز. لم يُرفع شيء ولم يتغير شيء هنا ولا في السحابة.</div>" +
        "<p>لكي يعمل الجهازان على الصندوق نفسه: نزّل نسخة احتياطية من الجهاز الأصلي واستعدها هنا ثم فعّل المزامنة. وإن كان هذا محلاً مستقلاً فاختر اسم مساحة آخر.</p>" +
        '<div class="actions"><button class="btn primary" data-modal="cancel">حسناً</button></div>');
    return false;
}
async function fbStart() {
    if (!syncMeta.enabled) { fbStopListen(); fb.status = "off"; renderSyncUI(); return; }
    fb.status = "connecting"; renderSyncUI();
    try {
        const b = await fbLoadBackend();
        if (fb.offUser) { await fbOnUser(fb.user); return; }
        fb.offUser = b.onUser(fbOnUser);
    } catch (e) {
        fb.loading = null;
        fb.status = "error"; fb.retry = true; fb.error = "تعذر تحميل Firebase — تحقق من الاتصال بالإنترنت. ستُعاد المحاولة تلقائياً.";
        console.warn("firebase", e);
        renderSyncUI();
    }
}
/* استئناف المزامنة تلقائياً: عند عودة الإنترنت أو الرجوع إلى الصفحة وكل نصف دقيقة */
function fbResume() {
    if (!syncMeta.enabled || navigator.onLine === false || fb.status === "connecting") return;
    if (fb.status === "error" && fb.retry) fbStart();
    else if (fb.user && fb.status === "online") fbPushNow();
}
function fbStopListen() { fb.listenId++; if (fb.unsub) { try { fb.unsub(); } catch (e) { /* */ } fb.unsub = null; } }
function fbListen() {
    fbStopListen();
    if (!syncMeta.enabled || !fb.backend) return;
    const id = fb.listenId;
    fb.unsub = fb.backend.listen(fbWs(), syncMeta.lastPull || 0, function (docs) { return fbApplyRemote(docs, id); }, function (err) {
        if (id !== fb.listenId) return;
        fb.status = "error"; fb.error = fbErrText(err); fb.retry = !/permission-denied/.test((err && err.code) || ""); renderSyncUI();
    });
}
/* listenId: دفعة من الاستماع (تقدّم lastPull). دونه: نسخ أحدث أعادها الرفع المشروط */
async function fbApplyRemote(docs, listenId) {
    if (!syncMeta.enabled) return;
    const fromListen = listenId !== undefined;
    let applied = 0;
    try {
        await withLock(async function () {
            if (fromListen && listenId !== fb.listenId) return; /* استماع أُوقف: ستصل الدفعة نفسها من الاستماع الجديد */
            await reloadRecords();
            const saved = await DB.get("meta", "sync");
            if (saved) syncMeta = saved;
            const changes = [], meta = clone(syncMeta);
            let maxSynced = meta.lastPull || 0;
            docs.forEach(function (d) {
                maxSynced = Math.max(maxSynced, d.syncedAt || 0);
                let rec;
                try { rec = JSON.parse(d.json); } catch (e) { return; }
                if (!rec || typeof rec !== "object" || rec.id !== d.id || typeof rec.type !== "string") return;
                const bad = recordProblem(rec);
                if (bad) { console.warn("sync: skipped invalid record", rec.id, bad); return; }
                const local = records.get(d.id), mine = String((local && local.updatedAt) || ""), theirs = String(rec.updatedAt || "");
                /* نسختان بالوقت نفسه ومحتوى مختلف: الرفع المشروط يُبقي نسخة السحابة، فتُعتمد هنا أيضاً */
                if (local && !(meta.adopt && !meta.dirty[d.id]) && (fromListen ? mine >= theirs : mine > theirs)) return;
                changes.push(rec);
                delete meta.dirty[d.id];
            });
            if (fromListen) { meta.lastPull = maxSynced; delete meta.adopt; }
            meta.lastSyncAt = Date.now();
            await DB.write(changes, [meta]);
            syncMeta = meta;
            changes.forEach(function (r) { records.set(r.id, r); });
            applied = changes.length;
        });
    } catch (e) {
        /* لم تُحفظ الدفعة: يُعاد طلبها من آخر نقطة محفوظة بدل أن تتجاوزها الدفعات اللاحقة */
        fbStopListen();
        fb.status = "error"; fb.retry = true; fb.error = failMsg(e); renderSyncUI(); return;
    }
    if (applied) {
        recompute();
        if (channel) channel.postMessage({ t: "changed" });
        toast("المزامنة: وصل " + applied + " تغيير من جهاز آخر", "info", 3500);
        renderSoft();
    }
    renderSyncUI();
}
function fbSchedulePush() {
    if (!syncMeta.enabled) return;
    clearTimeout(fb.pushTimer);
    fb.pushTimer = setTimeout(fbPushNow, 1200);
    renderSyncUI();
}
/* النتيجة: {ok:true} عند اكتمال الرفع (أو لا شيء للرفع)، وإلا {ok:false, error} وتبقى السجلات بانتظار الرفع (B08) */
async function fbPushNow() {
    if (!syncMeta.enabled) return { ok: false, error: "المزامنة متوقفة على هذا الجهاز." };
    if (!fb.user || !fb.backend) return { ok: false, error: "سجّل الدخول بحساب Google أولاً." };
    if (syncMeta.joining) return { ok: false, error: fb.error || "جارٍ فحص المساحة المشتركة." };
    if (fb.pushing) { fb.pushAgain = true; return { ok: false, busy: true, error: "يجري رفع سابق؛ أعد المحاولة بعد لحظات." }; }
    if (!Object.keys(syncMeta.dirty || {}).length) return { ok: true, pushed: 0 };
    fb.pushing = true; renderSyncUI();
    let result;
    try {
        /* أحدث نسخة من كل التبويبات */
        const list = await withLock(async function () {
            await reloadRecords();
            const saved = await DB.get("meta", "sync");
            if (saved) syncMeta = saved;
            /* ما رفضته القواعد لا يُعاد إرساله حتى يتغير أو يطلب المستخدم المزامنة */
            return Object.keys(syncMeta.dirty).map(function (id) { return records.get(id); }).filter(function (r) { return r && fb.denied[r.id] !== (r.updatedAt || ""); })
                .map(function (r) { return { id: r.id, json: JSON.stringify(r), updatedAt: r.updatedAt || "", deleted: !!r.deleted }; });
        });
        const res = (list.length && await fb.backend.push(fbWs(), list)) || {}, newer = res.newer || [], denied = res.denied || [];
        const keep = {};
        newer.forEach(function (d) { keep[d.id] = 1; });
        list.forEach(function (x) { if (denied.indexOf(x.id) >= 0) { keep[x.id] = 1; fb.denied[x.id] = x.updatedAt; } else delete fb.denied[x.id]; });
        /* داخل القفل وعلى أحدث نسخة: حفظ متزامن من تبويب آخر لا يفقد علامة «بانتظار الرفع» */
        await withLock(async function () {
            await reloadRecords();
            const saved = await DB.get("meta", "sync");
            if (saved) syncMeta = saved;
            list.forEach(function (x) { const cur = records.get(x.id); if (!keep[x.id] && cur && (cur.updatedAt || "") === x.updatedAt) delete syncMeta.dirty[x.id]; });
            Object.keys(syncMeta.dirty).forEach(function (id) { if (!records.has(id)) delete syncMeta.dirty[id]; });
            if (list.length > denied.length) syncMeta.lastSyncAt = Date.now();
            await saveSyncMeta();
        });
        if (newer.length) await fbApplyRemote(newer);
        const refused = Object.keys(syncMeta.dirty).filter(function (id) { return fb.denied[id] !== undefined; });
        fb.error = refused.length ? "رفضت قواعد Firestore رفع " + refused.length + " سجل من هذا الحساب" + (refused.indexOf("settings") >= 0 ? " (منها الإعدادات أو كلمات المرور، ويعدّلها حساب المدير فقط)" : "") + ". بقية التغييرات تُرفع كالمعتاد." : "";
        result = refused.length ? { ok: false, error: fb.error } : { ok: true, pushed: list.length - newer.length };
    } catch (e) { fb.error = fbErrText(e); console.warn("push", e); result = { ok: false, error: fb.error }; }
    finally {
        fb.pushing = false; renderSyncUI();
        if (fb.pushAgain) { fb.pushAgain = false; fbSchedulePush(); }
    }
    return result;
}
async function syncAction(act) {
    if (act === "enable") {
        if (!can("settings") && hasOpening()) { toast("لم تُفعَّل المزامنة: التفعيل للمدير فقط. ادخل بحساب مدير.", "bad"); return; }
        const ws = ($("#fbWs") && $("#fbWs").value.trim()) || fbWs();
        if (!/^[A-Za-z0-9_-]{2,40}$/.test(ws)) { toast("اسم المساحة المشتركة: أحرف إنجليزية وأرقام فقط", "bad"); return; }
        await withLock(async function () {
            await reloadRecords();
            const saved = await DB.get("meta", "sync");
            if (saved) syncMeta = saved;
            /* أول مزامنة: فحص المساحة (fbJoin) ثم رفع السجلات المحلية (الإعدادات الافتراضية غير المعدلة لا تُرفع) */
            syncMeta.enabled = true; syncMeta.workspace = ws; syncMeta.lastPull = 0; syncMeta.dirty = {}; syncMeta.joining = true; delete syncMeta.adopt;
            records.forEach(function (r) { if (r.updatedAt) syncMeta.dirty[r.id] = true; });
            await saveSyncMeta();
        });
        recompute();
        await fbStart();
        if (fb.backend && !fb.user) syncAction("signin");
        render();
    }
    if (act === "signin") {
        try { await fbStart(); const b = await fbLoadBackend(); await b.signIn(); }
        catch (e) { toast(fbErrText(e), "bad", 8000); }
    }
    if (act === "signout") {
        if (!(await confirmBox("الخروج من حساب Google", "تبقى بياناتك على هذا الجهاز وعلى Firebase. يتوقف هذا الجهاز عن المزامنة حتى تدخل مجدداً.", "الخروج من Google", "edit", "logout"))) return;
        try { await fb.backend.signOut(); } catch (e) { /* */ }
    }
    if (act === "now") {
        if (!fb.user) { toast("سجّل الدخول بحساب Google أولاً", "info"); return; }
        fb.denied = {};
        if (fb.status !== "online" || syncMeta.joining) await fbStart(); else fbListen();
        const res = await fbPushNow();
        const left = Object.keys(syncMeta.dirty || {}).length;
        if (res && res.ok && !left) toast("تم رفع كل التغييرات" + (res.pushed ? " (" + res.pushed + " سجل)" : "") + "، والاستماع لتغييرات الأجهزة الأخرى يعمل.", "ok");
        else toast("لم تكتمل المزامنة: " + esc((res && res.error) || fb.error || "بانتظار الاتصال") + " — بقي " + left + " سجل بانتظار الرفع وسيُعاد المحاولة تلقائياً.", "bad", 8000);
        renderSyncUI();
    }
    if (act === "disable") {
        if (!(await confirmBox("إيقاف المزامنة على هذا الجهاز", "تبقى البيانات على هذا الجهاز ولا يُحذف شيء من Firebase.", "إيقاف المزامنة", "edit", "cloud-off"))) return;
        syncMeta.enabled = false; fb.status = "off"; fbStopListen(); clearTimeout(fb.pushTimer); await saveSyncMeta(); render();
    }
    if (act === "config") {
        const v = await promptBox("إعدادات Firebase مخصصة", '<p class="small muted">الصق كائن firebaseConfig لمشروعك (JSON). اتركه فارغاً للعودة إلى المشروع الافتراضي. يلزم إعادة تحميل الصفحة.</p>', "firebaseConfig", { kind: "save", okText: "حفظ الإعداد", value: syncMeta.config || "", required: false });
        if (v === null) return;
        if (v) { try { const o = JSON.parse(v); if (!o.apiKey || !o.projectId) throw new Error(); } catch (e) { toast("لم يُحفظ الإعداد: النص ليس JSON صالحاً أو ينقصه apiKey أو projectId. انسخه كاملاً من Firebase.", "bad"); return; } }
        syncMeta.config = v; await saveSyncMeta(); location.reload();
    }
}
/* حالة المزامنة بنص ورمز (لا اللون وحده): محلي فقط، بانتظار الرفع، متزامن، جارٍ الاتصال، فشل */
function syncStateInfo() {
    const pending = Object.keys(syncMeta.dirty || {}).length;
    if (!syncMeta.enabled) return { cls: "", icon: "device-mobile", short: "محلي", text: "دون مزامنة — البيانات على هذا الجهاز فقط", pending: pending };
    if (fb.status === "online" && !fb.error) return pending ? { cls: "warn", icon: "cloud-upload", short: "معلّق " + pending, text: "بانتظار رفع " + pending + " سجل", pending: pending }
        : { cls: "ok", icon: "cloud-check", short: "متزامن", text: "متزامن مع الأجهزة الأخرى", pending: 0 };
    if (fb.status === "signedout") return { cls: "warn", icon: "login-2", short: "سجّل الدخول", text: "المزامنة مفعّلة: سجّل الدخول بحساب Google", pending: pending };
    if (fb.status === "connecting") return { cls: "info", icon: "loader-2", short: "اتصال…", text: "جارٍ الاتصال بخادم المزامنة", pending: pending };
    return { cls: "bad", icon: "cloud-off", short: navigator.onLine === false ? "دون اتصال" : "فشل", text: navigator.onLine === false ? "دون اتصال — يُحفظ محلياً ويُرفع لاحقاً" : "خطأ في المزامنة", pending: pending };
}
function renderSyncBadge() {
    const el = $("#syncBadge");
    if (!el) return;
    const st = syncStateInfo();
    el.className = "sync-pill " + st.cls;
    const ic = $("i", el); if (ic) ic.className = "ti ti-" + st.icon;
    $("span", el).textContent = st.text;
    const sh = $(".sync-short", el); if (sh) sh.textContent = st.short;
    el.setAttribute("aria-label", "حالة المزامنة: " + st.text + (fb.error ? " — " + fb.error : "") + ". اضغط للتفاصيل");
    el.title = st.text;
}
function showSyncInfo() {
    const st = syncStateInfo();
    modal('<h3><i class="ti ti-' + st.icon + '"></i> حالة المزامنة</h3><div class="kv">' +
        "<div>الحالة</div><div>" + esc(st.text) + "</div>" +
        "<div>بانتظار الرفع</div><div>" + st.pending + " سجل</div>" +
        "<div>آخر مزامنة ناجحة</div><div>" + (syncMeta.lastSyncAt ? esc(fmtDateTime(new Date(syncMeta.lastSyncAt).toISOString())) : "—") + "</div>" +
        (fb.user ? '<div>حساب Google</div><div class="ltr">' + esc(fb.user.email || fb.user.uid) + "</div>" : "") + "</div>" +
        (fb.error ? '<div class="alert bad" style="margin-top:10px">' + esc(fb.error) + "</div>" : "") +
        (!syncMeta.enabled ? '<p class="muted small" style="margin-top:10px">البيانات محفوظة على هذا الجهاز فقط. لاستخدامها من جوال آخر فعّل المزامنة من الإعدادات، ونزّل نسخة احتياطية بانتظام.</p>' : "") +
        '<div class="actions">' + (can("settings") || syncMeta.enabled ? '<button class="btn primary" data-modal="settings">إعدادات المزامنة</button>' : "") + '<button class="btn" data-modal="cancel">إغلاق</button></div>')
        .then(function (v) { if (v === "settings") openSettings("sync"); });
}
function renderSyncPanel() {
    const box = $("#syncPanel");
    if (!box) return;
    const pending = Object.keys(syncMeta.dirty || {}).length;
    const isMgr = can("settings") || !hasOpening();
    if (!syncMeta.enabled) {
        box.innerHTML = '<p>لاستخدام النظام من أكثر من جوال على البيانات نفسها: فعّل المزامنة وسجّل الدخول بحساب Google مسموح (مثل نظام Work_1). تسجيل الدخول للنظام (admin) يبقى كما هو ويعمل على كل الأجهزة في الوقت نفسه.</p>' +
            '<label class="field" style="max-width:320px"><span>اسم المساحة المشتركة (نفسه على كل الأجهزة)</span><input id="fbWs" class="ltr" value="' + esc(fbWs()) + '"></label>' +
            '<div class="row" style="margin-top:10px"><button class="btn primary" data-sync="enable"' + (isMgr ? "" : " disabled") + '>تفعيل المزامنة والدخول بحساب Google</button><button class="btn" data-sync="config"' + (isMgr ? "" : " disabled") + ">مشروع Firebase مخصص</button></div>" +
            '<p class="muted small">المشروع الافتراضي: ' + esc(fbConfig().projectId) + " — المساحة: " + esc(fbWs()) + ". يجب أن يكون بريد Google مضافاً إلى قواعد Firestore.</p>";
    } else {
        box.innerHTML = '<div class="kv"><div>الحالة</div><div>' + esc({ online: "متصل", signedout: "بانتظار دخول Google", connecting: "جارٍ الاتصال", error: "خطأ", off: "متوقف" }[fb.status] || fb.status) + "</div>" +
            "<div>حساب Google</div><div class=\"ltr\">" + esc(fb.user ? fb.user.email || fb.user.uid : "—") + "</div>" +
            "<div>المشروع / المساحة</div><div class=\"ltr\">" + esc(fbConfig().projectId + " / " + fbWs()) + "</div>" +
            "<div>بانتظار الرفع</div><div>" + pending + " سجل</div>" +
            "<div>آخر مزامنة</div><div>" + (syncMeta.lastSyncAt ? esc(fmtDateTime(new Date(syncMeta.lastSyncAt).toISOString())) : "—") + "</div></div>" +
            (fb.error ? '<div class="alert bad" style="margin-top:10px">' + esc(fb.error) + "</div>" : "") +
            '<div class="row" style="margin-top:10px">' + (fb.user ? '<button class="btn primary" data-sync="now">مزامنة الآن</button><button class="btn" data-sync="signout">خروج من Google</button>' : '<button class="btn primary" data-sync="signin">الدخول بحساب Google</button>') +
            '<button class="btn" data-sync="disable"' + (isMgr ? "" : " disabled") + ">إيقاف المزامنة على هذا الجهاز</button></div>" +
            '<p class="muted small">عند العمل من جوالين في الوقت نفسه تصل التغييرات خلال ثوانٍ. دون إنترنت يُحفظ العمل محلياً ويُرفع عند عودة الاتصال. إن تعارض تعديل السجل نفسه من جهازين يبقى الأحدث.</p>';
    }
}
function renderSyncUI() {
    renderSyncBadge(); renderSyncPanel();
    const box = $("#alerts");
    if (box && ST && S) box.innerHTML = globalAlerts();
}

/* =========================================================
   النسخ الاحتياطي التلقائي (فكرة Work_1)
   ---------------------------------------------------------
   بعد كل إقفال يوم، ومرة يومياً عند أول حفظ: إلى مجلد مختار أو تليجرام، وإلا تنزيل عادي.
   كل ما هنا إعدادات لهذا الجهاز وحده: لا يدخل النسخة ولا المزامنة.
   ========================================================= */
const TG_API = "https://api.telegram.org/bot";
const FOLDER_OK = typeof window.showDirectoryPicker === "function";
let bkFolder = null, bkTimer = null, bkReason = "", tgBusy = null;
function lsJSON(k) { try { return JSON.parse(lsGet(k) || "{}") || {}; } catch (e) { return {}; } }
function bkState() { return lsJSON("sx_backup_state"); }
function bkSave(patch) { lsSet("sx_backup_state", JSON.stringify(Object.assign(bkState(), patch))); }
function backupText() { return JSON.stringify(backupPayload(), null, 1); }
function saveBackupFile(text) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    a.download = "smart-exchange-backup-" + clockDay() + "-" + Date.now().toString(36) + ".json";
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function queueAutoBackup(changes) {
    if (bkState().auto === false || !can("backup") || !hasOpening() || !ledgerOps().length) return;
    const closing = changes.some(function (r) { return r.type === "close" && r.status === "closed"; });
    const work = changes.some(function (r) { return r.type !== "settings" && r.type !== "audit"; });
    if (!closing && !(work && bkState().day !== clockDay())) return;
    if (closing) bkReason = "إقفال اليوم"; else if (!bkReason) bkReason = "أول حفظ اليوم";
    clearTimeout(bkTimer);
    bkTimer = setTimeout(function () { runBackup(bkReason, false); bkReason = ""; }, 400);
}
/* manual: طلبها المستخدم بزر، فتظهر رسالة نجاح كاملة */
async function runBackup(reason, manual) {
    const text = backupText(), count = records.size, done = [], bad = [];
    if (bkFolder) {
        try {
            if (await folderAllowed()) done.push("المجلد «" + bkFolder.name + "» باسم " + await writeToFolder(text, count));
            else bad.push("لم يسمح المتصفح بالكتابة في المجلد «" + bkFolder.name + "»");
        } catch (e) { console.warn("backup folder", e); bad.push("تعذرت الكتابة في المجلد «" + bkFolder.name + "»: ربما نُقل أو حُذف. اختره من جديد من الإعدادات"); }
    }
    if (tgReady()) { if (await tgSend(reason, text)) done.push("تليجرام"); else bad.push("لم تصل إلى تليجرام: " + lsJSON("sx_telegram").err + ". ستُعاد المحاولة عند عودة الاتصال"); }
    if (!done.length) { saveBackupFile(text); done.push("مجلد التنزيلات"); }
    const now = nowISO();
    bkSave({ day: clockDay(), at: now, where: done.join("، و") });
    lsSet("sx_last_backup", now);
    toast((manual ? "تمت النسخة الاحتياطية" : "نُسخت بياناتك تلقائياً (" + esc(reason) + ")") + ": " + count + " سجل إلى " + esc(done.join("، و")) + ".", manual ? "ok" : "info");
    if (bad.length) toast("<b>النسخ الاحتياطي:</b> " + esc(bad.join(". ")) + ".", "warn");
    if (ui.section === "settings") renderBackupPanel(); else renderSyncUI();
}
async function folderAllowed() {
    if (!bkFolder.queryPermission) return true;
    if ((await bkFolder.queryPermission({ mode: "readwrite" })) === "granted") return true;
    return (await bkFolder.requestPermission({ mode: "readwrite" })) === "granted";
}
/* ملف واحد لكل يوم. لا يُكتب فوق نسخة فيها سجلات أكثر (جهاز مُسح ثم أُعيد فتحه مثلاً): تُحفظ باسم جديد */
async function writeToFolder(text, count) {
    let name = "smart-exchange-backup-" + clockDay() + "-" + deviceCode() + ".json", old = 0;
    try { old = Number(JSON.parse(await (await (await bkFolder.getFileHandle(name)).getFile()).text()).count) || 0; }
    catch (e) { if (e && e.name !== "NotFoundError") old = Infinity; }
    if (old > count) name = name.replace(".json", "-" + Date.now().toString(36) + ".json");
    const out = await (await bkFolder.getFileHandle(name, { create: true })).createWritable();
    await out.write(text); await out.close();
    return name;
}
async function chooseFolder() {
    let h;
    try { h = await window.showDirectoryPicker({ id: "sx-backups", mode: "readwrite", startIn: "documents" }); }
    catch (e) { if (!e || e.name !== "AbortError") toast("تعذر اختيار المجلد: " + failText(e), "bad"); return; }
    bkFolder = h;
    await DB.write([], [{ key: "backupFolder", handle: h }]);
    await runBackup("اختيار المجلد", true);
}

/* ---------- تليجرام: الرمز على هذا الجهاز فقط (localStorage)، لا في السجلات ولا النسخة ولا المزامنة ---------- */
function tgSave(patch) { lsSet("sx_telegram", JSON.stringify(Object.assign(lsJSON("sx_telegram"), patch))); }
function tgReady() { const t = lsJSON("sx_telegram"); return !!(t.token && t.chatId); }
async function tgCall(method, body, token) {
    let res, json;
    try { res = await fetch(TG_API + token + "/" + method, { method: "POST", body: body }); }
    catch (e) { throw new UserError("لا يوجد اتصال بتليجرام (الإنترنت مقطوع أو تليجرام محجوب)"); }
    try { json = await res.json(); } catch (e) { json = { description: "HTTP " + res.status }; }
    if (json.ok) return json.result;
    const d = String(json.description || "");
    throw new UserError(json.error_code === 401 || json.error_code === 404 ? "رمز البوت غير صحيح" : /chat not found/i.test(d) ? "المحادثة غير موجودة؛ أرسل رسالة للبوت ثم اكتشفها من جديد" :
        /blocked/i.test(d) ? "البوت محظور من حسابك" : /rights|administrator/i.test(d) ? "البوت لا يملك صلاحية النشر" : /too (big|large)/i.test(d) ? "الملف أكبر من حد تليجرام" : "رفض تليجرام الطلب: " + d);
}
/* رفع واحد في كل مرة */
function tgSend(reason, text) {
    const prev = tgBusy || Promise.resolve();
    tgBusy = prev.then(async function () {
        const t = lsJSON("sx_telegram");
        try {
            const data = text || backupText(), name = "smart-exchange-backup-" + clockDay() + "-" + deviceCode() + ".json";
            const gz = typeof CompressionStream === "function" ? await new Response(new Blob([data]).stream().pipeThrough(new CompressionStream("gzip"))).blob() : null;
            const form = new FormData();
            form.append("chat_id", t.chatId);
            form.append("document", new File([gz || data], name + (gz ? ".gz" : ""), { type: gz ? "application/gzip" : "application/json" }));
            form.append("caption", "نسخة احتياطية — " + (S.shopName || "نظام الصرافة") + "\n" + fmtDateTime(nowISO()) + " · " + records.size + " سجل\n" + (reason || ""));
            form.append("disable_notification", "true");
            await tgCall("sendDocument", form, t.token);
            tgSave({ sentAt: nowISO(), err: "", pending: false });
            return true;
        } catch (e) { tgSave({ err: failMsg(e), pending: true }); return false; }
    });
    return tgBusy;
}
async function tgRetry() {
    if (!me || !can("backup") || !tgReady() || !lsJSON("sx_telegram").pending) return;
    if (await tgSend("إعادة محاولة")) { lsSet("sx_last_backup", nowISO()); bkSave({ at: nowISO(), where: "تليجرام" }); toast("وصلت النسخة المتأخرة إلى تليجرام.", "info"); renderBackupPanel(); }
}
async function tgDetect() {
    const el = $("#tgToken"), token = (el && el.value.trim()) || lsJSON("sx_telegram").token || "";
    if (!/^\d+:[\w-]{20,}$/.test(token)) { toast("الصق رمز البوت كما أعطاه BotFather: أرقام ثم نقطتان ثم حروف.", "bad"); return; }
    try {
        const bot = await tgCall("getMe", null, token), ups = await tgCall("getUpdates", null, token), chats = [];
        (ups || []).slice().reverse().forEach(function (u) {
            const m = u.message || u.channel_post || u.my_chat_member || u.edited_message || u.edited_channel_post;
            if (m && m.chat && !chats.some(function (c) { return c.id === m.chat.id; })) chats.push(m.chat);
        });
        if (!chats.length) { toast("البوت <b class=\"ltr\">@" + esc(bot.username || "") + "</b> يعمل، لكن لم تصله رسالة. افتحه في تليجرام واضغط Start ثم أعد «اكتشاف المحادثة».", "warn"); return; }
        const kinds = { private: "محادثة خاصة", group: "مجموعة: يراها كل أعضائها", supergroup: "مجموعة: يراها كل أعضائها", channel: "قناة: يراها كل مشتركيها" };
        const nameOf = function (c) { return c.title || [c.first_name, c.last_name].filter(Boolean).join(" ") || c.username || String(c.id); };
        const pick = await modal("<h3>إلى من تُرسل النسخ؟</h3><div class=\"alert warn\">النسخة فيها كل السجلات وبصمات كلمات مرور المستخدمين. اختر محادثتك الخاصة فقط، ولا تختر اسماً لا تعرفه.</div><div class=\"stack\">" + chats.slice(0, 6).map(function (c, i) {
            return '<button type="button" class="btn big chat-pick" data-modal="' + i + '"><b>' + esc(nameOf(c)) + "</b><small>" + esc(kinds[c.type] || c.type || "") + "</small></button>";
        }).join("") + '</div><div class="actions"><button class="btn" data-modal="cancel">إلغاء</button></div>', { kind: "edit" });
        if (pick === null) return;
        const c = chats[Number(pick)];
        tgSave({ token: token, chatId: String(c.id), title: nameOf(c), bot: bot.username || "", err: "", pending: false });
        renderBackupPanel();
        if (await tgSend("تجربة")) { lsSet("sx_last_backup", nowISO()); bkSave({ at: nowISO(), where: "تليجرام" }); toast("رُبط تليجرام ووصلت أول نسخة إلى <b>" + esc(nameOf(c)) + "</b>.", "ok"); }
        else toast("حُفظت المحادثة لكن لم تصل النسخة: " + esc(lsJSON("sx_telegram").err) + ".", "bad");
        renderBackupPanel();
    } catch (e) { toast("لم يكتمل الربط: " + failText(e) + ".", "bad"); }
}
function renderBackupPanel() {
    const box = $("#backupPanel");
    if (!box) return;
    const st = bkState(), tg = lsJSON("sx_telegram"), last = lsGet("sx_last_backup"), typed = $("#tgToken") ? $("#tgToken").value : "", open = $("#tgBox") ? !$("#tgBox").hidden : tgReady();
    const age = last ? Math.floor((Date.now() - Date.parse(last)) / 864e5) : null;
    box.innerHTML = '<div class="alert ' + (staleBackup() || !last ? "warn" : "ok") + '"><b>آخر نسخة من هذا الجهاز:</b> ' + (last ? (age ? "قبل " + age + " يوم" : "اليوم") + " (" + esc(fmtDateTime(last)) + ")" + (st.where && st.at === last ? " إلى " + esc(st.where) : "") : "لا توجد بعد") + ".</div>" +
        '<label class="check"><input type="checkbox" id="bkAuto"' + (st.auto === false ? "" : " checked") + "> نسخ تلقائي بعد كل إقفال يوم، ومرة يومياً عند أول حفظ</label>" +
        '<div class="kv" style="margin:12px 0"><div>مكان الحفظ</div><div>' + (bkFolder ? "المجلد <b>" + esc(bkFolder.name) + "</b>" : tgReady() ? "تليجرام فقط" : "مجلد التنزيلات") + "</div></div>" +
        (FOLDER_OK ? '<div class="row"><button type="button" class="btn ' + (bkFolder ? "act-edit" : "primary") + '" data-bk="folder"><i class="ti ti-folder" aria-hidden="true"></i>' + (bkFolder ? "تغيير المجلد" : "اختيار مجلد للنسخ") + "</button>" + (bkFolder ? '<button type="button" class="btn" data-bk="nofolder"><i class="ti ti-x" aria-hidden="true"></i>العودة إلى التنزيلات</button>' : "") + "</div>" :
            '<p class="muted small">اختيار مجلد ثابت يعمل في Chrome وEdge على الكمبيوتر. هنا تُنزَّل النسخة كملف.</p>') +
        '<div class="reveals">' + revealHTML("tgBox", "نسخة إلى تليجرام", '<div class="alert warn">النسخة فيها كل السجلات وبصمات كلمات مرور المستخدمين. أرسلها إلى محادثة خاصة بك وحدك، لا إلى مجموعة.</div>' +
            (tgReady() ? '<div class="kv"><div>المحادثة</div><div><b>' + esc(tg.title || tg.chatId) + "</b></div><div>آخر إرسال</div><div>" + (tg.sentAt ? esc(fmtDateTime(tg.sentAt)) : "—") + (tg.err ? ' <span class="neg">' + esc(tg.err) + "</span>" : "") + "</div></div>" :
                '<p class="small muted">أنشئ بوتاً من BotFather في تليجرام، ثم افتح البوت واضغط Start، ثم الصق رمزه هنا.</p>') +
            '<label class="field" style="margin-top:10px"><span>رمز البوت (يُحفظ على هذا الجهاز فقط)</span><input id="tgToken" type="password" class="ltr" autocomplete="off" placeholder="' + (tgReady() ? "محفوظ — الصق رمزاً جديداً لتغييره" : "123456789:AA…") + '"></label>' +
            '<div class="row" style="margin-top:10px"><button type="button" class="btn ' + (tgReady() ? "act-edit" : "primary") + '" data-bk="tg-detect"><i class="ti ti-brand-telegram" aria-hidden="true"></i>' + (tgReady() ? "تغيير المحادثة" : "اكتشاف المحادثة") + "</button>" +
            (tgReady() ? '<button type="button" class="btn success" data-bk="tg-send"><i class="ti ti-cloud-upload" aria-hidden="true"></i>إرسال نسخة الآن</button><button type="button" class="btn danger" data-bk="tg-off"><i class="ti ti-trash" aria-hidden="true"></i>حذف الربط والرمز</button>' : "") + "</div>", open) + "</div>";
    if (typed) $("#tgToken").value = typed;
    bindReveals(box);
    $("#bkAuto").addEventListener("change", function (e) { bkSave({ auto: e.target.checked }); toast(e.target.checked ? "فُعّل النسخ التلقائي." : "أُوقف النسخ التلقائي على هذا الجهاز. نزّل النسخ بنفسك.", e.target.checked ? "ok" : "warn"); });
    box.onclick = async function (e) {
        const b = e.target.closest("[data-bk]");
        if (!b || b.disabled) return;
        const k = b.dataset.bk;
        b.disabled = true;
        try {
            if (k === "folder") await chooseFolder();
            if (k === "nofolder") { bkFolder = null; await DB.write([], [{ key: "backupFolder", handle: null }]); }
            if (k === "tg-detect") await tgDetect();
            if (k === "tg-send") { if (await tgSend("نسخ يدوي")) { lsSet("sx_last_backup", nowISO()); bkSave({ at: lsGet("sx_last_backup"), where: "تليجرام" }); toast("وصلت النسخة إلى تليجرام.", "ok"); } else toast("لم تصل النسخة: " + esc(lsJSON("sx_telegram").err) + ".", "bad"); }
            if (k === "tg-off" && await confirmBox("حذف ربط تليجرام", "<p>يُحذف رمز البوت والمحادثة <b>" + esc(tg.title || "") + "</b> من هذا الجهاز. النسخ التي وصلت إلى تليجرام تبقى هناك.</p>", "حذف الربط والرمز", "danger")) lsSet("sx_telegram", null);
        } finally { b.disabled = false; if (k !== "folder" || bkFolder) renderBackupPanel(); }
    };
}
/* النسخة العادية أو المضغوطة (.gz) */
async function readBackupText(file) {
    const h = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    if (h[0] !== 0x1f || h[1] !== 0x8b) return file.text();
    if (typeof DecompressionStream !== "function") throw new UserError("هذا المتصفح لا يفك الملفات المضغوطة (.gz). افتحها في متصفح أحدث.");
    return new Response(file.stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

/* =========================================================
   البحث الشامل: Ctrl+K أو زر الشريط العلوي
   ========================================================= */
/* توحيد الكتابة: الأرقام العربية، والهمزات، والتاء المربوطة، والتشكيل، وفواصل الآلاف */
function fold(t) {
    return String(t === null || t === undefined ? "" : t)
        .replace(/[٠-٩]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); }).replace(/[۰-۹]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
        .replace(/[\u064B-\u0652\u0640\u200e\u200f]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/٫/g, ".")
        .replace(/(\d)[,٬](?=\d{3}(?!\d))/g, "$1").toLowerCase().trim();
}
const FIND_TYPES = { exchange: ["عملية صرافة", "arrows-exchange", "exchange"], cash: ["حركة صندوق", "cash-register", "cashbox"], withdrawal: ["سحب أرباح", "moneybag", "withdraw"], count: ["جرد", "clipboard-check", "count"], costadj: ["تسوية تكلفة", "scale", "costs"], profitcount: ["جرد أرباح", "report-money", "pcount"] };
function findText(r) {
    if (r.type === "exchange") return "استلام " + fmtCur(r.inAmt, r.inCur) + " · تسليم " + fmtCur(r.outAmt, r.outCur);
    if (r.type === "withdrawal") return "سحب " + fmtCur(r.amount, r.cur);
    if (r.type === "count") return (r.lines || []).map(function (l) { return fmtCur(l.actual, l.cur); }).join(" · ");
    if (r.type === "cash") return (CASH_KINDS[r.kind || "add"] || "") + (r.amount || r.target ? " " + fmtCur(r.amount || r.target, r.cur) : " " + curName(r.cur));
    return r.type === "costadj" ? describeRecord(r) : "جرد أرباح " + fmtDay(r.day);
}
function findIndex() {
    const plain = function (v) { const n = v === undefined || v === null || v === "" ? null : E.parse(v); return n ? n.toFixed() : ""; };
    return Array.from(records.values()).filter(function (r) { return !r.deleted && FIND_TYPES[r.type]; }).map(function (r) {
        const curCodes = [r.inCur, r.outCur, r.cur].concat((r.lines || []).map(function (l) { return l.cur; })).filter(Boolean);
        const keys = [r.no, plain(r.inAmt), plain(r.outAmt), plain(r.amount), plain(r.target)].concat(r.type === "count" ? r.lines.map(function (l) { return plain(l.actual); }) : []).filter(Boolean).map(fold);
        return { r: r, keys: keys, text: keys.concat(fold([FIND_TYPES[r.type][0], fmtDay(r.day), r.day, r.note, r.reason, r.createdBy].concat(curCodes, curCodes.map(curName)).join(" "))).join(" ") };
    }).sort(function (a, b) { return String(a.r.at || "") < String(b.r.at || "") ? 1 : -1; });
}
function findIn(index, q) {
    const words = fold(q).split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return index.filter(function (x) { return words.every(function (w) { return x.text.indexOf(w) >= 0; }); }).map(function (x) {
        return { r: x.r, s: x.keys.some(function (k) { return words.indexOf(k) >= 0; }) ? 2 : x.keys.some(function (k) { return words.some(function (w) { return k.indexOf(w) === 0; }); }) ? 1 : 0 };
    }).sort(function (a, b) { return b.s - a.s; }).slice(0, 30).map(function (x) { return x.r; });
}
async function openSearch() {
    if (!me || $(".modal-back") || $("#board")) return;
    const index = findIndex();
    const pages = Object.keys(SECTION_NAMES).filter(function (k) { return hasOpening() || k === "settings" || k === "more"; });
    const item = function (v, tone, icon, title, sub) { return '<button type="button" class="find-item" data-modal="' + esc(v) + '"><span class="l-ic s-' + tone + '"><i class="ti ti-' + icon + '" aria-hidden="true"></i></span><span class="l-txt"><b>' + title + "</b><small>" + sub + "</small></span></button>"; };
    const v = await modal('<h3 class="sr-only">بحث شامل</h3><label class="find-box"><i class="ti ti-search" aria-hidden="true"></i><span class="sr-only">كلمة البحث</span><input id="findQ" autocomplete="off" autofocus placeholder="رقم عملية، مبلغ، ملاحظة، تاريخ، أو اسم صفحة"></label><div class="find-list" id="findList" aria-live="polite"></div><div class="actions"><button type="button" class="btn" data-modal="cancel">إغلاق</button><span class="muted small keys"><kbd>↑</kbd> <kbd>↓</kbd> للتنقل · <kbd>Enter</kbd> للفتح</span></div>', {
        onOpen: function (box) {
            const q = $("#findQ", box), list = $("#findList", box);
            const draw = function () {
                const text = fold(q.value);
                const sec = pages.filter(function (k) { return text && fold(SECTION_NAMES[k]).indexOf(text) >= 0; });
                const recs = findIn(index, q.value);
                const sets = settingsTabs().filter(function (t) { return text && fold(t.text).indexOf(text) >= 0; });
                list.innerHTML = !text ? '<p class="empty">اكتب جزءاً من الرقم أو المبلغ أو الملاحظة. الأرقام العربية مقبولة.</p>' :
                    sec.map(function (k) { return item("sec:" + k, k, SECTION_ICONS[k], esc(SECTION_NAMES[k]), "فتح الصفحة"); }).join("") +
                    sets.map(function (t) { return item("set:" + t.id, t.tone, t.icon, esc(t.text), "تبويب في الإعدادات"); }).join("") +
                    recs.map(function (r) { const t = FIND_TYPES[r.type]; return item("rec:" + r.id, t[2], t[1], findText(r), t[0] + ' <span class="ltr">' + esc(r.no || "") + "</span> · " + fmtDay(r.day) + (r.note || r.reason ? " · " + esc(r.note || r.reason) : "")); }).join("") ||
                    '<p class="empty">لا توجد نتائج. جرّب رقماً أقصر أو كلمة من الملاحظة.</p>';
            };
            q.addEventListener("input", draw); draw();
            box.addEventListener("keydown", function (e) {
                const all = $$(".find-item", box), i = all.indexOf(document.activeElement);
                if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const n = i + (e.key === "ArrowDown" ? 1 : -1); if (n < 0) q.focus(); else if (all[n]) all[n].focus(); }
                if (e.key === "Enter" && e.target === q && all[0]) { e.preventDefault(); all[0].click(); }
            });
        }
    });
    if (!v) return;
    if (v.indexOf("set:") === 0) { openSettings(v.slice(4)); return; }
    if (v.indexOf("sec:") === 0) { go(v.slice(4)); return; }
    const r = records.get(v.slice(4));
    if (!r) return;
    if (r.type === "exchange") { ui.logFilter = { no: r.no }; ui.flash = { id: r.id, at: Date.now(), scroll: true }; go("log"); return; }
    if (r.type === "profitcount") { showProfitCount(r.id); return; }
    const w = await modal("<h3>" + FIND_TYPES[r.type][0] + ' <span class="ltr">' + esc(r.no || "") + "</span></h3>" + recordFacts(r) + '<div class="actions"><button type="button" class="btn primary" data-modal="ok"><i class="ti ti-' + FIND_TYPES[r.type][1] + '" aria-hidden="true"></i>فتح صفحة «' + SECTION_NAMES[FIND_TYPES[r.type][2]] + '»</button><button type="button" class="btn" data-modal="cancel">إغلاق</button></div>');
    if (w === "ok") { ui.flash = { id: r.id, at: Date.now(), scroll: true }; go(FIND_TYPES[r.type][2]); }
}

/* =========================================================
   اختصارات لوحة المفاتيح: بموضع المفتاح (event.code) فتعمل واللوحة عربية
   ========================================================= */
document.addEventListener("keydown", function (e) {
    if (e.repeat || !me || $("#app").classList.contains("hidden") || $(".modal-back") || $("#board")) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyK") { e.preventDefault(); openSearch(); return; }
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || ui.section !== "exchange" || !ui.ex || !$("#exInAmt")) return;
    const n = /^Digit([1-9])$/.exec(e.code), pair = n && uiPairs(S)[Number(n[1]) - 1];
    if (pair) exSetPair(pair.base, pair.quote, true);
    else if (e.code === "KeyS") exSetPair(ui.ex.outCur, ui.ex.inCur, true);
    else if (e.code === "KeyR") exRepeatLast();
    else return;
    e.preventDefault();
});
/* تغيير زوج العملية المفتوحة: السعر الافتراضي للاتجاه الجديد، والمبلغ المستلم يبقى */
function exSetPair(inCur, outCur, focus) {
    const f = ui.ex;
    f.inCur = inCur; f.outCur = outCur;
    const r = E.defaultRate(S, inCur, outCur);
    f.rate = r ? r.toFixed() : ""; f.basis = "rate";
    if (outCur === S.base) f.costMethod = "avg";
    const o = E.computeOut(S, inCur, outCur, f.inAmt, f.rate);
    f.outAmt = o ? E.roundAmount(S, outCur, o).toFixed() : "";
    renderExchange($("#main"));
    if (focus) $("#exInAmt").focus();
}
function lastExchange() { return byType("exchange").sort(E.sortLedger).pop() || null; }
/* عملتا آخر عملية واتجاهها فقط، دون مبلغها */
function exRepeatLast() {
    const last = lastExchange();
    if (!last || ui.ex.editId) return;
    const en = curs(S).map(function (c) { return c.code; });
    if (en.indexOf(last.inCur) < 0 || en.indexOf(last.outCur) < 0) { toast("عملة آخر عملية لم تعد مستعملة. اختر العملات يدوياً.", "warn"); return; }
    ui.ex = newExForm();
    exSetPair(last.inCur, last.outCur, true);
}

/* =========================================================
   مؤثرات تنقل معلومة: وميض الصف المحفوظ، وفرق الرصيد
   ========================================================= */
/* بعد كل حفظ: ما تغيّر في نقد كل عملة، وأي صف جديد */
function markChange(prev, next, changes) {
    const map = {};
    Object.keys(next.curs).forEach(function (k) { const d = E.cashOf(next.curs[k]).minus(E.cashOf(prev.curs[k])); if (!d.isZero()) map[k] = d; });
    if (Object.keys(map).length) {
        ui.delta = { at: Date.now(), map: map };
        setTimeout(function () { if (ui.delta && Date.now() - ui.delta.at >= 5900) { ui.delta = null; $$(".delta").forEach(function (el) { el.remove(); }); } }, 6000);
    }
    const r = changes.find(function (x) { return FIND_TYPES[x.type] && !x.deleted; });
    if (r) ui.flash = { id: r.id, at: Date.now() };
}
function deltaTag(code) {
    const d = ui.delta && Date.now() - ui.delta.at < 6000 && ui.delta.map[code];
    return d ? ' <span class="delta ' + cls(d) + '">' + (d.gt(0) ? "+" : "−") + fmt(d.abs(), E.decimalsOf(S, code)) + "</span>" : "";
}
/* الصف المحفوظ أو المفتوح من البحث يومض مرة واحدة عند أول ظهور له */
function flashRow() {
    const f = ui.flash;
    if (!f || Date.now() - f.at > 60000) return;
    const el = $$("[data-rec]", $("#main")).find(function (x) { return x.dataset.rec === f.id; });
    if (!el) return;
    ui.flash = null;
    el.classList.add("flash");
    setTimeout(function () { el.classList.remove("flash"); }, 2600);
    if (f.scroll) setTimeout(function () { el.scrollIntoView({ block: "center" }); }, 40);
}
function buzz() { try { if (navigator.vibrate && navigator.userActivation && navigator.userActivation.isActive) navigator.vibrate(18); } catch (e) { /* غير مدعوم */ } }

/* =========================================================
   مظهر هذا الجهاز: حجم الخط وكثافة الجداول
   ========================================================= */
const FONT_SIZES = { s: ["صغير", 0.93], m: ["عادي", 1], l: ["كبير", 1.12], xl: ["كبير جداً", 1.25] };
function applyLook() {
    const f = FONT_SIZES[lsGet("sx_font")] || FONT_SIZES.m, root = document.documentElement;
    root.style.setProperty("--k", f[1]);
    root.dataset.density = lsGet("sx_density") === "compact" ? "compact" : "normal";
}
applyLook();
function lookCard() {
    const f = FONT_SIZES[lsGet("sx_font")] ? lsGet("sx_font") : "m", d = lsGet("sx_density") === "compact" ? "compact" : "normal";
    const seg = function (key, list, on) { return '<div class="seg">' + list.map(function (o) { return '<button type="button" data-look="' + key + ":" + o[0] + '" aria-pressed="' + (o[0] === on) + '" class="' + (o[0] === on ? "on" : "") + '">' + o[1] + "</button>"; }).join("") + "</div>"; };
    return '<div class="card" id="lookCard"><h3>مظهر هذا الجهاز</h3><div class="grid g2"><div class="field"><span>حجم الخط</span>' + seg("sx_font", Object.keys(FONT_SIZES).map(function (k) { return [k, FONT_SIZES[k][0]]; }), f) + '</div><div class="field"><span>كثافة الجداول</span>' + seg("sx_density", [["normal", "مريحة"], ["compact", "مضغوطة"]], d) + '</div></div><div class="row" style="margin-top:14px"><button type="button" class="btn" data-act="theme"><i class="ti ti-moon" aria-hidden="true"></i>الوضع الليلي/النهاري</button></div></div>';
}
document.addEventListener("click", function (e) {
    const b = e.target.closest("[data-look]");
    if (!b) return;
    const p = b.dataset.look.split(":");
    lsSet(p[0], p[1]); applyLook();
    $$("button", b.parentElement).forEach(function (x) { x.classList.toggle("on", x === b); x.setAttribute("aria-pressed", String(x === b)); });
});

/* =========================================================
   سجل تغيّر الأسعار: سجلات pricelog مستقلة لا يقرؤها الدفتر
   ========================================================= */
function priceLogOf(changes, latest) {
    return changes.map(function (r) {
        const old = latest.get(r.id), had = old && !old.deleted;
        return { id: uid("pl"), type: "pricelog", pair: r.pair, buy: r.buy, sell: r.sell, oldBuy: had ? old.buy : "", oldSell: had ? old.sell : "", at: nowISO() };
    });
}
function priceLogCard() {
    const all = byType("pricelog").sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
    const keys = uiPairs(S).map(function (p) { return p.key; });
    const pair = keys.indexOf(ui.plPair) >= 0 ? ui.plPair : (all.length && keys.indexOf(all[all.length - 1].pair) >= 0 ? all[all.length - 1].pair : keys[0]);
    const list = all.filter(function (r) { return r.pair === pair; });
    const move = function (now, old) { if (!E.parse(old)) return '<b class="num">' + fmtTrim(now) + "</b>"; const d = E.dec(now).minus(old); return '<b class="num">' + fmtTrim(now) + "</b>" + (d.isZero() ? "" : ' <small class="muted num">' + (d.gt(0) ? "▲ " : "▼ ") + fmtTrim(d.abs()) + "</small>"); };
    return '<details class="card" id="plBox"' + (ui.plOpen ? " open" : "") + '><summary><i class="ti ti-chart-line"></i>سجل تغيّر الأسعار <small class="muted">' + (all.length ? all.length + " تغيير" : "يبدأ من أول تعديل") + '</small></summary><div style="margin-top:14px"><div class="seg">' + keys.map(function (k) { return '<button type="button" data-pl="' + esc(k) + '" class="ltr ' + (k === pair ? "on" : "") + '">' + esc(k) + "</button>"; }).join("") + "</div>" +
        (list.length ? priceLine(list) + '<div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>الوقت</th><th>الشراء</th><th>البيع</th><th>بواسطة</th></tr></thead><tbody>' + list.slice(-60).reverse().map(function (r) {
            return '<tr data-rec="' + esc(r.id) + '"><td>' + esc(fmtDateTime(r.at)) + "</td><td>" + move(r.buy, r.oldBuy) + "</td><td>" + move(r.sell, r.oldSell) + "</td><td>" + esc(r.createdBy || "") + "</td></tr>";
        }).join("") + "</tbody></table></div>" : '<p class="empty">لم يتغير سعر هذا الزوج منذ بدء التسجيل.</p>') + "</div></details>";
}
/* خط مدرّج: السعر ثابت حتى التغيير التالي. متصل للشراء ومتقطع للبيع */
function priceLine(list) {
    const pts = list.slice(-60), first = pts[0], t = function (r) { return Date.parse(r.at); };
    const rows = (E.parse(first.oldBuy) ? [{ t: t(first) - 36e5, buy: first.oldBuy, sell: first.oldSell }] : []).concat(pts.map(function (r) { return { t: t(r), buy: r.buy, sell: r.sell }; }));
    rows.push({ t: Math.max(Date.now(), rows[rows.length - 1].t + 36e5), buy: rows[rows.length - 1].buy, sell: rows[rows.length - 1].sell });
    const W = window.innerWidth <= 640 ? 340 : 900, H = 170, L = 8, R = 74, T = 18, B = 24;
    const vals = rows.reduce(function (a, r) { return a.concat(numOut(r.buy, 8), numOut(r.sell, 8)); }, []), lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), span = hi - lo || 1;
    const x = function (v) { return L + (v - rows[0].t) / (rows[rows.length - 1].t - rows[0].t) * (W - L - R); }, y = function (v) { return T + (hi - v) / span * (H - T - B); };
    const path = function (k) { return rows.map(function (r, i) { const yy = y(numOut(r[k], 8)).toFixed(1); return i ? "H" + x(r.t).toFixed(1) + "V" + yy : "M" + x(r.t).toFixed(1) + " " + yy; }).join(""); };
    const end = rows[rows.length - 1]; let yb = y(numOut(end.buy, 8)), ys = y(numOut(end.sell, 8));
    if (yb - ys < 14) { yb = Math.min(yb + 7, H - B); ys = yb - 14; }
    return '<svg class="chart price-line" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc("حركة السعر: الشراء من " + fmtTrim(rows[0].buy) + " إلى " + fmtTrim(end.buy) + "، والبيع من " + fmtTrim(rows[0].sell) + " إلى " + fmtTrim(end.sell)) + '"><path class="l-buy" d="' + path("buy") + '"/><path class="l-sell" d="' + path("sell") + '"/>' +
        '<text x="' + (W - R + 8) + '" y="' + (yb + 4) + '">' + esc(fmtTrim(end.buy)) + '</text><text x="' + (W - R + 8) + '" y="' + (ys + 4) + '">' + esc(fmtTrim(end.sell)) + '</text><text x="' + L + '" y="' + (H - 6) + '">' + esc(fmtDay(E.dayOf(rows[0].t, S.timeZone, 0))) + '</text><text x="' + (W - R) + '" y="' + (H - 6) + '" text-anchor="end">الآن</text></svg>' +
        '<div class="legend"><span><i class="k-buy"></i>الشراء</span><span><i class="k-sell"></i>البيع</span></div>';
}

/* =========================================================
   لوحة الأسعار للزبائن: أسعار فقط، بلا ربح ولا تكلفة ولا رصيد
   ========================================================= */
function boardData() {
    const rows = uiPairs(S).filter(function (p) { return S.rates[p.key]; }).map(function (p) {
        const r = S.rates[p.key], name = function (c) { const i = E.curInfo(S, c); return i ? i.name : c; };
        return { title: name(p.base), sub: "مقابل " + name(p.quote), code: p.base, pair: p.key, buy: fmtTrim(r.buy), sell: fmtTrim(r.sell), at: r.updatedAt || "" };
    });
    return { shop: S.shopName || "محل الصرافة", rows: rows, at: rows.reduce(function (m, r) { return r.at > m ? r.at : m; }, "") };
}
function openBoard() {
    if ($("#board") || !boardData().rows.length) { if (!$("#board")) toast("لا توجد أسعار محفوظة بعد. أدخلها من «أسعار الصرف».", "warn"); return; }
    const opener = document.activeElement, el = document.createElement("div");
    el.id = "board"; el.className = "board"; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true"); el.setAttribute("aria-label", "لوحة الأسعار"); el.tabIndex = -1;
    document.body.appendChild(el);
    $("#app").inert = true;
    let lock = null;
    const awake = function () { if (navigator.wakeLock && !document.hidden) navigator.wakeLock.request("screen").then(function (l) { lock = l; if (!el.isConnected) l.release(); }).catch(function () { /* تبقى الشاشة بإعداد الجهاز */ }); };
    const close = function () {
        if (!el.isConnected) return;
        el.remove(); $("#app").inert = false;
        document.removeEventListener("keydown", key); document.removeEventListener("visibilitychange", awake); document.removeEventListener("fullscreenchange", full);
        if (lock) lock.release().catch(function () { /* */ });
        if (document.fullscreenElement) document.exitFullscreen().catch(function () { /* */ });
        if (opener && opener.isConnected) opener.focus();
    };
    let was = false;
    const full = function () { if (document.fullscreenElement) was = true; else if (was) close(); };
    const key = function (e) {
        if (e.key === "Escape") { close(); return; }
        if (e.key !== "Tab") return;
        const b = $$("button", el), i = b.indexOf(document.activeElement);
        e.preventDefault(); b[(i + (e.shiftKey ? b.length - 1 : 1) + (i < 0 && e.shiftKey ? 1 : 0)) % b.length].focus();
    };
    el.addEventListener("click", function (e) {
        if (e.target.closest('[data-board="close"]')) close();
        if (e.target.closest('[data-board="share"]')) shareBoard();
    });
    document.addEventListener("keydown", key); document.addEventListener("visibilitychange", awake); document.addEventListener("fullscreenchange", full);
    renderBoard(); el.focus(); awake();
    if (el.requestFullscreen) el.requestFullscreen().catch(function () { /* تبقى ملء الصفحة */ });
}
/* تتحدث وحدها حين تتغير الأسعار من هذا الجهاز أو غيره */
function renderBoard() {
    const el = $("#board");
    if (!el) return;
    const d = boardData(), html = '<header>' + sealSVG() + "<div><h2>" + esc(d.shop) + "</h2><p>أسعار الصرف</p></div></header>" +
        '<div class="board-table" role="table" aria-label="أسعار الصرف"><div class="board-row head" role="row"><span role="columnheader">العملة</span><span role="columnheader">شراء</span><span role="columnheader">بيع</span></div>' +
        d.rows.map(function (r) { return '<div class="board-row t-' + esc(r.code) + '" role="row"><span role="cell"><b>' + esc(r.title) + "</b><small>" + esc(r.sub) + '</small></span><span role="cell" class="num">' + esc(r.buy) + '</span><span role="cell" class="num">' + esc(r.sell) + "</span></div>"; }).join("") + "</div>" +
        "<footer><p>آخر تحديث " + esc(fmtDateTime(d.at)) + '</p><div class="row"><button type="button" class="btn" data-board="share"><i class="ti ti-share" aria-hidden="true"></i>مشاركة كصورة</button><button type="button" class="btn" data-board="close"><i class="ti ti-x" aria-hidden="true"></i>إغلاق</button></div></footer>';
    if (el.dataset.h === html) return;
    const f = document.activeElement && document.activeElement.dataset.board;
    el.dataset.h = html; el.innerHTML = html;
    if (f) $('[data-board="' + f + '"]', el).focus();
}
async function boardImage() {
    const d = boardData(), W = 1080, rowH = 190, H = 420 + d.rows.length * rowH + 110, cv = document.createElement("canvas"), c = cv.getContext("2d");
    const font = getComputedStyle(document.body).fontFamily;
    cv.width = W; cv.height = H;
    if (document.fonts) await Promise.all(["700 60px ", "400 34px "].map(function (f) { return document.fonts.load(f + font, "أسعار 0123"); })).catch(function () { /* خط الجهاز */ });
    const g = c.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#2a2633"); g.addColorStop(0.7, "#17151c"); c.fillStyle = g; c.fillRect(0, 0, W, H);
    c.textBaseline = "middle";
    const text = function (s, x, y, size, color, bold, align, dir) { c.direction = dir || "rtl"; c.textAlign = align; c.fillStyle = color; c.font = (bold ? 700 : 400) + " " + size + "px " + font; while (size > 24 && c.measureText(s).width > (align === "center" && x === W / 2 ? W - 120 : 400)) { size -= 2; c.font = (bold ? 700 : 400) + " " + size + "px " + font; } c.fillText(s, x, y); };
    text(d.shop, W / 2, 100, 64, "#f6f3f0", true, "center"); text("أسعار الصرف", W / 2, 180, 38, "#e6c99b", false, "center");
    text("شراء", 480, 300, 36, "#b3adbb", false, "center"); text("بيع", 190, 300, 36, "#b3adbb", false, "center");
    d.rows.forEach(function (r, i) {
        const y = 420 + i * rowH;
        c.strokeStyle = "rgba(235,228,245,0.16)"; c.lineWidth = 2; c.beginPath(); c.moveTo(60, y - 78); c.lineTo(W - 60, y - 78); c.stroke();
        text(r.title, W - 60, y - 8, 44, "#f6f3f0", true, "right"); text(r.sub, W - 60, y + 46, 30, "#b3adbb", false, "right");
        text(r.buy, 480, y + 10, 62, "#f6f3f0", true, "center", "ltr"); text(r.sell, 190, y + 10, 62, "#f6f3f0", true, "center", "ltr");
    });
    text("آخر تحديث " + fmtDateTime(d.at).replace(/<[^>]+>/g, ""), W / 2, H - 60, 32, "#b3adbb", false, "center");
    return new Promise(function (ok, no) { cv.toBlob(function (b) { if (b) ok(b); else no(new Error("تعذر رسم الصورة")); }, "image/png"); });
}
async function shareBoard() {
    try {
        const blob = await boardImage(), file = new File([blob], "prices-" + clockDay() + ".png", { type: "image/png" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) {
            try { await navigator.share({ files: [file], title: "أسعار الصرف" }); return; }
            catch (e) { if (e && e.name === "AbortError") return; }
        }
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob); a.download = file.name; document.body.appendChild(a); a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
        toast("نُزّلت صورة الأسعار. أرسلها للزبون من التنزيلات.", "ok");
    } catch (e) { toast("تعذر إنشاء الصورة: " + failText(e), "bad"); }
}

/* =========================================================
   رسم الأرباح التفاعلي: تلميح باللمس والفأرة والأسهم، ومقارنة بالفترة السابقة، وعرض كجدول
   الأرقام من E.realized وليرة العمليات نفسها، لا تُحسب بطريقة ثانية
   ========================================================= */
function activityData(p) {
    const today = openDay(), one = function (label, short, t) { return { label: label, short: short, usd: E.realized(t), syp: t.sypEquivalent, count: t.count }; }, list = [];
    let from, prevFrom, prevTo;
    if (p === "365") {
        const ym = function (i) { const d = new Date(today.slice(0, 7) + "-01T00:00:00Z"); d.setUTCMonth(d.getUTCMonth() - i); return d.toISOString().slice(0, 7); };
        for (let i = 11; i >= 0; i--) { const m = ym(i); list.push(one(monthName(m), m.slice(5), sumDays(function (k) { return k.slice(0, 7) === m; }))); }
        from = ym(11) + "-01"; prevFrom = ym(23) + "-01"; prevTo = E.addDays(from, -1);
    } else {
        const n = Number(p);
        for (let i = n - 1; i >= 0; i--) { const d = E.addDays(today, -i); list.push(one(fmtDay(d), d.slice(8) + "/" + d.slice(5, 7), ST.days[d] || E.emptyDay(d))); }
        from = E.addDays(today, 1 - n); prevFrom = E.addDays(from, -n); prevTo = E.addDays(from, -1);
    }
    const now = sumDays(function (k) { return k >= from && k <= (p === "365" ? today.slice(0, 7) + "-31" : today); }), prev = sumDays(function (k) { return k >= prevFrom && k <= prevTo; });
    const a = E.realized(now), b = E.realized(prev);
    return { list: list, now: now, change: b.gt(0) ? a.minus(b).div(b).times(100) : null };
}
const ACT_PERIODS = { 30: ["شهر", "الـ 30 يوماً السابقة"], 90: ["3 أشهر", "الـ 90 يوماً السابقة"], 365: ["سنة", "السنة السابقة"] };
function activityHTML() {
    const p = ACT_PERIODS[ui.actP] ? ui.actP : "30", d = activityData(p), list = d.list, n = list.length;
    const W = window.innerWidth <= 640 ? 340 : 1200, H = window.innerWidth <= 640 ? 190 : 240, pad = 26, vals = list.map(function (x) { return numOut(x.usd); });
    let max = Math.max.apply(null, vals.concat(0)), min = Math.min.apply(null, vals.concat(0));
    if (max === min) max = min + 1;
    const y = function (v) { return pad + (max - v) / (max - min) * (H - pad * 2); }, bw = (W - pad * 2) / n, w = Math.max(Math.min(bw - 2, 40), 1.5);
    const every = Math.ceil(n / (W < 400 ? 6 : 12));
    const chart = '<div class="act-plot" id="actPlot" tabindex="0" role="group" aria-label="رسم الأرباح. استخدم السهمين للتنقل بين القيم."><svg class="chart" viewBox="0 0 ' + W + " " + H + '" aria-hidden="true"><line class="axis" x1="' + pad + '" x2="' + (W - pad) + '" y1="' + y(0) + '" y2="' + y(0) + '"/>' + list.map(function (x, i) {
        const v = vals[i], top = Math.min(y(v), y(0)), h = Math.max(Math.abs(y(v) - y(0)), v ? 1 : 0), left = pad + i * bw;
        return '<rect class="act-bar" data-i="' + i + '" x="' + (left + (bw - w) / 2).toFixed(1) + '" y="' + top.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="' + Math.min(4, w / 2).toFixed(1) + '" fill="' + (v >= 0 ? "var(--success)" : "var(--danger)") + '"/>' +
            ((n - 1 - i) % every === 0 ? '<text x="' + (left + bw / 2).toFixed(1) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(x.short) + "</text>" : "");
    }).join("") + '<text x="2" y="14">' + esc(fmt(max, 2)) + " $</text>" + (min < 0 ? '<text x="2" y="' + (H - pad) + '">' + esc(fmt(min, 2)) + " $</text>" : "") + '</svg><div class="act-tip" id="actTip" role="status" hidden></div></div>';
    const table = '<div class="table-wrap act-table"><table><thead><tr><th>' + (p === "365" ? "الشهر" : "اليوم") + "</th><th>صافي الربح</th><th>العمليات</th></tr></thead><tbody>" + (list.filter(function (x) { return x.count || !x.usd.isZero(); }).reverse().map(function (x) { return "<tr><td>" + esc(x.label) + "</td><td>" + moneyBoth(x.usd, x.syp) + '</td><td class="num">' + x.count + "</td></tr>"; }).join("") || '<tr><td colspan="3" class="empty">لا أرباح في هذه الفترة</td></tr>') + "</tbody></table></div>";
    return '<div class="act-head"><div><h3>حركة الأرباح</h3><div class="act-total">' + moneyBoth(E.realized(d.now), d.now.sypEquivalent) + "</div>" +
        (d.change ? '<p class="small"><b class="' + cls(d.change) + '">' + (d.change.gt(0) ? "▲ " : d.change.lt(0) ? "▼ " : "") + '<span class="num">' + fmt(d.change.abs(), 1) + "%</span></b> عن " + ACT_PERIODS[p][1] + "</p>" : '<p class="small muted">لا أرباح في ' + ACT_PERIODS[p][1] + " للمقارنة</p>") + "</div>" +
        '<div class="row"><div class="seg" role="group" aria-label="الفترة">' + ["30", "90", "365"].map(function (k) { return '<button type="button" data-act-p="' + k + '" aria-pressed="' + (k === p) + '" class="' + (k === p ? "on" : "") + '">' + ACT_PERIODS[k][0] + "</button>"; }).join("") + '</div><button type="button" class="btn sm" data-act-t="1"><i class="ti ti-' + (ui.actTable ? "chart-bar" : "table") + '" aria-hidden="true"></i>' + (ui.actTable ? "عرض كرسم" : "عرض كجدول") + "</button></div></div>" + (ui.actTable ? table : chart);
}
function bindActivity(card) {
    const draw = function (focus) { card.innerHTML = activityHTML(); wire(); if (focus) { const f = $(focus, card); if (f) f.focus(); } };
    function wire() {
        $$("[data-act-p]", card).forEach(function (b) { b.addEventListener("click", function () { ui.actP = b.dataset.actP; draw('[data-act-p="' + ui.actP + '"]'); }); });
        $("[data-act-t]", card).addEventListener("click", function () { ui.actTable = !ui.actTable; draw("[data-act-t]"); });
        const plot = $("#actPlot", card);
        if (!plot) return;
        const list = activityData(ACT_PERIODS[ui.actP] ? ui.actP : "30").list, bars = $$(".act-bar", plot), tip = $("#actTip", plot), svg = $("svg", plot);
        let at = -1;
        const show = function (i) {
            if (i < 0 || i >= list.length) return;
            if (at !== i) {
                bars.forEach(function (b, j) { b.classList.toggle("on", j === i); });
                at = i; const x = list[i];
                tip.innerHTML = "<b>" + moneyBoth(x.usd, x.syp) + "</b><small>" + esc(x.label) + " · " + x.count + " عملية</small>";
                tip.hidden = false; plot.classList.add("picking");
            }
            const box = plot.getBoundingClientRect(), r = bars[i].getBoundingClientRect(), half = tip.offsetWidth / 2;
            tip.style.left = Math.min(Math.max(r.left - box.left + r.width / 2, half), box.width - half) + "px";
        };
        const hide = function () { at = -1; tip.hidden = true; plot.classList.remove("picking"); bars.forEach(function (b) { b.classList.remove("on"); }); };
        const from = function (e) { const r = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal.width, x = (e.clientX - r.left) / r.width * vb; show(Math.min(Math.max(Math.floor((x - 26) / ((vb - 52) / list.length)), 0), list.length - 1)); };
        plot.addEventListener("pointermove", from); plot.addEventListener("pointerdown", from);
        plot.addEventListener("pointerleave", function (e) { if (e.pointerType === "mouse") hide(); });
        plot.addEventListener("focus", function () { if (at < 0 && plot.matches(":focus-visible")) show(list.length - 1); }); plot.addEventListener("blur", hide);
        plot.addEventListener("keydown", function (e) {
            const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
            if (step) { e.preventDefault(); show(Math.min(Math.max((at < 0 ? list.length : at) + step, 0), list.length - 1)); }
            if (e.key === "Home" || e.key === "End") { e.preventDefault(); show(e.key === "Home" ? 0 : list.length - 1); }
            if (e.key === "Escape") hide();
        });
    }
    wire();
}

/* =========================================================
   الجرد بالفئات النقدية: عدد الأوراق × الفئة
   ========================================================= */
const DEFAULT_NOTES = { SYP: [500, 200, 100, 50, 25, 10], USD: [100, 50, 20, 10, 5, 2, 1], TRY: [200, 100, 50, 20, 10, 5] };
function notesOf(s, code) { const own = (s.denoms || {})[code]; return Array.isArray(own) && own.length ? own : (DEFAULT_NOTES[code] || []).map(String); }
/* نص الإعدادات ← قائمة فئات، أو null إن كان فيها ما ليس رقماً */
function parseNotes(text) {
    const parts = String(text || "").split(/[\s،;؛]+/).filter(Boolean), out = [];
    for (const p of parts) { const n = E.parse(p); if (!n || n.lte(0)) return null; if (out.indexOf(n.toFixed()) < 0) out.push(n.toFixed()); }
    return out.sort(function (a, b) { return Number(b) - Number(a); });
}
function notesPanel() {
    const cn = ui.countNotes || (ui.countNotes = {});
    return revealHTML("cnBox", "عدّ بالفئات النقدية", '<p class="muted small">اكتب عدد الأوراق من كل فئة، والمجموع ينتقل وحده إلى «الرصيد الفعلي». تُضبط الفئات من الإعدادات.</p><div class="grid g3">' + curs(S).map(function (c) {
        const notes = notesOf(S, c.code);
        return '<div class="notes t-' + esc(c.code) + '"><h4>' + esc(c.name) + "</h4>" + (notes.length ? notes.map(function (n) {
            return '<label><span class="num">' + fmtTrim(n) + ' ×</span><input class="num-in" inputmode="numeric" data-note="' + esc(c.code) + "|" + esc(n) + '" value="' + esc((cn[c.code] || {})[n] || "") + '" aria-label="عدد أوراق ' + esc(fmtTrim(n) + " " + c.name) + '"></label>';
        }).join("") : '<p class="muted small">لا توجد فئات لهذه العملة.</p>') + '<p class="notes-sum">المجموع <b data-notesum="' + esc(c.code) + '">—</b></p></div>';
    }).join("") + "</div>", Object.keys(cn).length > 0);
}
/* مجموع فئات عملة: null إن لم يُكتب عدد، وNaN نصياً إن كان عدد غير صحيح */
function notesTotal(code) {
    const m = (ui.countNotes || {})[code] || {}; let t = null;
    for (const n of Object.keys(m)) { const v = String(m[n]).trim(); if (!v) continue; const k = E.parse(v); if (!k || k.lt(0) || !k.isInteger()) return "bad"; t = (t || E.ZERO).plus(k.times(n)); }
    return t;
}

/* =========================================================
   التشغيل
   ========================================================= */
function enterApp() {
    $("#boot").classList.add("hidden");
    $("#loginScreen").classList.add("hidden");
    $("#app").classList.remove("hidden");
    go(lsGet("sx_section") || "dashboard");
    setTimeout(enforcePassword, 300);
    autoCloseTick();
    setTimeout(tgRetry, 4000);
}
/* الشعار الموحّد: مربع حبر وسهما التبديل وعملة ذهبية «تمّ» */
function sealSVG(extraClass) {
    return '<svg class="seal brand-mark' + (extraClass ? " " + extraClass : "") + '" viewBox="0 0 64 64" aria-hidden="true">' +
        '<rect class="bm-tile" x="2" y="2" width="60" height="60" rx="17"/>' +
        '<g class="bm-arrows" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M15 25 H43"/><path d="M36 18 L43 25 L36 32"/>' +
        '<path d="M43 38 H21"/><path d="M28 31 L21 38 L28 45"/></g>' +
        '<circle class="bm-badge" cx="47" cy="46.5" r="10.5"/>' +
        '<path class="bm-check" d="M42.3 46.6 L45.6 49.9 L51.8 43.4" fill="none" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>' +
        "</svg>";
}
function anchorSeals() {
    $$("svg.seal[data-seal]").forEach(function (old) {
        const extra = Array.from(old.classList).filter(function (c) { return c !== "seal"; }).join(" ");
        const holder = document.createElement("div");
        holder.innerHTML = sealSVG(extra);
        old.replaceWith(holder.firstChild);
    });
}
anchorSeals();
$("#loginArt").innerHTML = SXArt.vault([["SYP", "ل.س", 42], ["USD", "$", 60], ["TRY", "₺", 26]].map(function (x) { return { code: x[0], sym: x[1], pct: x[2] }; }));

/* ضوء خافت يتبع المؤشر على حواف البطاقات، وميل بسيط لرسم الصندوق (الفأرة فقط) */
if (window.matchMedia("(hover: hover) and (prefers-reduced-motion: no-preference)").matches) {
    let ev = null;
    document.addEventListener("pointermove", function (e) {
        if (e.pointerType !== "mouse") return;
        if (!ev) requestAnimationFrame(function () {
            const t = ev.target, x = ev.clientX, y = ev.clientY; ev = null;
            if (!t.closest) return;
            const card = t.closest(".kpi, .lcards, .quick, .card");
            if (card) { const r = card.getBoundingClientRect(); card.style.setProperty("--x", (x - r.left) + "px"); card.style.setProperty("--y", (y - r.top) + "px"); }
            const scene = t.closest(".hero, .login-shell");
            if (scene) { const r = scene.getBoundingClientRect(); scene.style.setProperty("--px", ((x - r.left) / r.width - 0.5).toFixed(3)); scene.style.setProperty("--py", ((y - r.top) / r.height - 0.5).toFixed(3)); }
        });
        ev = e;
    }, { passive: true });
}

async function init() {
    if (!E || !window.Decimal) { $("#bootMsg").textContent = "تعذر تحميل ملفات النظام (engine.js / decimal.js)."; return; }
    try {
        await DB.open();
        await reloadRecords();
        const sm = await DB.get("meta", "sync");
        if (sm) syncMeta = Object.assign(syncMeta, sm);
        if (!syncMeta.dirty) syncMeta.dirty = {};
        const bf = await DB.get("meta", "backupFolder").catch(function () { return null; });
        bkFolder = (bf && bf.handle) || null;
    } catch (e) {
        $("#boot").classList.add("failed");
        $("#bootMsg").innerHTML = '<span class="neg">تعذر فتح قاعدة البيانات المحلية: ' + esc(e.message || e) + "</span><br>لم يُحذف أي شيء. جرّب متصفحاً آخر أو أغلق التبويبات الأخرى.";
        return;
    }
    try { recompute(); }
    catch (e) { console.error(e); $("#boot").classList.add("failed"); $("#bootMsg").textContent = "خطأ في قراءة البيانات: " + e.message; return; }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});

    $("#loginForm").addEventListener("submit", async function (e) {
        e.preventDefault();
        const btn = $("#loginForm button[type=submit]");
        if (btn.disabled) return;
        btn.disabled = true;
        try {
            const err = await login($("#loginUser").value, $("#loginPass").value);
            $("#loginError").textContent = err || "";
            if (!err) { $("#loginPass").value = ""; enterApp(); }
        } catch (er) { $("#loginError").textContent = failMsg(er); }
        finally { btn.disabled = false; }
    });
    $("#themeBtn").addEventListener("click", toggleTheme);
    $("#syncBadge").addEventListener("click", showSyncInfo);
    $("#searchBtn").addEventListener("click", openSearch);
    $("#backBtn").addEventListener("click", function () { go("more"); });
    $$("#tabbar [data-sec]").forEach(function (b) { b.addEventListener("click", function () { go(b.dataset.sec); }); });

    if (channel) channel.onmessage = async function (ev) {
        if (!ev.data || ev.data.t !== "changed") return;
        try {
            await reloadRecords();
            const sm = await DB.get("meta", "sync");
            if (sm) syncMeta = sm;
            recompute();
            renderSoft();
        } catch (e) { console.warn(e); }
    };
    window.addEventListener("online", function () { fbResume(); tgRetry(); renderSyncUI(); });
    window.addEventListener("offline", renderSyncUI);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) { autoCloseTick(); fbResume(); } });

    setInterval(function () {
        const c = $("#exClock");
        if (c && ui.ex && !ui.ex.editId) c.textContent = fmtTime(nowISO());
    }, 1000);
    let lastDay = clockDay();
    setInterval(function () {
        fbResume();
        if (!me) return;
        const d = clockDay();
        if (d !== lastDay) { lastDay = d; renderTop(); }
        autoCloseTick();
    }, 30000);

    me = findSessionUser();
    if (me) enterApp(); else showLogin();
    fbStart();

    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
        navigator.serviceWorker.register("sw.js").then(function (r) { return r.update(); }).catch(function () {});
    }
}
init();
