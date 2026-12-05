import React, { useCallback, useEffect, useMemo, useState } from "react";
import { io } from "socket.io-client";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  History as HistoryIcon,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { API_ORIGIN, apiRequest } from "../utils/api";

const SERVICES = ["cha-bagan-backend", "gateway-edge", "payment-processor", "checkout-api"];

const RISK_BADGE = {
  LOW: "bg-[#56D6B0]/15 text-[#56D6B0] border-[#56D6B0]/30",
  MEDIUM: "bg-[#F4B95F]/15 text-[#F4B95F] border-[#F4B95F]/30",
  HIGH: "bg-[#F16D78]/15 text-[#F16D78] border-[#F16D78]/30",
};

const STATUS_BADGE = {
  COMPLETED: "bg-[#56D6B0]/15 text-[#56D6B0] border-[#56D6B0]/30",
  VERIFIED_IMPROVED: "bg-[#56D6B0]/15 text-[#56D6B0] border-[#56D6B0]/30",
  VERIFIED_NEUTRAL: "bg-[#36B8D8]/15 text-[#36B8D8] border-[#36B8D8]/30",
  APPROVED: "bg-[#36B8D8]/15 text-[#36B8D8] border-[#36B8D8]/30",
  AUTO_APPROVED: "bg-[#8D83FF]/15 text-[#8D83FF] border-[#8D83FF]/30",
  PENDING: "bg-[#F4B95F]/15 text-[#F4B95F] border-[#F4B95F]/30",
  EXECUTING: "bg-[#36B8D8]/15 text-[#36B8D8] border-[#36B8D8]/30",
  ROLLED_BACK: "bg-[#F16D78]/15 text-[#F16D78] border-[#F16D78]/30",
  REJECTED: "bg-slate-500/20 text-slate-300 border-slate-500/30",
  BLOCKED: "bg-[#F16D78]/15 text-[#F16D78] border-[#F16D78]/30",
  NOT_STARTED: "bg-slate-700/30 text-slate-300 border-slate-600/40",
};

const SCENARIO_PRESETS = [
  { id: "live", label: "Live Telemetry (Default)", overrides: null },
  {
    id: "cpu_spike",
    label: "Test: CPU Bottleneck (86% CPU)",
    overrides: { cpu_pct: 86, event_loop_pct: 74, p95_latency_ms: 420, error_rate_pct: 0.8 },
  },
  {
    id: "latency_spike",
    label: "Test: API Tail Latency (480ms P95)",
    overrides: { cpu_pct: 54, p95_latency_ms: 480, avg_latency_ms: 210, error_rate_pct: 0.4 },
  },
  {
    id: "db_pool",
    label: "Test: DB Slow Query & Pool Contention",
    overrides: { db_avg_latency_ms: 165, p95_latency_ms: 390, error_rate_pct: 0.6 },
  },
  {
    id: "memory_pressure",
    label: "Test: Memory Pressure (88% Used)",
    overrides: { memory_used_pct: 88, heap_used_mb: 440 },
  },
];

