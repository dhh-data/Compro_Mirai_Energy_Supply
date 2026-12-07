/**
 * PT MIRAI ENERGY SUPPLY - OPEN TRADING MODULE
 * ---------------------------------------------------------------------------
 * Melayani dua halaman SPA:
 *   - open_trading  : Live Demand Board (publik)
 *   - admin_trading : Portal Admin (login + CRUD demand)
 *
 * Penyimpanan : Supabase REST (jika URL + anon key terisi) atau localStorage.
 * Integrasi   : utils/main.js memanggil MESTrading.mount(route) setelah HTML
 *               halaman disuntikkan, dan MESTrading.unmount() sebelum pindah.
 * Konfigurasi : utils/trading-config.js
 */
(function (global) {
    'use strict';

    /* ======================================================================
       1. KONFIGURASI
       ====================================================================== */
    const DEFAULTS = {
        supabase: { url: '', anonKey: '', table: 'demands' },
        whatsappNumber: '6282289479025',
        whatsappDisplay: '+62 822-8947-9025',
        refreshSeconds: 60,
        local: {
            storageKey: 'mes_trading_demands_v1',
            username: 'admin',
            salt: 'mes-trading-2026',
            passwordHash: '',
            sessionMinutes: 60
        }
    };

    function mergeConfig(base, extra) {
        const out = Object.assign({}, base);
        Object.keys(extra || {}).forEach(function (k) {
            if (extra[k] && typeof extra[k] === 'object' && !Array.isArray(extra[k]) && base[k] && typeof base[k] === 'object') {
                out[k] = Object.assign({}, base[k], extra[k]);
            } else {
                out[k] = extra[k];
            }
        });
        return out;
    }

    const CFG = mergeConfig(DEFAULTS, global.MES_TRADING_CONFIG);
    const IS_CLOUD = !!(CFG.supabase.url && CFG.supabase.anonKey);

    /* ======================================================================
       2. KONSTANTA DOMAIN
       ====================================================================== */
    const CATEGORIES = [
        { key: 'srf',            label: 'SRF (Solid Recovered Fuel)',   short: 'SRF' },
        { key: 'wood_pellet',    label: 'Wood Pellet',                  short: 'Wood Pellet' },
        { key: 'cangkang_sawit', label: 'Cangkang Sawit (PKS)',         short: 'Cangkang Sawit' },
        { key: 'sekam_padi',     label: 'Sekam Padi Cacah Halus',       short: 'Sekam Padi' },
        { key: 'bonggol_jagung', label: 'Bonggol Jagung Cacah Halus',   short: 'Bonggol Jagung' },
        { key: 'lainnya',        label: 'Lainnya',                      short: 'Lainnya' }
    ];
    const UNITS = ['Ton/Bulan', 'Ton/Minggu', 'Ton (sekali kirim)'];
    const TERMS = ['Franco Pabrik', 'Franco Pelabuhan', 'FOB'];
    const PRICE_UNITS = [
        { key: 'Rp/kg',  label: 'Rp per kg' },
        { key: 'Rp/Ton', label: 'Rp per Ton' }
    ];
    // status disimpan: open | urgent | closed
    const STATUS = {
        open:   { pub: 'OPEN',          filter: 'Open',      admin: 'Open',               rank: 1 },
        urgent: { pub: 'OPEN - URGENT', filter: 'Urgent',    admin: 'Urgent',             rank: 0 },
        closed: { pub: 'FULFILLED',     filter: 'Fulfilled', admin: 'Closed / Fulfilled', rank: 2 }
    };
    const REGION_SUGGEST = ['DKI Jakarta', 'Banten', 'Jawa Barat', 'Jawa Tengah', 'DI Yogyakarta', 'Jawa Timur',
        'Sumatera Utara', 'Riau', 'Jambi', 'Sumatera Selatan', 'Lampung', 'Kalimantan Barat',
        'Kalimantan Tengah', 'Kalimantan Timur', 'Sulawesi Selatan'];

    /* ======================================================================
       3. UTILITAS
       ====================================================================== */
    const $ = function (sel, root) { return (root || document).querySelector(sel); };
    const $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

    function esc(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    const nf = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
    const fmtNum = function (n) { return nf.format(Number(n)); };
    const dtf = new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });

    function parseISODate(iso) {
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
        return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
    }
    function fmtDate(iso) { const d = parseISODate(iso); return d ? dtf.format(d) : '-'; }
    function toISODate(d) {
        const p = function (n) { return String(n).padStart(2, '0'); };
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    }
    function daysLeft(iso) {
        const c = parseISODate(iso);
        if (!c) return null;
        const t = new Date();
        const t0 = new Date(t.getFullYear(), t.getMonth(), t.getDate());
        return Math.round((c - t0) / 86400000);
    }
    function daysLabel(n) {
        if (n === null) return '';
        if (n < 0) return 'Tenggat terlewat';
        if (n === 0) return 'Berakhir hari ini';
        if (n === 1) return 'Besok';
        return n + ' hari lagi';
    }
    function uid() {
        if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID();
        return 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    }
    function catOf(key) { return CATEGORIES.find(function (c) { return c.key === key; }) || CATEGORIES[CATEGORIES.length - 1]; }
    function debounce(fn, ms) {
        let t;
        return function () { const a = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, a); }, ms); };
    }
    async function sha256Hex(text) {
        if (!global.crypto || !global.crypto.subtle) {
            throw new Error('Login lokal memerlukan HTTPS atau localhost.');
        }
        const buf = await global.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return Array.prototype.map.call(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    }
    function safeEq(a, b) {
        if (a.length !== b.length) return false;
        let r = 0;
        for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
        return r === 0;
    }
    function normalizeWA(raw) {
        let d = String(raw || '').replace(/[^\d]/g, '');
        if (d.startsWith('0')) d = '62' + d.slice(1);
        else if (d.startsWith('8')) d = '62' + d;
        return /^62\d{8,13}$/.test(d) ? d : null;
    }

    /* ======================================================================
       4. IKON SVG MONOLINE (tanpa emoji)
       ====================================================================== */
    const ICON_PATHS = {
        flame:    '<path d="M12 2.5s5 4.2 5 9.3a5 5 0 0 1-10 0c0-2 .9-3.4 2-4.5 0 2 .9 3 2 3 0-3-1-5.2 1-7.8z"/>',
        droplet:  '<path d="M12 3s6.5 6.6 6.5 11.2a6.5 6.5 0 0 1-13 0C5.5 9.6 12 3 12 3z"/>',
        layers:   '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12.5l9 5 9-5"/><path d="M3 17l9 5 9-5"/>',
        ruler:    '<path d="M3 17L17 3l4 4L7 21l-4-4z"/><path d="M8 12l2.2 2.2M11 9l2.2 2.2M14 6l2.2 2.2"/>',
        pin:      '<path d="M12 21s7-6 7-11.2a7 7 0 0 0-14 0C5 15 12 21 12 21z"/><circle cx="12" cy="9.8" r="2.4"/>',
        wallet:   '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h3"/>',
        tag:      '<path d="M3 12V4h8l10 10-8 8L3 12z"/><circle cx="7.5" cy="8.5" r="1"/>',
        calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
        check:    '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
        bolt:     '<path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z"/>',
        clock:    '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        search:   '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
        close:    '<path d="M6 6l12 12M18 6L6 18"/>',
        arrow:    '<path d="M5 12h14M13 6l6 6-6 6"/>',
        plus:     '<path d="M12 5v14M5 12h14"/>',
        edit:     '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13 7l4 4"/>',
        trash:    '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
        lock:     '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
        logout:   '<path d="M9 4H5v16h4M16 8l4 4-4 4M20 12H9"/>',
        refresh:  '<path d="M20 11a8 8 0 0 0-14.5-4M4 4v4h4M4 13a8 8 0 0 0 14.5 4M20 20v-4h-4"/>',
        alert:    '<path d="M12 3l10 18H2L12 3z"/><path d="M12 10v5M12 18v.4"/>',
        chat:     '<path d="M4 20l1.4-4.2A8 8 0 1 1 8.6 19L4 20z"/>',
        power:    '<path d="M12 3v9M6.6 6.6a8 8 0 1 0 10.8 0"/>',
        box:      '<path d="M3 7l9-4 9 4v10l-9 4-9-4V7z"/><path d="M3 7l9 4 9-4M12 11v10"/>',
        info:     '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.4"/>'
    };
    function icon(name, cls) {
        return '<svg class="tr-ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + (ICON_PATHS[name] || '') + '</svg>';
    }

    /* ======================================================================
       5. DATA AWAL (SEED) - MODE LOKAL
       ====================================================================== */
    function seedData() {
        const now = new Date();
        const yr = now.getFullYear();
        const plus = function (days) { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days); return toISODate(d); };
        const iso = now.toISOString();
        const code = function (n) { return 'REQ-MES-' + yr + '-' + String(n).padStart(2, '0'); };
        return [
            {
                id: uid(), code: code(1), name: 'SRF Grade A', category: 'srf',
                volume: 300, unit: 'Ton/Bulan', min_cv: 4000, max_moisture: 15, max_ash: 15,
                size_spec: 'Cacah, ukuran partikel maks. 30 mm',
                delivery_term: 'Franco Pabrik', delivery_location: 'Pabrik pengguna, Kawasan Industri Cikarang', region: 'Jawa Barat',
                payment_terms: 'Transfer 14 hari setelah barang diterima dan lolos QC',
                price_value: 650, price_unit: 'Rp/kg', closing_date: plus(10), status: 'urgent',
                notes: 'Wajib melampirkan COA dari laboratorium terakreditasi.', created_at: iso, updated_at: iso
            },
            {
                id: uid(), code: code(2), name: 'Wood Pellet Industri', category: 'wood_pellet',
                volume: 500, unit: 'Ton/Bulan', min_cv: 4200, max_moisture: 8, max_ash: 3,
                size_spec: 'Pelet diameter 8 mm, panjang 10-30 mm',
                delivery_term: 'Franco Pelabuhan', delivery_location: 'Pelabuhan Tanjung Emas, Semarang', region: 'Jawa Tengah',
                payment_terms: 'Transfer 30 hari setelah dokumen pengiriman lengkap',
                price_value: 1850000, price_unit: 'Rp/Ton', closing_date: plus(28), status: 'open',
                notes: 'Pengiriman bertahap, kontrak minimum 6 bulan.', created_at: iso, updated_at: iso
            },
            {
                id: uid(), code: code(3), name: 'Cangkang Sawit (PKS)', category: 'cangkang_sawit',
                volume: 1000, unit: 'Ton/Bulan', min_cv: 3800, max_moisture: 15, max_ash: 5,
                size_spec: 'Curah, partikel 5-40 mm, bebas serabut',
                delivery_term: 'FOB', delivery_location: 'Pelabuhan Dumai', region: 'Riau',
                payment_terms: 'LC atau transfer 7 hari setelah muat (berdasarkan B/L)',
                price_value: 1150000, price_unit: 'Rp/Ton', closing_date: plus(45), status: 'open',
                notes: '', created_at: iso, updated_at: iso
            },
            {
                id: uid(), code: code(4), name: 'Bonggol Jagung Cacah Halus', category: 'bonggol_jagung',
                volume: 200, unit: 'Ton/Bulan', min_cv: 3600, max_moisture: 12, max_ash: 4,
                size_spec: 'Cacah halus, lolos mesh 10 mm',
                delivery_term: 'Franco Pabrik', delivery_location: 'Gudang pengguna, Sidoarjo', region: 'Jawa Timur',
                payment_terms: 'Transfer 14 hari setelah barang diterima',
                price_value: 900, price_unit: 'Rp/kg', closing_date: plus(-5), status: 'closed',
                notes: 'Pasokan telah terpenuhi untuk periode ini.', created_at: iso, updated_at: iso
            }
        ];
    }

    function normalizeRow(r) {
        const numOrNull = function (v) { return v === null || v === undefined || v === '' ? null : Number(v); };
        return {
            id: String(r.id), code: r.code || '', name: r.name || '', category: r.category || 'lainnya',
            volume: Number(r.volume), unit: r.unit || 'Ton/Bulan',
            min_cv: Number(r.min_cv), max_moisture: Number(r.max_moisture), max_ash: Number(r.max_ash),
            size_spec: r.size_spec || '',
            delivery_term: r.delivery_term || 'Franco Pabrik', delivery_location: r.delivery_location || '',
            region: r.region || '', payment_terms: r.payment_terms || '',
            price_value: numOrNull(r.price_value), price_unit: r.price_unit || 'Rp/kg',
            closing_date: r.closing_date || '', status: STATUS[r.status] ? r.status : 'open',
            notes: r.notes || '', created_at: r.created_at || '', updated_at: r.updated_at || ''
        };
    }

    function nextCode(list) {
        const yr = new Date().getFullYear();
        const re = new RegExp('^REQ-MES-' + yr + '-(\\d+)$');
        let max = 0;
        list.forEach(function (d) { const m = re.exec(d.code || ''); if (m) max = Math.max(max, Number(m[1])); });
        return 'REQ-MES-' + yr + '-' + String(max + 1).padStart(2, '0');
    }

    function sortDemands(list) {
        return list.slice().sort(function (a, b) {
            const ra = STATUS[a.status].rank, rb = STATUS[b.status].rank;
            if (ra !== rb) return ra - rb;
            if (a.status === 'closed') return (b.closing_date || '').localeCompare(a.closing_date || '');
            return (a.closing_date || '').localeCompare(b.closing_date || '');
        });
    }

    /* ======================================================================
       6. PENYIMPANAN: LOCAL & SUPABASE
       ====================================================================== */
    const LocalStore = {
        mode: 'local',
        _mem: null,
        _load: function () {
            if (this._mem) return this._mem;
            try {
                const raw = global.localStorage.getItem(CFG.local.storageKey);
                if (raw === null) {
                    const seed = seedData();
                    global.localStorage.setItem(CFG.local.storageKey, JSON.stringify(seed));
                    return seed;
                }
                const arr = JSON.parse(raw);
                return Array.isArray(arr) ? arr : [];
            } catch (e) {
                this._mem = seedData();
                return this._mem;
            }
        },
        _save: function (arr) {
            try { global.localStorage.setItem(CFG.local.storageKey, JSON.stringify(arr)); this._mem = null; }
            catch (e) { this._mem = arr; }
        },
        list: async function () { return this._load().map(normalizeRow); },
        create: async function (data) {
            const arr = this._load().slice();
            const nowIso = new Date().toISOString();
            const row = Object.assign({}, data, { id: uid(), code: nextCode(arr), created_at: nowIso, updated_at: nowIso });
            arr.push(row);
            this._save(arr);
            return normalizeRow(row);
        },
        update: async function (id, patch) {
            const arr = this._load().slice();
            const i = arr.findIndex(function (d) { return String(d.id) === String(id); });
            if (i < 0) throw new Error('Data tidak ditemukan.');
            arr[i] = Object.assign({}, arr[i], patch, { updated_at: new Date().toISOString() });
            this._save(arr);
            return normalizeRow(arr[i]);
        },
        remove: async function (id) {
            const arr = this._load().filter(function (d) { return String(d.id) !== String(id); });
            this._save(arr);
        },
        reset: async function () { this._save(seedData()); }
    };

    async function sb(path, opts) {
        opts = opts || {};
        const base = CFG.supabase.url.replace(/\/+$/, '');
        let token = CFG.supabase.anonKey;
        if (opts.auth) {
            token = await CloudAuth.token();
            if (!token) { const e = new Error('Sesi berakhir. Silakan masuk kembali.'); e.status = 401; throw e; }
        }
        const headers = { apikey: CFG.supabase.anonKey, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
        if (opts.prefer) headers.Prefer = opts.prefer;
        let res;
        try {
            res = await fetch(base + path, {
                method: opts.method || 'GET', headers: headers, cache: 'no-store',
                body: opts.body ? JSON.stringify(opts.body) : undefined
            });
        } catch (netErr) {
            const e = new Error('Tidak dapat terhubung ke server data. Periksa koneksi internet.');
            e.status = 0;
            throw e;
        }
        if (!res.ok) {
            let msg = res.statusText;
            try { const j = await res.json(); msg = j.message || j.error_description || j.msg || msg; } catch (x) { /* abaikan */ }
            const e = new Error(msg || 'Permintaan gagal.');
            e.status = res.status;
            throw e;
        }
        if (res.status === 204) return null;
        try { return await res.json(); } catch (x) { return null; }
    }

    const CloudStore = {
        mode: 'cloud',
        _t: function () { return '/rest/v1/' + encodeURIComponent(CFG.supabase.table); },
        list: async function () {
            const rows = await sb(this._t() + '?select=*&order=created_at.desc');
            return (rows || []).map(normalizeRow);
        },
        create: async function (data) {
            for (let attempt = 0; attempt < 3; attempt++) {
                const all = await this.list();
                const code = nextCode(all);
                try {
                    const rows = await sb(this._t(), { method: 'POST', auth: true, prefer: 'return=representation', body: Object.assign({}, data, { code: code }) });
                    return normalizeRow(rows[0]);
                } catch (e) {
                    if (e.status === 409 && attempt < 2) continue; // kode bentrok, hitung ulang
                    throw e;
                }
            }
        },
        update: async function (id, patch) {
            const rows = await sb(this._t() + '?id=eq.' + encodeURIComponent(id), {
                method: 'PATCH', auth: true, prefer: 'return=representation',
                body: Object.assign({}, patch, { updated_at: new Date().toISOString() })
            });
            if (!rows || !rows.length) throw new Error('Data tidak ditemukan atau akun tidak memiliki izin menulis.');
            return normalizeRow(rows[0]);
        },
        remove: async function (id) {
            const rows = await sb(this._t() + '?id=eq.' + encodeURIComponent(id), { method: 'DELETE', auth: true, prefer: 'return=representation' });
            if (!rows || !rows.length) throw new Error('Data tidak ditemukan atau akun tidak memiliki izin menghapus.');
        },
        reset: async function () { throw new Error('Reset data demo hanya tersedia pada mode lokal.'); }
    };

    const Store = IS_CLOUD ? CloudStore : LocalStore;

    /* ======================================================================
       7. AUTENTIKASI ADMIN
       ====================================================================== */
    const SESSION_KEY = 'mes_trading_admin_session';
    function ssGet(k) { try { return global.sessionStorage.getItem(k); } catch (e) { return null; } }
    function ssSet(k, v) { try { if (v === null) global.sessionStorage.removeItem(k); else global.sessionStorage.setItem(k, v); } catch (e) { /* abaikan */ } }

    const LocalAuth = {
        label: 'Username',
        inputType: 'text',
        _mem: null,
        _get: function () {
            let s = this._mem;
            if (!s) { try { s = JSON.parse(ssGet(SESSION_KEY)); } catch (e) { s = null; } }
            if (s && s.exp > Date.now()) return s;
            return null;
        },
        isLoggedIn: function () { return !!this._get(); },
        user: function () { const s = this._get(); return s ? s.user : ''; },
        login: async function (user, pass) {
            if (!CFG.local.passwordHash) throw new Error('Password admin lokal belum dikonfigurasi di trading-config.js.');
            const h = await sha256Hex(CFG.local.salt + ':' + pass);
            const okUser = safeEq(String(user).trim().toLowerCase(), String(CFG.local.username).toLowerCase());
            const okPass = safeEq(h, CFG.local.passwordHash);
            if (!(okUser && okPass)) { const e = new Error('Username atau kata sandi salah.'); e.status = 401; throw e; }
            const s = { user: CFG.local.username, exp: Date.now() + CFG.local.sessionMinutes * 60000 };
            this._mem = s;
            ssSet(SESSION_KEY, JSON.stringify(s));
        },
        logout: function () { this._mem = null; ssSet(SESSION_KEY, null); }
    };

    const CloudAuth = {
        label: 'Surel Admin',
        inputType: 'email',
        _mem: null,
        _refreshing: null,
        _get: function () {
            if (this._mem) return this._mem;
            try { return JSON.parse(ssGet(SESSION_KEY)); } catch (e) { return null; }
        },
        _set: function (s) { this._mem = s; ssSet(SESSION_KEY, s ? JSON.stringify(s) : null); },
        isLoggedIn: function () { return !!this._get(); },
        user: function () { const s = this._get(); return s ? s.email : ''; },
        _grant: async function (grant, body) {
            const base = CFG.supabase.url.replace(/\/+$/, '');
            let res;
            try {
                res = await fetch(base + '/auth/v1/token?grant_type=' + grant, {
                    method: 'POST',
                    headers: { apikey: CFG.supabase.anonKey, 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                });
            } catch (e) {
                const err = new Error('Tidak dapat terhubung ke server autentikasi.'); err.status = 0; throw err;
            }
            if (!res.ok) {
                const err = new Error(grant === 'password' ? 'Surel atau kata sandi salah.' : 'Sesi berakhir.');
                err.status = res.status === 400 ? 401 : res.status;
                throw err;
            }
            const j = await res.json();
            this._set({
                access_token: j.access_token, refresh_token: j.refresh_token,
                expires_at: Date.now() + (Number(j.expires_in) || 3600) * 1000,
                email: (j.user && j.user.email) || body.email || (this._get() && this._get().email) || ''
            });
        },
        login: async function (email, pass) { await this._grant('password', { email: String(email).trim(), password: pass }); },
        token: async function () {
            const s = this._get();
            if (!s) return null;
            if (Date.now() < s.expires_at - 30000) return s.access_token;
            if (!this._refreshing) {
                const self = this;
                this._refreshing = this._grant('refresh_token', { refresh_token: s.refresh_token })
                    .catch(function () { self._set(null); })
                    .then(function () { self._refreshing = null; });
            }
            await this._refreshing;
            const n = this._get();
            return n ? n.access_token : null;
        },
        logout: function () { this._set(null); }
    };

    const Auth = IS_CLOUD ? CloudAuth : LocalAuth;

    /* ======================================================================
       8. KOMPONEN BERSAMA: MODAL, TOAST, PEMBERSIHAN
       ====================================================================== */
    let cleanups = [];
    let toastEl = null;
    let toastTimer = null;
    let robotsMeta = null;

    function on(target, type, fn, opts) {
        target.addEventListener(type, fn, opts);
        cleanups.push(function () { target.removeEventListener(type, fn, opts); });
    }

    const Modal = {
        open: function (el, trigger) {
            el.hidden = false;
            el._trigger = trigger || document.activeElement;
            document.body.classList.add('tr-lock');
            const panel = $('.tr-modal-panel', el);
            panel.scrollTop = 0;
            const body = $('.tr-modal-body', el);
            if (body) body.scrollTop = 0;
            global.requestAnimationFrame(function () {
                const first = $('input:not([type=hidden]):not([readonly]), select, textarea', el);
                (first || panel).focus({ preventScroll: true });
            });
        },
        close: function (el) {
            if (!el || el.hidden) return;
            el.hidden = true;
            if (!$('.tr-modal:not([hidden])')) document.body.classList.remove('tr-lock');
            if (el._trigger && el._trigger.isConnected && el._trigger.focus) el._trigger.focus({ preventScroll: true });
        },
        top: function () {
            const all = $$('.tr-modal:not([hidden])');
            return all.length ? all[all.length - 1] : null;
        },
        bind: function (el) {
            const self = this;
            on(el, 'click', function (e) {
                if (e.target === el || e.target.closest('[data-modal-close]')) self.close(el);
            });
        }
    };

    function onKeydown(e) {
        const m = Modal.top();
        if (!m) return;
        if (e.key === 'Escape') { e.preventDefault(); Modal.close(m); return; }
        if (e.key === 'Tab') {
            const f = $$('a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', m)
                .filter(function (x) { return x.offsetParent !== null; });
            if (!f.length) return;
            const first = f[0], last = f[f.length - 1];
            if (e.shiftKey && (document.activeElement === first || document.activeElement === $('.tr-modal-panel', m))) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
    }

    function toast(msg, kind) {
        if (!toastEl) {
            toastEl = document.createElement('div');
            toastEl.className = 'tr-toast';
            toastEl.setAttribute('role', 'status');
            toastEl.setAttribute('aria-live', 'polite');
            document.body.appendChild(toastEl);
        }
        toastEl.className = 'tr-toast show' + (kind === 'error' ? ' is-error' : '');
        toastEl.innerHTML = icon(kind === 'error' ? 'alert' : 'check') + '<span>' + esc(msg) + '</span>';
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { if (toastEl) toastEl.classList.remove('show'); }, 4200);
    }

    function setIcon(sel, name, root) { const el = $(sel, root); if (el) el.innerHTML = icon(name); }

    function badge(status) {
        const s = STATUS[status] || STATUS.open;
        const ico = status === 'urgent' ? 'bolt' : status === 'closed' ? 'check' : 'clock';
        return '<span class="tr-badge tr-badge-' + status + '">' + icon(ico) + esc(s.pub) + '</span>';
    }

    function fillSelect(sel, options, selected) {
        sel.innerHTML = options.map(function (o) {
            return '<option value="' + esc(o.value) + '"' + (String(o.value) === String(selected) ? ' selected' : '') + '>' + esc(o.label) + '</option>';
        }).join('');
    }

    function modeNote(isAdmin) {
        if (IS_CLOUD) return '';
        const txt = isAdmin
            ? 'Mode lokal (demo): data tersimpan di browser ini saja dan login hanya berfungsi sebagai pembatas antarmuka. Isi kunci Supabase pada utils/trading-config.js untuk penyimpanan bersama dan autentikasi yang aman.'
            : 'Mode demo lokal: data berasal dari browser ini. Isi kunci Supabase pada utils/trading-config.js untuk menampilkan data produksi.';
        return '<div class="note-box tr-mode-note">' + icon('info') + '<span>' + esc(txt) + '</span></div>';
    }

    /* ======================================================================
       9. HALAMAN PUBLIK: LIVE DEMAND BOARD
       ====================================================================== */
    const P = {
        all: [], q: '', cat: 'all', region: 'all', term: 'all', status: 'all',
        loaded: false, error: '', updated: null, current: null, token: 0
    };

    function specRequirementText(d) {
        return 'Kalor min. ' + fmtNum(d.min_cv) + ' kcal/kg, air maks. ' + fmtNum(d.max_moisture) + '%, abu maks. ' + fmtNum(d.max_ash) + '%';
    }
    function priceText(d) {
        if (d.price_value === null) return 'Dinegosiasikan';
        return 'Rp ' + fmtNum(d.price_value) + ' / ' + (d.price_unit === 'Rp/Ton' ? 'Ton' : 'kg');
    }
    function isExpired(d) { const n = daysLeft(d.closing_date); return n !== null && n < 0; }

    function filteredDemands() {
        const tokens = P.q.toLowerCase().split(/\s+/).filter(Boolean);
        return sortDemands(P.all).filter(function (d) {
            if (P.cat !== 'all' && d.category !== P.cat) return false;
            if (P.region !== 'all' && d.region !== P.region) return false;
            if (P.term !== 'all' && d.delivery_term !== P.term) return false;
            if (P.status !== 'all' && d.status !== P.status) return false;
            if (tokens.length) {
                const hay = [d.code, d.name, catOf(d.category).label, d.region, d.delivery_term, d.delivery_location,
                    d.size_spec, d.payment_terms, d.notes, STATUS[d.status].pub].join(' ').toLowerCase();
                return tokens.every(function (t) { return hay.indexOf(t) !== -1; });
            }
            return true;
        });
    }

    function renderSummary() {
        const el = $('#tr-summary');
        if (!el) return;
        const active = P.all.filter(function (d) { return d.status !== 'closed'; });
        const urgent = active.filter(function (d) { return d.status === 'urgent'; }).length;
        const monthly = active.filter(function (d) { return d.unit === 'Ton/Bulan'; }).reduce(function (s, d) { return s + d.volume; }, 0);
        const cats = {};
        active.forEach(function (d) { cats[d.category] = true; });
        const tile = function (label, val, unit) {
            return '<div class="stat tr-stat"><span>' + esc(label) + '</span><strong class="tr-num">' + esc(val) + '</strong>' + (unit ? '<em>' + esc(unit) + '</em>' : '') + '</div>';
        };
        el.innerHTML = tile('Permintaan Aktif', fmtNum(active.length)) +
            tile('Status Urgent', fmtNum(urgent)) +
            tile('Volume Aktif', fmtNum(monthly), 'Ton/Bulan') +
            tile('Kategori Komoditas', fmtNum(Object.keys(cats).length));
    }

    function renderFilters() {
        const regionSel = $('#tr-region'), termSel = $('#tr-term'), statusSel = $('#tr-status');
        if (!regionSel) return;
        const regions = Array.from(new Set(P.all.map(function (d) { return d.region; }).filter(Boolean))).sort();
        if (P.region !== 'all' && regions.indexOf(P.region) === -1) P.region = 'all';
        fillSelect(regionSel, [{ value: 'all', label: 'Semua Wilayah' }].concat(regions.map(function (r) { return { value: r, label: r }; })), P.region);
        fillSelect(termSel, [{ value: 'all', label: 'Semua (Franco / FOB)' }].concat(TERMS.map(function (t) { return { value: t, label: t }; })), P.term);
        fillSelect(statusSel, [{ value: 'all', label: 'Semua Status' }].concat(['open', 'urgent', 'closed'].map(function (k) { return { value: k, label: STATUS[k].filter }; })), P.status);
        renderChips();
    }

    function renderChips() {
        const box = $('#tr-chips');
        if (!box) return;
        const counts = {};
        P.all.forEach(function (d) { counts[d.category] = (counts[d.category] || 0) + 1; });
        const items = [{ key: 'all', short: 'Semua', n: P.all.length }].concat(CATEGORIES.map(function (c) { return { key: c.key, short: c.short, n: counts[c.key] || 0 }; }));
        box.innerHTML = items.map(function (c) {
            return '<button type="button" class="tr-chip" data-cat="' + esc(c.key) + '" aria-pressed="' + (P.cat === c.key ? 'true' : 'false') + '">' +
                esc(c.short) + '<span class="tr-num">' + c.n + '</span></button>';
        }).join('');
    }

    function cardHTML(d) {
        const left = daysLeft(d.closing_date);
        const closed = d.status === 'closed';
        const expired = !closed && isExpired(d);
        const disabled = closed || expired;
        const btnText = closed ? 'Permintaan Terpenuhi' : expired ? 'Penawaran Ditutup' : 'Ajukan Penawaran Pasokan';
        const cell = function (ico, label, val, unit) {
            return '<div class="tr-spec-cell"><dt>' + icon(ico) + esc(label) + '</dt><dd class="tr-num">' + val + (unit ? ' <small>' + esc(unit) + '</small>' : '') + '</dd></div>';
        };
        return '<article class="tr-card tr-card-' + d.status + (expired ? ' is-expired' : '') + '" aria-labelledby="tr-t-' + esc(d.id) + '">' +
            '<header class="tr-card-top"><span class="tr-code tr-num">' + esc(d.code) + '</span>' + badge(d.status) + '</header>' +
            '<p class="tr-cat">' + esc(catOf(d.category).label) + '</p>' +
            '<h3 class="tr-card-title" id="tr-t-' + esc(d.id) + '">' + esc(d.name) + '</h3>' +
            '<p class="tr-volume"><span class="tr-num">' + fmtNum(d.volume) + '</span> <small>' + esc(d.unit) + '</small></p>' +
            '<dl class="tr-spec" aria-label="Spesifikasi teknis wajib">' +
                cell('flame', 'Nilai Kalor (min)', '&ge; ' + fmtNum(d.min_cv), 'kcal/kg') +
                cell('droplet', 'Kadar Air (maks)', '&le; ' + fmtNum(d.max_moisture), '%') +
                cell('layers', 'Kadar Abu (maks)', '&le; ' + fmtNum(d.max_ash), '%') +
                '<div class="tr-spec-cell"><dt>' + icon('ruler') + 'Ukuran / Bentuk</dt><dd>' + esc(d.size_spec || '-') + '</dd></div>' +
            '</dl>' +
            '<dl class="tr-terms">' +
                '<div><dt>' + icon('pin') + 'Titik Serah</dt><dd><strong>' + esc(d.delivery_term) + '</strong>' + (d.delivery_location ? ', ' + esc(d.delivery_location) : '') + (d.region ? ' <span class="tr-muted">(' + esc(d.region) + ')</span>' : '') + '</dd></div>' +
                '<div><dt>' + icon('wallet') + 'Pembayaran</dt><dd>' + esc(d.payment_terms || '-') + '</dd></div>' +
                '<div><dt>' + icon('tag') + 'Harga Indikatif</dt><dd class="tr-num">' + esc(priceText(d)) + '</dd></div>' +
                '<div><dt>' + icon('calendar') + 'Closing Date</dt><dd class="tr-num">' + esc(fmtDate(d.closing_date)) + (closed ? '' : ' <span class="tr-due' + (left !== null && left <= 7 ? ' is-soon' : '') + '">' + esc(daysLabel(left)) + '</span>') + '</dd></div>' +
            '</dl>' +
            (d.notes ? '<p class="tr-card-note">' + esc(d.notes) + '</p>' : '') +
            '<button type="button" class="btn ' + (disabled ? 'btn-outline' : 'btn-secondary') + ' tr-offer-btn" data-offer="' + esc(d.id) + '"' + (disabled ? ' disabled' : '') + '>' +
                esc(btnText) + (disabled ? '' : icon('arrow')) + '</button>' +
        '</article>';
    }

    function renderGrid() {
        const grid = $('#tr-grid'), count = $('#tr-count');
        if (!grid) return;
        grid.setAttribute('aria-busy', 'false');
        if (P.error) {
            count.textContent = 'Data tidak dapat dimuat.';
            grid.innerHTML = '<div class="tr-empty">' + icon('alert') + '<h3>Gagal memuat permintaan</h3><p>' + esc(P.error) + '</p><button type="button" class="btn btn-secondary" data-retry>' + icon('refresh') + 'Coba Lagi</button></div>';
            return;
        }
        const list = filteredDemands();
        count.textContent = list.length + ' dari ' + P.all.length + ' permintaan ditampilkan';
        if (!list.length) {
            const none = P.all.length === 0;
            grid.innerHTML = '<div class="tr-empty">' + icon('box') + '<h3>' + (none ? 'Belum ada permintaan' : 'Tidak ada permintaan yang cocok') + '</h3><p>' +
                (none ? 'Daftar permintaan pasokan akan tampil di sini setelah dipublikasikan oleh tim MES.' : 'Ubah kata kunci atau atur ulang filter untuk melihat semua permintaan.') + '</p>' +
                (none ? '' : '<button type="button" class="btn btn-outline" data-reset>Atur Ulang Filter</button>') + '</div>';
            return;
        }
        grid.innerHTML = list.map(cardHTML).join('');
    }

    function renderUpdated() {
        const el = $('#tr-updated');
        if (!el) return;
        el.textContent = P.updated ? 'Diperbarui ' + P.updated.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '';
    }

    async function loadPublic(silent) {
        const my = ++P.token;
        if (!silent) { const g = $('#tr-grid'); if (g) g.setAttribute('aria-busy', 'true'); }
        try {
            const rows = await Store.list();
            if (my !== P.token || !$('#tr-grid')) return;
            P.all = rows; P.error = ''; P.loaded = true; P.updated = new Date();
        } catch (e) {
            if (my !== P.token || !$('#tr-grid')) return;
            if (silent && P.loaded) return; // pertahankan data terakhir bila penyegaran senyap gagal
            P.error = e.message || 'Terjadi kesalahan.';
        }
        renderSummary(); renderFilters(); renderGrid(); renderUpdated();
    }

    function resetFilters() {
        P.q = ''; P.cat = 'all'; P.region = 'all'; P.term = 'all'; P.status = 'all';
        const q = $('#tr-q'); if (q) q.value = '';
        renderFilters(); renderGrid();
    }

    /* ---- Modal penawaran ---- */
    function offerField(id) { return $('#of-' + id); }
    function setErr(id, msg) {
        const el = $('#' + id + '-err');
        const input = $('#' + id);
        if (el) el.textContent = msg || '';
        if (input) { if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
    }

    function updateSpecCheck() {
        const d = P.current, ul = $('#tr-speccheck');
        if (!d || !ul) return;
        const rows = [];
        const cv = parseFloat(offerField('cv').value), mo = parseFloat(offerField('moisture').value), ash = parseFloat(offerField('ash').value);
        if (!isNaN(cv)) rows.push(cv >= d.min_cv
            ? ['ok', 'Nilai kalor ' + fmtNum(cv) + ' kcal/kg memenuhi minimum ' + fmtNum(d.min_cv)]
            : ['warn', 'Nilai kalor ' + fmtNum(cv) + ' kcal/kg di bawah minimum ' + fmtNum(d.min_cv)]);
        if (!isNaN(mo)) rows.push(mo <= d.max_moisture
            ? ['ok', 'Kadar air ' + fmtNum(mo) + '% memenuhi batas maksimum ' + fmtNum(d.max_moisture) + '%']
            : ['warn', 'Kadar air ' + fmtNum(mo) + '% melebihi batas maksimum ' + fmtNum(d.max_moisture) + '%']);
        if (!isNaN(ash)) rows.push(ash <= d.max_ash
            ? ['ok', 'Kadar abu ' + fmtNum(ash) + '% memenuhi batas maksimum ' + fmtNum(d.max_ash) + '%']
            : ['warn', 'Kadar abu ' + fmtNum(ash) + '% melebihi batas maksimum ' + fmtNum(d.max_ash) + '%']);
        let html = rows.map(function (r) { return '<li class="is-' + r[0] + '">' + icon(r[0] === 'ok' ? 'check' : 'alert') + '<span>' + esc(r[1]) + '</span></li>'; }).join('');
        if (rows.some(function (r) { return r[0] === 'warn'; })) html += '<li class="is-hint"><span>Penawaran di luar batas tetap dapat dikirim dan akan ditinjau tim MES.</span></li>';
        ul.innerHTML = html;
    }

    function openOffer(id, trigger) {
        const d = P.all.find(function (x) { return String(x.id) === String(id); });
        if (!d) return;
        P.current = d;
        const modal = $('#tr-offer-modal');
        $('#tr-offer-form').reset();
        ['company', 'location', 'capacity', 'wa', 'cv', 'moisture', 'ash', 'price'].forEach(function (f) { setErr('of-' + f, ''); });
        $('#tr-speccheck').innerHTML = '';
        const sent = $('#tr-offer-sent'); sent.hidden = true; sent.innerHTML = '';
        $('#tr-offer-title').textContent = d.name;
        $('#tr-offer-summary').innerHTML =
            '<div class="tr-os-top"><span class="tr-code tr-num">' + esc(d.code) + '</span>' + badge(d.status) + '</div>' +
            '<p class="tr-os-need"><span class="tr-num">' + fmtNum(d.volume) + '</span> ' + esc(d.unit) + ' &middot; ' + esc(d.delivery_term) + (d.region ? ', ' + esc(d.region) : '') + '</p>' +
            '<ul class="tr-os-req">' +
                '<li><span>Kalor min.</span><b class="tr-num">' + fmtNum(d.min_cv) + ' kcal/kg</b></li>' +
                '<li><span>Air maks.</span><b class="tr-num">' + fmtNum(d.max_moisture) + ' %</b></li>' +
                '<li><span>Abu maks.</span><b class="tr-num">' + fmtNum(d.max_ash) + ' %</b></li>' +
                '<li><span>Closing</span><b class="tr-num">' + esc(fmtDate(d.closing_date)) + '</b></li>' +
            '</ul>';
        $('#tr-offer-foot').textContent = 'Dikirim ke WhatsApp resmi MES ' + CFG.whatsappDisplay + '.';
        Modal.open(modal, trigger);
    }

    function buildOfferMessage(d, v) {
        const chk = function (ok) { return ok ? 'memenuhi' : 'di luar batas'; };
        const lines = [
            '*PENAWARAN PASOKAN - PT MIRAI ENERGY SUPPLY (OPEN TRADING)*',
            '',
            '*Kode Demand:* ' + d.code,
            '*Komoditas:* ' + d.name,
            '*Kebutuhan:* ' + fmtNum(d.volume) + ' ' + d.unit,
            '*Spesifikasi Diminta:* ' + specRequirementText(d),
            '*Titik Serah:* ' + d.delivery_term + (d.delivery_location ? ', ' + d.delivery_location : ''),
            '',
            '*DATA PEMASOK*',
            'Nama Perusahaan: ' + v.company,
            'Lokasi Gudang/Sumber: ' + v.location,
            'Kapasitas Suplai: ' + fmtNum(v.capacity) + ' Ton/Bulan',
            '',
            '*SPESIFIKASI AKTUAL (COA)*',
            'Nilai Kalor: ' + fmtNum(v.cv) + ' kcal/kg (' + chk(v.cv >= d.min_cv) + ')',
            'Kadar Air: ' + fmtNum(v.moisture) + ' % (' + chk(v.moisture <= d.max_moisture) + ')'
        ];
        if (v.ash !== null) lines.push('Kadar Abu: ' + fmtNum(v.ash) + ' % (' + chk(v.ash <= d.max_ash) + ')');
        lines.push('', '*HARGA PENAWARAN:* Rp ' + fmtNum(v.price) + ' / ' + (v.priceUnit === 'Rp/Ton' ? 'Ton' : 'kg'));
        lines.push('*Kontak WhatsApp Pemasok:* +' + v.wa);
        if (v.note) lines.push('', 'Catatan: ' + v.note);
        lines.push('', 'Dikirim melalui halaman Open Trading MES pada ' + new Date().toLocaleDateString('id-ID', { day: '2-digit', month: 'long', year: 'numeric' }) + '.');
        return lines.join('\n');
    }

    function submitOffer(e) {
        e.preventDefault();
        const d = P.current;
        if (!d) return;
        const val = function (f) { return offerField(f).value.trim(); };
        const num = function (f) { const x = parseFloat(offerField(f).value); return isNaN(x) ? null : x; };
        let ok = true;
        const need = function (id, cond, msg) { setErr('of-' + id, cond ? '' : msg); if (!cond) ok = false; };

        const v = {
            company: val('company'), location: val('location'), capacity: num('capacity'), wa: normalizeWA(offerField('wa').value),
            cv: num('cv'), moisture: num('moisture'), ash: num('ash'), price: num('price'),
            priceUnit: $('#of-price-unit').value, note: val('note')
        };
        need('company', v.company.length >= 2, 'Nama perusahaan wajib diisi.');
        need('location', v.location.length >= 3, 'Lokasi gudang atau sumber wajib diisi.');
        need('capacity', v.capacity !== null && v.capacity > 0, 'Masukkan kapasitas lebih dari 0.');
        need('wa', !!v.wa, 'Nomor WhatsApp tidak valid. Contoh: 0812 3456 7890.');
        need('cv', v.cv !== null && v.cv > 0 && v.cv <= 10000, 'Masukkan nilai kalor 1 sampai 10.000 kcal/kg.');
        need('moisture', v.moisture !== null && v.moisture >= 0 && v.moisture <= 100, 'Masukkan kadar air 0 sampai 100%.');
        need('ash', v.ash === null || (v.ash >= 0 && v.ash <= 100), 'Kadar abu harus 0 sampai 100%.');
        need('price', v.price !== null && v.price > 0, 'Masukkan harga penawaran lebih dari 0.');
        if (!ok) { const bad = $('[aria-invalid="true"]', $('#tr-offer-form')); if (bad) bad.focus(); return; }

        const msg = buildOfferMessage(d, v);
        const url = 'https://wa.me/' + CFG.whatsappNumber + '?text=' + encodeURIComponent(msg);
        global.open(url, '_blank', 'noopener');
        const sent = $('#tr-offer-sent');
        sent.hidden = false;
        sent.innerHTML = icon('check') + '<span>WhatsApp dibuka di tab baru dengan isi penawaran. Jika tidak terbuka, <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">buka WhatsApp di sini</a>.</span>';
    }

    function mountPublic() {
        P.q = ''; P.cat = 'all'; P.region = 'all'; P.term = 'all'; P.status = 'all'; P.error = '';
        setIcon('#tr-search-ico', 'search');
        $$('[data-modal-close].tr-icon-btn').forEach(function (b) { b.innerHTML = icon('close'); });
        $('#tr-mode-note').innerHTML = modeNote(false);
        renderFilters();
        renderGrid();
        $('#tr-count').textContent = 'Memuat data permintaan...';

        const modal = $('#tr-offer-modal');
        Modal.bind(modal);

        on($('#tr-q'), 'input', debounce(function (e) { P.q = e.target.value; renderGrid(); }, 120));
        on($('#tr-region'), 'change', function (e) { P.region = e.target.value; renderGrid(); });
        on($('#tr-term'), 'change', function (e) { P.term = e.target.value; renderGrid(); });
        on($('#tr-status'), 'change', function (e) { P.status = e.target.value; renderGrid(); });
        on($('#tr-chips'), 'click', function (e) {
            const b = e.target.closest('[data-cat]');
            if (!b) return;
            P.cat = b.getAttribute('data-cat'); renderChips(); renderGrid();
        });
        on($('#tr-reset'), 'click', resetFilters);
        on($('#tr-grid'), 'click', function (e) {
            const offer = e.target.closest('[data-offer]');
            if (offer && !offer.disabled) { openOffer(offer.getAttribute('data-offer'), offer); return; }
            if (e.target.closest('[data-reset]')) { resetFilters(); return; }
            if (e.target.closest('[data-retry]')) { loadPublic(false); }
        });
        on($('#tr-offer-form'), 'submit', submitOffer);
        ['cv', 'moisture', 'ash'].forEach(function (f) { on(offerField(f), 'input', updateSpecCheck); });

        loadPublic(false);

        if (CFG.refreshSeconds > 0) {
            const t = setInterval(function () { if (document.visibilityState === 'visible' && !Modal.top()) loadPublic(true); }, CFG.refreshSeconds * 1000);
            cleanups.push(function () { clearInterval(t); });
        }
        on(document, 'visibilitychange', function () {
            if (document.visibilityState === 'visible' && P.updated && Date.now() - P.updated.getTime() > 30000) loadPublic(true);
        });
        on(global, 'storage', function (e) { if (!IS_CLOUD && e.key === CFG.local.storageKey) loadPublic(true); });
    }

    /* ======================================================================
       10. HALAMAN ADMIN
       ====================================================================== */
    const A = { all: [], q: '', tab: 'all', editing: null, deleting: null, busy: false, fails: 0, lockUntil: 0 };

    function showAdminView(loggedIn) {
        $('#ad-login').hidden = loggedIn;
        $('#ad-app').hidden = !loggedIn;
    }

    function forceLogout(msg) {
        Auth.logout();
        showAdminView(false);
        Modal.close($('#ad-form-modal')); Modal.close($('#ad-confirm-modal'));
        const err = $('#ad-login-err'); if (err) err.textContent = msg || '';
    }

    function guard(err) {
        if (err && err.status === 401) { forceLogout('Sesi berakhir. Silakan masuk kembali.'); return true; }
        return false;
    }

    function renderAdminStats() {
        const c = { open: 0, urgent: 0, closed: 0 };
        A.all.forEach(function (d) { c[d.status]++; });
        const tile = function (l, v) { return '<div class="stat tr-stat"><span>' + esc(l) + '</span><strong class="tr-num">' + fmtNum(v) + '</strong></div>'; };
        $('#ad-stats').innerHTML = tile('Total Permintaan', A.all.length) + tile('Open', c.open) + tile('Urgent', c.urgent) + tile('Closed', c.closed);
    }

    function renderAdminTabs() {
        const c = { all: A.all.length, open: 0, urgent: 0, closed: 0 };
        A.all.forEach(function (d) { c[d.status]++; });
        const tabs = [['all', 'Semua'], ['open', 'Open'], ['urgent', 'Urgent'], ['closed', 'Closed']];
        $('#ad-tabs').innerHTML = tabs.map(function (t) {
            return '<button type="button" class="tr-chip" data-tab="' + t[0] + '" aria-pressed="' + (A.tab === t[0] ? 'true' : 'false') + '">' + t[1] + '<span class="tr-num">' + c[t[0]] + '</span></button>';
        }).join('');
    }

    function adminFiltered() {
        const q = A.q.toLowerCase().trim();
        return sortDemands(A.all).filter(function (d) {
            if (A.tab !== 'all' && d.status !== A.tab) return false;
            if (!q) return true;
            return (d.code + ' ' + d.name + ' ' + catOf(d.category).label + ' ' + d.region).toLowerCase().indexOf(q) !== -1;
        });
    }

    function renderAdminRows() {
        const body = $('#ad-rows');
        const list = adminFiltered();
        $('#ad-count').textContent = list.length + ' dari ' + A.all.length + ' permintaan';
        if (!list.length) {
            body.innerHTML = '<tr class="tr-row-empty"><td colspan="7">' + (A.all.length ? 'Tidak ada permintaan yang cocok dengan filter.' : 'Belum ada permintaan. Klik "Tambah Permintaan" untuk memulai.') + '</td></tr>';
            return;
        }
        body.innerHTML = list.map(function (d) {
            const closed = d.status === 'closed';
            const left = daysLeft(d.closing_date);
            return '<tr data-id="' + esc(d.id) + '">' +
                '<td data-label="Kode"><span class="tr-code tr-num">' + esc(d.code) + '</span></td>' +
                '<td data-label="Komoditas"><strong>' + esc(d.name) + '</strong><span class="tr-sub">' + esc(catOf(d.category).short) + ' &middot; <span class="tr-num">' + fmtNum(d.volume) + '</span> ' + esc(d.unit) + '</span></td>' +
                '<td data-label="Spesifikasi" class="tr-num"><span class="tr-sub tr-sub-first">Kalor &ge; ' + fmtNum(d.min_cv) + ' kcal/kg</span><span class="tr-sub">Air &le; ' + fmtNum(d.max_moisture) + '% &middot; Abu &le; ' + fmtNum(d.max_ash) + '%</span></td>' +
                '<td data-label="Tujuan Kirim"><strong>' + esc(d.delivery_term) + '</strong><span class="tr-sub">' + esc([d.delivery_location, d.region].filter(Boolean).join(', ') || '-') + '</span></td>' +
                '<td data-label="Tenggat" class="tr-num">' + esc(fmtDate(d.closing_date)) + '<span class="tr-sub">' + (closed ? '' : esc(daysLabel(left))) + '</span></td>' +
                '<td data-label="Status">' + badge(d.status) + '</td>' +
                '<td class="tr-td-actions"><div class="tr-actions">' +
                    '<button type="button" class="tr-act" data-act="toggle" data-id="' + esc(d.id) + '" aria-label="' + (closed ? 'Buka kembali ' : 'Tutup ') + esc(d.code) + '">' + icon(closed ? 'refresh' : 'power') + (closed ? 'Buka' : 'Tutup') + '</button>' +
                    '<button type="button" class="tr-act" data-act="edit" data-id="' + esc(d.id) + '" aria-label="Edit ' + esc(d.code) + '">' + icon('edit') + 'Edit</button>' +
                    '<button type="button" class="tr-act tr-act-danger" data-act="delete" data-id="' + esc(d.id) + '" aria-label="Hapus ' + esc(d.code) + '">' + icon('trash') + 'Hapus</button>' +
                '</div></td></tr>';
        }).join('');
    }

    function renderAdmin() {
        renderAdminStats(); renderAdminTabs(); renderAdminRows();
        const dl = $('#df-region-list');
        const regions = Array.from(new Set(REGION_SUGGEST.concat(A.all.map(function (d) { return d.region; }).filter(Boolean)))).sort();
        dl.innerHTML = regions.map(function (r) { return '<option value="' + esc(r) + '"></option>'; }).join('');
    }

    async function loadAdmin() {
        $('#ad-rows').innerHTML = '<tr class="tr-row-empty"><td colspan="7">Memuat data...</td></tr>';
        try {
            A.all = await Store.list();
            renderAdmin();
        } catch (e) {
            if (guard(e)) return;
            $('#ad-rows').innerHTML = '<tr class="tr-row-empty"><td colspan="7">' + esc(e.message) + '</td></tr>';
            toast(e.message, 'error');
        }
    }

    function enterAdmin() {
        showAdminView(true);
        $('#ad-meta').innerHTML = 'Masuk sebagai <strong>' + esc(Auth.user()) + '</strong> &middot; ' + (IS_CLOUD ? 'Penyimpanan: Supabase' : 'Penyimpanan: browser (mode lokal)');
        $('#ad-mode-note').innerHTML = modeNote(true) + (!IS_CLOUD ? '<p class="tr-reset-row"><button type="button" class="tr-link-btn" id="ad-reset-demo">Pulihkan data contoh</button></p>' : '');
        loadAdmin();
    }

    /* ---- Login ---- */
    async function submitLogin(e) {
        e.preventDefault();
        const now = Date.now();
        const err = $('#ad-login-err'), btn = $('#ad-login-btn');
        if (now < A.lockUntil) { err.textContent = 'Terlalu banyak percobaan. Coba lagi dalam ' + Math.ceil((A.lockUntil - now) / 1000) + ' detik.'; return; }
        const u = $('#ad-user').value, p = $('#ad-pass').value;
        if (!u.trim() || !p) { err.textContent = 'Lengkapi kredensial.'; return; }
        btn.disabled = true; btn.textContent = 'Memeriksa...'; err.textContent = '';
        try {
            await Auth.login(u, p);
            A.fails = 0; $('#ad-pass').value = '';
            enterAdmin();
        } catch (ex) {
            if (ex.status === 401) {
                A.fails++;
                if (A.fails >= 5) { A.lockUntil = Date.now() + 30000; A.fails = 0; err.textContent = 'Terlalu banyak percobaan. Coba lagi dalam 30 detik.'; }
                else err.textContent = ex.message;
            } else err.textContent = ex.message || 'Tidak dapat masuk.';
            $('#ad-pass').value = '';
        } finally { btn.disabled = false; btn.textContent = 'Masuk'; }
    }

    /* ---- Form demand ---- */
    const F = function (id) { return $('#df-' + id); };

    function fillDemandForm(d) {
        const isNew = !d;
        const base = d || {
            name: '', category: 'srf', volume: '', unit: UNITS[0], min_cv: '', max_moisture: '', max_ash: '', size_spec: '',
            delivery_term: TERMS[0], delivery_location: '', region: '', payment_terms: '', price_value: '', price_unit: 'Rp/kg',
            closing_date: toISODate(new Date(Date.now() + 30 * 86400000)), status: 'open', notes: ''
        };
        F('name').value = base.name; F('category').value = base.category; F('status').value = base.status;
        F('volume').value = base.volume; F('unit').value = base.unit;
        F('cv').value = base.min_cv; F('moisture').value = base.max_moisture; F('ash').value = base.max_ash; F('size').value = base.size_spec;
        F('term').value = base.delivery_term; F('region').value = base.region; F('location').value = base.delivery_location;
        F('payment').value = base.payment_terms; F('price').value = base.price_value === null ? '' : base.price_value;
        F('price-unit').value = base.price_unit; F('closing').value = base.closing_date; F('notes').value = base.notes;
        ['name', 'volume', 'cv', 'moisture', 'ash', 'size', 'region', 'location', 'payment', 'price', 'closing'].forEach(function (f) { setErr('df-' + f, ''); });
        $('#df-form-err').textContent = '';
        $('#ad-form-code').textContent = isNew ? 'Demand Baru - kode dibuat otomatis' : d.code;
        $('#ad-form-title').textContent = isNew ? 'Tambah Permintaan' : 'Edit Permintaan';
    }

    function readDemandForm() {
        const s = function (id) { return F(id).value.trim(); };
        const n = function (id) { const x = parseFloat(F(id).value); return isNaN(x) ? null : x; };
        return {
            name: s('name'), category: F('category').value, volume: n('volume'), unit: F('unit').value,
            min_cv: n('cv'), max_moisture: n('moisture'), max_ash: n('ash'), size_spec: s('size'),
            delivery_term: F('term').value, delivery_location: s('location'), region: s('region'), payment_terms: s('payment'),
            price_value: n('price'), price_unit: F('price-unit').value, closing_date: F('closing').value,
            status: F('status').value, notes: s('notes')
        };
    }

    function validateDemand(v, isNew) {
        const errs = {};
        if (v.name.length < 3) errs.name = 'Nama komoditas minimal 3 karakter.';
        if (v.volume === null || v.volume <= 0) errs.volume = 'Volume harus lebih dari 0.';
        if (v.min_cv === null || v.min_cv < 500 || v.min_cv > 9000) errs.cv = 'Isi 500 sampai 9.000 kcal/kg.';
        if (v.max_moisture === null || v.max_moisture < 0 || v.max_moisture > 80) errs.moisture = 'Isi 0 sampai 80%.';
        if (v.max_ash === null || v.max_ash < 0 || v.max_ash > 80) errs.ash = 'Isi 0 sampai 80%.';
        if (!v.size_spec) errs.size = 'Ukuran atau bentuk wajib diisi.';
        if (!v.region) errs.region = 'Wilayah wajib diisi.';
        if (!v.delivery_location) errs.location = 'Lokasi tujuan kirim wajib diisi.';
        if (!v.payment_terms) errs.payment = 'Skema pembayaran wajib diisi.';
        if (v.price_value !== null && v.price_value < 0) errs.price = 'Harga tidak boleh negatif.';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v.closing_date)) errs.closing = 'Tenggat wajib diisi.';
        else if (isNew && v.status !== 'closed' && daysLeft(v.closing_date) < 0) errs.closing = 'Tenggat tidak boleh di masa lalu.';
        return errs;
    }

    async function submitDemand(e) {
        e.preventDefault();
        if (A.busy) return;
        const v = readDemandForm();
        const isNew = !A.editing;
        const errs = validateDemand(v, isNew);
        ['name', 'volume', 'cv', 'moisture', 'ash', 'size', 'region', 'location', 'payment', 'price', 'closing'].forEach(function (f) { setErr('df-' + f, errs[f] || ''); });
        $('#df-form-err').textContent = '';
        const firstBad = Object.keys(errs)[0];
        if (firstBad) { F(firstBad).focus(); return; }

        A.busy = true;
        const btn = $('#ad-form-submit'); btn.disabled = true; btn.textContent = 'Menyimpan...';
        try {
            const saved = isNew ? await Store.create(v) : await Store.update(A.editing.id, v);
            Modal.close($('#ad-form-modal'));
            toast((isNew ? 'Permintaan ditambahkan: ' : 'Perubahan disimpan: ') + saved.code);
            await loadAdmin();
        } catch (ex) {
            if (!guard(ex)) $('#df-form-err').textContent = ex.message || 'Gagal menyimpan.';
        } finally { A.busy = false; btn.disabled = false; btn.textContent = 'Simpan'; }
    }

    function openDemandForm(d, trigger) {
        A.editing = d || null;
        fillDemandForm(d);
        Modal.open($('#ad-form-modal'), trigger);
    }

    async function toggleDemand(d, btn) {
        if (A.busy) return;
        A.busy = true; btn.disabled = true;
        const next = d.status === 'closed' ? 'open' : 'closed';
        try {
            await Store.update(d.id, { status: next });
            toast(d.code + (next === 'closed' ? ' ditutup (Fulfilled).' : ' dibuka kembali.'));
            await loadAdmin();
        } catch (ex) { if (!guard(ex)) toast(ex.message, 'error'); }
        finally { A.busy = false; }
    }

    function askDelete(d, trigger) {
        A.deleting = d;
        $('#ad-confirm-text').innerHTML = 'Permintaan <strong>' + esc(d.code) + '</strong> (' + esc(d.name) + ') akan dihapus permanen dari Live Demand Board dan tidak dapat dikembalikan. Gunakan tombol Tutup jika hanya ingin menandai terpenuhi.';
        Modal.open($('#ad-confirm-modal'), trigger);
    }

    async function confirmDelete() {
        const d = A.deleting;
        if (!d || A.busy) return;
        A.busy = true;
        const btn = $('#ad-confirm-ok'); btn.disabled = true;
        try {
            await Store.remove(d.id);
            Modal.close($('#ad-confirm-modal'));
            toast(d.code + ' dihapus.');
            await loadAdmin();
        } catch (ex) { if (!guard(ex)) toast(ex.message, 'error'); }
        finally { A.busy = false; btn.disabled = false; A.deleting = null; }
    }

    function mountAdmin() {
        A.q = ''; A.tab = 'all'; A.editing = null; A.deleting = null; A.busy = false;
        // Jangan diindeks mesin pencari
        robotsMeta = document.createElement('meta');
        robotsMeta.name = 'robots'; robotsMeta.content = 'noindex, nofollow';
        document.head.appendChild(robotsMeta);

        setIcon('#ad-login-ico', 'lock');
        setIcon('#ad-search-ico', 'search');
        $$('[data-modal-close].tr-icon-btn').forEach(function (b) { b.innerHTML = icon('close'); });
        $('#ad-add').innerHTML = icon('plus') + 'Tambah Permintaan';
        $('#ad-logout').innerHTML = icon('logout') + 'Keluar';

        $('#ad-user-label').textContent = Auth.label;
        $('#ad-user').type = Auth.inputType;
        $('#ad-login-mode').innerHTML = modeNote(true);

        // Opsi select dari konstanta domain (satu sumber kebenaran)
        fillSelect(F('category'), CATEGORIES.map(function (c) { return { value: c.key, label: c.label }; }), 'srf');
        fillSelect(F('status'), ['open', 'urgent', 'closed'].map(function (k) { return { value: k, label: STATUS[k].admin }; }), 'open');
        fillSelect(F('unit'), UNITS.map(function (u) { return { value: u, label: u }; }), UNITS[0]);
        fillSelect(F('term'), TERMS.map(function (t) { return { value: t, label: t }; }), TERMS[0]);
        fillSelect(F('price-unit'), PRICE_UNITS.map(function (p) { return { value: p.key, label: p.label }; }), 'Rp/kg');

        Modal.bind($('#ad-form-modal'));
        Modal.bind($('#ad-confirm-modal'));

        on($('#ad-login-form'), 'submit', submitLogin);
        on($('#ad-logout'), 'click', function () { Auth.logout(); showAdminView(false); toast('Anda telah keluar.'); });
        on($('#ad-add'), 'click', function (e) { openDemandForm(null, e.currentTarget); });
        on($('#ad-form'), 'submit', submitDemand);
        on($('#ad-confirm-ok'), 'click', confirmDelete);
        on($('#ad-q'), 'input', debounce(function (e) { A.q = e.target.value; renderAdminRows(); }, 120));
        on($('#ad-tabs'), 'click', function (e) {
            const b = e.target.closest('[data-tab]');
            if (!b) return;
            A.tab = b.getAttribute('data-tab'); renderAdminTabs(); renderAdminRows();
        });
        on($('#ad-rows'), 'click', function (e) {
            const b = e.target.closest('[data-act]');
            if (!b) return;
            const d = A.all.find(function (x) { return String(x.id) === b.getAttribute('data-id'); });
            if (!d) return;
            if (!Auth.isLoggedIn()) { forceLogout('Sesi berakhir. Silakan masuk kembali.'); return; }
            const act = b.getAttribute('data-act');
            if (act === 'edit') openDemandForm(d, b);
            else if (act === 'delete') askDelete(d, b);
            else if (act === 'toggle') toggleDemand(d, b);
        });
        on($('#ad-mode-note'), 'click', async function (e) {
            if (!e.target.closest('#ad-reset-demo')) return;
            try { await Store.reset(); toast('Data contoh dipulihkan.'); await loadAdmin(); } catch (ex) { toast(ex.message, 'error'); }
        });

        showAdminView(false);
        if (Auth.isLoggedIn()) enterAdmin();
    }

    /* ======================================================================
       11. MOUNT / UNMOUNT (dipanggil oleh utils/main.js)
       ====================================================================== */
    function unmount() {
        cleanups.forEach(function (fn) { try { fn(); } catch (e) { /* abaikan */ } });
        cleanups = [];
        document.body.classList.remove('tr-lock');
        if (toastEl) { toastEl.remove(); toastEl = null; }
        if (robotsMeta) { robotsMeta.remove(); robotsMeta = null; }
        P.token++; P.loaded = false; P.current = null;
    }

    function mount(route) {
        unmount();
        if (route !== 'open_trading' && route !== 'admin_trading') return;
        on(document, 'keydown', onKeydown);
        try {
            if (route === 'open_trading') mountPublic(); else mountAdmin();
        } catch (e) {
            console.error('MESTrading mount error:', e);
        }
    }

    global.MESTrading = {
        mount: mount,
        unmount: unmount,
        mode: IS_CLOUD ? 'cloud' : 'local',
        hash: function (password) { return sha256Hex(CFG.local.salt + ':' + password); }
    };
})(window);
