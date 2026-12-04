// Stiker bersuara WhatsApp (Sound Stickers, Nov 2026): audio menempel di dalam StickerMessage.
// Baileys 7.0.1 belum mengenal field ini, jadi encode/decode StickerMessage diperluas di sini.
// Format diambil dari kode WhatsApp Web (Des 2026):
//   Message$StickerMessage.audioMessage = [26, MESSAGE, Message$AudioMessage]
//   audio: mimetype "audio/ogg; codecs=opus" (atau m4a), mediaKey 32 byte, maks. 1 MB, default maks. 30 detik.
// shortcut: perluasan manual; hapus file ini begitu StickerMessage di Baileys punya field audioMessage.
const { proto, prepareWAMessageMedia, generateWAMessageFromContent } = require('@whiskeysockets/baileys');
const protobuf = require('protobufjs/minimal.js');

const TAG_AUDIO = (26 << 3) | 2; // field 26, length-delimited = 210
const SM = proto.Message.StickerMessage;

if (!SM.__audioDiperluas) {
  const encAsli = SM.encode; const decAsli = SM.decode;
  SM.encode = function encode(m, w) {
    w = encAsli.call(SM, m, w);
    if (m && m.audioMessage) proto.Message.AudioMessage.encode(m.audioMessage, w.uint32(TAG_AUDIO).fork()).ldelim();
    return w;
  };
  // Decode bawaan melewati field yang tidak dikenal; baca ulang bagian yang sama untuk mengambil field 26
  // (dipakai saat WhatsApp meminta kirim ulang pesan, supaya audionya tidak hilang).
  SM.decode = function decode(r, l) {
    if (typeof r?.uint32 !== 'function') r = protobuf.Reader.create(r);
    const awal = r.pos; const akhir = l === undefined ? r.len : r.pos + l;
    const m = decAsli.call(SM, r, l);
    const sub = protobuf.Reader.create(r.buf.subarray(awal, akhir));
    while (sub.pos < sub.len) {
      const t = sub.uint32();
      if (t === TAG_AUDIO) m.audioMessage = proto.Message.AudioMessage.decode(sub, sub.uint32());
      else sub.skipType(t & 7);
    }
    return m;
  };
  SM.__audioDiperluas = true;
}

/** Kirim stiker animasi dengan audio menempel (satu pesan). */
async function kirimStikerBersuara(sock, jid, { webp, ogg, detikSuara, sisi = 512 }, { quoted } = {}) {
  const upload = sock.waUploadToServer;
  const audio = await prepareWAMessageMedia({ audio: ogg, mimetype: 'audio/ogg; codecs=opus', seconds: detikSuara }, { upload });
  const stiker = await prepareWAMessageMedia({ sticker: webp, isAnimated: true, width: sisi, height: sisi }, { upload });
  const msg = generateWAMessageFromContent(jid, stiker, { quoted, userJid: sock.user.id });
  msg.message.stickerMessage.audioMessage = audio.audioMessage;
  await sock.relayMessage(jid, msg.message, { messageId: msg.key.id });
  return msg;
}

module.exports = { kirimStikerBersuara, TAG_AUDIO };
