require('dotenv').config();
const path = require('path');
const fs = require('fs');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const {
  default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, proto, getAggregateVotesInPollMessage, makeCacheableSignalKeyStore, Browsers, fetchLatestWaWebVersion, downloadMediaMessage,
} = require('@whiskeysockets/baileys');

const { openDb } = require('./db');
const { loadConfig } = require('./config');
const { handle, handleBalasan } = require('./commands');
const { kirimPush, dariPesanWa } = require('./push');
const { dueReminders } = require('./reminders');
const { createWeb } = require('./web');
const { startAutoBackup } = require('./backup');
const { getSettings } = require('./settings');
const { isLoginRequest, senderNumbers, createLoginToken, loginReply } = require('./walogin');
const { ymd } = require('./jadwal');
const { buatLaporan } = require('./laporan');
const { qrSvg } = require('./qrsvg');
const { sudahTertaut, sesiRusak } = require('./sesi');
const { buatStiker, antre, jumlahAntre, pembatas, cariMedia, suaraDetikDari, pengaturanStiker, MAKS_MASUK } = require('./stiker');
const { kirimStikerBersuara } = require('./stikersuara'); // juga memperluas encode/decode StickerMessage (field audio)
const os = require('os');
const { grupTujuan, simpanGrup, kirimKeSemua, gabungHasilPolling } = require('./grup');
const { parseLocal } = require('./time');

// Catatan peringatan/error terakhir, ditampilkan di menu Status Bot (supaya tidak perlu SSH untuk cek masalah).
const catatanBot = [];
const log = pino({
  level: process.env.LOG_LEVEL || 'info',
  hooks: {
    logMethod(args, method, level) {
      if (level >= 40) {
        const a = args.find((x) => typeof x === 'string') || '';
        const o = args.find((x) => x && typeof x === 'object');
        const err = o?.err?.message || o?.message || '';
        catatanBot.unshift({ at: Date.now(), level: level >= 50 ? 'error' : 'warn', pesan: `${a}${err ? `: ${err}` : ''}`.slice(0, 300) || 'peringatan' });
        catatanBot.length = Math.min(catatanBot.length, 30);
      }
      return method.apply(this, args);
    },
  },
});
const cfg = loadConfig();

// Pemulihan backup dari web: file disiapkan sebelum restart, ditukar di sini sebelum database dibuka.
const DB_FILE = path.join(__dirname, '..', 'data', 'kuliah.db');
const RESTORE_FILE = `${DB_FILE}.restore`;
if (fs.existsSync(RESTORE_FILE)) {
  for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(DB_FILE + ext)) fs.renameSync(DB_FILE + ext, `${DB_FILE}.sebelum-restore${ext}`);
  fs.renameSync(RESTORE_FILE, DB_FILE);
  log.warn('Database dipulihkan dari backup');
}
const db = openDb(DB_FILE);
let sock = null;
let ticker = null;
let waConnected = false;
let waSejak = null;
// Tautkan ulang lewat web: nomor bot untuk kode tautan, kode terakhir, dan status logout.
let tautanNomor = null; let kodeTautan = null; let waLogout = false;
let tautanMode = null; let qrTautan = null; // tautkan lewat web: 'kode' (8 huruf) atau 'qr'
let grupNama = {}; // jid -> nama grup

const textOf = (m) => m.message?.conversation
  || m.message?.extendedTextMessage?.text
  || m.message?.imageMessage?.caption
  || m.message?.videoMessage?.caption
  || '';

const digits = (jid = '') => jid.split('@')[0].split(':')[0];

async function isAdmin(m) {
  const chat = m.key.remoteJid;
  const sender = m.key.participant || chat;
  const candidates = [sender, m.key.participantPn, m.key.participantAlt, m.key.senderPn].filter(Boolean);
  if (candidates.some((j) => cfg.admins.includes(digits(j))) || nomorPengirim(m.key).some((n) => cfg.admins.includes(n))) return true;
  if (chat.endsWith('@g.us')) {
    try {
      const meta = await sock.groupMetadata(chat);
      return meta.participants.some((p) => candidates.includes(p.id) && p.admin);
    } catch { /* abaikan */ }
  }
  return false;
}

