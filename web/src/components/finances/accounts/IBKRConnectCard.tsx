'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { financesRequest } from '@/lib/api';

interface IBKRStatus {
  gatewayReachable: boolean;
  authenticated: boolean;
  gatewayURL: string;
}

type State = 'checking' | 'not-running' | 'starting' | 'awaiting-login' | 'connected';

const GATEWAY_LOGIN_URL = 'http://localhost:5055';

async function fetchStatus(): Promise<IBKRStatus> {
  return financesRequest<IBKRStatus>('ibkr/status');
}

async function startGateway(): Promise<void> {
  await financesRequest<void>('ibkr/gateway/start', { method: 'POST' });
}

function StatusDot({ state }: { state: State }) {
  const colors: Record<State, string> = {
    connected:        'bg-emerald-400',
    'awaiting-login': 'bg-amber-400 animate-pulse',
    starting:         'bg-amber-400 animate-pulse',
    checking:         'bg-gray-600 animate-pulse',
    'not-running':    'bg-gray-600',
  };
  const labels: Record<State, string> = {
    connected:        'Connected',
    'awaiting-login': 'Awaiting login',
    starting:         'Starting…',
    checking:         'Checking…',
    'not-running':    'Not running',
  };
  return (
    <div className="flex items-center gap-1.5">
      <div className={`h-2 w-2 rounded-full ${colors[state]}`} />
      <span className="text-xs text-gray-500">{labels[state]}</span>
    </div>
  );
}

