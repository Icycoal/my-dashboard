# My Dashboard

Personal health & finances dashboard: workouts, calories, and weight tracking, plus a full finances suite — cash flow, budgets, credit cards, net worth projections, Roth/401k contributions, and Plaid-linked accounts.

## Structure
- `backend/` — Rust (axum) REST API (port 8080)
- `web/` — Next.js web app (port 3000)
- `ios/` — SwiftUI iOS app

## Setup

Three ways to run it — pick whichever fits you:

| | You need | How |
|---|---|---|
| 🐳 [Docker](#-docker-easiest) | Docker Desktop only | `docker compose up` |
| 🤖 [AI-assisted](#-ai-assisted-setup) | Claude Code or Antigravity | *"set up the dashboard for me"* |
| 🛠️ [Native](#%EF%B8%8F-native-setup-rust--node) | Rust (rustup), Node 18+ | `./start.sh` |

### 🐳 Docker (easiest)

No dev tools needed. Install [Docker Desktop](https://docs.docker.com/get-started/get-docker/), then:

```bash
git clone https://github.com/Icycoal/my-dashboard.git
cd my-dashboard
cp backend/.env.example backend/.env    # Windows PowerShell: copy backend\.env.example backend\.env
docker compose up
```

The first build takes a few minutes. When it settles, open http://localhost:3000, register your account, then personalize the admin settings page. Your data persists in Docker volumes across restarts; stop with Ctrl-C or `docker compose down`.

On macOS/Linux, `./start.sh --docker` does the same but also generates a random JWT secret in `backend/.env` for you.

Plaid keys are optional — the app runs without them, only bank linking is disabled. Add them to `backend/.env` any time (see [Native setup](#%EF%B8%8F-native-setup-rust--node), step 2) and restart.

### 🤖 AI-assisted setup

The repo ships with agent instructions, so an AI coding assistant can do the whole setup for you — env files, Plaid keys, account creation, and personalizing the settings:

**With Claude Code** ([install](https://claude.com/claude-code)):

```bash
git clone https://github.com/Icycoal/my-dashboard.git
cd my-dashboard && claude
```

Then say: *"set up the dashboard for me"* (the bundled `/setup` skill kicks in).

**With Google Antigravity** ([download](https://antigravity.google)):

1. Download and install Antigravity, then clone this repo:
   `git clone https://github.com/Icycoal/my-dashboard.git`
2. Open the `my-dashboard` folder in Antigravity (**File → Open Folder**).
3. Ask the agent: *"set up the dashboard for me following the setup guide"* — it picks up the instructions in `AGENTS.md`, which point to the full guide in `.claude/skills/setup/SKILL.md`.

Either way, the agent will ask you for your personal values (birthday, pay details, Plaid keys) as it goes.

### 🛠️ Native setup (Rust + Node)

Requires the Rust toolchain (install via [rustup.rs](https://rustup.rs)) and Node 18+.

1. **Run everything**:

   ```bash
   ./start.sh
   ```

   On first run this creates `backend/.env` with a generated JWT secret, installs web dependencies, builds both apps (the Rust build takes a few minutes the first time), and starts the Rust backend on port 8080 plus the Next.js app on port 3000. Stop with `./stop.sh` (or Ctrl-C). If Rust or Node are missing, it tells you what to install — or falls back to Docker if you have it.

2. **(Optional) Add Plaid keys** to `backend/.env` to enable bank linking: `PLAID_CLIENT_ID` / `PLAID_SECRET` from the [Plaid dashboard](https://dashboard.plaid.com/developers/keys) (free sandbox tier works). Restart after editing.

3. **(Optional) Configure the web app** — copy `web/.env.local.example` to `web/.env.local` if you want the apartment agent.

4. **Create your account**: visit http://localhost:3000, register, then set your personal details (birth year, pay schedule, rates, etc.) in the admin settings page. Once your account exists, remove `ALLOW_REGISTER=true` from `backend/.env` to lock registration.

The SQLite databases (`backend/db.sqlite`, `web/data/`) are created automatically on first run and stay local — they are never committed.

## API quick test

```bash
# Register
curl -X POST http://localhost:8080/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"name":"Test","email":"test@example.com","password":"password123"}'

# Login (returns token)
curl -X POST http://localhost:8080/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","password":"password123"}'

# Log weight (use token from login response)
curl -X POST http://localhost:8080/api/v1/weight \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"weightLbs":185.5}'
```
