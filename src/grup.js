// Grup tujuan bot: bisa lebih dari satu. Disimpan di pengaturan 'grupJids' (urutan = grup utama dulu).
// 'grupJid' (satu grup, versi lama) dan GROUP_JID di .env tetap dibaca sebagai cadangan.

/** Daftar JID grup tujuan. */
function grupTujuan(db, cadangan = null) {
  const l = db.getSetting('grupJids');
  if (Array.isArray(l) && l.length) return l;
  const satu = db.getSetting('grupJid') || cadangan;
  return satu ? [satu] : [];
}

/** Simpan daftar grup tujuan (tanpa duplikat). 'grupJid' ikut diisi grup pertama untuk kode lama. */
function simpanGrup(db, jids) {
  const u = [...new Set(jids.filter((j) => /^[\d-]+@g\.us$/.test(j)))];
  db.setSetting('grupJids', u);
  db.setSetting('grupJid', u[0] || null);
  return u;
}

/**
 * Kirim ke beberapa chat satu per satu. Dengan `kunci`, tiap tujuan dicatat terpisah (kunci|jid):
 * kalau sebagian gagal, percobaan berikutnya hanya mengirim ke yang belum, tanpa dobel.
 * Hasil: { terkirim: [{ jid, sent }], gagal: [{ jid, err }] }.
 */
async function kirimKeSemua(jids, kirim, { db = null, kunci = null, jeda = 0 } = {}) {
  const hasil = { terkirim: [], gagal: [] };
  for (const [i, jid] of jids.entries()) {
    const sub = kunci && db ? `${kunci}|${jid}` : null;
    if (sub && db.sudahTerkirim(sub)) { hasil.terkirim.push({ jid, lewat: true }); continue; }
    if (i && jeda) await new Promise((r) => setTimeout(r, jeda)); // jeda kecil antar grup supaya tidak dianggap spam
    try { const sent = await kirim(jid); if (sub) db.tandaiTerkirim(sub); hasil.terkirim.push({ jid, sent }); }
    catch (err) { hasil.gagal.push({ jid, err }); }
  }
  return hasil;
}

/** Jumlahkan hasil polling dari beberapa grup: [{ opsi:[{nama,suara}], pemilih }] → satu hasil. */
function gabungHasilPolling(daftar) {
  const suara = new Map(); let pemilih = 0;
  for (const h of daftar.filter(Boolean)) {
    pemilih += h.pemilih || 0;
    for (const o of h.opsi || []) suara.set(o.nama, (suara.get(o.nama) || 0) + o.suara);
  }
  return { opsi: [...suara].map(([nama, n]) => ({ nama, suara: n })), pemilih };
}

module.exports = { grupTujuan, simpanGrup, kirimKeSemua, gabungHasilPolling };