export default function AutonomousOptimization() {
  const [selectedService, setSelectedService] = useState("cha-bagan-backend");
  const [scenarioId, setScenarioId] = useState("live");
  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState(null);
  const [banner, setBanner] = useState(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const [historyFilter, setHistoryFilter] = useState("ALL");

  const fetchOverview = useCallback(async () => {
    try {
      const data = await apiRequest(`/optimization/overview?service=${encodeURIComponent(selectedService)}`);
      setOverview(data);
      setError(null);
    } catch (err) {
      setError(err.message || "Failed to load optimization overview");
    } finally {
      setLoading(false);
    }
  }, [selectedService]);

  useEffect(() => {
    fetchOverview();
    const timer = setInterval(fetchOverview, 10000);
    return () => clearInterval(timer);
  }, [fetchOverview]);

  useEffect(() => {
    if (/\.vercel\.app$/i.test(new URL(API_ORIGIN).hostname)) return undefined;
    const socket = io(API_ORIGIN, { transports: ["websocket", "polling"], reconnectionAttempts: 3 });

    socket.on("connect", () => setSocketConnected(true));
    socket.on("disconnect", () => setSocketConnected(false));
    socket.on("optimization:recommendation", () => fetchOverview());
    socket.on("optimization:execution", () => fetchOverview());
    socket.on("optimization:verification", () => fetchOverview());
    socket.on("optimization:rollback", () => fetchOverview());
    socket.on("optimization:policy", () => fetchOverview());

    return () => {
      socket.disconnect();
    };
  }, [fetchOverview]);

  const handleAnalyze = async () => {
    setAnalyzing(true);
    setBanner(null);
    try {
      const preset = SCENARIO_PRESETS.find((s) => s.id === scenarioId);
      const res = await apiRequest("/optimization/analyze", {
        method: "POST",
        body: JSON.stringify({
          service_name: selectedService,
          overrides: preset?.overrides || null,
        }),
      });
      const count = res?.recommendations_created?.length || 0;
      setBanner(
        count > 0
          ? `Analysis complete: generated ${count} optimization recommendation(s) for ${selectedService}.`
          : `Analysis complete: ${selectedService} is operating within healthy thresholds.`
      );
      await fetchOverview();
    } catch (err) {
      setError(err.message);
    } finally {
      setAnalyzing(false);
    }
  };

  const handlePolicyToggle = async (field, value) => {
    setBusyId(`policy-${field}`);
    try {
      await apiRequest("/optimization/policies", {
        method: "PUT",
        body: JSON.stringify({ [field]: value }),
      });
      await fetchOverview();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  const handleRecAction = async (id, action, body = {}) => {
    setBusyId(`${id}-${action}`);
    setError(null);
    try {
      await apiRequest(`/optimization/recommendations/${id}/${action}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setBanner(`Action '${action}' completed for recommendation ${id.slice(0, 8)}.`);
      await fetchOverview();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  const filteredHistory = useMemo(() => {
    const rows = overview?.history || [];
    if (historyFilter === "ALL") return rows;
    return rows.filter((h) => h.outcome === historyFilter);
  }, [overview, historyFilter]);

  const policy = overview?.policy || {};
  const telemetry = overview?.telemetry || {};
  const metrics = telemetry.metrics || {};
  const runtime = telemetry.runtime_state || {};
  const predictions = overview?.analysis?.predictions || [];
  const recommendations = overview?.recommendations || [];
  const counts = overview?.counts || {};

  return (
    <div className="space-y-6 text-slate-100">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#1E324A] bg-[#0C1421] p-5">
        <div>
          <div className="flex items-center gap-2.5">
            <Cpu className="h-6 w-6 text-[#56D6B0]" />
            <h1 className="text-xl font-semibold tracking-tight text-white">
              Autonomous Optimization Engine
            </h1>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                overview?.engine_status === "EMERGENCY_STOPPED"
                  ? "border-[#F16D78]/40 bg-[#F16D78]/15 text-[#F16D78]"
                  : overview?.engine_status === "AUTONOMOUS_ACTIVE"
                    ? "border-[#56D6B0]/40 bg-[#56D6B0]/15 text-[#56D6B0]"
                    : "border-[#36B8D8]/40 bg-[#36B8D8]/15 text-[#36B8D8]"
              }`}
            >
              {overview?.engine_status || "SUPERVISED_MODE"}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Collect → Analyze → Diagnose → Optimize → Execute → Verify → Learn
            {" · "}
            Queue: <span className="text-slate-200">{overview?.queue?.mode || "in-process"}</span>
            {" · "}
            Socket.IO:{" "}
            <span className={socketConnected ? "text-[#56D6B0]" : "text-slate-400"}>
              {socketConnected ? "Live Connected" : "Polling Fallback"}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedService}
            onChange={(e) => setSelectedService(e.target.value)}
            className="rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-2 text-xs text-slate-100 outline-none focus:border-[#36B8D8]"
          >
            {SERVICES.map((svc) => (
              <option key={svc} value={svc}>
                {svc}
              </option>
            ))}
          </select>

          <select
            value={scenarioId}
            onChange={(e) => setScenarioId(e.target.value)}
            className="rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-2 text-xs text-slate-100 outline-none focus:border-[#36B8D8]"
          >
            {SCENARIO_PRESETS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>

          <button
            onClick={handleAnalyze}
            disabled={analyzing}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#56D6B0] px-3.5 py-2 text-xs font-semibold text-[#080D16] transition hover:bg-[#45c29d] disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {analyzing ? "Analyzing..." : "Analyze & Optimize"}
          </button>

          <button
            onClick={fetchOverview}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-2 text-xs text-slate-200 hover:border-[#36B8D8]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-3 text-xs text-[#F16D78]">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {banner && (
        <div className="flex items-center justify-between rounded-lg border border-[#56D6B0]/40 bg-[#56D6B0]/10 px-4 py-3 text-xs text-[#56D6B0]">
          <span>{banner}</span>
          <button onClick={() => setBanner(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* A. Optimization Overview & Policy Controls */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-5">
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="text-xs text-slate-400">Pending Approvals</div>
          <div className="mt-1 text-2xl font-bold text-[#F4B95F]">{counts.pending_approvals ?? 0}</div>
          <div className="mt-1 text-[11px] text-slate-400">Awaiting operator review</div>
        </div>
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="text-xs text-slate-400">Verified Improvements</div>
          <div className="mt-1 text-2xl font-bold text-[#56D6B0]">{counts.successful_optimizations ?? 0}</div>
          <div className="mt-1 text-[11px] text-slate-400">Closed-loop validated</div>
        </div>
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="text-xs text-slate-400">Safe Rollbacks</div>
          <div className="mt-1 text-2xl font-bold text-[#F16D78]">{counts.rollbacks ?? 0}</div>
          <div className="mt-1 text-[11px] text-slate-400">Auto/manual restorations</div>
        </div>
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="text-xs text-slate-400">Active Incident Conflicts</div>
          <div className="mt-1 text-2xl font-bold text-[#36B8D8]">{counts.active_incident_conflicts ?? 0}</div>
          <div className="mt-1 text-[11px] text-slate-400">Blocks conflicting mutations</div>
        </div>
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-300">
            <Sliders className="h-3.5 w-3.5 text-[#8D83FF]" />
            Safety Controls
          </div>
          <div className="flex flex-col gap-2 text-xs">
            <button
              onClick={() => handlePolicyToggle("auto_optimization_enabled", !policy.auto_optimization_enabled)}
              disabled={busyId === "policy-auto_optimization_enabled"}
              className={`rounded-md border px-2.5 py-1 text-left font-medium transition ${
                policy.auto_optimization_enabled
                  ? "border-[#56D6B0]/40 bg-[#56D6B0]/15 text-[#56D6B0]"
                  : "border-slate-600/50 bg-[#111D2B] text-slate-300"
              }`}
            >
              Auto-Optimize (Cat A): {policy.auto_optimization_enabled ? "ON" : "OFF"}
            </button>
            <button
              onClick={() => handlePolicyToggle("emergency_stop_active", !policy.emergency_stop_active)}
              disabled={busyId === "policy-emergency_stop_active"}
              className={`rounded-md border px-2.5 py-1 text-left font-medium transition ${
                policy.emergency_stop_active
                  ? "border-[#F16D78]/50 bg-[#F16D78]/20 text-[#F16D78]"
                  : "border-slate-600/50 bg-[#111D2B] text-slate-300"
              }`}
            >
              Emergency Stop: {policy.emergency_stop_active ? "ACTIVE" : "CLEAR"}
            </button>
          </div>
        </div>
      </div>

      {/* B. Live Performance Monitoring & Predictive Warnings */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4 lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Activity className="h-4 w-4 text-[#36B8D8]" />
              Live Performance & Infrastructure State ({selectedService})
            </div>
            <span className="text-[11px] text-slate-400">
              Updated {telemetry.collected_at ? new Date(telemetry.collected_at).toLocaleTimeString() : "—"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-[#172638] bg-[#111D2B] p-3">
              <div className="text-[11px] text-slate-400">CPU Usage</div>
              <div className="mt-1 text-lg font-semibold text-white">{metrics.cpu_pct ?? 0}%</div>
            </div>
            <div className="rounded-lg border border-[#172638] bg-[#111D2B] p-3">
              <div className="text-[11px] text-slate-400">Memory Used</div>
              <div className="mt-1 text-lg font-semibold text-white">{metrics.memory_used_pct ?? 0}%</div>
            </div>
            <div className="rounded-lg border border-[#172638] bg-[#111D2B] p-3">
              <div className="text-[11px] text-slate-400">P95 Latency</div>
              <div className="mt-1 text-lg font-semibold text-[#36B8D8]">{metrics.p95_latency_ms ?? 0} ms</div>
            </div>
            <div className="rounded-lg border border-[#172638] bg-[#111D2B] p-3">
              <div className="text-[11px] text-slate-400">Error Rate</div>
              <div className="mt-1 text-lg font-semibold text-[#F4B95F]">{metrics.error_rate_pct ?? 0}%</div>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-6">
            <div className="rounded bg-[#080D16] px-2.5 py-2">
              <span className="block text-[10px] text-slate-400">Replicas</span>
              <span className="font-semibold text-white">{runtime.replicas ?? 2}</span>
            </div>
            <div className="rounded bg-[#080D16] px-2.5 py-2">
              <span className="block text-[10px] text-slate-400">Concurrency</span>
              <span className="font-semibold text-white">{runtime.worker_concurrency ?? 4}</span>
            </div>
            <div className="rounded bg-[#080D16] px-2.5 py-2">
              <span className="block text-[10px] text-slate-400">CPU Limit</span>
              <span className="font-semibold text-white">{runtime.cpu_limit_millicores ?? 1000}m</span>
            </div>
            <div className="rounded bg-[#080D16] px-2.5 py-2">
              <span className="block text-[10px] text-slate-400">Mem Limit</span>
              <span className="font-semibold text-white">{runtime.memory_limit_mb ?? 512}MB</span>
            </div>
            <div className="rounded bg-[#080D16] px-2.5 py-2">
              <span className="block text-[10px] text-slate-400">Cache</span>
              <span className="font-semibold text-[#56D6B0]">{runtime.cache_enabled ? "ON" : "OFF"}</span>
            </div>
            <div className="rounded bg-[#080D16] px-2.5 py-2">
              <span className="block text-[10px] text-slate-400">DB Pool</span>
              <span className="font-semibold text-white">{runtime.db_pool_size ?? 10}</span>
            </div>
          </div>
        </div>

        {/* Predictive Trend Analysis */}
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
            <TrendingUp className="h-4 w-4 text-[#8D83FF]" />
            Predictive Trend Warnings
          </div>
          {predictions.length === 0 ? (
            <div className="rounded-lg border border-[#172638] bg-[#111D2B] p-4 text-xs text-slate-400">
              No saturation or SLO breach trends detected in the rolling window.
            </div>
          ) : (
            <div className="space-y-2.5">
              {predictions.map((p, idx) => (
                <div key={idx} className="rounded-lg border border-[#F4B95F]/30 bg-[#F4B95F]/10 p-3 text-xs">
                  <div className="flex items-center justify-between font-semibold text-[#F4B95F]">
                    <span>{p.signal}</span>
                    <span>{p.risk}</span>
                  </div>
                  <p className="mt-1 text-slate-300">{p.forecast}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* C, D, E. Recommendations, Execution & Closed-Loop Verification */}
      <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShieldCheck className="h-4 w-4 text-[#56D6B0]" />
            Optimization Recommendations, Execution & Verification
          </div>
          <span className="text-xs text-slate-400">{recommendations.length} record(s)</span>
        </div>

        {recommendations.length === 0 ? (
          <div className="rounded-lg border border-[#172638] bg-[#111D2B] p-6 text-center text-xs text-slate-400">
            No optimization recommendations yet. Click <span className="text-[#56D6B0]">Analyze & Optimize</span> above to run a cycle.
          </div>
        ) : (
          <div className="space-y-3">
            {recommendations.map((rec) => (
              <div key={rec.id} className="rounded-xl border border-[#172638] bg-[#111D2B] p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-white">{rec.action_type}</span>
                      <span className="rounded border border-slate-600/40 bg-[#080D16] px-2 py-0.5 text-[11px] text-slate-300">
                        {rec.service_name}
                      </span>
                      <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${RISK_BADGE[rec.risk_level] || RISK_BADGE.MEDIUM}`}>
                        Cat {rec.risk_category} · {rec.risk_level}
                      </span>
                      <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE[rec.approval_status] || STATUS_BADGE.PENDING}`}>
                        Approval: {rec.approval_status}
                      </span>
                      <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE[rec.execution_status] || STATUS_BADGE.NOT_STARTED}`}>
                        Exec: {rec.execution_status}
                      </span>
                      <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE[rec.verification_status] || STATUS_BADGE.PENDING}`}>
                        Verify: {rec.verification_status}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-slate-200">{rec.detected_problem}</p>
                    <p className="mt-0.5 text-[11px] text-slate-400">{rec.root_cause_hypothesis}</p>
                  </div>

                  <div className="text-right">
                    <div className="text-[11px] text-slate-400">Decision Score</div>
                    <div className="text-lg font-bold text-[#56D6B0]">{rec.decision_score}/100</div>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-1 gap-2 rounded-lg bg-[#080D16] p-3 text-[11px] text-slate-300 md:grid-cols-3">
                  <div>
                    <span className="text-slate-400">Expected Improvement:</span>{" "}
                    <span className="text-slate-100">{rec.expected_improvement}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">SLO Impact:</span>{" "}
                    <span className="text-slate-100">{rec.slo_impact}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Params:</span>{" "}
                    <code className="text-[#36B8D8]">{JSON.stringify(rec.action_params)}</code>
                  </div>
                </div>

                {rec.verification_result && (
                  <div className="mt-2 rounded-lg border border-[#36B8D8]/30 bg-[#36B8D8]/10 px-3 py-2 text-[11px] text-slate-200">
                    Verification: {rec.verification_result.status} · Latency delta:{" "}
                    {rec.verification_result.latency_delta_pct}% · Error delta:{" "}
                    {rec.verification_result.error_delta_pct}%
                  </div>
                )}

                {rec.rollback_reason && (
                  <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-[#F16D78]/30 bg-[#F16D78]/10 px-3 py-2 text-[11px] text-[#F16D78]">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {rec.rollback_reason}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {rec.approval_status === "PENDING" && (
                    <>
                      <button
                        onClick={() => handleRecAction(rec.id, "approve")}
                        disabled={Boolean(busyId)}
                        className="inline-flex items-center gap-1 rounded-md bg-[#36B8D8] px-3 py-1.5 text-xs font-semibold text-[#080D16] hover:bg-[#2ca7c7] disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Approve
                      </button>
                      <button
                        onClick={() => handleRecAction(rec.id, "reject", { reason: "Operator rejected recommendation" })}
                        disabled={Boolean(busyId)}
                        className="inline-flex items-center gap-1 rounded-md border border-[#F16D78]/40 bg-[#F16D78]/15 px-3 py-1.5 text-xs font-medium text-[#F16D78] hover:bg-[#F16D78]/25 disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Reject
                      </button>
                    </>
                  )}

                  {["APPROVED", "AUTO_APPROVED"].includes(rec.approval_status) &&
                    rec.execution_status === "NOT_STARTED" && (
                      <button
                        onClick={() => handleRecAction(rec.id, "execute")}
                        disabled={Boolean(busyId)}
                        className="inline-flex items-center gap-1 rounded-md bg-[#56D6B0] px-3 py-1.5 text-xs font-semibold text-[#080D16] hover:bg-[#45c29d] disabled:opacity-50"
                      >
                        <Play className="h-3.5 w-3.5" />
                        Execute Optimization
                      </button>
                    )}

                  {rec.execution_status === "COMPLETED" && rec.verification_status === "PENDING" && (
                    <button
                      onClick={() => handleRecAction(rec.id, "verify")}
                      disabled={Boolean(busyId)}
                      className="inline-flex items-center gap-1 rounded-md bg-[#8D83FF] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#7b70f0] disabled:opacity-50"
                    >
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Verify Impact
                    </button>
                  )}

                  {rec.execution_status === "COMPLETED" && (
                    <button
                      onClick={() => handleRecAction(rec.id, "rollback", { reason: "Manual operator rollback" })}
                      disabled={Boolean(busyId)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#F16D78]/40 bg-[#F16D78]/15 px-3 py-1.5 text-xs font-medium text-[#F16D78] hover:bg-[#F16D78]/25 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Rollback
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* F. Optimization History */}
      <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <HistoryIcon className="h-4 w-4 text-[#F4B95F]" />
            Optimization Learning History
          </div>
          <div className="flex gap-1.5 text-xs">
            {["ALL", "SUCCESS", "NEUTRAL", "ROLLED_BACK", "REJECTED"].map((f) => (
              <button
                key={f}
                onClick={() => setHistoryFilter(f)}
                className={`rounded-md px-2.5 py-1 ${
                  historyFilter === f
                    ? "bg-[#36B8D8] font-semibold text-[#080D16]"
                    : "border border-[#1E324A] bg-[#111D2B] text-slate-300"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#1E324A] text-[11px] uppercase text-slate-400">
              <tr>
                <th className="py-2 pr-3">Service</th>
                <th className="py-2 pr-3">Action</th>
                <th className="py-2 pr-3">Score</th>
                <th className="py-2 pr-3">Outcome</th>
                <th className="py-2 pr-3">Actor</th>
                <th className="py-2 pr-3">Summary</th>
                <th className="py-2">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#172638]">
              {filteredHistory.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-4 text-center text-slate-400">
                    No optimization history entries yet.
                  </td>
                </tr>
              ) : (
                filteredHistory.map((row) => (
                  <tr key={row.id} className="text-slate-200">
                    <td className="py-2 pr-3 font-medium">{row.service_name}</td>
                    <td className="py-2 pr-3">{row.action_type}</td>
                    <td className="py-2 pr-3">{row.decision_score}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                          row.outcome === "SUCCESS"
                            ? "bg-[#56D6B0]/15 text-[#56D6B0]"
                            : row.outcome === "ROLLED_BACK"
                              ? "bg-[#F16D78]/15 text-[#F16D78]"
                              : "bg-slate-700/40 text-slate-300"
                        }`}
                      >
                        {row.outcome}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-slate-400">{row.actor}</td>
                    <td className="py-2 pr-3 text-slate-300">{row.summary}</td>
                    <td className="py-2 text-slate-400">{new Date(row.created_at).toLocaleTimeString()}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
