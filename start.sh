#!/usr/bin/env bash
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"

have() { command -v "$1" >/dev/null 2>&1; }

# --- First run: create backend/.env automatically ---
if [ ! -f "$ROOT/backend/.env" ]; then
  echo "[setup] No backend/.env found — creating it from backend/.env.example"
  cp "$ROOT/backend/.env.example" "$ROOT/backend/.env"
  if have openssl; then
    secret="$(openssl rand -hex 32)"
    sed -i.bak "s|^HEALTH_JWT_SECRET=.*|HEALTH_JWT_SECRET=$secret|" "$ROOT/backend/.env"
    rm -f "$ROOT/backend/.env.bak"
    echo "[setup] Generated a random HEALTH_JWT_SECRET for you."
  else
    echo "[setup] openssl not found — edit backend/.env and set HEALTH_JWT_SECRET to a long random string."
  fi
  echo "[setup] Plaid keys are optional (only bank linking needs them) — add them to backend/.env any time."
fi

# --- Docker mode: ./start.sh --docker, or automatic fallback when Swift/Node are missing ---
docker_up() {
  echo "[docker] Starting everything with Docker Compose (the first build takes a few minutes)..."
  exec docker compose -f "$ROOT/docker-compose.yml" up --build
}

if [ "${1:-}" = "--docker" ]; then
  if ! have docker; then
    echo "Docker is not installed — get Docker Desktop: https://docs.docker.com/get-started/get-docker/" >&2
    exit 1
  fi
  docker_up
fi

missing=()
have cargo || missing+=("Rust toolchain — install with: curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh (https://rustup.rs)")
have node || missing+=("Node 18+ — https://nodejs.org")

if [ ${#missing[@]} -gt 0 ]; then
  echo "[setup] This machine is missing:"
  printf '  - %s\n' "${missing[@]}"
  if have docker; then
    echo "[setup] Docker is installed, so using that instead."
    docker_up
  fi
  echo "[setup] Install the tools above, or install Docker Desktop (https://docs.docker.com/get-started/get-docker/) and rerun ./start.sh" >&2
  exit 1
fi

node_major="$(node -v | sed 's/^v\([0-9]*\).*/\1/')"
if [ "${node_major:-0}" -lt 18 ]; then
  echo "[setup] Warning: Node $(node -v) detected — Node 18+ is required. Upgrade at https://nodejs.org" >&2
fi

PIDS=()
cleanup() {
  echo ""
  echo "Shutting down all services..."
  for pid in "${PIDS[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
}
trap cleanup EXIT INT TERM

# --- Rust backend (port 8080) ---
if [ ! -d "$ROOT/backend/target" ]; then
  echo "[health] First build — compiling the Rust backend takes a few minutes. This only happens once."
fi
echo "[health] Starting Rust backend (port 8080)..."
set -a; source "$ROOT/backend/.env"; set +a
cd "$ROOT/backend"
cargo run --release &
PIDS+=($!)

# --- Next.js frontend (port 3000) ---
# Dev mode compiles each page on first visit (slow) — serve the optimized
# build instead, rebuilding only when sources changed since the last build.
cd "$ROOT/web"
if [ ! -d node_modules ]; then
  echo "[ui] Installing web dependencies (first run)..."
  npm install
fi
if [ ! -f .next/BUILD_ID ] || [ -n "$(find src package.json next.config.js tailwind.config.ts -newer .next/BUILD_ID -print -quit 2>/dev/null)" ]; then
  echo "[ui] Sources changed — building Next.js frontend..."
  npm run build
fi
echo "[ui] Starting Next.js frontend (port 3000)..."
npm run start
