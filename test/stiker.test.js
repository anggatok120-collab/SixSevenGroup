const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { buatStiker, pembatas, cariMedia, MAKS_STIKER } = require('../src/stiker');

// Dilewati kalau ffmpeg (dengan encoder WebP animasi & Opus) tidak ada di mesin tes.
const adaFfmpeg = (() => { try { const e = execFileSync('ffmpeg', ['-hide_banner', '-encoders']).toString(); return e.includes('libwebp_anim') && e.includes('libopus'); } catch { return false; } })();

test('video bersuara → stiker animasi 512×512 utuh (tidak dipotong) + suara < 5 dtk; video bisu tanpa suara; foto → stiker', { skip: !adaFfmpeg && 'ffmpeg tidak ada' }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stk-'));
  const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a]);
  ff('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(d, 'a.mp4'));
  ff('-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30', '-t', '3.37', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(d, 'b.mp4')); // durasi pecahan seperti video asli HP
  ff('-f', 'lavfi', '-i', 'testsrc2=size=300x200', '-frames:v', '1', path.join(d, 'c.png'));
  const a = await buatStiker(path.join(d, 'a.mp4'));
  assert.equal(a.webp.subarray(8, 12).toString(), 'WEBP');
  assert.ok(a.webp.includes(Buffer.from('ANIM')), 'harus WebP animasi');
  const fpsDari = (w) => (w.toString('latin1').match(/ANMF/g) || []).length / 10;
  assert.equal(fpsDari(a.webp), 24); // default tanpa batas ukuran: 24 fps, kualitas tinggi
  // pilihan fps & resolusi: 60 fps pada video 30 fps dibatasi fps asli; resolusi 384 → kanvas 384
  const f60 = await buatStiker(path.join(d, 'a.mp4'), { fps: 60, sisi: 384 });
  assert.equal(fpsDari(f60.webp), 30);
  assert.deepEqual([f60.webp.readUIntLE(24, 3) + 1, f60.webp.readUIntLE(27, 3) + 1, f60.sisi], [384, 384, 384]);
  assert.equal(fpsDari((await buatStiker(path.join(d, 'a.mp4'), { fps: 15 })).webp), 15);
  const satuMB = await buatStiker(path.join(d, 'a.mp4'), { maksMB: 1 }); // admin memilih batas 1 MB
  assert.ok(satuMB.webp.length <= MAKS_STIKER);
  assert.ok(fpsDari(satuMB.webp) >= 20, `gerakan harus halus: ${fpsDari(satuMB.webp)} fps`);
  // durasi animasi: awal video 4 dtk saja (24 fps × 4 = 96 frame), video asli tetap 10 dtk
  const an = await buatStiker(path.join(d, 'a.mp4'), { maksMB: 1, animasiDetik: 4 });
  assert.deepEqual([an.animasiTerpotong, an.detikAnimasi, an.detikVideo, (an.webp.toString('latin1').match(/ANMF/g) || []).length], [true, 4, 10, 96]);
  // kanvas VP8X selalu 512×512 (resolusi penuh, tidak diperkecil)
  assert.deepEqual([a.webp.readUIntLE(24, 3) + 1, a.webp.readUIntLE(27, 3) + 1], [512, 512]);
  assert.equal(a.ogg.subarray(0, 4).toString(), 'OggS');
  assert.ok(a.ogg.includes(Buffer.from('OpusHead')));
  // gambar video utuh 10 detik; suara default 9,9 detik (< 10 dtk walau Opus menambah padding)
  assert.deepEqual([a.detikVideo, a.detikSuara, a.suaraTerpotong], [10, 10, false]);
  fs.writeFileSync(path.join(d, 's.ogg'), a.ogg);
  const durasiSuara = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(d, 's.ogg')]).toString());
  assert.ok(durasiSuara < 10, `suara ${durasiSuara} dtk harus < 10`);
  const pendek = await buatStiker(path.join(d, 'a.mp4'), { suaraDetik: 3 }); // durasi dari pengaturan admin
  fs.writeFileSync(path.join(d, 's3.ogg'), pendek.ogg);
  const d3 = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(d, 's3.ogg')]).toString());
  assert.ok(d3 > 2.9 && d3 < 3.1, `suara ${d3} dtk`); assert.equal(pendek.suaraTerpotong, true);
  const b = await buatStiker(path.join(d, 'b.mp4'));
  assert.equal(b.ogg, null);
  const c = await buatStiker(path.join(d, 'c.png'), { video: false });
  assert.deepEqual([c.webp.subarray(8, 12).toString(), c.ogg, c.animasi], ['WEBP', null, false]);
  fs.rmSync(d, { recursive: true, force: true });
});