const jeda = (ms) => new Promise((r) => setTimeout(r, ms));
let ticking = false;
let gagalBeruntun = 0;
let pesanTerakhir = null;
// Grup tujuan (bisa beberapa): diatur dari WA (/pakaigrup, /tambahgrup, /hapusgrup) atau web. GROUP_JID jadi cadangan.
const grupJids = () => grupTujuan(db, cfg.groupJid);
const grupJid = () => grupJids()[0] || null;
const JEDA_GRUP = 800; // ms antar grup
// Tujuan pesan bot: 'grup' (normal) atau 'pribadi' (semua pesan otomatis dialihkan ke satu nomor).
const tujuanSetel = () => db.getSetting('tujuan') || { mode: 'grup', nomor: null };
const nomorPribadi = () => { const t = tujuanSetel(); return t.mode === 'pribadi' && t.nomor ? t.nomor : null; };
/** Tujuan pesan yang seharusnya ke grup: semua grup tujuan, atau satu nomor pribadi (mode pribadi). */
function tujuanGrup() {
  const n = nomorPribadi(); if (n) return [jidDari(n)];
  const g = grupJids();
  if (!g.length) throw new Error('grup tujuan belum diatur');
  return g;
}
/** Kirim ke semua tujuan grup. Gagal semua → error; gagal sebagian → dicatat, tidak error. */
async function kirimGrup(isi, { kunci = null, mode = 'pesan' } = {}) {
  const h = await kirimKeSemua(tujuanGrup(), (jid) => denganBatas(sock.sendMessage(jid, isi)), { db: kunci ? db : null, kunci, jeda: JEDA_GRUP });
  for (const g of h.gagal) { db.addLog(mode, 'gagal', `${namaGrup(g.jid)}: ${g.err.message}`); log.error({ err: g.err, jid: g.jid }, 'gagal kirim ke salah satu grup'); }
  if (!h.terkirim.length) throw h.gagal[0]?.err || new Error('tidak ada tujuan');
  return h;
}
const namaGrup = (jid) => grupNama[jid] || jid;
function perbaruiNamaGrup() {
  if (!sock) return;
  for (const jid of grupJids()) if (!grupNama[jid]) sock.groupMetadata(jid).then((m) => { grupNama[jid] = m.subject; }).catch(() => {});
}
let putusSejak = Date.now(); // dihitung sejak program menyala sampai sambungan pertama terbuka
const UPLOAD_DIR = path.join(__dirname, '..', 'data', 'uploads');
const terakhirKabar = {};
const jidDari = (nomor) => (String(nomor).includes('@') ? String(nomor) : `${String(nomor).replace(/\D/g, '')}@s.whatsapp.net`);

/** Kirim peringatan ke admin (akun admin yang punya nomor WA + ADMIN_NUMBERS), maks. sekali per jam per jenis. */
async function kabariAdmin(text, jenis) {
  if (!sock || !waConnected) return;
  if (terakhirKabar[jenis] && Date.now() - terakhirKabar[jenis] < 3600000) return;
  terakhirKabar[jenis] = Date.now();
  const nomor = new Set([...cfg.admins, ...db.adminWa().map((a) => a.wa)].filter(Boolean));
  for (const n of nomor) { try { await sock.sendMessage(jidDari(n), { text }); await jeda(1000); } catch { /* abaikan */ } }
}

// Simpan pesan polling yang dikirim, supaya suara yang masuk bisa dibaca (dienkripsi WhatsApp).
function pesanPolling(key) {
  if (!key?.id) return undefined;
  const pp = db.pollPesan(key.id); // polling yang dikirim ke beberapa grup: pesan per grup
  const msg = pp?.msg || db.pollingByMsgId(key.id)?.msg;
  return msg ? proto.Message.decode(Buffer.from(msg, 'base64')) : undefined;
}
// Semua pesan yang dikirim bot disimpan 7 hari. Kalau HP penerima gagal membuka pesan
// ("Menunggu pesan ini"), WhatsApp meminta bot mengirim ulang; tanpa salinan ini pesannya tertahan selamanya.
function simpanKeluar(sent) {
  try { if (sent?.key?.id && sent.message) db.simpanPesanKeluar(sent.key.id, Buffer.from(proto.Message.encode(sent.message).finish()).toString('base64')); }
  catch (err) { log.warn({ err }, 'gagal menyimpan salinan pesan keluar'); }
}
function ambilPesan(key) {
  const p = pesanPolling(key); if (p) return p;
  const m = key?.id && db.pesanKeluar(key.id);
  if (m) { log.info({ id: key.id }, 'kirim ulang pesan atas permintaan penerima'); return proto.Message.decode(Buffer.from(m, 'base64')); }
  return undefined;
}
// Sesi enkripsi per nomor bisa rusak di satu perangkat (mis. di HP pesan bot selalu "Menunggu pesan ini",
// di WA laptop normal). Hapus sesi nomor itu supaya bot membuat sesi baru saat mengirim pesan berikutnya.
const AUTH_DIR = path.join(__dirname, '..', 'auth');
// Akun WhatsApp yang sudah pindah ke ID samaran (@lid): catat pasangan lid -> nomor setiap kali WhatsApp
// menyebut keduanya, supaya pesan berikutnya yang hanya membawa @lid tetap dikenali (login, /kumpul, dll.).
function pelajariLid(lid, pn) {
  if (!String(lid).endsWith('@lid') || !String(pn).endsWith('@s.whatsapp.net')) return;
  try { db.simpanLid(digits(lid), digits(pn)); } catch (err) { log.warn({ err }, 'gagal menyimpan pasangan lid'); }
}
// Balas chat @lid ke nomor HP-nya: Baileys 6.7 gagal kirim ke @lid kalau creds.me.lid kosong (terjadi setelah tautkan ulang).
function tujuanBalas(key) {
  const chat = key.remoteJid || '';
  if (!chat.endsWith('@lid')) return chat;
  const pn = nomorPengirim(key)[0];
  return pn ? jidDari(pn) : chat;
}
function nomorPengirim(key) {
  pelajariLid(key.remoteJid, key.senderPn); pelajariLid(key.participant, key.participantPn);
  pelajariLid(key.remoteJid, key.remoteJidAlt); pelajariLid(key.participant, key.participantAlt);
  return senderNumbers(key, db.pnDariLid);
}
let authKeys = null;
async function resetSesi(users) {
  if (!authKeys) throw new Error('bot belum siap');
  const awal = users.map((u) => String(u).split('@')[0].split(':')[0].replace(/\D/g, '')).filter((u) => u.length >= 6);
  const daftar = [...new Set([...awal, ...awal.flatMap((u) => db.lidDariPn(u))])]; // nomor HP + ID samaran (@lid) miliknya
  let files = []; try { files = fs.readdirSync(AUTH_DIR); } catch { /* abaikan */ }
  const ids = files.filter((f) => f.endsWith('.json') && daftar.some((u) => f.startsWith(`session-${u}.`) || f.startsWith(`session-${u}_`))).map((f) => f.slice('session-'.length, -'.json'.length));
  if (ids.length) await authKeys.set({ session: Object.fromEntries(ids.map((id) => [id, null])) });
  log.info({ users: daftar, sesi: ids.length }, 'sesi enkripsi direset');
  return ids.length;
}
const PERBAIKI_SESI = /^\s*[/!.](perbaikisesi|resetsesi|perbaiki)\s*$/i;

