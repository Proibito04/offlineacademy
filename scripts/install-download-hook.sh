#!/usr/bin/env bash
# Add a completion hook without replacing the downloader service or its timer.
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
service_name="${1:-polito-videolessons.service}"
platform_url="${2:-http://127.0.0.1:6969}"
if [[ ! "$service_name" =~ ^[a-zA-Z0-9@_.:-]+\.service$ ]]; then
  printf '%s\n' 'Usage: bash scripts/install-download-hook.sh [name.service] [platform-url]' >&2
  exit 1
fi
if [[ "$script_dir$platform_url" == *'%'* || "$script_dir$platform_url" == *'"'* || "$script_dir$platform_url" == *$'\n'* || "$script_dir$platform_url" == *'\'* ]]; then
  printf '%s\n' 'The script path or URL contains unsupported systemd characters.' >&2
  exit 1
fi
systemctl cat "$service_name" > /dev/null
hook_tmp="$(mktemp)"
trap 'rm -f -- "$hook_tmp"' EXIT
cat > "$hook_tmp" <<EOF
[Service]
ExecStopPost=/usr/bin/python3 "$script_dir/scan-after-download.py" --url "$platform_url"
EOF
sudo install -d -m 0755 "/etc/systemd/system/$service_name.d"
sudo install -m 0644 "$hook_tmp" "/etc/systemd/system/$service_name.d/offlineacademy-scan.conf"
sudo systemctl daemon-reload
printf 'Installed OfflineAcademy completion scan for %s. The next download run will import new lessons automatically.\n' "$service_name"
