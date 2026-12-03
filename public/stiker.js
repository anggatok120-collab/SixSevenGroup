/* Six Seven 67: menu Buat Stiker (admin). Video/foto → stiker bersuara, lalu kirim ke grup / nomor sendiri / unduh.
   Dimuat setelah app.js, fitur.js, dan praktikum.js. */
'use strict';

const ST = (S.stk ||= { hasil: null, proses: false, nama: '', err: '' });
const stDataUrl = (b64, mime) => `data:${mime};base64,${b64}`;

function viewStiker() {
  const h = ST.hasil;
  const info = `<ul class="stk-info">
      <li><i class="ph ph-film-strip"></i><span>Gambar video dipakai <b>utuh</b>: tidak dipotong, tidak di-crop, resolusi penuh 512×512 (sisi kosong jadi transparan).</span></li>
      <li><i class="ph ph-speaker-high"></i><span>Suara video <b>menempel di stiker</b>. Penerima mengetuk ikon speaker untuk memutar.</span></li>
      <li><i class="ph ph-info"></i><span>Suara stiker: <b>5 detik pertama</b>. Ini batas WhatsApp untuk stiker dari video; lebih panjang dari itu WhatsApp menolak memutarnya.</span></li>
    </ul>`;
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
        <div><dt>Jenis</dt><dd>${h.animasi ? `Stiker bergerak · ${h.detikVideo} detik` : 'Stiker gambar'}</dd></div>
        <div><dt>Suara</dt><dd>${h.ogg ? `${h.detikSuara} detik, menempel di stiker${h.suaraTerpotong ? ' (5 detik pertama: batas WhatsApp)' : ''}` : 'Tidak ada suara'}</dd></div>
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
