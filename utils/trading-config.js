/**
 * PT MIRAI ENERGY SUPPLY - KONFIGURASI MODUL OPEN TRADING
 * ---------------------------------------------------------------------------
 * MODE PENYIMPANAN
 *   1) Cloud (disarankan): isi `supabase.url` dan `supabase.anonKey`.
 *      Jalankan supabase/schema.sql sekali di SQL Editor Supabase, lalu buat
 *      satu user admin (Authentication > Users) dan matikan pendaftaran publik.
 *      Anon key memang publik; keamanan data dijaga oleh Row Level Security.
 *   2) Lokal (otomatis jika kunci kosong): data di localStorage browser +
 *      seed data. Hanya untuk uji coba. Login admin pada mode ini hanyalah
 *      pembatas antarmuka, BUKAN keamanan sungguhan.
 *
 * GANTI PASSWORD ADMIN MODE LOKAL
 *   Buka Console browser pada situs ini lalu jalankan:
 *     await MESTrading.hash('password-baru')
 *   Tempel hasilnya ke `local.passwordHash`.
 *   Kredensial awal (hanya demo): admin / MES-Admin-2026!
 */
window.MES_TRADING_CONFIG = {
    supabase: {
        url: "",        // contoh: "https://abcdefghijkl.supabase.co"
        anonKey: "",    // contoh: "eyJhbGciOi..." (anon / public key)
        table: "demands"
    },

    // WhatsApp resmi MES untuk penawaran pasokan (format internasional tanpa +)
    whatsappNumber: "6282289479025",
    whatsappDisplay: "+62 822-8947-9025",

    // Interval penyegaran otomatis halaman publik (detik). 0 = nonaktif.
    refreshSeconds: 60,

    local: {
        storageKey: "mes_trading_demands_v1",
        username: "admin",
        salt: "mes-trading-2026",
        passwordHash: "289cbf253cb5dcc70e26f432ba9bb2158e76657aa84e674fbb654d99e33c2be4",
        sessionMinutes: 60
    }
};
