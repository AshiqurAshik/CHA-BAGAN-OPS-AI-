import React, { useCallback, useEffect, useMemo, useState } from "react";
import { formatDistanceToNow } from "date-fns";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Cpu,
  Database,
  FileText,
  Gauge,
  GitBranch,
  HeartPulse,
  RefreshCw,
  Server,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import StatCard from "../components/dashboard/StatCard";
import { apiRequest, normalizeApiError } from "../utils/api";

const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:5000/api";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "metrics", label: "Metrics Explorer" },
  { id: "logs", label: "Log Explorer" },
  { id: "traces", label: "Trace Explorer" },
  { id: "slo", label: "SLO Management" },
  { id: "budget", label: "Error Budget" },
  { id: "alerts", label: "Alerts" },
  { id: "health", label: "Platform Health" },
];

export default function MonitoringCommandCenter() {
  const [activeTab, setActiveTab] = useState("overview");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [overview, setOverview] = useState(null);
  const [history, setHistory] = useState([]);
  const [logs, setLogs] = useState([]);
  const [logLevel, setLogLevel] = useState("ALL");
  const [logSearch, setLogSearch] = useState("");
  const [selectedLog, setSelectedLog] = useState(null);
  const [sseConnected, setSseConnected] = useState(false);

  const [traces, setTraces] = useState([]);
  const [traceSearch, setTraceSearch] = useState("");
  const [selectedTrace, setSelectedTrace] = useState(null);

  const [sloConfigs, setSloConfigs] = useState([]);
  const [sloEval, setSloEval] = useState(null);
  const [sloForm, setSloForm] = useState({
    service_name: "cha-bagan-backend",
    availability_target: 99.9,
    latency_target_ms: 500,
    latency_compliance_pct: 95,
    success_rate_target: 99,
    evaluation_window_days: 30,
    warning_threshold_pct: 50,
    critical_threshold_pct: 0,
  });

  const [alerts, setAlerts] = useState([]);
  const [lastUpdated, setLastUpdated] = useState(null);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [ov, hist, lg, tr, cfgs, ev, al] = await Promise.all([
        apiRequest("/monitoring/overview"),
        apiRequest("/monitoring/metrics/history?limit=60"),
        apiRequest(`/monitoring/logs?level=${encodeURIComponent(logLevel)}&search=${encodeURIComponent(logSearch)}&limit=80`),
        apiRequest(`/monitoring/traces${traceSearch ? `?traceId=${encodeURIComponent(traceSearch)}` : ""}`),
        apiRequest("/monitoring/slo"),
        apiRequest("/monitoring/slo/evaluation"),
        apiRequest("/monitoring/alerts"),
      ]);
      setOverview(ov);
      setHistory(Array.isArray(hist) ? hist : []);
      setLogs(lg?.logs || []);
      setTraces(tr?.traces || []);
      setSloConfigs(Array.isArray(cfgs) ? cfgs : []);
      setSloEval(ev);
      setAlerts(Array.isArray(al) ? al : []);
      setLastUpdated(new Date().toISOString());
    } catch (err) {
      setError(normalizeApiError(err, "MONITORING"));
    } finally {
      setLoading(false);
    }
  }, [logLevel, logSearch, traceSearch]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Real-time polling (every 4s when enabled)
  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      loadAll();
    }, 4000);
    return () => clearInterval(timer);
  }, [autoRefresh, loadAll]);

  // Real-time SSE for live logs & alerts with cleanup
  useEffect(() => {
    const logSource = new EventSource(`${API_BASE}/monitoring/logs/stream`);
    const alertSource = new EventSource(`${API_BASE}/monitoring/alerts/stream`);

    logSource.onopen = () => setSseConnected(true);
    logSource.onerror = () => setSseConnected(false);
    logSource.addEventListener("log", (ev) => {
      try {
        const entry = JSON.parse(ev.data);
        setLogs((prev) => [entry, ...prev].slice(0, 120));
      } catch {}
    });

    alertSource.addEventListener("alert", (ev) => {
      try {
        const alert = JSON.parse(ev.data);
        setAlerts((prev) => {
          const rest = prev.filter((a) => a.id !== alert.id);
          return [alert, ...rest];
        });
      } catch {}
    });

    return () => {
      logSource.close();
      alertSource.close();
      setSseConnected(false);
    };
  }, []);

  const handleSaveSlo = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest("/monitoring/slo", {
        method: "POST",
        headers: { "x-operator-role": "admin" },
        body: JSON.stringify(sloForm),
      });
      await loadAll();
    } catch (err) {
      setError(normalizeApiError(err, "R8_SLO_SAVE"));
    }
  };

  const handleAcknowledgeAlert = async (alertId) => {
    try {
      await apiRequest(`/monitoring/alerts/${alertId}/acknowledge`, {
        method: "PATCH",
        headers: { "x-operator-role": "sre-operator" },
        body: JSON.stringify({ actor: "sre-operator" }),
      });
      await loadAll();
    } catch (err) {
      setError(normalizeApiError(err, "R8_ALERT_ACK"));
    }
  };

  const m = overview?.metrics || {};
  const health = overview?.health || {};
  const eb = sloEval?.error_budget || {};
  const sli = sloEval?.sli || {};

  const chartData = useMemo(
    () =>
      history.map((pt) => ({
        time: pt.timestamp ? new Date(pt.timestamp).toLocaleTimeString() : "",
        rps: pt.rps,
        p95: pt.p95_latency_ms,
        err: pt.error_rate_pct,
        cpu: pt.cpu_pct,
        mem: pt.memory_mb,
      })),
    [history]
  );

  return (
    <div className="space-y-5 text-[#F1F5F9]">
      {/* Header */}
      <Card className="border-slate-700/40 bg-[#111D2B]/90">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <HeartPulse className="h-5 w-5 text-[#56D6B0]" />
              <h1 className="text-lg font-semibold tracking-tight">Observability & SLO Command Center (R7 / R8 / R13)</h1>
              <Badge tone={health.overall_status === "HEALTHY" ? "success" : health.overall_status === "DEGRADED" ? "warning" : "danger"}>
                Platform: {health.overall_status || "CHECKING"}
              </Badge>
              <Badge tone={sseConnected ? "success" : "warning"}>
                SSE Stream: {sseConnected ? "LIVE" : "RECONNECTING"}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-[#94A3B8]">
              Prometheus + OpenTelemetry + Winston/Loki + Jaeger + R8 SLO & Error Budget + R13 Platform Self-Monitoring.
              {lastUpdated && ` · Updated ${formatDistanceToNow(new Date(lastUpdated), { addSuffix: true })}`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant={autoRefresh ? "primary" : "secondary"} onClick={() => setAutoRefresh((v) => !v)}>
              Auto-Refresh: {autoRefresh ? "ON (4s)" : "OFF"}
            </Button>
            <Button size="sm" variant="secondary" onClick={loadAll}>
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
          </div>
        </div>

        {error && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-[#F16D78]/40 bg-[#F16D78]/10 px-3 py-2 text-xs text-[#F16D78]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{error.message}</span>
          </div>
        )}

        <div className="mt-4 flex flex-wrap gap-1.5 border-t border-slate-800 pt-3">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                activeTab === t.id
                  ? "border-[#56D6B0]/50 bg-[#56D6B0]/15 text-[#56D6B0]"
                  : "border-slate-700/50 bg-[#0C1421] text-[#94A3B8] hover:text-[#F1F5F9]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </Card>

      {loading ? (
        <Card><Loader label="Loading observability telemetry..." /></Card>
      ) : (
        <>
          {(activeTab === "overview" || activeTab === "metrics") && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <StatCard label="Total Requests" value={m.total_requests ?? 0} subtitle={`${m.requests_per_second ?? 0} req/s`} icon={Activity} />
                <StatCard label="P95 / P99 Latency" value={`${m.p95_latency_ms ?? 0}ms`} subtitle={`P99: ${m.p99_latency_ms ?? 0}ms · Avg: ${m.avg_response_time_ms ?? 0}ms`} icon={Gauge} />
                <StatCard label="Error Rate" value={`${m.error_rate_pct ?? 0}%`} subtitle={`5xx: ${m.responses_5xx ?? 0} · 4xx: ${m.responses_4xx ?? 0}`} icon={AlertTriangle} />
                <StatCard label="Node.js CPU / Heap" value={`${m.infrastructure?.process?.cpu_usage_pct ?? 0}%`} subtitle={`Heap: ${m.infrastructure?.process?.heap_used_mb ?? 0} MB`} icon={Cpu} />
                <StatCard label="Active Requests" value={m.active_requests ?? 0} subtitle={`${health.healthy_count ?? 0}/${health.total_services ?? 7} services healthy`} icon={Server} />
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Card className="border-slate-700/40 bg-[#111D2B]">
                  <h2 className="mb-3 text-sm font-semibold">API Throughput (RPS) & P95 Latency (ms)</h2>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                        <XAxis dataKey="time" stroke="#94A3B8" fontSize={10} />
                        <YAxis stroke="#94A3B8" fontSize={10} />
                        <Tooltip contentStyle={{ backgroundColor: "#0C1421", borderColor: "#334155", fontSize: 12 }} />
                        <Area type="monotone" dataKey="rps" name="RPS" stroke="#56D6B0" fill="#56D6B0" fillOpacity={0.15} />
                        <Area type="monotone" dataKey="p95" name="P95 (ms)" stroke="#36B8D8" fill="#36B8D8" fillOpacity={0.15} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </Card>

                <Card className="border-slate-700/40 bg-[#111D2B]">
                  <h2 className="mb-3 text-sm font-semibold">Process CPU (%) & Heap Memory (MB)</h2>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                        <XAxis dataKey="time" stroke="#94A3B8" fontSize={10} />
                        <YAxis stroke="#94A3B8" fontSize={10} />
                        <Tooltip contentStyle={{ backgroundColor: "#0C1421", borderColor: "#334155", fontSize: 12 }} />
                        <Area type="monotone" dataKey="cpu" name="CPU %" stroke="#8D83FF" fill="#8D83FF" fillOpacity={0.18} />
                        <Area type="monotone" dataKey="mem" name="Heap MB" stroke="#F4B95F" fill="#F4B95F" fillOpacity={0.15} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
              </div>
            </div>
          )}

          {activeTab === "logs" && (
            <Card className="border-slate-700/40 bg-[#111D2B]">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <FileText className="h-4 w-4 text-[#36B8D8]" /> Live Log Explorer (Winston / Loki + SSE)
                </h2>
                <div className="flex flex-wrap gap-2">
                  <select
                    value={logLevel}
                    onChange={(e) => setLogLevel(e.target.value)}
                    className="rounded-xl border border-slate-700/60 bg-[#0C1421] px-3 py-1.5 text-xs"
                  >
                    <option value="ALL">ALL LEVELS</option>
                    <option value="INFO">INFO</option>
                    <option value="WARN">WARN</option>
                    <option value="ERROR">ERROR</option>
                    <option value="DEBUG">DEBUG</option>
                  </select>
                  <input
                    type="text"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    placeholder="Search message or trace_id..."
                    className="rounded-xl border border-slate-700/60 bg-[#0C1421] px-3 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div className="max-h-96 space-y-1.5 overflow-y-auto">
                {logs.map((l, idx) => (
                  <button
                    key={l.id || idx}
                    type="button"
                    onClick={() => setSelectedLog(l)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0C1421] px-3 py-2 text-left text-xs hover:border-[#36B8D8]/50"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="font-mono text-[10px] text-[#36B8D8]">[{l.level}] {l.service}</span>
                      <p className="truncate text-[#F1F5F9]">{l.message}</p>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-[#94A3B8]">
                      {l.trace_id ? `trace=${l.trace_id.slice(0, 10)}` : new Date(l.timestamp).toLocaleTimeString()}
                    </span>
                  </button>
                ))}
              </div>
              {selectedLog && (
                <pre className="mt-3 overflow-x-auto rounded-xl border border-slate-800 bg-[#080D16] p-3 font-mono text-[11px] text-[#56D6B0]">
                  {JSON.stringify(selectedLog, null, 2)}
                </pre>
              )}
            </Card>
          )}

          {activeTab === "traces" && (
            <Card className="border-slate-700/40 bg-[#111D2B]">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <GitBranch className="h-4 w-4 text-[#8D83FF]" /> Distributed Trace Explorer (Jaeger / OTel)
                </h2>
                <input
                  type="text"
                  value={traceSearch}
                  onChange={(e) => setTraceSearch(e.target.value)}
                  placeholder="Filter by Trace ID..."
                  className="rounded-xl border border-slate-700/60 bg-[#0C1421] px-3 py-1.5 text-xs"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div className="max-h-80 space-y-2 overflow-y-auto">
                  {traces.map((t) => (
                    <button
                      key={t.traceID}
                      type="button"
                      onClick={() => setSelectedTrace(t)}
                      className="w-full rounded-xl border border-slate-800 bg-[#0C1421] p-3 text-left text-xs hover:border-[#8D83FF]/50"
                    >
                      <div className="flex justify-between font-mono text-[11px]">
                        <span className="text-[#8D83FF]">{t.traceID}</span>
                        <Badge tone={t.status === "ERROR" ? "danger" : "success"}>{t.status || "OK"}</Badge>
                      </div>
                      <p className="mt-1 text-[#94A3B8]">
                        {t.service_name || "service"} · {t.spans?.length || 0} spans · {t.duration_ms || 0}ms
                      </p>
                    </button>
                  ))}
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0C1421] p-3 text-xs">
                  <p className="font-semibold text-[#F1F5F9]">Span Waterfall</p>
                  {!selectedTrace ? (
                    <p className="mt-2 text-[#94A3B8]">Select a trace to inspect spans.</p>
                  ) : (
                    <div className="mt-2 space-y-2">
                      {(selectedTrace.spans || []).map((sp) => (
                        <div key={sp.spanID} className="rounded-lg border border-slate-800 bg-[#111D2B] p-2">
                          <div className="flex justify-between font-mono text-[11px]">
                            <span className="text-[#36B8D8]">{sp.operationName}</span>
                            <span className="text-[#56D6B0]">{sp.durationMs || 0}ms</span>
                          </div>
                          <p className="font-mono text-[10px] text-[#94A3B8]">
                            span={sp.spanID} · service={sp.serviceName} · status={sp.statusCode || "OK"}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </Card>
          )}

          {activeTab === "slo" && (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <Card className="border-slate-700/40 bg-[#111D2B] lg:col-span-7">
                <h2 className="text-sm font-semibold">Live SLO Evaluation ({sloEval?.status || "—"})</h2>
                <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                  <div className="rounded-xl border border-slate-800 bg-[#0C1421] p-3">
                    <p className="text-[#94A3B8]">Availability</p>
                    <p className="mt-1 font-mono text-lg text-[#56D6B0]">{sli.availability_pct ?? "—"}%</p>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#0C1421] p-3">
                    <p className="text-[#94A3B8]">Latency Compliance</p>
                    <p className="mt-1 font-mono text-lg text-[#36B8D8]">{sli.latency_compliance_pct ?? "—"}%</p>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#0C1421] p-3">
                    <p className="text-[#94A3B8]">Success Rate</p>
                    <p className="mt-1 font-mono text-lg text-[#F1F5F9]">{sli.success_rate_pct ?? "—"}%</p>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-[#0C1421] p-3">
                    <p className="text-[#94A3B8]">Window</p>
                    <p className="mt-1 font-mono text-lg text-[#94A3B8]">{sloEval?.config?.evaluation_window_days ?? 30}d</p>
                  </div>
                </div>
                <div className="mt-4 space-y-2 text-xs">
                  {sloConfigs.map((c) => (
                    <div key={c.id} className="flex justify-between rounded-xl border border-slate-800 bg-[#0C1421] p-3">
                      <span className="font-mono text-[#36B8D8]">{c.service_name}</span>
                      <span className="text-[#94A3B8]">
                        Avail {c.availability_target}% · Lat {c.latency_compliance_pct}% &lt;={c.latency_target_ms}ms · {c.evaluation_window_days}d
                      </span>
                    </div>
                  ))}
                </div>
              </Card>

              <Card className="border-slate-700/40 bg-[#111D2B] lg:col-span-5">
                <h2 className="text-sm font-semibold">Configure SLO Target (Admin)</h2>
                <form onSubmit={handleSaveSlo} className="mt-3 space-y-2.5 text-xs">
                  <input
                    type="text"
                    value={sloForm.service_name}
                    onChange={(e) => setSloForm({ ...sloForm, service_name: e.target.value })}
                    placeholder="Service Name"
                    className="w-full rounded-xl border border-slate-700/60 bg-[#0C1421] px-3 py-2"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="number"
                      step="0.01"
                      value={sloForm.availability_target}
                      onChange={(e) => setSloForm({ ...sloForm, availability_target: Number(e.target.value) })}
                      placeholder="Availability %"
                      className="rounded-xl border border-slate-700/60 bg-[#0C1421] px-3 py-2"
                    />
                    <input
                      type="number"
                      value={sloForm.latency_target_ms}
                      onChange={(e) => setSloForm({ ...sloForm, latency_target_ms: Number(e.target.value) })}
                      placeholder="Latency ms"
                      className="rounded-xl border border-slate-700/60 bg-[#0C1421] px-3 py-2"
                    />
                  </div>
                  <Button type="submit">Save SLO Configuration</Button>
                </form>
              </Card>
            </div>
          )}

          {activeTab === "budget" && (
            <Card className="border-slate-700/40 bg-[#111D2B]">
              <h2 className="text-sm font-semibold">Error Budget & Burn Rate</h2>
              <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                <div className="rounded-xl border border-slate-800 bg-[#0C1421] p-3">
                  <p className="text-[#94A3B8]">Allowed Downtime (30d)</p>
                  <p className="mt-1 font-mono text-lg text-[#F1F5F9]">{eb.allowed_downtime_minutes ?? 43.2}m</p>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0C1421] p-3">
                  <p className="text-[#94A3B8]">Remaining Budget</p>
                  <p className="mt-1 font-mono text-lg text-[#56D6B0]">{eb.remaining_budget_pct ?? 100}%</p>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0C1421] p-3">
                  <p className="text-[#94A3B8]">Consumed Budget</p>
                  <p className="mt-1 font-mono text-lg text-[#F4B95F]">{eb.consumed_budget_pct ?? 0}%</p>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0C1421] p-3">
                  <p className="text-[#94A3B8]">Burn Rate</p>
                  <p className="mt-1 font-mono text-lg text-[#F16D78]">{eb.burn_rate ?? 0}x</p>
                </div>
              </div>
            </Card>
          )}

          {activeTab === "alerts" && (
            <Card className="border-slate-700/40 bg-[#111D2B]">
              <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                <Bell className="h-4 w-4 text-[#F4B95F]" /> Alert Management ({alerts.length})
              </h2>
              <div className="space-y-2">
                {alerts.map((al) => (
                  <div key={al.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#0C1421] p-3 text-xs">
                    <div>
                      <div className="flex items-center gap-2">
                        <Badge tone={al.severity === "CRITICAL" ? "danger" : "warning"}>{al.severity}</Badge>
                        <Badge tone={al.status === "RESOLVED" ? "success" : "info"}>{al.status}</Badge>
                        <span className="font-mono text-[#36B8D8]">{al.service_name}</span>
                      </div>
                      <p className="mt-1 text-[#F1F5F9]">{al.description}</p>
                    </div>
                    {al.status === "ACTIVE" && (
                      <Button size="sm" variant="secondary" onClick={() => handleAcknowledgeAlert(al.id)}>
                        <CheckCircle2 className="h-3.5 w-3.5" /> Acknowledge
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </Card>
          )}

          {activeTab === "health" && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <Card className="border-slate-700/40 bg-[#111D2B] lg:col-span-7">
                <h2 className="mb-3 text-sm font-semibold">Platform Service Health (R13)</h2>
                <div className="space-y-2">
                  {(health.services || []).map((svc) => (
                    <div key={svc.name} className="flex items-center justify-between rounded-xl border border-slate-800 bg-[#0C1421] px-3 py-2.5 text-xs">
                      <div>
                        <p className="font-medium text-[#F1F5F9]">{svc.name}</p>
                        <p className="font-mono text-[10px] text-[#94A3B8]">{svc.endpoint} · {svc.response_time_ms}ms</p>
                      </div>
                      <Badge tone={svc.status === "HEALTHY" ? "success" : svc.status === "DEGRADED" ? "warning" : "danger"}>
                        {svc.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              </Card>

              <Card className="border-slate-700/40 bg-[#111D2B] lg:col-span-5">
                <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold">
                  <Database className="h-4 w-4 text-[#56D6B0]" /> Host vs Node.js Process Metrics
                </h2>
                <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-[#080D16] p-3 font-mono text-[11px] text-[#94A3B8]">
                  {JSON.stringify(m.infrastructure || {}, null, 2)}
                </pre>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
