// Status sesi WhatsApp dari creds Baileys.
// Catatan: creds.registered TIDAK pernah diisi Baileys untuk penautan QR/kode (selalu false), jadi tidak dipakai.

/** Sudah tertaut: creds.account hanya terisi setelah penautan berhasil (pair-success). */
const sudahTertaut = (creds) => !!creds?.account;

/** Sesi rusak: sudah tertaut tapi identitasnya tertimpa permintaan kode tautan (id tanpa nomor perangkat ":NN"). */
const sesiRusak = (creds) => sudahTertaut(creds) && !String(creds?.me?.id || '').includes(':');

module.exports = { sudahTertaut, sesiRusak };