export default function IBKRConnectCard() {
  const [connState, setConnState] = useState<State>('checking');
  const [error, setError] = useState<string | null>(null);
  // Login URL comes from the backend's status response so the card always points
  // at the URL the backend is actually probing (IBKR_GATEWAY_URL), instead of a
  // hardcoded constant that can drift out of sync with backend/.env.
  const [gatewayUrl, setGatewayUrl] = useState<string>(GATEWAY_LOGIN_URL);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const errorCountRef = useRef(0);

  const stopPoll = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  const check = useCallback(async () => {
    try {
      const s = await fetchStatus();
      errorCountRef.current = 0;
      if (s.gatewayURL) setGatewayUrl(s.gatewayURL);
      if (s.authenticated) {
        setConnState('connected');
        setError(null);
        stopPoll();
      } else if (s.gatewayReachable) {
        setConnState('awaiting-login');
      } else {
        setConnState('not-running');
        stopPoll();
      }
    } catch (e) {
      errorCountRef.current += 1;
      setError(e instanceof Error ? e.message : String(e));
      // Only give up after 3 consecutive failures — one bad response shouldn't kill polling
      if (errorCountRef.current >= 3) {
        setConnState('not-running');
        stopPoll();
      }
    }
  }, [stopPoll]);

  useEffect(() => {
    check();
    return stopPoll;
  }, [check, stopPoll]);

  const startPolling = useCallback(() => {
    stopPoll();
    pollRef.current = setInterval(check, 2500);
  }, [check, stopPoll]);

  // Auto-start polling whenever we enter awaiting-login (covers the case where
  // the gateway is already running on page load and the user signs in manually)
  useEffect(() => {
    if (connState === 'awaiting-login') {
      startPolling();
    }
  }, [connState, startPolling]);

  // Self-healing connect. Escalates only as far as the current state requires:
  //   1. already authenticated → done, nothing touched
  //   2. gateway up, session lapsed → backend revives the brokerage session;
  //      only if that fails does the browser login page open
  //   3. gateway down → launch it, poll until reachable, then open login
  const handleStart = async () => {
    setError(null);
    setConnState('checking');

    let s: IBKRStatus | null = null;
    try { s = await fetchStatus(); } catch { /* backend down or gateway probe failed */ }
    if (s?.gatewayURL) setGatewayUrl(s.gatewayURL);
    if (s?.authenticated) { setConnState('connected'); stopPoll(); return; }

    const alreadyRunning = s?.gatewayReachable === true;
    setConnState('starting');
    try {
      // For a running gateway this doesn't spawn anything — the backend tries
      // to revive the lapsed session and returns OK if it succeeds.
      await startGateway();
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to start gateway';
      setError(msg);
      setConnState('not-running');
      return;
    }

    if (alreadyRunning) {
      // Session revival either worked (connected) or a login is needed.
      let after: IBKRStatus | null = null;
      try { after = await fetchStatus(); } catch { /* treat as needs-login */ }
      if (after?.authenticated) { setConnState('connected'); stopPoll(); return; }
      window.open(after?.gatewayURL || gatewayUrl, '_blank');
      setConnState('awaiting-login');
      startPolling();
      return;
    }

    // Fresh launch: the gateway is a Java app that can take 20-30 s to boot.
    // Poll until it's actually reachable, then hand off to awaiting-login —
    // a fixed delay opened a dead tab (often popup-blocked on top of that)
    // and looked like the button simply did nothing.
    const deadline = Date.now() + 60_000;
    const waitForGateway = async () => {
      let st: IBKRStatus | null = null;
      try { st = await fetchStatus(); } catch { /* backend hiccup — keep waiting */ }
      if (st?.gatewayURL) setGatewayUrl(st.gatewayURL);
      if (st?.authenticated) { setConnState('connected'); return; }
      if (st?.gatewayReachable) {
        // May be popup-blocked; awaiting-login still shows the explicit
        // "Open Login Page" button as the reliable path.
        window.open(st.gatewayURL || gatewayUrl, '_blank');
        setConnState('awaiting-login');
        startPolling();
        return;
      }
      if (Date.now() < deadline) {
        setTimeout(waitForGateway, 2500);
      } else {
        setError('Gateway did not come up within 60 s. Check that Java is installed and look at the backend logs for the gateway output.');
        setConnState('not-running');
      }
    };
    setTimeout(waitForGateway, 3000);
  };

  const handleOpenLogin = () => {
    window.open(gatewayUrl, '_blank');
    setConnState('awaiting-login');
    startPolling();
  };

  return (
    <div className="rounded-xl border border-white/[0.06] bg-gray-900/40 p-5">
      <div className="flex items-start justify-between">
        <div>
          <div className="font-medium text-gray-100">Interactive Brokers</div>
          <div className="mt-1 text-sm text-gray-500">Live portfolio · positions · P&L</div>
        </div>
        <StatusDot state={connState} />
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
          {error}
        </div>
      )}

      <div className="mt-4">
        {connState === 'connected' && (
          <div className="flex items-center gap-2 text-sm text-emerald-400">
            <span>Gateway authenticated — visit the</span>
            <a href="/finances/roth" className="underline underline-offset-2 hover:text-emerald-300">
              Investments page
            </a>
            <span>to sync portfolio data.</span>
          </div>
        )}

        {connState === 'awaiting-login' && (
          <div className="flex items-center gap-3">
            <button
              onClick={handleOpenLogin}
              className="rounded-lg border border-white/[0.08] px-3.5 py-2 text-sm font-medium text-gray-300 transition-colors hover:bg-white/5 hover:text-gray-100"
            >
              Open Login Page
            </button>
            <span className="text-xs text-gray-600">Waiting for you to log in…</span>
          </div>
        )}

        {connState === 'not-running' && (
          <div className="space-y-3">
            <p className="text-xs text-gray-500">
              The IBKR Client Portal Gateway needs to be running on this machine.
            </p>
            <div className="flex gap-2">
              <button
                onClick={handleStart}
                className="rounded-lg bg-white px-3.5 py-2 text-sm font-medium text-gray-950 transition-colors hover:bg-gray-100"
              >
                Start & Connect
              </button>
              <button
                onClick={() => { errorCountRef.current = 0; setError(null); setConnState('checking'); check(); startPolling(); }}
                className="rounded-lg border border-white/[0.08] px-3.5 py-2 text-sm font-medium text-gray-300 transition-colors hover:bg-white/5 hover:text-gray-100"
              >
                Recheck
              </button>
            </div>
          </div>
        )}

        {connState === 'starting' && (
          <p className="text-sm text-gray-500">Starting gateway — Java can take up to ~30 s to boot. The login page will open once it&apos;s reachable…</p>
        )}

        {connState === 'checking' && (
          <p className="text-sm text-gray-600">Checking connection…</p>
        )}
      </div>
    </div>
  );
}
