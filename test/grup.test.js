process.env.TZ_OFFSET = '7';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createWeb } = require('../src/web');
const { loadConfig } = require('../src/config');
const { handle } = require('../src/commands');
const { grupTujuan, kirimKeSemua, gabungHasilPolling } = require('../src/grup');

test('/pakaigrup: hanya admin, hanya di grup', () => {
  const db = openDb(':memory:');
  assert.match(handle(db, '/pakaigrup', { isAdmin: false, chatJid: '123@g.us' }), /khusus admin/);
  assert.match(handle(db, '/pakaigrup', { isAdmin: true, chatJid: '62812@s.whatsapp.net' }), /di dalam grup/);
  assert.match(handle(db, '/pakaigrup', { isAdmin: true, chatJid: '120363-99@g.us' }), /satu-satunya grup tujuan/);
  assert.equal(db.getSetting('grupJid'), '120363-99@g.us');
});

test('/tambahgrup & /hapusgrup: beberapa grup tujuan', () => {
  const db = openDb(':memory:');
  handle(db, '/pakaigrup', { isAdmin: true, chatJid: '1-1@g.us' });
  assert.match(handle(db, '/tambahgrup', { isAdmin: false, chatJid: '2-2@g.us' }), /khusus admin/);
  assert.match(handle(db, '/tambahgrup', { isAdmin: true, chatJid: '2-2@g.us' }), /2 grup/);
  assert.match(handle(db, '/tambahgrup', { isAdmin: true, chatJid: '2-2@g.us' }), /sudah termasuk/);
  assert.deepEqual(grupTujuan(db), ['1-1@g.us', '2-2@g.us']);
  assert.match(handle(db, '/hapusgrup', { isAdmin: true, chatJid: '1-1@g.us' }), /1 grup/);
  assert.deepEqual([grupTujuan(db), db.getSetting('grupJid')], [['2-2@g.us'], '2-2@g.us']);
  assert.match(handle(db, '/hapusgrup', { isAdmin: true, chatJid: '2-2@g.us' }), /satu-satunya/);
  assert.match(handle(db, '/hapusgrup', { isAdmin: true, chatJid: '9-9@g.us' }), /bukan tujuan/);
  // data lama (satu grup) dan GROUP_JID .env tetap terbaca
  const lama = openDb(':memory:'); lama.setSetting('grupJid', '7-7@g.us');
  assert.deepEqual(grupTujuan(lama), ['7-7@g.us']);
  assert.deepEqual(grupTujuan(openDb(':memory:'), '8-8@g.us'), ['8-8@g.us']);
});

test('kirimKeSemua: gagal sebagian dicatat, ulang tanpa dobel; hasil polling dijumlah', async () => {
  const db = openDb(':memory:'); const dikirim = []; let rusak = true;
  const kirim = async (jid) => { if (jid === 'b@g.us' && rusak) throw new Error('bukan anggota'); dikirim.push(jid); return { key: { id: jid } }; };
  let h = await kirimKeSemua(['a@g.us', 'b@g.us', 'c@g.us'], kirim, { db, kunci: 'k1' });
  assert.deepEqual([h.terkirim.length, h.gagal.map((g) => g.jid)], [2, ['b@g.us']]);
  rusak = false;
  h = await kirimKeSemua(['a@g.us', 'b@g.us', 'c@g.us'], kirim, { db, kunci: 'k1' });
  assert.deepEqual(dikirim, ['a@g.us', 'c@g.us', 'b@g.us']); // a dan c tidak dikirim dua kali
  assert.deepEqual(gabungHasilPolling([{ opsi: [{ nama: 'Ya', suara: 2 }, { nama: 'Tidak', suara: 1 }], pemilih: 3 }, null, { opsi: [{ nama: 'Ya', suara: 4 }], pemilih: 4 }]),
    { opsi: [{ nama: 'Ya', suara: 6 }, { nama: 'Tidak', suara: 1 }], pemilih: 7 });
});

