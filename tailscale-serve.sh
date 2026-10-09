#!/usr/bin/env bash
# Re-applies the Tailscale Serve config that exposes this machine's Docker
# containers on the tailnet. Tailscale keeps this config in tailscaled's own
# state, so it normally survives restarts — but a stuck/duplicated tailscaled
# process (seen after a Docker Desktop / system restart) can leave it wiped
# or unreachable. Run this any time `tailscale serve status` looks wrong.
#
# Requires: Tailscale connected (`tailscale status` shows this machine, not
# "NoState") and the web/backend containers already up on 127.0.0.1:3000 /
# 127.0.0.1:8080 (docker compose up).
set -e

echo "[tailscale] Applying serve config..."
# MSYS_NO_PATHCONV avoids Git Bash on Windows rewriting the leading "/" and
# "/api/v1" arguments into local filesystem paths before tailscale sees them.
MSYS_NO_PATHCONV=1 tailscale serve --bg --set-path / http://127.0.0.1:3000
MSYS_NO_PATHCONV=1 tailscale serve --bg --set-path /api/v1 http://127.0.0.1:8080/api/v1

echo "[tailscale] Done. Current config:"
tailscale serve status