// ---- /stiker: video/foto → stiker (suara video menempel di stiker). Semua anggota, grup & pribadi ----
const PERINTAH_STIKER = /^\s*[/!.](stiker|sticker|stik)\b/i;
const batasStiker = pembatas(5); // 5 stiker per orang per jam (menjaga VPS & nomor bot)

/** Kirim hasil stiker ke satu chat: stiker bersuara (satu pesan); cadangan stiker + voice note. */
async function kirimHasilStiker(ke, r, quoted) {
  let bersuara = false;
  if (r.ogg) {
    try { simpanKeluar(await kirimStikerBersuara(sock, ke, r, { quoted })); bersuara = true; }
    catch (err) { log.warn({ err }, 'stiker bersuara gagal, kirim stiker + voice note'); }
  }
  if (!bersuara) {
    await sock.sendMessage(ke, { sticker: r.webp, isAnimated: r.animasi, width: r.sisi || 512, height: r.sisi || 512 }, quoted ? { quoted } : undefined); // tanpa isAnimated, WA menampilkan frame pertama saja
    if (r.ogg) await sock.sendMessage(ke, { audio: r.ogg, mimetype: 'audio/ogg; codecs=opus', ptt: true });
  }
  // Stiker dibatasi WhatsApp ±1 MB (pasti terkompres): susulkan video aslinya, tanpa dikompres ulang.
  if (r.videoAsli) await sock.sendMessage(ke, { video: r.videoAsli, mimetype: 'video/mp4', caption: '🎬 Video asli (kualitas penuh)' }, quoted ? { quoted } : undefined);
  return bersuara;
}
/** Catatan untuk riwayat Status Bot & laporan harian. */
const catatStiker = (status, r, asal, err) => db.addLog('stiker', status, status === 'terkirim'
  ? `${asal} · ${r.animasi ? `video ${r.detikVideo} dtk` : 'foto'}${r.ogg ? ` · suara ${r.detikSuara} dtk${r.menempel === false ? ' (voice note terpisah)' : ''}` : ''} · ${Math.round(r.webp.length / 1024)} KB`
  : `${asal}: ${err?.message || 'gagal'}`);

