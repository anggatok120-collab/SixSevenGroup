const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const pb = require('protobufjs');
const { proto } = require('@whiskeysockets/baileys');

// Stiker biasa di-encode sebelum perluasan dimuat, untuk dibandingkan.
const BIASA = { stickerMessage: { url: 'u', mimetype: 'image/webp', isAnimated: true, width: 512, height: 512 } };
const bytesSebelum = Buffer.from(proto.Message.encode(BIASA).finish());
const { kirimStikerBersuara } = require('../src/stikersuara');

// Skema WhatsApp Web: WAProto.proto + StickerMessage.audioMessage = 26 (dari kode WhatsApp Web, Des 2026).
const root = pb.loadSync(path.join(__dirname, '../node_modules/@whiskeysockets/baileys/WAProto/WAProto.proto'));
root.lookupType('proto.Message.StickerMessage').add(new pb.Field('audioMessage', 26, 'proto.Message.AudioMessage'));
const WAWeb = root.lookupType('proto.Message');

test('stiker biasa tidak berubah setelah perluasan', () => {
  assert.deepEqual(Buffer.from(proto.Message.encode(BIASA).finish()), bytesSebelum);
});

test('kirimStikerBersuara: satu pesan stiker dengan audio opus menempel, terbaca skema WhatsApp Web', async () => {
  const diunggah = []; let dikirim = null;
  const sock = {
    user: { id: '6285199282919:12@s.whatsapp.net' },
    waUploadToServer: async (_file, opts) => { diunggah.push(opts.mediaType); return { mediaUrl: `https://mmg.whatsapp.net/${opts.mediaType}`, directPath: `/v/${opts.mediaType}` }; },
    relayMessage: async (jid, message, opts) => { dikirim = { jid, message, opts }; return opts.messageId; },
  };
  const webp = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8X'), Buffer.alloc(64)]);
  const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(2000)]);
  const msg = await kirimStikerBersuara(sock, '120363@g.us', { webp, ogg, detikSuara: 3 });
  assert.deepEqual(diunggah.sort(), ['audio', 'sticker']); // audio diunggah sebagai media audio (kunci "WhatsApp Audio Keys")
  assert.equal(dikirim.jid, '120363@g.us');
  assert.equal(dikirim.opts.messageId, msg.key.id);
  const st = dikirim.message.stickerMessage;
  assert.deepEqual([st.isAnimated, st.audioMessage.mimetype, st.audioMessage.seconds, st.audioMessage.mediaKey.length], [true, 'audio/ogg; codecs=opus', 3, 32]);
  // byte yang dikirim ke WhatsApp → dibaca dengan skema WhatsApp Web
  const d = WAWeb.decode(proto.Message.encode(dikirim.message).finish());
  assert.equal(d.stickerMessage.audioMessage.directPath, '/v/audio');
  assert.equal(d.stickerMessage.directPath, '/v/sticker');
  // kirim ulang (getMessage) tetap membawa audio
  const ulang = proto.Message.decode(proto.Message.encode(dikirim.message).finish());
  assert.equal(ulang.stickerMessage.audioMessage.fileLength.toString(), String(st.audioMessage.fileLength));
});
