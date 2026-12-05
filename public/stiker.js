/* Six Seven 67: menu Buat Stiker (admin). Video/foto → stiker bersuara, lalu kirim ke grup / nomor sendiri / unduh.
   Dimuat setelah app.js, fitur.js, dan praktikum.js. */
'use strict';

const ST = (S.stk ||= { hasil: null, proses: false, nama: '', err: '', suaraDetik: null, maksMB: 1, fps: 24, sisi: 512, animasi: 0 });
const stDetik = (v) => String(v).replace('.', ',');
async function stMuatPengaturan() {
  try { Object.assign(ST, await api('/api/stiker/pengaturan')); if (S.view === 'stiker') viewStiker(); } catch { /* pakai tampilan tanpa angka */ }
}
const stDataUrl = (b64, mime) => `data:${mime};base64,${b64}`;

function viewStiker() {
  const h = ST.hasil;
  const info = `<ul class="stk-info">
      <li><i class="ph ph-film-strip"></i><span>Stiker berisi <b>awal video</b> (durasi di bawah), tidak di-crop, 512×512 (sisi kosong transparan). WhatsApp membatasi stiker ±1 MB, jadi makin pendek makin tajam.</span></li>
      <li><i class="ph ph-video"></i><span>Saat dikirim, <b>video aslinya</b> (MP4) ikut dikirim utuh setelah stiker, kualitas penuh tanpa kompres ulang.</span></li>
      <li><i class="ph ph-speaker-high"></i><span>Suara video <b>menempel di stiker</b>. Penerima mengetuk ikon speaker untuk memutar.</span></li>
    </ul>
    <form class="stk-atur" id="stkAtur">
      <label class="field"><span>Durasi suara stiker</span>
        <span class="stk-atur-baris"><input type="number" name="suaraDetik" min="1" max="60" step="0.1" required value="${ST.suaraDetik ?? ''}" placeholder="9,9" aria-describedby="stkKetSuara"> detik</span></label>
      <small class="muted" id="stkKetSuara">Suara diambil dari awal video sepanjang ini. Batasnya ditentukan WhatsApp: kalau penerima melihat "Tidak bisa memutar suara stiker", turunkan (mis. 4,9). Pakai angka sedikit di bawah batas (9,9 bukan 10) karena format suara menambah beberapa milidetik.</small>
      <label class="field"><span>Durasi animasi stiker</span>
        <select name="animasi" aria-describedby="stkKetAnimasi">${[[0, 'Ikut durasi suara (disarankan)'], [3, '3 detik (paling tajam)'], [5, '5 detik'], [7, '7 detik'], [10, '10 detik'], [-1, 'Video utuh (paling burik kalau panjang)']].map(([v, l]) => `<option value="${v}" ${Number(ST.animasi) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <small class="muted" id="stkKetAnimasi">Jatah 1 MB dibagi ke seluruh durasi animasi: 5 detik jauh lebih tajam daripada 15 detik. Video lengkapnya tetap dikirim sebagai video asli.</small>
      <div class="grid2">
        <label class="field"><span>Frame rate (gerakan)</span>
          <select name="fps" aria-describedby="stkKetGambar">${[[15, '15 fps (ringan)'], [24, '24 fps (halus)'], [30, '30 fps (sangat halus)'], [60, '60 fps (paling halus)']].map(([v, l]) => `<option value="${v}" ${Number(ST.fps) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field"><span>Resolusi</span>
          <select name="sisi" aria-describedby="stkKetGambar">${[[512, '512×512 (maks.)'], [384, '384×384'], [256, '256×256 (ringan)']].map(([v, l]) => `<option value="${v}" ${Number(ST.sisi) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      </div>
      <small class="muted" id="stkKetGambar">512×512 adalah ukuran stiker WhatsApp (pembuat stiker resminya juga 512), lebih besar tidak didukung. fps tidak melebihi fps video aslinya (biasanya 30). fps tinggi = file lebih besar & proses lebih lama.</small>
      <label class="field"><span>Batas ukuran stiker</span>
        <select name="maksMB" aria-describedby="stkKetUkuran">${[[1, '1 MB (kualitas terbaik yang tetap bergerak)'], [0.5, '500 KB (paling ringan, standar paket stiker)']].map(([v, l]) => `<option value="${v}" ${Number(ST.maksMB) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <small class="muted" id="stkKetUkuran">WhatsApp hanya memutar animasi stiker sampai ±1 MB; lebih besar dari itu stiker tampil diam (frame pertama saja). Kalau gambar terlalu terkompres, turunkan fps atau resolusi supaya kualitas per frame naik.</small>
      <div class="stk-atur-simpan"><small class="muted">Berlaku untuk /stiker di WhatsApp dan menu ini.</small><button class="btn btn-secondary btn-sm"><i class="ph ph-floppy-disk"></i>Simpan pengaturan</button></div>
    </form>`;
  const unggah = `<div class="card"><div class="card-head"><h2><i class="ph ph-upload-simple"></i>Pilih video atau foto</h2></div>
      <label class="stk-drop ${ST.proses ? 'sibuk' : ''}" id="stkDrop">
        <input type="file" id="stkFile" accept="video/*,image/*" ${ST.proses ? 'disabled' : ''} hidden>
        ${ST.proses
    ? `<i class="ph ph-spinner stk-putar"></i><b>Membuat stiker…</b><small>${esc(ST.nama)} · video panjang bisa makan waktu sekitar satu menit</small>`
    : `<i class="ph ph-sticker"></i><b>Ketuk untuk memilih file</b><small>atau seret video/foto ke sini · maks. 100 MB</small>`}
      </label>
      ${ST.err ? `<p class="form-error" role="alert">${esc(ST.err)}</p>` : ''}
      ${info}</div>`;
  const hasil = h ? `<div class="card"><div class="card-head"><h2><i class="ph ph-sticker"></i>Hasil stiker</h2><span class="tag">${h.kb} KB</span></div>
      <div class="stk-pratinjau"><img src="${stDataUrl(h.webp, 'image/webp')}" alt="Pratinjau stiker" width="256" height="256"></div>
      <dl class="detail-list stk-meta">
        <div><dt>Jenis</dt><dd>${h.animasi ? `Stiker bergerak · ${h.animasiTerpotong ? `${stDetik(h.detikAnimasi)} detik pertama dari ${h.detikVideo} detik` : `${h.detikVideo} detik`}` : 'Stiker gambar'}</dd></div>
        ${h.animasi ? `<div><dt>Video asli</dt><dd>${h.videoAsli ? 'Ikut dikirim utuh setelah stiker' : 'Tidak ikut dikirim (hanya file MP4)'}</dd></div>` : ''}
        <div><dt>Suara</dt><dd>${h.ogg ? `${h.detikSuara} detik, menempel di stiker${h.suaraTerpotong ? ` (awal video)` : ''}` : 'Tidak ada suara'}</dd></div>
      </dl>
      ${h.ogg ? `<audio controls preload="none" src="${stDataUrl(h.ogg, 'audio/ogg')}" class="stk-audio"></audio>` : ''}
      <div class="stk-aksi">
        <button class="btn btn-primary" data-stk-kirim="grup"><i class="ph ph-users-three"></i>Kirim ke grup tujuan</button>
        <button class="btn btn-secondary" data-stk-kirim="saya"><i class="ph ph-user"></i>Kirim ke nomorku</button>
        <a class="btn btn-secondary" download="stiker.webp" href="${stDataUrl(h.webp, 'image/webp')}"><i class="ph ph-download-simple"></i>Unduh stiker</a>
        ${h.ogg ? `<a class="btn btn-secondary" download="suara-stiker.ogg" href="${stDataUrl(h.ogg, 'audio/ogg')}"><i class="ph ph-music-note"></i>Unduh suara</a>` : ''}
      </div></div>`
    : `<div class="card">${empty('confetti', 'Belum ada stiker', 'Pilih video atau foto di samping. Hasilnya muncul di sini untuk dicek dulu sebelum dikirim.')}</div>`;
  $('#content').innerHTML = `${pageHead('sticker', 'Buat stiker', 'Ubah video atau foto jadi stiker WhatsApp bersuara, cek hasilnya, lalu kirim ke grup atau ke nomor sendiri. Anggota juga bisa lewat WA dengan /stiker.')}
    <div class="split">${unggah}${hasil}</div>`;
  if (ST.suaraDetik == null) stMuatPengaturan();
  $('#stkAtur').onsubmit = async (e) => {
    e.preventDefault();
    try {
      Object.assign(ST, await api('/api/stiker/pengaturan', { method: 'PUT', body: { suaraDetik: Number(e.target.suaraDetik.value), maksMB: Number(e.target.maksMB.value), fps: Number(e.target.fps.value), sisi: Number(e.target.sisi.value), animasi: Number(e.target.animasi.value) } }));
      toast(`Disimpan: ${ST.fps} fps, ${ST.sisi}px, suara ${stDetik(ST.suaraDetik)} detik, ukuran ${ST.maksMB ? `maks. ${ST.maksMB < 1 ? `${ST.maksMB * 1000} KB` : `${ST.maksMB} MB`}` : 'tanpa batas'}.`);
    }
    catch (err) { toast(err.message, 'error'); }
  };
  const inp = $('#stkFile'); const drop = $('#stkDrop');
  if (inp) inp.onchange = () => inp.files[0] && stUnggah(inp.files[0]);
  if (drop && !ST.proses) {
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('aktif'); };
    drop.ondragleave = () => drop.classList.remove('aktif');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('aktif'); const f = e.dataTransfer.files[0]; if (f) stUnggah(f); };
  }
}

async function stUnggah(file) {
  if (!/^(video|image)\//.test(file.type)) { ST.err = 'Pilih file video atau foto.'; return viewStiker(); }
  if (file.size > 100 * 1024 * 1024) { ST.err = 'File terlalu besar (maks. 100 MB).'; return viewStiker(); }
  Object.assign(ST, { proses: true, nama: file.name, err: '' }); viewStiker();
  try {
    const r = await fetch('/api/stiker', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': file.type }, body: file });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) return logout(true);
    if (!r.ok) throw new Error(j.error || `Gagal (${r.status})`);
    ST.hasil = j; toast(j.ogg ? 'Stiker bersuara siap. Cek dulu, lalu kirim.' : 'Stiker siap. Cek dulu, lalu kirim.');
  } catch (err) { ST.err = err.message; }
  ST.proses = false; if (S.view === 'stiker') viewStiker();
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-stk-kirim]'); if (!el || !ST.hasil) return;
  el.disabled = true; const isi = el.innerHTML; el.innerHTML = '<i class="ph ph-spinner"></i>Mengirim…';
  try {
    const r = await api(`/api/stiker/${ST.hasil.id}/kirim`, { method: 'POST', body: { ke: el.dataset.stkKirim } });
    toast(r.gagal?.length ? `Terkirim, tapi gagal ke: ${r.gagal.join(', ')}` : el.dataset.stkKirim === 'saya' ? 'Stiker dikirim ke nomormu.' : `Stiker dikirim ke ${r.terkirim} grup.`, r.gagal?.length ? 'error' : 'success');
  } catch (err) { toast(err.message, 'error'); }
  el.disabled = false; el.innerHTML = isi;
});
