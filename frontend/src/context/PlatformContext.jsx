import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { apiRequest } from "../utils/api";

const PlatformContext = createContext(null);

export function PlatformProvider({ children }) {
  const [environment, setEnvironmentState] = useState(() => {
    try {
      const saved = localStorage.getItem("cha_bagan_env");
      return saved === "DEMO" || saved === "LIVE" ? saved : "LIVE";
    } catch {
      return "LIVE";
    }
  });

  const [backendStatus, setBackendStatus] = useState("CHECKING");
  const [collectorStatus, setCollectorStatus] = useState("CHECKING");
  const [collectorEndpoint, setCollectorEndpoint] = useState("");
  const [recentActivity, setRecentActivity] = useState([]);
  const [lastCheckedAt, setLastCheckedAt] = useState(null);

  const setEnvironment = useCallback((nextEnv) => {
    const normalized = nextEnv === "DEMO" ? "DEMO" : "LIVE";
    setEnvironmentState(normalized);
    try {
      localStorage.setItem("cha_bagan_env", normalized);
    } catch {
      // ignore storage errors
    }
  }, []);

  const refreshPlatformState = useCallback(
    async (signal) => {
      try {
        const [healthRes, telemetryRes, historyRes] = await Promise.allSettled([
          apiRequest("/health", { signal, timeoutMs: 8000 }),
          apiRequest(`/telemetry/status?scenarioId=${encodeURIComponent(environment)}`, {
            signal,
            timeoutMs: 8000,
          }),
          apiRequest("/platform/history", { signal, timeoutMs: 8000 }),
        ]);

        if (healthRes.status === "fulfilled") {
          setBackendStatus("CONNECTED");
        } else if (healthRes.reason?.name !== "AbortError") {
          setBackendStatus("UNAVAILABLE");
        }

        if (telemetryRes.status === "fulfilled") {
          setCollectorStatus(telemetryRes.value?.collector?.status || "UNAVAILABLE");
          setCollectorEndpoint(telemetryRes.value?.collector?.endpoint || "");
        } else if (telemetryRes.reason?.name !== "AbortError") {
          setCollectorStatus("UNAVAILABLE");
        }

        if (historyRes.status === "fulfilled" && Array.isArray(historyRes.value)) {
          setRecentActivity(historyRes.value.slice(0, 12));
        }

        setLastCheckedAt(new Date().toISOString());
      } catch {
        // handled per-promise above
      }
    },
    [environment]
  );

  useEffect(() => {
    const controller = new AbortController();
    refreshPlatformState(controller.signal);
    return () => controller.abort();
  }, [refreshPlatformState]);

  return (
    <PlatformContext.Provider
      value={{
        environment,
        setEnvironment,
        backendStatus,
        collectorStatus,
        collectorEndpoint,
        recentActivity,
        lastCheckedAt,
        refreshPlatformState,
      }}
    >
      {children}
    </PlatformContext.Provider>
  );
}

export function usePlatform() {
  const ctx = useContext(PlatformContext);
  if (!ctx) {
    throw new Error("usePlatform must be used within PlatformProvider");
  }
  return ctx;
}
