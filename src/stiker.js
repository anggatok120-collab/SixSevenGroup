// /stiker: video/foto → stiker WhatsApp (WebP 512×512). Suara video ikut menempel di stiker
// (stiker bersuara, lihat stikersuara.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// Video TIDAK dipotong dan TIDAK di-crop: seluruh durasi dipakai, gambar diperkecil dengan latar transparan.
// Yang dibatasi hanya batas WhatsApp sendiri: file stiker animasi ≤ 500 KB, suara stiker ≤ 1 MB.
const MAKS_STIKER = 500 * 1024;          // batas aman stiker animasi WhatsApp
const MAKS_AUDIO = 1000000;              // MAX_STICKER_AUDIO_BYTES di WhatsApp Web
const MAKS_MASUK = 100 * 1024 * 1024;    // batas video WhatsApp biasa; menjaga VPS
const DETIK = 30;                        // dipakai kalau durasi tidak terbaca
// Ukuran stiker ditentukan jumlah frame: video panjang memakai fps lebih rendah (tetap utuh, sinkron dengan suara).
const TAHAP = [{ frame: 90, q: 50, sisi: 512 }, { frame: 70, q: 35, sisi: 512 }, { frame: 60, q: 30, sisi: 448 }, { frame: 45, q: 20, sisi: 384 }, { frame: 30, q: 15, sisi: 320 }];

const ffmpeg = (args, timeout = 120000) => new Promise((resolve, reject) => {
  execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout: Math.round(timeout), maxBuffer: 4 * 1024 * 1024 }, (err, _out, stderr) => {
    if (err) reject(new Error(err.code === 'ENOENT' ? 'ffmpeg belum terpasang di server' : (stderr || err.message).trim().split('\n').pop()));
    else resolve();
  });
});

/** Durasi file media dalam detik (pecahan), null kalau tidak terbaca. */
const durasiAsli = (file) => new Promise((resolve) => {
  execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 15000 }, (err, out) => {
    const d = Number(String(out).trim()); resolve(err || !(d > 0) ? null : d);
  });
});
/** Durasi untuk field `seconds` (dibulatkan, minimal 1). */
const durasi = async (file) => { const d = await durasiAsli(file); return d ? Math.max(1, Math.round(d)) : DETIK; };
/** Bitrate Opus supaya seluruh suara muat di batas 1 MB WhatsApp (6–48 kbps). */
const bitrateSuara = (detik) => Math.max(6000, Math.min(48000, Math.floor((MAKS_AUDIO * 8 * 0.9) / Math.max(1, detik) / 1000) * 1000));

// Kotak 512×512 transparan, isi diperkecil tanpa dipotong (rasio tetap).
const kotak = (sisi) => `scale=${sisi}:${sisi}:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba`;

/**
 * Buat stiker dari file video/foto. Hasil: { webp: Buffer, ogg: Buffer|null, animasi: boolean }.
 * ogg null kalau video tidak punya suara (atau input berupa foto).
 */
async function buatStiker(file, { video = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stiker-'));
  const panjang = video ? (await durasiAsli(file)) || DETIK : 0;
  const waktu = Math.round(120000 + panjang * 3000); // video panjang butuh waktu lebih lama
  try {
    const webp = path.join(dir, 'out.webp');
    let hasil = null;
    if (!video) {
      await ffmpeg(['-i', file, '-vf', kotak(512), '-frames:v', '1', '-c:v', 'libwebp', '-q:v', '80', webp]);
      hasil = fs.readFileSync(webp);
    } else {
      for (const t of TAHAP) {
        const fps = Math.min(12, t.frame / panjang).toFixed(3); // seluruh video dibagi rata ke `frame` gambar
        await ffmpeg(['-i', file, '-vf', `fps=${fps},${kotak(t.sisi)}`, '-an', '-c:v', 'libwebp_anim',
          '-loop', '0', '-q:v', String(t.q), '-compression_level', '3', webp], waktu); // level 6 ±15× lebih lambat, ukuran hampir sama
        hasil = fs.readFileSync(webp);
        if (hasil.length <= MAKS_STIKER) break;
      }
      if (hasil.length > MAKS_STIKER) throw new Error('gambar videonya terlalu ramai untuk batas ukuran stiker WhatsApp (500 KB)');
    }
    let ogg = null; let detikSuara = 0; let suaraTerpotong = false;
    if (video) {
      const out = path.join(dir, 'suara.ogg');
      // Tanpa stream audio, ffmpeg gagal dengan "does not contain any stream" → video bisu, tidak ada voice note.
      const opus = (br, potong) => ffmpeg([...(potong ? ['-t', String(potong)] : []), '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', String(br), out], waktu).then(() => fs.readFileSync(out));
      try {
        // Bitrate turun bertahap sampai seluruh suara muat ≤ 1 MB (Opus VBR bisa sedikit melebihi target).
        for (let br = bitrateSuara(panjang); ; br = Math.max(6000, Math.floor(br * 0.75))) {
          ogg = await opus(br);
          if (ogg.length <= MAKS_AUDIO || br === 6000) break;
        }
      } catch { ogg = null; }
      if (ogg && ogg.length > MAKS_AUDIO) { // > ±20 menit: bahkan 6 kbps melebihi batas 1 MB WhatsApp → potong di batas itu
        ogg = await opus(6000, Math.floor((MAKS_AUDIO * 8 * 0.85) / 6000)); suaraTerpotong = true;
      }
      if (ogg && ogg.length < 1000) ogg = null; // sisa header saja: tidak ada suara
      if (ogg) detikSuara = await durasi(out);
    }
    return { webp: hasil, ogg, detikSuara, animasi: video, detikVideo: Math.round(panjang), suaraTerpotong };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Satu antrean untuk semua pembuatan stiker (WhatsApp & web): VPS hanya memproses satu video sekaligus.
let rantai = Promise.resolve(); let menunggu = 0;
/** Jalankan `fn` setelah pekerjaan stiker sebelumnya selesai. */
function antre(fn) {
  menunggu++;
  const p = rantai.then(fn);
  rantai = p.catch(() => {});
  return p.finally(() => { menunggu--; });
}
/** Jumlah pekerjaan stiker yang sedang diproses/menunggu. */
const jumlahAntre = () => menunggu;

/** Batas pemakaian per orang: maks `n` stiker per jam. */
function pembatas(n = 5, jendela = 3600000) {
  const riwayat = new Map();
  return (siapa, now = Date.now()) => {
    const t = (riwayat.get(siapa) || []).filter((x) => now - x < jendela);
    if (t.length >= n) { riwayat.set(siapa, t); return Math.ceil((jendela - (now - t[0])) / 60000); } // menit sampai bisa lagi
    t.push(now); riwayat.set(siapa, t); return 0;
  };
}

/** Ambil media (video/foto/GIF) dari pesan itu sendiri atau dari pesan yang dibalas. */
function cariMedia(message) {
  const ctx = message?.extendedTextMessage?.contextInfo || message?.videoMessage?.contextInfo || message?.imageMessage?.contextInfo;
  for (const [msg, dariBalasan] of [[message, false], [ctx?.quotedMessage, true]]) {
    if (!msg) continue;
    if (msg.videoMessage) return { jenis: 'videoMessage', isi: msg.videoMessage, video: true, dariBalasan, ctx };
    if (msg.imageMessage) return { jenis: 'imageMessage', isi: msg.imageMessage, video: false, dariBalasan, ctx };
  }
  return null;
}

module.exports = { buatStiker, antre, jumlahAntre, pembatas, cariMedia, bitrateSuara, DETIK, MAKS_MASUK, MAKS_AUDIO };
