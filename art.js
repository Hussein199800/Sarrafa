/* =========================================================
   رسوم نظام الصرافة — مجسمات خطية هادئة (SVG من الكود، بلا ملفات خارجية)
   ---------------------------------------------------------
   كل رسم مبني من ثلاث قطع: لوح (plate)، صندوق (box)، عمود عملات (coins)
   بإسقاط متساوي القياس. الألوان من style.css (.art) فتتبع الوضع النهاري والليلي.
   vault(shares): مشهد الصندوق؛ ارتفاع كل عمود = حصة العملة من قيمة الصندوق.
   ========================================================= */
window.SXArt = (function () {
    "use strict";
    const C = 0.866, S = 0.5;
    const n = function (v) { return Math.round(v * 10) / 10; };
    function iso(o, x, y, z) { return [n(o[0] + (x - y) * C), n(o[1] + (x + y) * S - (z || 0))]; }
    function poly(pts, cls) { return '<path class="' + cls + '" d="M' + pts.map(function (p) { return p.join(" "); }).join("L") + 'Z"/>'; }
    const escT = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };

    /* لوح بزوايا دائرية: مركزه (0,0) عند الارتفاع z */
    function plate(o, w, d, z, h, r, cls) {
        const at = function (zz) { return "matrix(" + [C, S, -C, S, n(o[0]), n(o[1] - zz)].join(" ") + ")"; };
        const rect = '<rect x="' + -w / 2 + '" y="' + -d / 2 + '" width="' + w + '" height="' + d + '" rx="' + r + '"/>';
        let out = "";
        for (let i = 0; i < h; i += 1.5) out += '<g class="side" transform="' + at(z + i) + '">' + rect + "</g>";
        return out + '<g class="edge-low" transform="' + at(z) + '">' + rect + '</g><g class="top ' + (cls || "") + '" transform="' + at(z + h) + '">' + rect + "</g>";
    }
    function box(o, x, y, z, w, d, h, cls) {
        const p = function (a, b, c) { return iso(o, x + a, y + b, z + c); };
        return '<g class="box ' + (cls || "") + '">' +
            poly([p(0, d, 0), p(w, d, 0), p(w, d, h), p(0, d, h)], "f-left") +
            poly([p(w, 0, 0), p(w, d, 0), p(w, d, h), p(w, 0, h)], "f-right") +
            poly([p(0, 0, h), p(w, 0, h), p(w, d, h), p(0, d, h)], "f-top") + "</g>";
    }
    /* عمود من count عملة، ورمز العملة على وجه العليا */
    function coins(o, x, y, z, r, t, count, sym, tone) {
        const c = iso(o, x, y, z), rx = n(r * 1.2247), ry = n(r * 0.7071), top = c[1] - count * t;
        let g = '<g class="coins ' + (tone || "") + '"><ellipse class="shade" cx="' + c[0] + '" cy="' + c[1] + '" rx="' + n(rx * 1.22) + '" ry="' + n(ry * 1.22) + '"/>' +
            '<path class="body" d="M' + n(c[0] - rx) + " " + n(top) + "V" + c[1] + "A" + rx + " " + ry + " 0 0 0 " + n(c[0] + rx) + " " + c[1] + "V" + n(top) + 'Z"/>';
        for (let i = 0; i < count; i++) g += '<path class="rim" d="M' + n(c[0] - rx) + " " + n(c[1] - i * t) + "A" + rx + " " + ry + " 0 0 0 " + n(c[0] + rx) + " " + n(c[1] - i * t) + '"/>';
        g += '<ellipse class="face" cx="' + c[0] + '" cy="' + n(top) + '" rx="' + rx + '" ry="' + ry + '"/><ellipse class="ring" cx="' + c[0] + '" cy="' + n(top) + '" rx="' + n(rx * 0.78) + '" ry="' + n(ry * 0.78) + '"/>';
        if (sym) g += '<text class="sym" transform="matrix(' + [C, S, -C, S, c[0], n(top)].join(" ") + ')" font-size="' + n(r * (sym.length > 1 ? 0.75 : 1.05)) + '" y="' + n(r * 0.34) + '">' + escT(sym) + "</text>";
        return g + "</g>";
    }
    function line(pts, cls) { return '<path class="' + cls + '" pathLength="100" d="M' + pts.map(function (p) { return p.join(" "); }).join("L") + '"/>'; }
    function svg(w, h, inner, cls, label) {
        return '<svg class="art ' + cls + '" viewBox="0 0 ' + w + " " + h + '" ' + (label ? 'role="img" aria-label="' + escT(label) + '"' : 'aria-hidden="true"') + ">" + inner + "</svg>";
    }

    /* shares: [{code, sym, name, pct}] حتى 4 عملات */
    function vault(shares, label) {
        /* الصندوق في الخلف، والعملات أمامه بترتيب الأهمية: الأولى في المقدمة */
        const o = [280, 246], list = shares.slice(0, 4), k = 78;
        const spots = [[k, k], [k, -k], [-k, k], [0, 0]], back = [-k, -k];
        let g = '<g class="orbits"><ellipse cx="280" cy="248" rx="262" ry="151"/><ellipse class="dash" cx="280" cy="248" rx="222" ry="128"/>' +
            '<ellipse class="spark" pathLength="100" cx="280" cy="248" rx="262" ry="151"/><ellipse class="spark s2" pathLength="100" cx="280" cy="248" rx="222" ry="128"/></g>';
        g += '<g class="lift l1">' + plate(o, 292, 292, -22, 9, 34, "") + "</g>" + '<g class="lift l2">' + plate(o, 254, 254, 0, 7, 28, "grid") + "</g>";
        g += '<g class="lift l3">';
        list.forEach(function (c, i) {
            const s = spots[i], path = i === 0 ? [[k, k], [0, k], [0, -k], back] : i === 3 ? [[0, 0], [0, -k], back] : [s, back];
            const pts = path.map(function (p) { return iso(o, p[0], p[1], 7); });
            g += line(pts, "wire") + line(pts, "flow f" + i);
        });
        const m = iso(o, back[0], back[1], 0);
        g += plate(m, 92, 92, 7, 5, 18, "core-base") + box(o, back[0] - 32, back[1] - 32, 12, 64, 64, 58, "core") +
            '<g class="core-mark" transform="matrix(' + [C, S, -C, S, m[0], m[1] - 70].join(" ") + ')"><path d="M-17 -8H14M7 -15L14 -8L7 -1M17 8H-14M-7 1L-14 8L-7 15"/></g>' +
            '<g class="core-dial" transform="matrix(.866 -.5 0 1 ' + n(m[0] + 27.7) + " " + n(m[1] - 25) + ')"><circle r="15"/><path d="M0 -15V-7M0 15V7M-15 0H-7M15 0H7"/></g>';
        const stack = function (i) { const c = list[i], s = spots[i]; return c ? coins(o, s[0], s[1], 7, 31, 8, c.pct > 0 ? 1 + Math.round(c.pct / 100 * 11) : 1, c.sym, "t-" + c.code + (c.pct > 0 ? "" : " none")) : ""; };
        g += stack(3) + stack(1) + stack(2) + stack(0) + "</g>";
        return svg(560, 440, g, "vault", label);
    }

    /* رسم صغير لكل قسم */
    const MINI = {
        dashboard: function (o) { return base(o) + coins(o, -14, -14, 4, 11, 5, 5) + box(o, 2, -24, 4, 20, 20, 16) + coins(o, 12, 12, 4, 11, 5, 3) + box(o, -24, 4, 4, 18, 18, 9, "core"); },
        exchange: function (o) { return base(o) + coins(o, -15, 15, 4, 13, 5, 3) + coins(o, 15, -15, 4, 13, 5, 6, "", "hi") + '<path class="arc" d="M34 46C36 22 62 14 82 24M76 17L83 24.5L74 29"/>'; },
        rates: function (o) { return base(o) + [10, 18, 14, 30].map(function (h, i) { return box(o, -24 + i * 13, -7, 4, 9, 16, h, i === 3 ? "core" : ""); }).join(""); },
        cashbox: function (o) { return base(o) + box(o, -20, -20, 4, 40, 40, 32) + '<g transform="matrix(.866 .5 0 1 ' + n(o[0] - 17.3) + " " + n(o[1] - 9) + ')"><circle class="dial" r="9"/><path class="dial" d="M0 -9V-4M0 9V4M-9 0H-4M9 0H4"/></g>'; },
        log: function (o) { return [0, 9, 18, 27].map(function (z, i) { return plate(o, 54, 54, z, 2, 6, i === 3 ? "core-base" : ""); }).join("") + rows(o, 29); },
        pnl: function (o) { return base(o) + [8, 14, 22, 32].map(function (h, i) { return box(o, -24 + i * 13, -7, 4, 9, 16, h, i === 3 ? "core" : ""); }).join("") + '<path class="arc" d="M26 52L44 46L62 40L92 20"/>'; },
        close: function (o) { return base(o) + '<path class="shackle" d="M48 40V26a12 12 0 0 1 24 0V46"/>' + box(o, -17, -17, 4, 34, 34, 22, "core"); },
        withdraw: function (o) { return base(o) + coins(o, 0, 0, 4, 18, 6, 4) + '<path class="arc" d="M60 28V6M52 13L60 5L68 13"/>'; },
        costs: function (o) { return base(o) + box(o, -4, -4, 4, 8, 8, 34) + line([iso(o, -28, 0, 40), iso(o, 28, 0, 34)], "wire") + coins(o, -26, 0, 20, 10, 4, 2) + coins(o, 26, 0, 12, 10, 4, 4, "", "hi"); },
        count: function (o) { return base(o) + coins(o, -14, -2, 4, 12, 5, 5) + coins(o, 12, -10, 4, 12, 5, 3) + '<g transform="matrix(.866 .5 -.866 .5 ' + n(o[0] - 4) + " " + n(o[1] + 11) + ')"><path class="arc" d="M-9 0L-3 7L9 -7"/></g>'; },
        register: function (o) { return plate(o, 56, 56, 0, 9, 6, "") + plate(o, 56, 56, 12, 9, 6, "core-base") + rows(o, 21); },
        reports: function (o) { return plate(o, 60, 60, 0, 3, 7, "") + rows(o, 3) + [8, 16, 12].map(function (h, i) { return box(o, -18 + i * 13, -22, 3, 9, 12, h, i === 1 ? "core" : ""); }).join(""); },
        settings: function (o) { return base(o) + [[-22, -22, 10], [2, -22, 18], [-22, 2, 18], [2, 2, 10]].map(function (b, i) { return box(o, b[0], b[1], 4, 20, 20, b[2], i === 3 ? "core" : ""); }).join(""); }
    };
    MINI.pcount = function (o) { return base(o) + coins(o, -15, 8, 4, 11, 5, 2) + coins(o, 0, -4, 4, 11, 5, 4) + coins(o, 16, -16, 4, 11, 5, 7, "", "hi"); };
    MINI.more = MINI.settings;
    function base(o) { return plate(o, 66, 66, 0, 4, 9, ""); }
    function rows(o, z) { return [-14, -4, 6].map(function (y, i) { return line([iso(o, -18, y, z + 0.5), iso(o, i === 2 ? 4 : 18, y, z + 0.5)], "wire"); }).join(""); }
    function mini(name) { return svg(120, 96, (MINI[name] || MINI.dashboard)([60, 58]), "mini"); }

    return { vault: vault, mini: mini };
})();
