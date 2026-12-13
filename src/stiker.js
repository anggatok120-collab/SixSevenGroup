// /stiker: video/foto → stiker WhatsApp (WebP 512×512, 8 detik pertama). Suara video ikut menempel di stiker
// (stiker bersuara, lihat stikersuara.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// Setelan awal stiker bersuara: 8 detik pertama video (gambar & suara), maks. 500 KB.
const DETIK = 8;                         // durasi stiker animasi & suaranya
const MAKS_STIKER = 500 * 1024;          // batas ukuran stiker animasi WhatsApp
const MAKS_MASUK = 100 * 1024 * 1024;    // batas video WhatsApp biasa; menjaga VPS
// Percobaan dari kualitas terbaik ke terkecil sampai ukuran stiker muat.
const TAHAP = [{ fps: 12, q: 50, sisi: 512 }, { fps: 10, q: 35, sisi: 512 }, { fps: 8, q: 25, sisi: 384 }, { fps: 6, q: 15, sisi: 320 }];

const ffmpeg = (args, timeout = 60000) => new Promise((resolve, reject) => {
  execFile('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, _out, stderr) => {
    if (err) reject(new Error(err.code === 'ENOENT' ? 'ffmpeg belum terpasang di server' : (stderr || err.message).trim().split('\n').pop()));
    else resolve();
  });
});

/** Durasi file media (detik, dibulatkan, minimal 1). */
const durasi = (file) => new Promise((resolve) => {
  execFile('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 15000 }, (err, out) => {
    const d = Number(String(out).trim()); resolve(err || !(d > 0) ? DETIK : Math.max(1, Math.round(d)));
  });
});

// Kotak 512×512 transparan, isi diperkecil tanpa dipotong (rasio tetap).
const kotak = (sisi) => `scale=${sisi}:${sisi}:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba`;

/**
 * Buat stiker dari file video/foto. Hasil: { webp: Buffer, ogg: Buffer|null, animasi: boolean }.
 * ogg null kalau video tidak punya suara (atau input berupa foto).
 */
async function buatStiker(file, { video = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stiker-'));
  try {
    const webp = path.join(dir, 'out.webp');
    let hasil = null; let detikVideo = 0;
    if (!video) {
      await ffmpeg(['-i', file, '-vf', kotak(512), '-frames:v', '1', '-c:v', 'libwebp', '-q:v', '80', webp]);
      hasil = fs.readFileSync(webp);
    } else {
      detikVideo = Math.min(DETIK, await durasi(file));
      for (const t of TAHAP) {
        await ffmpeg(['-t', String(DETIK), '-i', file, '-vf', `fps=${t.fps},${kotak(t.sisi)}`, '-an', '-c:v', 'libwebp_anim',
          '-loop', '0', '-q:v', String(t.q), '-compression_level', '3', webp]); // level 6 ±15× lebih lambat, ukuran hampir sama
        hasil = fs.readFileSync(webp);
        if (hasil.length <= MAKS_STIKER) break;
      }
      if (hasil.length > MAKS_STIKER) throw new Error('video terlalu rumit untuk dijadikan stiker, coba video yang lebih pendek atau lebih sederhana');
    }
    let ogg = null; let detikSuara = 0;
    if (video) {
      const out = path.join(dir, 'suara.ogg');
      // Tanpa stream audio, ffmpeg gagal dengan "does not contain any stream" → video bisu, tidak ada suara.
      try { await ffmpeg(['-t', String(DETIK), '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '48k', out]); ogg = fs.readFileSync(out); }
      catch { ogg = null; }
      if (ogg && ogg.length < 1000) ogg = null; // sisa header saja: tidak ada suara
      if (ogg) detikSuara = await durasi(out);
    }
    return { webp: hasil, ogg, detikSuara, animasi: video, detikVideo };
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

module.exports = { buatStiker, antre, jumlahAntre, pembatas, cariMedia, DETIK, MAKS_MASUK, MAKS_STIKER };
