"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AppSettings, FinanceState } from "@/lib/finances-types";
import { authHeaders, getToken, healthRequest } from "@/lib/api";
import { birthdayOrNull, getClientAppSettings, initClientSettings } from "@/lib/clientSettings";
import { useFinanceStore, bumpSettingsVersion, markLoaded, markLoadSkipped, canReloadFromServer } from "@/lib/financeStore";

/**
 * Kicks off the two mount-time loads the finance module needs (admin
 * settings, then the user's saved finance state) and dispatches them into
 * useFinanceStore. Replaces the old FinanceProvider's role now that the
 * store is a Zustand store rather than a React Context — this component
 * renders no Context, it just bootstraps data once per session.
 */
export default function FinanceBootstrap({ children }: { children: ReactNode }) {
  const ran = useRef(false);
  // Settings live in a module singleton — if they're already loaded, skip the
  // blank gate on remount (the fetch below still refreshes them).
  const [settingsReady, setSettingsReady] = useState(() => birthdayOrNull(getClientAppSettings()?.finances) != null);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    // No silent defaults: generic values quietly poison every age/limit downstream,
    // so the finance pages don't render until real settings (incl. birthday) load.
    // 401 here usually means a HEALTH_JWT_SECRET mismatch; 500 usually means the
    // settings DB (web/data/dashboard.db) couldn't be opened.
    fetch("/api/admin/settings", { headers: authHeaders() })
      .then(async (r) => {
        if (!r.ok) throw new Error(`Couldn't load settings (HTTP ${r.status}).`);
        const data = (await r.json()) as AppSettings;
        if (!birthdayOrNull(data.finances)) {
          throw new Error("Birthday is not set — set Birth Year/Month/Day at /admin/settings.");
        }
        initClientSettings(data);
        bumpSettingsVersion();
        setSettingsError(null);
        setSettingsReady(true);
      })
      .catch((e) => {
        console.error("Admin settings load failed", e);
        setSettingsError(e instanceof Error ? e.message : "Couldn't load settings.");
      });

    if (!getToken()) {
      markLoadSkipped();
      return;
    }
    healthRequest<Partial<FinanceState>>("finances/data")
      .then((data) => {
        if (data && Object.keys(data).length > 0) {
          useFinanceStore.getState().dispatch({ type: "LOAD_STATE", state: data as FinanceState });
        }
        markLoaded(useFinanceStore.getState(), data?.transactions ?? []);
      })
      .catch(() => {
        markLoadSkipped();
      });
  }, []);

  // Each tab only loads finance state on mount, so a change made elsewhere (e.g. a
  // Plaid sync on localhost while this tab sits open over Tailscale) never shows up.
  // Re-fetch whenever the tab comes back into view — but only if nothing local is
  // unsaved, and drop the response if the user edited something while it was in flight.
  useEffect(() => {
    function refresh() {
      if (document.visibilityState !== "visible" || !getToken() || !canReloadFromServer()) return;
      const before = useFinanceStore.getState();
      healthRequest<Partial<FinanceState>>("finances/data")
        .then((data) => {
          if (!data || Object.keys(data).length === 0) return;
          if (useFinanceStore.getState() !== before || !canReloadFromServer()) return;
          useFinanceStore.getState().dispatch({ type: "LOAD_STATE", state: data as FinanceState });
          markLoaded(useFinanceStore.getState(), data.transactions ?? []);
        })
        .catch(() => {});
    }
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  if (settingsError) {
    return (
      <div className="mx-auto mt-16 max-w-lg rounded-2xl border border-red-500/30 bg-red-950/30 p-6 text-sm text-red-200">
        <p className="font-medium text-red-100">Finance settings unavailable</p>
        <p className="mt-2">{settingsError}</p>
        <a href="/admin/settings" className="mt-4 inline-block text-red-100 underline">Open settings</a>
      </div>
    );
  }
  if (!settingsReady) return null;

  return <>{children}</>;
}
