// /stiker: video/foto → stiker WhatsApp (WebP 512×512). Suara video ikut menempel di stiker
// (stiker bersuara, lihat stikersuara.js).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// Gambar video TIDAK dipotong dan TIDAK di-crop: seluruh durasi dipakai, diperkecil ke 512×512 dengan latar transparan.
// Suara stiker dibatasi WhatsApp (dari server, 1–60 dtk; suara 10,0065 dtk pernah ditolak). Durasinya bisa diatur admin di web.
const MAKS_STIKER = 1000 * 1024;         // batas saat admin memilih "1 MB"
// Stiker > ±1 MB tidak bergerak di HP (WhatsApp hanya menampilkan frame pertama), jadi pilihan maks. 1 MB.
const UKURAN_MB = [0.5, 1];
const Q_TANPA_BATAS = 80;
const FRAME_TANPA_BATAS = 1440;          // ±24 dtk × 60 fps / 60 dtk × 24 fps: lebih panjang → fps lebih rendah (menjaga VPS)
// Pilihan admin. Resolusi maks. 512: STICKER_DIMENSION di WhatsApp (pembuat stiker resminya juga 512×512).
// fps tidak dibatasi WhatsApp; di atas fps video asli hanya menggandakan frame, jadi dibatasi fps sumber.
const PILIHAN_FPS = [15, 24, 30, 60];
const PILIHAN_SISI = [512, 384, 256];
// Durasi animasi: 1 MB untuk 15 dtk pasti burik, untuk 5 dtk jauh lebih tajam. 0 = ikut durasi suara (default), -1 = video utuh.
const PILIHAN_ANIMASI = [0, 3, 5, 7, 10, -1];
const MAKS_MASUK = 100 * 1024 * 1024;    // batas video WhatsApp biasa; menjaga VPS
const DETIK = 30;                        // dipakai kalau durasi tidak terbaca
const SUARA_DETIK = 9.9;                 // default; < 10 dtk karena Opus menambah padding beberapa ms
/** Pengaturan stiker dari admin: durasi suara, batas ukuran (MB, default 1), fps, resolusi. */
function pengaturanStiker(db) {
  const m = Number(db?.getSetting?.('stiker')?.maksMB);
  const st = db?.getSetting?.('stiker') || {};
  const animasi = PILIHAN_ANIMASI.includes(Number(st.animasi)) ? Number(st.animasi) : 0;
  const suaraDetik = suaraDetikDari(db);
  return {
    suaraDetik, animasi, animasiDetik: animasi === 0 ? suaraDetik : Math.max(animasi, 0), // animasiDetik 0 = utuh
    maksMB: UKURAN_MB.includes(m) ? m : 1, // pengaturan lama (tanpa batas / >1 MB) → 1 MB
    fps: PILIHAN_FPS.includes(Number(st.fps)) ? Number(st.fps) : 24, sisi: PILIHAN_SISI.includes(Number(st.sisi)) ? Number(st.sisi) : 512,
  };
}
/** Durasi suara stiker dari pengaturan admin (1–60 dtk, rentang yang diterima WhatsApp). */
function suaraDetikDari(db) {
  const v = Number(db?.getSetting?.('stiker')?.suaraDetik);
  return v >= 1 && v <= 60 ? v : SUARA_DETIK;
}
const FPS_MAKS = 24; // default; bisa diganti lewat pilihan fps
// Resolusi tetap 512. Urutan: gerakan halus dulu (fps tinggi), turunkan kualitas per frame, baru fps.
// Video panjang otomatis memakai fps lebih rendah karena frame dibagi rata ke seluruh durasi (tetap utuh).
const TAHAP = [{ frame: 240, q: 50 }, { frame: 240, q: 35 }, { frame: 240, q: 25 }, { frame: 200, q: 22 }, { frame: 200, q: 15 },
  { frame: 160, q: 15 }, { frame: 120, q: 12 }, { frame: 90, q: 10 }, { frame: 60, q: 10 }, { frame: 40, q: 10 }, { frame: 30, q: 10, sisi: 384 }];
// Perkiraan ukuran relatif terhadap kualitas (diukur: q50 → 1, q30 → ±0,75, q15 → ±0,6).
const faktorQ = (q) => 0.45 + 0.011 * q;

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

// Kotak 512×512 transparan, isi diperkecil tanpa dipotong (rasio tetap).
const kotak = (kanvas = 512, isi = kanvas) => `scale=${isi}:${isi}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${kanvas}:${kanvas}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba`;
/** fps asli video (null kalau tidak terbaca). */
const fpsSumber = (file) => new Promise((resolve) => {
  execFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate,r_frame_rate', '-of', 'csv=p=0', file], { timeout: 15000 }, (err, out) => {
    const v = String(out).trim().split(/[\n,]/).map((x) => { const [a, b] = x.split('/').map(Number); return b ? a / b : a; }).filter((x) => x > 0 && x < 1000);
    resolve(err || !v.length ? null : Math.max(...v));
  });
});

