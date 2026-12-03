#!/usr/bin/env bash
# Dijalankan di VPS oleh GitHub Actions setelah kode terbaru disalin ke $APP_DIR.
# Aman dijalankan berulang kali: hanya memasang yang belum ada, lalu me-restart bot.
set -euo pipefail
APP_DIR="${1:-/root/wa-pengingat-kuliah}"
cd "$APP_DIR"

need_node=1
if command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ]; then need_node=0; fi
if [ "$need_node" = 1 ]; then
  echo "==> Memasang Node.js 20"
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs build-essential python3
fi
command -v pm2 >/dev/null 2>&1 || { echo "==> Memasang pm2"; npm install -g pm2; }
# ffmpeg untuk /stiker (video/foto → stiker WebP + voice note Opus)
command -v ffmpeg >/dev/null 2>&1 || { echo "==> Memasang ffmpeg"; apt-get update -qq && apt-get install -y -qq ffmpeg >/dev/null; }
ffmpeg -hide_banner -encoders 2>/dev/null | grep libwebp_anim >/dev/null || echo "::warning::ffmpeg tanpa libwebp_anim: /stiker untuk video tidak akan jalan"

echo "==> Memasang dependensi"
npm ci --omit=dev --no-audit --no-fund

if [ ! -f .env ]; then
  cp .env.example .env
  echo "::warning::.env belum ada di VPS. Dibuat dari .env.example; isi ADMIN_PASSWORD, ADMIN_NUMBERS, GROUP_JID, WEB_URL lalu jalankan: pm2 restart wa-pengingat-kuliah"
fi

echo "==> Menjalankan ulang bot"
pm2 startOrReload ecosystem.config.js --update-env
pm2 save
sleep 5
pm2 describe wa-pengingat-kuliah | grep -E "status|restarts|uptime" || true
# Cek sambungan WhatsApp proses baru (hanya baris log dari pid baru). Tidak menggagalkan deploy.
echo "==> Cek sambungan WhatsApp (maks. 60 detik)"
PID=$(pm2 pid wa-pengingat-kuliah 2>/dev/null || true)
hasil="belum tersambung dalam 60 detik (cek menu Status Bot)"
for _ in $(seq 1 12); do
  sleep 5
  baris=$(pm2 logs wa-pengingat-kuliah --nostream --raw --lines 200 2>/dev/null | grep "\"pid\":$PID," || true)
  if echo "$baris" | grep -q '"Terhubung ke WhatsApp"'; then hasil="TERHUBUNG ke WhatsApp"; break; fi
  if echo "$baris" | grep -q 'Bot logout dari WhatsApp'; then hasil="LOGOUT: tautkan ulang lewat web (Status Bot > Tautkan ulang WhatsApp bot)"; break; fi
done
echo "$baris" | grep -oE '"msg":"[^"]*"|"version":"[^"]*"|"code":[0-9]+' | sort | uniq -c | sed -E 's/[0-9]{6,}([0-9]{3})/•••\1/g' || true
echo "==> WhatsApp: $hasil"
echo "==> Selesai: $(cat REVISION 2>/dev/null || echo 'versi terbaru')"
