/* =========================================================
   كلمات المرور — نظام الصرافة الذكي
   ---------------------------------------------------------
   الصيغة الجديدة: pbkdf2$<التكرارات>$<ملح عشوائي>$<التجزئة>  (PBKDF2-HMAC-SHA256)
   الصيغة القديمة: sha256("sx:" + id + ":" + كلمة المرور) — تُقبل عند الدخول ثم تُرقّى.
   يعمل بـ WebCrypto، وببديل JavaScript حيث لا تتوفر (صفحة http) حتى لا يُقفل الحساب على صاحبه.
   ========================================================= */
(function (root, factory) {
    if (typeof module === "object" && module.exports) module.exports = factory(globalThis.crypto || require("crypto").webcrypto);
    else root.SXAuth = factory(root.crypto);
})(typeof self !== "undefined" ? self : this, function (cryptoObj) {
    "use strict";
    const ITERATIONS = 150000, MIN_LENGTH = 6;
    const COMMON = ["1234", "12345", "123456", "1234567", "12345678", "123456789", "1234567890", "password", "admin", "admin1", "admin123", "qwerty", "abc123", "000000", "111111", "123123", "654321"];

    const K = new Uint32Array(64), H0 = new Uint32Array(8);
    (function () {
        let n = 2, i = 0;
        const frac = function (x) { return ((x - Math.floor(x)) * 4294967296) >>> 0; };
        while (i < 64) {
            let prime = true;
            for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
            if (prime) { if (i < 8) H0[i] = frac(Math.sqrt(n)); K[i++] = frac(Math.cbrt(n)); }
            n++;
        }
    })();
    const W = new Uint32Array(64);
    /* كتلة SHA-256 واحدة: state (8 كلمات) + block (16 كلمة) */
    function compress(st, block) {
        for (let t = 0; t < 16; t++) W[t] = block[t];
        for (let t = 16; t < 64; t++) {
            const a = W[t - 15], b = W[t - 2];
            W[t] = (W[t - 16] + ((a >>> 7 | a << 25) ^ (a >>> 18 | a << 14) ^ (a >>> 3)) + W[t - 7] + ((b >>> 17 | b << 15) ^ (b >>> 19 | b << 13) ^ (b >>> 10))) | 0;
        }
        let a = st[0], b = st[1], c = st[2], d = st[3], e = st[4], f = st[5], g = st[6], h = st[7];
        for (let t = 0; t < 64; t++) {
            const t1 = (h + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + ((e & f) ^ (~e & g)) + K[t] + W[t]) | 0;
            const t2 = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
            h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
        }
        st[0] += a; st[1] += b; st[2] += c; st[3] += d; st[4] += e; st[5] += f; st[6] += g; st[7] += h;
    }
    function pad(bytes, prefixLen) {
        const len = Math.ceil((bytes.length + 9) / 64) * 16, w = new Uint32Array(len);
        for (let i = 0; i < bytes.length; i++) w[i >> 2] |= bytes[i] << (24 - (i % 4) * 8);
        w[bytes.length >> 2] |= 0x80 << (24 - (bytes.length % 4) * 8);
        w[len - 1] = (bytes.length + prefixLen) * 8;
        return w;
    }
    function hashFrom(start, bytes, prefixLen) {
        const st = Uint32Array.from(start), w = pad(bytes, prefixLen);
        for (let i = 0; i < w.length; i += 16) compress(st, w.subarray(i, i + 16));
        return st;
    }
    function wordsToBytes(w) { const o = new Uint8Array(w.length * 4); w.forEach(function (x, i) { o[i * 4] = x >>> 24; o[i * 4 + 1] = x >>> 16; o[i * 4 + 2] = x >>> 8; o[i * 4 + 3] = x; }); return o; }
    function toHex(bytes) { return Array.from(bytes).map(function (b) { return b.toString(16).padStart(2, "0"); }).join(""); }
    function fromHex(h) { return Uint8Array.from(h.match(/../g) || [], function (x) { return parseInt(x, 16); }); }
    function utf8(s) { return new TextEncoder().encode(s); }
    function sha256(text) { return toHex(wordsToBytes(hashFrom(H0, utf8(text), 0))); }

    function pbkdf2JS(passBytes, salt, iterations) {
        const key = new Uint8Array(64);
        key.set(passBytes.length > 64 ? wordsToBytes(hashFrom(H0, passBytes, 0)) : passBytes);
        const inner = Uint32Array.from(H0), outer = Uint32Array.from(H0), ib = new Uint32Array(16), ob = new Uint32Array(16);
        for (let i = 0; i < 64; i++) { ib[i >> 2] |= (key[i] ^ 0x36) << (24 - (i % 4) * 8); ob[i >> 2] |= (key[i] ^ 0x5c) << (24 - (i % 4) * 8); }
        compress(inner, ib); compress(outer, ob);
        const first = new Uint8Array(salt.length + 4); first.set(salt); first[salt.length + 3] = 1;
        let u = hashFrom(outer, wordsToBytes(hashFrom(inner, first, 64)), 64);
        const out = Uint32Array.from(u), block = new Uint32Array(16);
        block[8] = 0x80000000; block[15] = 96 * 8;
        for (let n = 1; n < iterations; n++) {
            block.set(u); const a = Uint32Array.from(inner); compress(a, block);
            block.set(a); u = Uint32Array.from(outer); compress(u, block);
            for (let i = 0; i < 8; i++) out[i] ^= u[i];
        }
        return wordsToBytes(out);
    }
    async function derive(password, saltHex, iterations, forceJS) {
        const pass = utf8(password.normalize ? password.normalize("NFC") : password), salt = fromHex(saltHex);
        if (!forceJS && cryptoObj && cryptoObj.subtle) {
            const key = await cryptoObj.subtle.importKey("raw", pass, "PBKDF2", false, ["deriveBits"]);
            return toHex(new Uint8Array(await cryptoObj.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt, iterations: iterations }, key, 256)));
        }
        return toHex(pbkdf2JS(pass, salt, iterations));
    }
    function legacyHash(userId, password) { return sha256("sx:" + userId + ":" + password); }
    function isLegacy(stored) { return String(stored || "").indexOf("pbkdf2$") !== 0; }
    async function hash(password) {
        const salt = toHex(cryptoObj.getRandomValues(new Uint8Array(16)));
        return "pbkdf2$" + ITERATIONS + "$" + salt + "$" + await derive(password, salt, ITERATIONS);
    }
    function same(a, b) { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0); return d === 0; }
    async function verify(userId, password, stored) {
        if (!stored) return false;
        if (isLegacy(stored)) return same(legacyHash(userId, password), String(stored));
        const p = stored.split("$"), it = Number(p[1]);
        if (p.length !== 4 || !(it > 0 && it <= 2000000)) return false;
        return same(await derive(password, p[2], it), p[3]);
    }
    /* رسالة سبب الرفض، أو null إن كانت مقبولة */
    function weakness(password, username) {
        const p = String(password || "");
        if (p.length < MIN_LENGTH) return "كلمة المرور قصيرة: " + MIN_LENGTH + " أحرف أو أرقام على الأقل.";
        if (COMMON.indexOf(p.toLowerCase()) >= 0 || /^(.)\1+$/.test(p)) return "كلمة المرور سهلة التخمين. اختر غيرها.";
        if (username && p.toLowerCase() === String(username).toLowerCase()) return "كلمة المرور لا تكون اسم المستخدم نفسه.";
        return null;
    }
    return { hash: hash, verify: verify, isLegacy: isLegacy, legacyHash: legacyHash, weakness: weakness, sha256: sha256, derive: derive, MIN_LENGTH: MIN_LENGTH };
});