/**
 * Buat stiker dari file video/foto. Hasil: { webp: Buffer, ogg: Buffer|null, animasi: boolean }.
 * ogg null kalau video tidak punya suara (atau input berupa foto).
 */
async function buatStiker(file, { video = true, suaraDetik = SUARA_DETIK, maksMB = 0, fps: fpsPilih = FPS_MAKS, sisi = 512, animasiDetik = 0 } = {}) {
  const maks = maksMB > 0 ? maksMB * 1024 * 1024 : 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stiker-'));
  const panjangAsli = video ? (await durasiAsli(file)) || DETIK : 0;
  const animasiTerpotong = video && animasiDetik > 0 && panjangAsli > animasiDetik + 0.1;
  const panjang = animasiTerpotong ? animasiDetik : panjangAsli;
  const masuk = animasiTerpotong ? ['-t', String(animasiDetik), '-i', file] : ['-i', file]; // animasi = awal video sepanjang animasiDetik
  const waktu = Math.round(120000 + panjang * 3000); // video panjang butuh waktu lebih lama
  const fpsMaks = video ? Math.min(fpsPilih, (await fpsSumber(file)) || fpsPilih) : fpsPilih; // tidak melebihi fps video asli
  try {
    const webp = path.join(dir, 'out.webp');
    let hasil = null;
    if (!video) {
      await ffmpeg(['-i', file, '-vf', kotak(sisi), '-frames:v', '1', '-c:v', 'libwebp', '-q:v', '80', webp]);
      hasil = fs.readFileSync(webp);
    } else {
      if (!maks) { // tanpa batas ukuran: kualitas tinggi tetap, 24 fps (frame dibagi rata kalau video sangat panjang)
        const fps = Math.min(fpsMaks, FRAME_TANPA_BATAS / panjang).toFixed(3);
        await ffmpeg([...masuk, '-vf', `fps=${fps},${kotak(sisi)}`, '-an', '-c:v', 'libwebp_anim',
          '-loop', '0', '-q:v', String(Q_TANPA_BATAS), '-compression_level', '3', webp], waktu);
        hasil = fs.readFileSync(webp);
      }
      for (let i = 0; maks && i < TAHAP.length; i++) {
        const t = TAHAP[i];
        const fps = Math.min(fpsMaks, t.frame / panjang).toFixed(3); // seluruh video dibagi rata ke `frame` gambar
        await ffmpeg([...masuk, '-vf', `fps=${fps},${kotak(sisi, t.sisi ? Math.round(sisi * 0.75) : sisi)}`, '-an', '-c:v', 'libwebp_anim',
          '-loop', '0', '-q:v', String(t.q), '-compression_level', '3', webp], waktu); // level 6 ±15× lebih lambat, ukuran hampir sama
        hasil = fs.readFileSync(webp);
        if (hasil.length <= maks) break;
        // Lompati tahap yang jelas masih kebesaran (ukuran ≈ jumlah frame × faktor kualitas) supaya tidak encode berkali-kali.
        const nFrame = (x) => Math.min(x.frame, Math.ceil(panjang * fpsMaks));
        const kira = (x) => hasil.length * (nFrame(x) / nFrame(t)) * (faktorQ(x.q) / faktorQ(t.q)) * (x.sisi ? 0.5625 : 1) / (t.sisi ? 0.5625 : 1);
        while (i + 2 < TAHAP.length && kira(TAHAP[i + 1]) > maks * 1.05) i++;
      }
      if (maks && hasil.length > maks) throw new Error(`gambar videonya terlalu ramai untuk batas ukuran stiker ${maksMB < 1 ? `${maksMB * 1000} KB` : `${maksMB} MB`}`);
    }
    let ogg = null; let detikSuara = 0; let suaraTerpotong = false;
    if (video) {
      const out = path.join(dir, 'suara.ogg');
      // Tanpa stream audio, ffmpeg gagal dengan "does not contain any stream" → video bisu, tidak ada voice note.
      try { await ffmpeg(['-t', String(suaraDetik), '-i', file, '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '64000', out], waktu); ogg = fs.readFileSync(out); }
      catch { ogg = null; }
      suaraTerpotong = !!ogg && panjangAsli > suaraDetik + 0.1;
      if (ogg && ogg.length < 1000) ogg = null; // sisa header saja: tidak ada suara
      if (ogg) detikSuara = await durasi(out);
    }
    return { webp: hasil, ogg, detikSuara, animasi: video, detikVideo: Math.round(panjangAsli), detikAnimasi: Math.round(panjang * 10) / 10, animasiTerpotong, suaraTerpotong, sisi };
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

module.exports = { buatStiker, antre, jumlahAntre, pembatas, cariMedia, suaraDetikDari, pengaturanStiker, UKURAN_MB, PILIHAN_FPS, PILIHAN_SISI, PILIHAN_ANIMASI, DETIK, MAKS_MASUK, MAKS_STIKER, SUARA_DETIK };