async function prosesStiker(m) {
  const ke = tujuanBalas(m.key);
  const balas = (text) => sock.sendMessage(ke, { text }, { quoted: m });
  const reaksi = (text) => sock.sendMessage(m.key.remoteJid, { react: { text, key: m.key } }).catch(() => {}); // pengingat proses di pesan pengirim
  const media = cariMedia(m.message);
  if (!media) return balas(`🎞️ *Buat stiker*\nKirim video/foto dengan caption */stiker*, atau balas video/foto dengan */stiker*.\n\nStiker berisi awal video dengan suaranya (${String(suaraDetikDari(db)).replace('.', ',')} detik pertama, batas WhatsApp; ketuk ikon speaker untuk memutar), lalu video aslinya dikirim utuh dengan kualitas penuh.`);
  if (Number(media.isi.fileLength || 0) > MAKS_MASUK) return balas('❌ File terlalu besar (maks. 100 MB, batas video WhatsApp).');
  const siapa = nomorPengirim(m.key)[0] || m.key.participant || m.key.remoteJid;
  const tunggu = batasStiker(siapa);
  if (tunggu) return balas(`⏳ Batas 5 stiker per jam. Coba lagi ${tunggu} menit lagi.`);
  const posisi = jumlahAntre(); // pekerjaan stiker lain (WA/web) di depannya
  await reaksi('⏳');
  if (posisi > 0) await balas(`⏳ Stikermu sedang mengantre (ke-${posisi + 1}). Tunggu sebentar ya.`).catch(() => {});
  const kerja = antre(async () => {
    const pesan = media.dariBalasan
      ? { key: { remoteJid: m.key.remoteJid, id: media.ctx.stanzaId, participant: media.ctx.participant, fromMe: false }, message: { [media.jenis]: media.isi } }
      : m;
    const buf = await downloadMediaMessage(pesan, 'buffer', {}, { logger: log, reuploadRequest: sock.updateMediaMessage });
    const file = path.join(os.tmpdir(), `stiker-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    fs.writeFileSync(file, buf);
    try {
      if (media.video && Number(media.isi.seconds || 0) > 30) await reaksi('🎬'); // video panjang: tanda masih diproses
      const r = await buatStiker(file, { video: media.video, ...pengaturanStiker(db) });
      if (media.video) r.videoAsli = buf; // video WA selalu mp4
      r.menempel = await kirimHasilStiker(ke, r, m);
      catatStiker('terkirim', r, diGrupJid(m.key.remoteJid) ? 'grup' : 'pribadi');
      log.info({ animasi: r.animasi, suara: !!r.ogg, menempel: r.menempel, kb: Math.round(r.webp.length / 1024) }, 'stiker dibuat');
    } finally { fs.rmSync(file, { force: true }); }
  });
  try { await kerja; await reaksi('✅'); }
  catch (err) {
    log.warn({ err }, 'gagal membuat stiker'); catatStiker('gagal', null, 'WA', err);
    await reaksi('❌'); await balas(`❌ Gagal membuat stiker: ${err.message}`).catch(() => {});
  }
}
const diGrupJid = (jid) => String(jid || '').endsWith('@g.us');

// Hitungan percobaan kirim ulang per pesan (supaya tidak berulang tanpa batas).
const retryCache = (() => { const m = new Map(); return { get: (k) => m.get(k), set: (k, v) => { if (m.size > 5000) m.clear(); m.set(k, v); }, del: (k) => m.delete(k), flushAll: () => m.clear() }; })();

// Batas waktu kirim: pengiriman yang menggantung tidak boleh mengunci penjadwal.
const denganBatas = (p, ms = 45000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`tidak ada respons WhatsApp dalam ${ms / 1000} detik`)), ms))]);
let tickTerakhir = null; let tickInfo = 'belum berjalan';

async function tick() {
  if (!sock) { tickInfo = 'bot belum siap'; return; }
  if (!waConnected) { tickInfo = 'menunggu WhatsApp tersambung'; tickTerakhir = Date.now(); return; }
  if (ticking) return;
  ticking = true; tickTerakhir = Date.now(); tickInfo = 'berjalan normal';
  try {
    for (const r of dueReminders(db, getSettings(db, cfg))) {
      // r.to = chat pribadi anggota. Mode pribadi: semuanya dialihkan ke nomor pribadi admin.
      const alih = nomorPribadi();
      if (!alih && !r.to && !grupJids().length) continue;
      if (alih && r.to) r.text = `_(salinan pengingat untuk ${db.akunById(r.akunId)?.nama || 'anggota'})_\n${r.text}`;
      try {
        const gambar = r.gambar && path.join(UPLOAD_DIR, path.basename(r.gambar));
        const isi = gambar && fs.existsSync(gambar) ? { image: fs.readFileSync(gambar), caption: r.text } : { text: r.text };
        if (alih || r.to) await denganBatas(sock.sendMessage(alih ? jidDari(alih) : r.to, isi));
        else await kirimGrup(isi, { kunci: r.key, mode: r.mode }); // semua grup; gagal semua → dicoba lagi tanpa dobel ke grup yang sudah
        db.tandaiTerkirim(r.key);
        if (r.pengumumanId) db.setPengumumanStatus(r.pengumumanId, 'terkirim');
        // Notifikasi push: pesan grup ke semua perangkat, pesan pribadi hanya ke pemiliknya.
        const n = dariPesanWa(r.text);
        kirimPush(db, { ...n, akunIds: r.akunId ? [r.akunId] : null, url: r.mode === 'tugas' || r.mode === 'pribadi' ? '/#tugas' : '/#dashboard', tag: r.key }).catch(() => {});
        gagalBeruntun = 0;
        db.addLog(r.mode, 'terkirim', (r.to ? `ke +${digits(r.to)}: ` : '') + r.text.split('\n')[0].replace(/[*_]/g, '').slice(0, 120));
        log.info({ key: r.key }, 'pengingat terkirim');
      } catch (err) {
        db.addLog(r.mode, 'gagal', `${r.key}: ${err.message}`);
        log.error({ err, key: r.key }, 'gagal kirim pengingat');
        if (++gagalBeruntun >= 3) kabariAdmin(`⚠️ *Bot gagal mengirim ${gagalBeruntun} pesan berturut-turut.*\nError terakhir: ${err.message}\nCek menu Status Bot di web.`, 'gagal');
      }
      // Jeda antar chat pribadi supaya nomor bot tidak dianggap spam oleh WhatsApp.
      if (r.to) await jeda(1500 + Math.random() * 1500);
    }
    await laporanTerjadwal();
    const now = Date.now();
    db.bersihkanTerkirim(now - 30 * 86400000);
    db.bersihkanPesanKeluar(now - 7 * 86400000);
    for (const p of db.pengumumanJatuhTempo(now - 6 * 3600000)) db.setPengumumanStatus(p.id, 'kedaluwarsa', 'Bot tidak terhubung saat jadwal kirim');
    db.bersihkanKelasUbah(ymd(now - 200 * 86400000));
    db.bersihkanSampah(now - 30 * 86400000);
  } finally { ticking = false; }
}

// ---- Laporan server harian: hanya ke nomor admin, tidak ikut jam tenang / mode libur ----
function nomorLaporan() {
  const L = getSettings(db, cfg).laporan;
  return L.nomor || tujuanSetel().nomor || db.adminWa()[0]?.wa || cfg.admins[0] || null;
}
function situsLaporan() {
  const L = getSettings(db, cfg).laporan;
  return L.situs?.length ? L.situs : [process.env.WEB_URL].filter(Boolean);
}
const teksLaporan = () => buatLaporan({ db, bot, situs: situsLaporan(), dbFile: DB_FILE });
async function kirimLaporan() {
  const nomor = nomorLaporan();
  if (!nomor) throw new Error('nomor admin belum diatur (isi di Pengingat → Laporan server)');
  const { text } = await teksLaporan();
  await denganBatas(sock.sendMessage(jidDari(nomor), { text }));
  db.addLog('laporan', 'terkirim', `ke +${nomor}: laporan server harian`);
}
async function laporanTerjadwal() {
  const L = getSettings(db, cfg).laporan; if (!L?.on) return;
  const now = Date.now(); const hari = ymd(now); const at = parseLocal(`${hari} ${L.jam}`);
  const key = `laporan:${hari}`;
  if (now < at || now - at > 6 * 3600000 || db.sudahTerkirim(key)) return;
  db.tandaiTerkirim(key); // tandai dulu supaya tidak dobel walau pengiriman lambat
  try { await kirimLaporan(); log.info('laporan server harian terkirim'); }
  catch (err) { db.addLog('laporan', 'gagal', err.message); log.error({ err }, 'gagal kirim laporan server'); }
}

/** Pindahkan sesi lama ke auth.bak-<waktu> (tidak dihapus, bisa dikembalikan) supaya bot bisa ditautkan dari awal. */
function cadangkanSesi() {
  if (!fs.existsSync(AUTH_DIR)) return null;
  const tujuan = `${AUTH_DIR}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.renameSync(AUTH_DIR, tujuan);
  log.warn({ tujuan: path.basename(tujuan) }, 'sesi WhatsApp lama dicadangkan');
  return tujuan;
}

const VERSI_MIN = [2, 3000, 1056670190]; // versi WA Web yang terbukti diterima (1 Des 2026)

async function start() {
  let { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  if (sesiRusak(state.creds)) { // identitas sesi tertimpa (bug lama: kode tautan diminta saat sudah tertaut) → mulai bersih
    log.error('Sesi WhatsApp rusak (identitas tertimpa). Dicadangkan; bot perlu ditautkan ulang.');
    cadangkanSesi();
    ({ state, saveCreds } = await useMultiFileAuthState(AUTH_DIR));
  }
  // Versi WhatsApp Web langsung dari web.whatsapp.com: versi bawaan Baileys bisa basi dan ditolak WhatsApp (kode 405).
  // Kalau gagal diambil, jangan turun di bawah versi yang terakhir diketahui diterima WhatsApp.
  const web = await fetchLatestWaWebVersion().catch(() => null);
  const cadangan = web?.isLatest ? web.version : (await fetchLatestBaileysVersion().catch(() => ({}))).version || [2, 3000, 0];
  const version = cadangan[2] >= VERSI_MIN[2] ? cadangan : VERSI_MIN;
  log.info({ version: version.join('.') }, 'versi WhatsApp Web');
  const blog = log.child({ module: 'baileys' }, { level: 'warn' });
  authKeys = makeCacheableSignalKeyStore(state.keys, blog);
  const pairNum = tautanMode === 'qr' ? '' : tautanNomor || (process.env.PAIRING_NUMBER || '').replace(/\D/g, '');
  const memasangkan = (!!pairNum || tautanMode === 'qr') && !sudahTertaut(state.creds);
  if (!sudahTertaut(state.creds) && !memasangkan && !process.stdout.isTTY) {
    // Belum tertaut dan tidak ada cara menautkan otomatis: jangan sambung-putus tanpa hasil, tunggu admin di web.
    waLogout = true; sock = null;
    log.warn('Bot belum tertaut ke WhatsApp. Tautkan lewat web: Status Bot > Tautkan ulang WhatsApp bot.');
    return;
  }
  sock = makeWASocket({
    version, logger: blog,
    // Saat menautkan dengan kode: identitas Chrome macOS (Ubuntu sering ditolak), dan tunggu lebih lama
    // supaya sambungan (dan kodenya) tidak berganti setiap ~20 detik.
    ...(memasangkan ? { browser: Browsers.macOS('Chrome'), qrTimeout: 180000 } : {}),
    auth: { creds: state.creds, keys: authKeys },
    msgRetryCounterCache: retryCache,
    getMessage: async (key) => ambilPesan(key),
  });
  const kirimAsli = sock.sendMessage.bind(sock);
  sock.sendMessage = async (jid, isi, opsi) => {
    // Tanpa pratinjau link: lebih cepat dan tidak mengambil halaman luar setiap kirim pesan.
    if (isi && typeof isi.text === 'string' && isi.linkPreview === undefined) isi = { ...isi, linkPreview: null };
    const sent = await kirimAsli(jid, isi, opsi); simpanKeluar(sent); return sent;
  };

  // Hasil polling: setiap ada suara masuk, hitung ulang dan simpan.
  sock.ev.on('messages.update', (updates) => {
    for (const { key, update } of updates) {
      if (!update.pollUpdates) continue;
      const p = db.pollingByMsgId(key.id); const msg = pesanPolling(key);
      if (!p || !msg) continue;
      try {
        const agg = getAggregateVotesInPollMessage({ message: msg, pollUpdates: update.pollUpdates });
        const lama = p.hasil ? JSON.parse(p.hasil) : {};
        const ini = { opsi: agg.map((o) => ({ nama: o.name, suara: o.voters.length })), pemilih: [...new Set(agg.flatMap((o) => o.voters))].length };
        let total = ini;
        if (db.pollPesan(key.id)) { // beberapa grup: simpan hasil grup ini, lalu jumlahkan semua grup
          db.setPollPesanHasil(key.id, ini);
          total = gabungHasilPolling(db.pollPesanSemua(p.id).map((x) => (x.hasil ? JSON.parse(x.hasil) : null)));
        }
        db.setPollingHasil(p.id, { ...lama, ...total, grup: db.pollPesanSemua(p.id).length || 1, at: Date.now() });
      } catch (err) { log.warn({ err }, 'gagal membaca suara polling'); }
    }
  });

  sock.ev.on('creds.update', saveCreds);

  // Alternatif QR: kalau PAIRING_NUMBER diisi, bot minta kode tautan 8 huruf
  // yang dimasukkan di HP bot (WhatsApp > Perangkat tertaut > Tautkan dengan nomor telepon).
  if (memasangkan) {
    const s0 = sock;
    setTimeout(async () => {
      if (s0 !== sock) return; // socket sudah diganti
      try {
        // Kode sama dipakai lagi setelah sambung ulang, supaya kode yang sedang diketik tidak jadi basi.
        const lama = kodeTautan?.nomor === pairNum ? kodeTautan.kode : undefined;
        const code = await sock.requestPairingCode(pairNum, lama);
        kodeTautan = { kode: code, nomor: pairNum, at: Date.now() };
        log.info('kode tautan WhatsApp dibuat (lihat di web: Status Bot)'); // kodenya sengaja tidak ditulis ke log
      } catch (err) { log.error({ err }, 'gagal minta kode tautan'); }
    }, 3000);
  }
  const ini = sock;
  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (ini !== sock) return; // event dari socket lama yang sudah diganti (tautkan ulang)
    if (qr && tautanMode === 'qr') qrTautan = { mode: 'qr', svg: qrSvg(qr), at: Date.now() };
    else if (qr && !pairNum && process.stdout.isTTY) { // QR di terminal hanya saat dijalankan manual, bukan di log pm2
      console.log('Scan QR ini dari WhatsApp > Perangkat tertaut:');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'open') {
      waConnected = true;
      waSejak = Date.now();
      setTimeout(() => tick().catch((err) => log.error({ err }, 'penjadwal gagal')), 5000); // langsung kejar pengingat yang tertunda
      if (putusSejak && Date.now() - putusSejak > 5 * 60000) {
        const menit = Math.round((Date.now() - putusSejak) / 60000);
        setTimeout(() => kabariAdmin(`⚠️ *Bot sempat terputus dari WhatsApp selama ${menit} menit.*\nSekarang sudah tersambung lagi. Pengingat yang jatuh tempo saat terputus lebih dari 10 menit tidak dikirim ulang.`, 'putus'), 5000);
      }
      putusSejak = null; waLogout = false; kodeTautan = null; tautanNomor = null; tautanMode = null; qrTautan = null;
      grupNama = {}; perbaruiNamaGrup();
      log.info('Terhubung ke WhatsApp');
      if (!grupJid()) log.warn('Grup tujuan belum diatur. Admin ketik /pakaigrup di grup kelas, atau pilih di menu Status Bot.');
    }
    if (connection === 'close') {
      waConnected = false;
      if (!putusSejak) putusSejak = Date.now();
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut && !tautanNomor) {
        // Jangan matikan program (web tetap jalan): cadangkan sesi, tunggu admin minta kode tautan di web.
        waLogout = true;
        log.error('Bot logout dari WhatsApp. Tautkan ulang lewat web: Status Bot > Tautkan ulang WhatsApp.');
        try { cadangkanSesi(); } catch (err) { log.error({ err }, 'gagal mencadangkan sesi'); }
        return;
      }
      log.warn({ code }, 'Koneksi putus, menyambung ulang...');
      setTimeout(startSafe, 3000);
    }
  });

  sock.ev.on('chats.phoneNumberShare', ({ lid, jid }) => pelajariLid(lid, jid));
  sock.ev.on('lid-mapping.update', ({ lid, pn }) => pelajariLid(lid, pn)); // nama event di Baileys 7
  const dariKontak = (cs) => { for (const c of cs || []) { pelajariLid(c.lid, c.id); pelajariLid(c.id, c.jid); } };
  sock.ev.on('contacts.upsert', dariKontak); sock.ev.on('contacts.update', dariKontak);

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      pesanTerakhir = Date.now();
      if (!m.message || m.key.fromMe) continue;
      const text = textOf(m);
      // Diagnosis tanpa isi pesan: jenis chat, ada nomor pengirim atau tidak, cocok dengan akun atau tidak.
      { const nomor = nomorPengirim(m.key); log.info({ chat: (m.key.remoteJid || '').split('@')[1], dariLid: /@lid$/.test(m.key.participant || m.key.remoteJid || ''), adaPn: !!(m.key.senderPn || m.key.participantPn), nomor: nomor.length, akun: nomor.some((n) => db.akunByWa(n)), perintah: isLoginRequest(text) ? 'login' : (/^\s*[/!.](\w+)/.exec(text || '') || [])[1]?.slice(0, 15) || null }, 'pesan masuk'); }
      const chat = m.key.remoteJid || '';
      const diGrup = chat.endsWith('@g.us');
      // Di grup hanya /login (kata "masuk" biasa tidak dibalas); di chat pribadi "login" atau "masuk" cukup.
      const pribadi = /@(s\.whatsapp\.net|lid)$/.test(chat);
      if (isLoginRequest(text) && (pribadi || (diGrup && /^\s*[/!.]/.test(text)))) {
        try {
          const reply = diGrup
            ? 'Untuk keamanan, minta link masuk lewat chat pribadi ke nomor bot ini: kirim *login*.'
            : loginReply(createLoginToken(db, nomorPengirim(m.key)), process.env.WEB_URL);
          await sock.sendMessage(tujuanBalas(m.key), { text: reply }, { quoted: m });
        } catch (err) { log.error({ err }, 'gagal memproses permintaan login'); }
        continue;
      }
      // /perbaikisesi dari chat pribadi: reset sesi enkripsi pengirim, lalu kirim pesan uji dengan sesi baru.
      if (pribadi && PERBAIKI_SESI.test(text)) {
        try {
          const n = await resetSesi([chat, m.key.senderPn, m.key.remoteJidAlt, ...nomorPengirim(m.key)].filter(Boolean));
          await sock.sendMessage(tujuanBalas(m.key), { text: `🔄 *Sesi chat diperbarui* (${n} sesi lama dihapus).\n\nKalau pesan ini terbaca di HP, berarti sudah normal. Pesan lama yang tertahan "Menunggu pesan ini" tidak bisa dipulihkan, tapi pesan berikutnya dari bot akan terbaca.` });
        } catch (err) { log.error({ err }, 'gagal reset sesi'); }
        continue;
      }
      // /stiker: diproses di belakang supaya pesan lain tetap dibalas selama stiker dibuat.
      if (PERINTAH_STIKER.test(text)) { prosesStiker(m).catch((err) => log.error({ err }, 'stiker gagal')); continue; }
      // Balas pesan pengingat tugas dengan "udah" → tandai kumpul.
      const ctx = m.message?.extendedTextMessage?.contextInfo;
      const quoted = ctx?.quotedMessage?.conversation || ctx?.quotedMessage?.extendedTextMessage?.text || ctx?.quotedMessage?.imageMessage?.caption;
      if (quoted && !/^[/!.]/.test(text)) {
        try {
          const akun = nomorPengirim(m.key).map((n) => db.akunByWa(n)).find(Boolean) || null;
          const reply = handleBalasan(db, text, quoted, akun);
          if (reply) await sock.sendMessage(tujuanBalas(m.key), { text: reply }, { quoted: m });
        } catch (err) { log.error({ err }, 'gagal memproses balasan'); }
        continue;
      }
      if (!/^[/!.]\w/.test(text)) continue;
      try {
        const akun = nomorPengirim(m.key).map((n) => db.akunByWa(n)).find(Boolean) || null;
        const reply = handle(db, text, { isAdmin: await isAdmin(m), chatJid: m.key.remoteJid, akun, oleh: akun?.nama || m.pushName || 'Anggota' });
        if (reply) await sock.sendMessage(tujuanBalas(m.key), { text: reply }, { quoted: m });
      } catch (err) {
        log.error({ err }, 'gagal memproses perintah');
      }
    }
  });

  if (!ticker) ticker = setInterval(() => tick().catch((err) => { tickInfo = `error: ${err.message}`; log.error({ err }, 'penjadwal gagal'); }), 60 * 1000);
}