test('API ganti grup tujuan dan diagnosis status', async () => {
  let dipakai = null;
  const bot = {
    status: () => ({ wa: true, grupJid: dipakai?.[0] || null, grupJids: dipakai || [], pesanTerakhir: 123, catatan: [{ at: 1, level: 'error', pesan: 'x' }] }),
    daftarGrup: async () => [{ jid: '111@g.us', nama: 'Kelas A', anggota: 30 }, { jid: '222@g.us', nama: 'Kelas B', anggota: 25 }],
    aturGrup: async (jids) => { dipakai = [...new Set(jids)]; return dipakai; },
  };
  const db = openDb(':memory:');
  const srv = createWeb(db, { password: 'rahasia123', cfg: loadConfig({}), bot }).listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const req = async (p, { method = 'GET', body, token } = {}) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const adm = (await req('/api/auth/login', { method: 'POST', body: { username: 'admin', password: 'rahasia123' } })).json.token;
    assert.equal((await req('/api/status/grup', { token: adm })).json.grup[0].nama, 'Kelas A');
    assert.equal((await req('/api/status/grup', { method: 'POST', token: adm, body: { jid: 'bukan-grup' } })).status, 400);
    assert.equal((await req('/api/status/grup', { method: 'POST', token: adm, body: { jid: '111@g.us' } })).status, 200);
    const st = (await req('/api/status', { token: adm })).json;
    assert.deepEqual([st.grupJid, st.pesanTerakhir, st.catatan.length], ['111@g.us', 123, 1]);
    // beberapa grup sekaligus
    assert.equal((await req('/api/status/grup', { method: 'POST', token: adm, body: { jids: ['111@g.us', 'x'] } })).status, 400);
    assert.deepEqual((await req('/api/status/grup', { method: 'POST', token: adm, body: { jids: ['111@g.us', '222@g.us'] } })).json.grupJids, ['111@g.us', '222@g.us']);
    assert.deepEqual((await req('/api/status/grup', { token: adm })).json.terpilih, ['111@g.us', '222@g.us']);
  } finally { srv.close(); }
});

test('polling ke beberapa grup: setiap pesan grup dikenali dan ikut terhapus', () => {
  const db = openDb(':memory:');
  const id = Number(db.addPolling({ pertanyaan: 'Kapan?', opsi: ['A', 'B'], ganda: false, oleh: 'Admin' }));
  db.setPollingTerkirim(id, 'M1', 'eA==');
  db.addPollPesan('M1', id, '1@g.us', 'eA=='); db.addPollPesan('M2', id, '2@g.us', 'eQ==');
  assert.equal(db.pollingByMsgId('M2').id, id); // pesan grup kedua tetap menunjuk polling yang sama
  assert.equal(db.pollingByMsgId('M1').id, id);
  db.setPollPesanHasil('M2', { opsi: [{ nama: 'A', suara: 1 }], pemilih: 1 });
  assert.equal(JSON.parse(db.pollPesan('M2').hasil).pemilih, 1);
  assert.equal(db.pollPesanSemua(id).length, 2);
  db.delPolling(id);
  assert.equal(db.pollPesanSemua(id).length, 0);
});

test('status sesi WhatsApp: tertaut, belum, dan rusak (identitas tertimpa kode tautan)', () => {
  const { sudahTertaut, sesiRusak } = require('../src/sesi');
  const baru = { registered: false };                                                     // folder auth kosong
  const tertaut = { registered: false, account: { details: 'x' }, me: { id: '6285199282919:12@s.whatsapp.net', lid: '1:12@lid' } };
  const tertimpa = { registered: false, account: { details: 'x' }, me: { id: '6285199282919@s.whatsapp.net', name: '~' } };
  assert.deepEqual([sudahTertaut(baru), sesiRusak(baru)], [false, false]);
  assert.deepEqual([sudahTertaut(tertaut), sesiRusak(tertaut)], [true, false]); // registered tetap false, tapi sudah tertaut
  assert.deepEqual([sudahTertaut(tertimpa), sesiRusak(tertimpa)], [true, true]);
});
