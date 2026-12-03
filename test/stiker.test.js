const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { buatStiker, pembatas, cariMedia } = require('../src/stiker');

// Dilewati kalau ffmpeg (dengan encoder WebP animasi & Opus) tidak ada di mesin tes.
const adaFfmpeg = (() => { try { const e = execFileSync('ffmpeg', ['-hide_banner', '-encoders']).toString(); return e.includes('libwebp_anim') && e.includes('libopus'); } catch { return false; } })();

test('video bersuara → stiker animasi ≤ 500 KB (8 detik) + voice note; video bisu tanpa voice note; foto → stiker', { skip: !adaFfmpeg && 'ffmpeg tidak ada' }, async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stk-'));
  const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a]);
  ff('-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(d, 'a.mp4'));
  ff('-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=30', '-t', '3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(d, 'b.mp4'));
  ff('-f', 'lavfi', '-i', 'testsrc2=size=300x200', '-frames:v', '1', path.join(d, 'c.png'));
  const a = await buatStiker(path.join(d, 'a.mp4'));
  assert.equal(a.webp.subarray(8, 12).toString(), 'WEBP');
  assert.ok(a.webp.includes(Buffer.from('ANIM')), 'harus WebP animasi');
  assert.ok(a.webp.length <= 500 * 1024);
  assert.equal(a.ogg.subarray(0, 4).toString(), 'OggS');
  assert.ok(a.ogg.includes(Buffer.from('OpusHead')));
  assert.equal(a.detikSuara, 8); // video 10 detik dipotong 8 detik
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