// Kalau start() gagal (misal internet VPS putus saat mengambil versi WA), coba lagi, jangan crash.
function startSafe() {
  start().catch((err) => {
    log.error({ err }, 'gagal menyambung ke WhatsApp, coba lagi 10 detik');
    setTimeout(startSafe, 10000);
  });
}

startSafe();
// Pemantau: WhatsApp terputus > 10 menit atau ter-logout → notifikasi push ke admin (lewat web, bukan WA,
// karena WA-nya yang mati). Sekali per kejadian; aktif lagi setelah tersambung.
let alarmPutus = false;
setInterval(() => {
  if (waConnected) { alarmPutus = false; return; }
  const menit = putusSejak ? Math.round((Date.now() - putusSejak) / 60000) : 0;
  if (alarmPutus || (!waLogout && menit < 10)) return;
  alarmPutus = true;
  log.error({ menit, logout: waLogout }, 'WhatsApp terputus terlalu lama, admin diberi tahu');
  const admin = db.akunAll().filter((a) => a.role === 'admin' && a.status === 'aktif').map((a) => a.id);
  kirimPush(db, { akunIds: admin, title: '⚠️ Bot WhatsApp terputus', body: waLogout ? 'Bot ter-logout dari WhatsApp. Buka Status Bot untuk menautkan ulang.' : `Sudah ${menit} menit tidak tersambung ke WhatsApp. Buka Status Bot.`, url: '/#status', tag: 'wa-putus' }).catch(() => {});
}, 60000).unref();
startAutoBackup(db, { at: cfg.backupAt, keep: cfg.backupKeep, log });