test('batas 5 stiker per orang per jam', () => {
  const cek = pembatas(5); const t = 1_000_000;
  for (let i = 0; i < 5; i++) assert.equal(cek('628a', t + i), 0);
  assert.ok(cek('628a', t + 10) > 0);           // ke-6 ditolak, dengan menit tunggu
  assert.equal(cek('628b', t + 10), 0);          // orang lain tidak terpengaruh
  assert.equal(cek('628a', t + 3_600_001), 0);   // setelah sejam boleh lagi
});

test('cariMedia: video/foto dari pesan sendiri atau dari pesan yang dibalas', () => {
  assert.equal(cariMedia({ videoMessage: { caption: '/stiker' } }).video, true);
  assert.equal(cariMedia({ imageMessage: { caption: '/stiker' } }).video, false);
  const balas = cariMedia({ extendedTextMessage: { text: '/stiker', contextInfo: { stanzaId: 'X1', quotedMessage: { videoMessage: { seconds: 5 } } } } });
  assert.deepEqual([balas.jenis, balas.dariBalasan, balas.ctx.stanzaId], ['videoMessage', true, 'X1']);
  assert.equal(cariMedia({ conversation: '/stiker' }), null);
  assert.equal(cariMedia({ extendedTextMessage: { text: '/stiker', contextInfo: { quotedMessage: { conversation: 'halo' } } } }), null);
});

test('antrean stiker: satu per satu, urutan terjaga', async () => {
  const { antre, jumlahAntre } = require('../src/stiker');
  const urut = []; const tunda = (ms) => new Promise((r) => setTimeout(r, ms));
  const a = antre(async () => { await tunda(30); urut.push('a'); });
  const b = antre(async () => { urut.push('b'); throw new Error('rusak'); });
  const c = antre(async () => { urut.push('c'); });
  assert.equal(jumlahAntre(), 3);
  await a; await assert.rejects(b); await c;
  assert.deepEqual(urut, ['a', 'b', 'c']); // gagal di tengah tidak menghentikan antrean
  assert.equal(jumlahAntre(), 0);
});

test('pengaturan durasi suara stiker: default 9,9, rentang 1–60', () => {
  const { suaraDetikDari } = require('../src/stiker');
  const isi = (v) => ({ getSetting: () => v });
  assert.equal(suaraDetikDari(isi(undefined)), 9.9);
  assert.equal(suaraDetikDari(isi({ suaraDetik: 4.9 })), 4.9);
  assert.equal(suaraDetikDari(isi({ suaraDetik: 0 })), 9.9);
  assert.equal(suaraDetikDari(isi({ suaraDetik: 61 })), 9.9);
});

test('pengaturan stiker: default 1 MB, pilihan dikenal saja', () => {
  const { pengaturanStiker } = require('../src/stiker');
  const isi = (v) => ({ getSetting: () => v });
  assert.deepEqual(pengaturanStiker(isi(undefined)), { suaraDetik: 9.9, animasi: 0, animasiDetik: 9.9, maksMB: 1, fps: 24, sisi: 512 });
  assert.deepEqual(pengaturanStiker(isi({ suaraDetik: 4.9, maksMB: 0.5, fps: 60, sisi: 384, animasi: 5 })), { suaraDetik: 4.9, animasi: 5, animasiDetik: 5, maksMB: 0.5, fps: 60, sisi: 384 });
  assert.deepEqual([-1, 8].map((a) => pengaturanStiker(isi({ animasi: a })).animasiDetik), [0, 9.9]); // -1 = utuh; di luar pilihan → ikut suara
  assert.deepEqual([pengaturanStiker(isi({ fps: 120 })).fps, pengaturanStiker(isi({ sisi: 1024 })).sisi], [24, 512]); // di luar pilihan → default
  // >1 MB tidak bergerak di HP: pengaturan lama tanpa batas / 2–10 MB jadi 1 MB
  assert.deepEqual([0, 2, 10, 7].map((m) => pengaturanStiker(isi({ maksMB: m })).maksMB), [1, 1, 1, 1]);
});
