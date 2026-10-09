#!/usr/bin/env bash
echo "Stopping all dashboard services..."

# Git Bash on Windows has no pkill — stop whatever is listening on our ports instead.
if ! command -v pkill >/dev/null 2>&1 && command -v powershell.exe >/dev/null 2>&1; then
  for port in 3000 8080; do
    powershell.exe -NoProfile -Command "\$p = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique; if (\$p) { Stop-Process -Id \$p -Force; exit 0 } else { exit 1 }" \
      && echo "  [port $port] stopped" || echo "  [port $port] nothing running"
  done
fi

# Next.js frontend (port 3000)
# Next.js renames its process to "next-server (vX.Y.Z)" once it's up, so
# "next start" only matches during the brief startup window — match both.
pkill -f "next start" 2>/dev/null
pkill -f "next-server" 2>/dev/null && echo "  [ui] Next.js stopped" || echo "  [ui] Next.js was not running"

# Rust backend (port 8080)
pkill -f "cargo run --release" 2>/dev/null
pkill -f "target/release/app" 2>/dev/null && echo "  [health] Rust backend stopped" || echo "  [health] Backend was not running"

# Docker containers (if the app was started with docker compose)
if command -v docker >/dev/null 2>&1; then
  docker compose -f "$(cd "$(dirname "$0")" && pwd)/docker-compose.yml" down --remove-orphans >/dev/null 2>&1 \
    && echo "  [docker] Compose services stopped" || true
fi

echo "Done."