const bot = {
  status: () => ({
    wa: waConnected,
    logout: waLogout,
    putusSejak: waConnected ? null : putusSejak,
    tautan: tautanMode === 'qr' ? qrTautan : kodeTautan,
    nomor: sock?.user?.id ? digits(sock.user.id) : null,
    grupJid: grupJid(),
    grupJids: grupJids(),
    tujuan: tujuanSetel(),
    pesanTerakhir,
    penjadwal: { terakhir: tickTerakhir, info: tickInfo },
    catatan: catatanBot.slice(0, 15),
    grupNama: grupJids().map(namaGrup).join(', ') || null,
    sejak: waSejak,
  }),
  send: async (text, { gambar } = {}) => {
    if (!sock || !waConnected) throw new Error('bot belum terhubung ke WhatsApp');
    const h = await kirimGrup(gambar && fs.existsSync(gambar) ? { image: fs.readFileSync(gambar), caption: text } : { text });
    return { terkirim: h.terkirim.length, gagal: h.gagal.map((g) => namaGrup(g.jid)) };
  },
  /** Putus sesi sekarang, cadangkan, lalu minta kode tautan 8 huruf untuk nomor bot. */
  tautkanUlang: async (nomor, mode = 'kode') => {
    tautanMode = mode; tautanNomor = mode === 'qr' ? null : nomor; kodeTautan = null; qrTautan = null;
    const lama = sock; sock = null; waConnected = false;
    try { lama?.end(undefined); } catch { /* abaikan */ }
    cadangkanSesi();
    startSafe();
    const hasil = () => (mode === 'qr' ? qrTautan : kodeTautan);
    for (let i = 0; i < 40 && !hasil(); i++) await jeda(500);
    if (!hasil()) throw new Error(`${mode === 'qr' ? 'QR' : 'Kode'} belum didapat dari WhatsApp, tunggu sebentar lalu muat ulang halaman`);
    return hasil();
  },
  perbaikiSesi: async (nomor) => {
    if (!sock || !waConnected) throw new Error('bot belum terhubung ke WhatsApp');
    const n = await resetSesi([nomor]);
    await sock.sendMessage(jidDari(nomor), { text: `🔄 *Sesi chat diperbarui oleh admin* (${n} sesi lama dihapus).\n\nKalau pesan ini terbaca di HP, berarti sudah normal.` });
    return n;
  },
  /** Kirim stiker hasil web (admin) ke semua grup tujuan atau ke satu nomor. */
  kirimStiker: async (r, { nomor } = {}) => {
    if (!sock || !waConnected) throw new Error('bot belum terhubung ke WhatsApp');
    const tujuan = nomor ? [jidDari(nomor)] : tujuanGrup();
    const h = await kirimKeSemua(tujuan, async (jid) => { r.menempel = await kirimHasilStiker(jid, r); }, { jeda: JEDA_GRUP });
    if (!h.terkirim.length) throw h.gagal[0]?.err || new Error('tidak ada tujuan');
    catatStiker('terkirim', r, `web → ${nomor ? 'pribadi' : `${h.terkirim.length} grup`}`);
    return { terkirim: h.terkirim.length, gagal: h.gagal.map((g) => namaGrup(g.jid)) };
  },
  laporan: async ({ kirim } = {}) => {
    if (!kirim) return { ...(await teksLaporan()), nomor: nomorLaporan(), situs: situsLaporan() };
    if (!sock || !waConnected) throw new Error('bot belum terhubung ke WhatsApp');
    await kirimLaporan(); return { ok: true, nomor: nomorLaporan() };
  },
  sendTo: async (nomor, text) => {
    if (!sock || !waConnected) throw new Error('bot belum terhubung ke WhatsApp');
    await sock.sendMessage(jidDari(nomor), { text });
  },
  daftarGrup: async () => {
    if (!sock || !waConnected) throw new Error('bot belum terhubung ke WhatsApp');
    const g = await sock.groupFetchAllParticipating();
    return Object.values(g).map((x) => ({ jid: x.id, nama: x.subject, anggota: x.participants?.length || 0 })).sort((a, b) => a.nama.localeCompare(b.nama));
  },
  pakaiGrup: async (jid) => bot.aturGrup([jid]),
  aturGrup: async (jids) => {
    const u = simpanGrup(db, jids); perbaruiNamaGrup();
    log.info({ jumlah: u.length }, 'grup tujuan diatur');
    return u;
  },
  sendPoll: async (name, values, ganda) => {
    if (!sock || !waConnected) throw new Error('bot belum terhubung ke WhatsApp');
    const h = await kirimGrup({ poll: { name, values, selectableCount: ganda ? 0 : 1 } }, { mode: 'polling' });
    const pesan = h.terkirim.map(({ jid, sent }) => ({ jid, id: sent.key.id, msg: Buffer.from(proto.Message.encode(sent.message).finish()).toString('base64') }));
    return { ...pesan[0], pesan, gagal: h.gagal.map((g) => namaGrup(g.jid)) };
  },
};

if (process.env.ADMIN_PASSWORD) {
  const port = Number(process.env.WEB_PORT || 3000);
  // Pulihkan backup: salin ke file .restore lalu keluar; pm2 menyalakan ulang dan file ditukar saat start.
  const onRestore = (file) => { fs.copyFileSync(file, RESTORE_FILE); log.warn({ file }, 'restart untuk memulihkan backup'); process.exit(0); };
  createWeb(db, { password: process.env.ADMIN_PASSWORD, secret: process.env.SESSION_SECRET, cfg, bot, uploadDir: UPLOAD_DIR, onRestore })
    .listen(port, '127.0.0.1', () => log.info(`Web jalan di http://127.0.0.1:${port}`));
} else {
  log.warn('ADMIN_PASSWORD kosong, web tidak dijalankan.');
}
