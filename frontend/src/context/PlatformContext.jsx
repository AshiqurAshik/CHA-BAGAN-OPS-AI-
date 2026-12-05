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
  const [collectorReason, setCollectorReason] = useState("");
  const [pipelineMode, setPipelineMode] = useState("");
  const [recentActivity, setRecentActivity] = useState([]);
  const [lastCheckedAt, setLastCheckedAt] = useState(null);
  const [incidents, setIncidents] = useState([]);
  const [selectedIncidentId, setSelectedIncidentId] = useState("");
  const [services, setServices] = useState([]);
  const [selectedServiceId, setSelectedServiceId] = useState("");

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
        const [healthRes, telemetryRes, historyRes, incRes, svcRes] = await Promise.allSettled([
          apiRequest("/health", { signal, timeoutMs: 8000 }),
          apiRequest(`/telemetry/status?scenarioId=${encodeURIComponent(environment)}`, {
            signal,
            timeoutMs: 8000,
          }),
          apiRequest("/platform/history", { signal, timeoutMs: 8000 }),
          apiRequest("/incidents", { signal, timeoutMs: 8000 }),
          apiRequest(`/slo/services?scenarioId=${encodeURIComponent(environment)}`, {
            signal,
            timeoutMs: 8000,
          }),
        ]);

        if (healthRes.status === "fulfilled") {
          setBackendStatus("CONNECTED");
        } else if (healthRes.reason?.name !== "AbortError") {
          setBackendStatus("UNAVAILABLE");
        }

        if (telemetryRes.status === "fulfilled") {
          setCollectorStatus(telemetryRes.value?.collector?.status || "UNAVAILABLE");
          setCollectorEndpoint(telemetryRes.value?.collector?.endpoint || "");
          setCollectorReason(telemetryRes.value?.collector?.reason || "");
          setPipelineMode(telemetryRes.value?.pipeline_mode || telemetryRes.value?.collector?.pipeline_mode || "");
        } else if (telemetryRes.reason?.name !== "AbortError") {
          setCollectorStatus("UNAVAILABLE");
          setCollectorReason("Telemetry status check failed or timed out");
        }

        if (historyRes.status === "fulfilled" && Array.isArray(historyRes.value)) {
          setRecentActivity(historyRes.value.slice(0, 12));
        }

        if (incRes.status === "fulfilled") {
          const list = Array.isArray(incRes.value) ? incRes.value : incRes.value?.incidents || [];
          setIncidents(list);
          setSelectedIncidentId((prev) => (prev && list.some((i) => i.id === prev) ? prev : list[0]?.id || ""));
        }

        if (svcRes.status === "fulfilled") {
          const svcList = Array.isArray(svcRes.value) ? svcRes.value : svcRes.value?.services || [];
          setServices(svcList);
          setSelectedServiceId((prev) => (prev && svcList.some((s) => s.id === prev) ? prev : svcList[0]?.id || ""));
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
        collectorReason,
        pipelineMode,
        recentActivity,
        lastCheckedAt,
        incidents,
        selectedIncidentId,
        setSelectedIncidentId,
        services,
        selectedServiceId,
        setSelectedServiceId,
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
