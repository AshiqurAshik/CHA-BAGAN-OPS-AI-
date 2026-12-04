import React, { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Activity, RefreshCw, Server, Terminal } from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import StatCard from "../components/dashboard/StatCard";
import MetricsCharts from "../components/telemetry/MetricsCharts";
import TestConsole from "../components/telemetry/TestConsole";
import { usePlatform } from "../context/PlatformContext";
import { apiRequest, normalizeApiError } from "../utils/api";

const TABS = [
  { id: "services", label: "Service Monitoring" },
  { id: "routes", label: "Route Telemetry" },
  { id: "collector", label: "Collector Monitoring" },
  { id: "metrics", label: "Metrics Explorer" },
  { id: "logs", label: "Logs Explorer" },
  { id: "traces", label: "Trace Explorer" },
  { id: "diagnostics", label: "Collection Diagnostics" },
  { id: "tests", label: "Test Console (TC01–TC15)" },
  { id: "operations", label: "Executions & Resolved" },
];

const TIME_RANGES = [
  { value: "15m", label: "Last 15m" },
  { value: "1h", label: "Last 1h" },
  { value: "6h", label: "Last 6h" },
  { value: "24h", label: "Last 24h" },
  { value: "7d", label: "Last 7d" },
  { value: "all", label: "All Time" },
];

function buildSpanWaterfall(spans) {
  const byId = new Map(spans.map((s) => [s.span_id, { ...s, depth: 0 }]));
  for (const s of byId.values()) {
    let depth = 0;
    let cur = s;
    const seen = new Set();
    while (cur.parent_span_id && byId.has(cur.parent_span_id) && !seen.has(cur.span_id)) {
      seen.add(cur.span_id);
      depth += 1;
      cur = byId.get(cur.parent_span_id);
    }
    s.depth = depth;
  }
  return [...byId.values()];
}

export default function Telemetry() {
  const [searchParams] = useSearchParams();
  const initialTraceId = searchParams.get("traceId") || "";
  const { environment } = usePlatform();
  const [scenario, setScenario] = useState(environment);
  const [range, setRange] = useState("all");

  useEffect(() => {
    setScenario(environment);
  }, [environment]);
  const [selectedService, setSelectedService] = useState("");
  const [selectedTraceId, setSelectedTraceId] = useState(initialTraceId);
  const [logLevel, setLogLevel] = useState("ALL");
  const [logSearch, setLogSearch] = useState("");
  const [traceStatus, setTraceStatus] = useState("ALL");
  const [activeTab, setActiveTab] = useState(initialTraceId ? "traces" : "services");
  const [autoRefresh, setAutoRefresh] = useState(false);

  const [statusData, setStatusData] = useState(null);
  const [diagnosticsData, setDiagnosticsData] = useState(null);
  const [services, setServices] = useState([]);
  const [routes, setRoutes] = useState([]);
  const [serviceDetail, setServiceDetail] = useState(null);
  const [operations, setOperations] = useState({ execution_events: [], resolved_incidents: [] });
  const [metrics, setMetrics] = useState([]);
  const [logs, setLogs] = useState([]);
  const [traces, setTraces] = useState([]);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const requestSeqRef = useRef(0);

  const loadTelemetry = useCallback(
    async (externalSignal) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setError(null);

      const svcQ = selectedService ? `&serviceId=${encodeURIComponent(selectedService)}` : "";
      const opsQ = selectedService ? `?serviceId=${encodeURIComponent(selectedService)}` : "";
      const traceQ = selectedTraceId ? `&traceId=${encodeURIComponent(selectedTraceId)}` : "";
      const lvlQ = logLevel !== "ALL" ? `&level=${encodeURIComponent(logLevel)}` : "";
      const searchQ = logSearch.trim() ? `&search=${encodeURIComponent(logSearch.trim())}` : "";
      const trStatusQ = traceStatus !== "ALL" ? `&statusCode=${encodeURIComponent(traceStatus)}` : "";
      const baseQs = `scenarioId=${encodeURIComponent(scenario)}&range=${encodeURIComponent(range)}`;

      try {
        const [st, diag, svcs, rts, ops, mets, lgs, trs] = await Promise.all([
          apiRequest(`/telemetry/status?${baseQs}`, { signal: externalSignal }),
          apiRequest(`/telemetry/diagnostics?${baseQs}`, { signal: externalSignal }),
          apiRequest(`/telemetry/services?${baseQs}`, { signal: externalSignal }),
          apiRequest(`/telemetry/routes?${baseQs}${svcQ}`, { signal: externalSignal }).catch(() => []),
          apiRequest(`/telemetry/operations${opsQ}`, { signal: externalSignal }),
          apiRequest(`/telemetry/metrics?${baseQs}${svcQ}`, { signal: externalSignal }),
          apiRequest(`/telemetry/logs?${baseQs}${svcQ}${lvlQ}${searchQ}`, { signal: externalSignal }),
          apiRequest(`/telemetry/traces?${baseQs}${svcQ}${traceQ}${trStatusQ}`, { signal: externalSignal }),
        ]);

        if (seq !== requestSeqRef.current) return;
        setStatusData(st);
        setDiagnosticsData(diag);
        setServices(svcs);
        setRoutes(rts || []);
        setOperations(ops || { execution_events: [], resolved_incidents: [] });
        setMetrics(mets);
        setLogs(lgs);
        setTraces(trs);
        setLastUpdated(new Date().toISOString());
      } catch (err) {
        if (err.name === "AbortError" || seq !== requestSeqRef.current) return;
        setError(normalizeApiError(err, "R7_TELEMETRY"));
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [scenario, range, selectedService, selectedTraceId, logLevel, logSearch, traceStatus]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadTelemetry(controller.signal);
    return () => controller.abort();
  }, [loadTelemetry]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const id = setInterval(() => {
      loadTelemetry();
    }, 15000);
    return () => clearInterval(id);
  }, [autoRefresh, loadTelemetry]);

  async function handleInspectService(svcId) {
    setSelectedService(svcId);
    try {
      const detail = await apiRequest(
        `/telemetry/services/${svcId}?scenarioId=${encodeURIComponent(scenario)}&range=${encodeURIComponent(range)}`
      );
      setServiceDetail(detail);
    } catch (err) {
      setError(normalizeApiError(err, "R7_SERVICE_DETAIL"));
    }
  }

  const collectorTone = statusData?.collector?.status === "CONNECTED" ? "success" : "critical";
  const acceptedTotal =
    (statusData?.diagnostics?.accepted?.metrics || 0) +
    (statusData?.diagnostics?.accepted?.logs || 0) +
    (statusData?.diagnostics?.accepted?.traces || 0);
  const rejectedTotal =
    (statusData?.diagnostics?.rejected?.metrics || 0) +
    (statusData?.diagnostics?.rejected?.logs || 0) +
    (statusData?.diagnostics?.rejected?.traces || 0);

  const waterfallSpans = buildSpanWaterfall(traces);

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-[#293B55] bg-[#172437] p-4 lg:flex-row lg:items-center">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-[#F1F5F9]">
              R7 — Operational Telemetry Center
            </h2>
            <Badge tone={scenario === "LIVE" ? "info" : "warning"}>{scenario}</Badge>
          </div>
          <p className="text-xs text-[#94A3B8]">
            OpenTelemetry collection pipeline, Collector health, Recharts metrics, logs, traces, diagnostics &amp; TC01–TC15 runner
            {lastUpdated && ` • Updated ${new Date(lastUpdated).toLocaleTimeString()}`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Scenario selector"
            value={scenario}
            onChange={(e) => setScenario(e.target.value)}
            className="rounded-lg border border-[#293B55] bg-[#0B1220] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
          >
            <option value="LIVE">LIVE (Production)</option>
            <option value="DEMO">DEMO (Fixtures)</option>
          </select>

          <select
            aria-label="Time range selector"
            value={range}
            onChange={(e) => setRange(e.target.value)}
            className="rounded-lg border border-[#293B55] bg-[#0B1220] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
          >
            {TIME_RANGES.map((tr) => (
              <option key={tr.value} value={tr.value}>
                {tr.label}
              </option>
            ))}
          </select>

          <select
            aria-label="Service selector"
            value={selectedService}
            onChange={(e) => {
              setSelectedService(e.target.value);
              if (!e.target.value) setServiceDetail(null);
            }}
            className="rounded-lg border border-[#293B55] bg-[#0B1220] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
          >
            <option value="">All Services</option>
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.service_name}
              </option>
            ))}
          </select>

          <label className="flex items-center gap-1.5 text-xs text-[#94A3B8]">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
              className="rounded border-[#293B55] bg-[#0B1220]"
            />
            15s Poll
          </label>

          <Button size="sm" variant="secondary" onClick={() => loadTelemetry()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-4 py-3 text-sm text-rose-200 space-y-1">
          <div className="flex items-center gap-2 font-mono text-xs">
            <span className="rounded bg-[#EF4444]/20 px-2 py-0.5 font-semibold">{error.code}</span>
            {error.stage && <span className="text-rose-300">Stage: {error.stage}</span>}
          </div>
          <p>{error.message}</p>
        </div>
      )}

      {statusData?.collector?.status === "UNAVAILABLE" && (
        <div className="rounded-xl border border-[#F4B95F]/40 bg-[#F4B95F]/10 px-4 py-2.5 text-xs text-[#F4B95F]">
          <span className="font-mono font-semibold">[{statusData?.pipeline_mode || "DEGRADED_DIRECT_INGEST"}]</span>{" "}
          {statusData?.collector?.reason || "OpenTelemetry Collector unavailable; operating in direct OTLP-adapter persistence mode."}
        </div>
      )}

      {loading && !statusData ? (
        <Card><Loader label="Loading OpenTelemetry pipeline status..." /></Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <StatCard
              label="Collector Status"
              value={statusData?.collector?.status || "UNAVAILABLE"}
              delta={`${statusData?.collector?.endpoint || "localhost:4318"}`}
              icon={Server}
              tone={collectorTone}
            />
            <StatCard
              label="Active Services"
              value={`${statusData?.active_services ?? services.length}`}
              delta={`Accepted: ${acceptedTotal} • Rejected: ${rejectedTotal}`}
              icon={Activity}
              tone="info"
            />
            <StatCard
              label="Metrics Signal"
              value={statusData?.signals?.metrics?.status || "NO_DATA"}
              delta={`${statusData?.signals?.metrics?.count ?? 0} series (${scenario})`}
              icon={Activity}
              tone={statusData?.signals?.metrics?.count > 0 ? "success" : "warning"}
            />
            <StatCard
              label="Logs Signal"
              value={statusData?.signals?.logs?.status || "NO_DATA"}
              delta={`${statusData?.signals?.logs?.count ?? 0} lines (${scenario})`}
              icon={Terminal}
              tone={statusData?.signals?.logs?.count > 0 ? "success" : "warning"}
            />
            <StatCard
              label="Traces Signal"
              value={statusData?.signals?.traces?.status || "NO_DATA"}
              delta={
                statusData?.diagnostics?.last_ingestion_at
                  ? `Last ingest ${new Date(statusData.diagnostics.last_ingestion_at).toLocaleTimeString()}`
                  : `${statusData?.signals?.traces?.count ?? 0} spans (${scenario})`
              }
              icon={Activity}
              tone={statusData?.signals?.traces?.count > 0 ? "success" : "warning"}
            />
          </div>

          <Card title="Telemetry Explorer & Operations">
            <div className="mb-4 flex flex-wrap gap-2 border-b border-[#293B55] pb-3">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                    activeTab === t.id
                      ? "bg-[#1683F8]/20 text-[#1683F8] border border-[#1683F8]/40"
                      : "text-[#94A3B8] hover:text-[#F1F5F9]"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {activeTab === "services" && (
              <div className="space-y-4">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#293B55] text-[#94A3B8]">
                      <tr>
                        <th className="py-2 pr-4">Service</th>
                        <th className="py-2 pr-4">Collection</th>
                        <th className="py-2 pr-4">Pipeline State</th>
                        <th className="py-2 pr-4">Req Rate</th>
                        <th className="py-2 pr-4">Error Rate</th>
                        <th className="py-2 pr-4">p50 / p95 / p99</th>
                        <th className="py-2 pr-4">Logs / Spans</th>
                        <th className="py-2">Last Observed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#293B55]/50">
                      {services.map((s) => (
                        <tr
                          key={s.id}
                          onClick={() => handleInspectService(s.id)}
                          className={`cursor-pointer hover:bg-[#0B1220]/70 ${selectedService === s.id ? "bg-[#0B1220]" : ""}`}
                        >
                          <td className="py-2 pr-4 font-mono text-cyan-300 underline">{s.service_name}</td>
                          <td className="py-2 pr-4">
                            <Badge tone={s.collection_status === "ACTIVE" ? "success" : s.collection_status === "DEGRADED" ? "warning" : "neutral"}>
                              {s.collection_status}
                            </Badge>
                          </td>
                          <td className="py-2 pr-4 font-mono text-[11px] text-[#94A3B8]">
                            {s.registered ? "Reg" : "-"} / {s.instrumented ? "Instr" : "-"} / {s.actively_reporting ? "Reporting" : "Silent"}
                          </td>
                          <td className="py-2 pr-4 font-mono">{s.request_rate != null ? `${s.request_rate}/s` : "N/A"}</td>
                          <td className="py-2 pr-4 font-mono">{s.error_rate != null ? `${s.error_rate}%` : "N/A"}</td>
                          <td className="py-2 pr-4 font-mono">
                            {s.latency_p95 != null
                              ? `${s.latency_p50 ?? "N/A"} / ${s.latency_p95} / ${s.latency_p99 ?? "N/A"}ms`
                              : "NO DATA"}
                          </td>
                          <td className="py-2 pr-4 font-mono">{s.log_count} / {s.span_count}</td>
                          <td className="py-2 text-[#94A3B8]">
                            {s.last_observed_at ? new Date(s.last_observed_at).toLocaleString() : "NO DATA"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {serviceDetail && (
                  <div className="rounded-xl border border-[#1683F8]/40 bg-[#0B1220] p-4 text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="font-semibold text-[#F1F5F9]">
                        Service Detail: <span className="font-mono text-cyan-300">{serviceDetail.service.service_name}</span>
                      </p>
                      <Button size="sm" variant="ghost" onClick={() => setServiceDetail(null)}>Close</Button>
                    </div>
                    <p className="text-[#94A3B8]">
                      Instances: {serviceDetail.service.instances?.length ? serviceDetail.service.instances.join(", ") : "none recorded"} •
                      Metrics: {serviceDetail.metrics.length} • Logs: {serviceDetail.logs.length} • Spans: {serviceDetail.traces.length} • Routes: {serviceDetail.routes?.length ?? 0}
                    </p>
                  </div>
                )}
              </div>
            )}

            {activeTab === "routes" && (
              <div className="overflow-x-auto text-xs">
                {routes.length === 0 ? (
                  <p className="text-[#94A3B8]">No route-level telemetry collected in {scenario} for the selected range.</p>
                ) : (
                  <table className="w-full text-left">
                    <thead className="border-b border-[#293B55] text-[#94A3B8]">
                      <tr>
                        <th className="py-2 pr-4">Service</th>
                        <th className="py-2 pr-4">Method &amp; Route</th>
                        <th className="py-2 pr-4">Requests (Failed)</th>
                        <th className="py-2 pr-4">Error Rate</th>
                        <th className="py-2 pr-4">p50 / p95 / p99</th>
                        <th className="py-2">Last Observed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#293B55]/50">
                      {routes.map((rt, idx) => (
                        <tr key={`${rt.service_name}-${rt.route}-${idx}`} className="hover:bg-[#0B1220]/70">
                          <td className="py-2 pr-4 font-mono text-cyan-300">{rt.service_name}</td>
                          <td className="py-2 pr-4 font-mono text-[#F1F5F9]">{rt.http_method} {rt.route}</td>
                          <td className="py-2 pr-4 font-mono">{rt.total_requests} ({rt.failed_requests})</td>
                          <td className="py-2 pr-4 font-mono">{rt.error_rate_percentage != null ? `${rt.error_rate_percentage}%` : "N/A"}</td>
                          <td className="py-2 pr-4 font-mono">
                            {rt.latency_p95_ms != null
                              ? `${rt.latency_p50_ms ?? "N/A"} / ${rt.latency_p95_ms} / ${rt.latency_p99_ms ?? "N/A"}ms`
                              : "NO DATA"}
                          </td>
                          <td className="py-2 text-[#94A3B8]">
                            {rt.last_observed_at ? new Date(rt.last_observed_at).toLocaleString() : "NO DATA"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {activeTab === "collector" && (
              <div className="grid gap-4 md:grid-cols-2 text-xs">
                <div className="rounded-xl border border-[#293B55] bg-[#0B1220] p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#F1F5F9]">Collector Identity &amp; Health</span>
                    <Badge tone={collectorTone}>{statusData?.collector?.status || "UNAVAILABLE"}</Badge>
                  </div>
                  <p className="text-[#94A3B8]">Identity: <span className="font-mono text-[#F1F5F9]">{statusData?.collector?.identity}</span></p>
                  <p className="text-[#94A3B8]">Version: <span className="font-mono text-[#F1F5F9]">{statusData?.collector?.version}</span></p>
                  <p className="text-[#94A3B8]">OTLP Endpoint: <span className="font-mono text-[#F1F5F9]">{statusData?.collector?.endpoint}</span></p>
                  {statusData?.collector?.reason && (
                    <p className="text-[#EF4444]">Reason: {statusData.collector.reason}</p>
                  )}
                </div>

                <div className="rounded-xl border border-[#293B55] bg-[#0B1220] p-4 space-y-2">
                  <p className="font-semibold text-[#F1F5F9]">Receivers, Pipelines &amp; Exporter</p>
                  <p className="text-[#94A3B8]">gRPC Receiver: <span className="font-mono text-[#F1F5F9]">{statusData?.collector?.receivers?.otlp_grpc}</span></p>
                  <p className="text-[#94A3B8]">HTTP Receiver: <span className="font-mono text-[#F1F5F9]">{statusData?.collector?.receivers?.otlp_http}</span></p>
                  <p className="text-[#94A3B8]">
                    Pipelines: metrics={statusData?.collector?.pipelines?.metrics} • logs={statusData?.collector?.pipelines?.logs} • traces={statusData?.collector?.pipelines?.traces}
                  </p>
                  <p className="text-[#94A3B8]">
                    Exporter ({statusData?.collector?.exporter?.name}): <span className="font-mono text-[#F1F5F9]">{statusData?.collector?.exporter?.status}</span> → {statusData?.collector?.exporter?.destination}
                  </p>
                  <p className="text-[#94A3B8]">
                    Export Failures: {statusData?.collector?.export_failures ?? 0} • Accepted: {acceptedTotal} • Rejected: {rejectedTotal}
                  </p>
                </div>
              </div>
            )}

            {activeTab === "metrics" && <MetricsCharts metrics={metrics} />}

            {activeTab === "logs" && (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    placeholder="Search log message, service, or trace ID..."
                    className="min-w-[240px] flex-1 rounded-lg border border-[#293B55] bg-[#0B1220] px-3 py-1.5 text-xs text-[#F1F5F9]"
                  />
                  <select
                    value={logLevel}
                    onChange={(e) => setLogLevel(e.target.value)}
                    className="rounded-lg border border-[#293B55] bg-[#0B1220] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                  >
                    <option value="ALL">All Levels</option>
                    <option value="ERROR">ERROR</option>
                    <option value="WARN">WARN</option>
                    <option value="INFO">INFO</option>
                  </select>
                </div>

                {logs.length === 0 ? (
                  <p className="text-[#94A3B8]">No logs recorded matching the current filters in {scenario}.</p>
                ) : (
                  <div className="space-y-2">
                    {logs.slice(0, 40).map((l) => (
                      <div key={l.id} className="rounded-lg border border-[#293B55] bg-[#0B1220] p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Badge tone={l.level === "ERROR" ? "critical" : l.level === "WARN" ? "warning" : "info"}>{l.level}</Badge>
                            <span className="font-mono text-[#F1F5F9]">{l.service_name}</span>
                            <span className="text-[#94A3B8]">{new Date(l.logged_at).toLocaleString()}</span>
                          </div>
                          {l.trace_id && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedTraceId(l.trace_id);
                                setActiveTab("traces");
                              }}
                              className="font-mono text-cyan-400 underline"
                            >
                              trace:{l.trace_id.slice(0, 16)}
                            </button>
                          )}
                        </div>
                        <p className="mt-1 text-[#94A3B8]">{l.message}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === "traces" && (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={traceStatus}
                    onChange={(e) => setTraceStatus(e.target.value)}
                    className="rounded-lg border border-[#293B55] bg-[#0B1220] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
                  >
                    <option value="ALL">All Span Statuses</option>
                    <option value="OK">OK</option>
                    <option value="ERROR">ERROR</option>
                  </select>
                  {selectedTraceId && (
                    <Button size="sm" variant="ghost" onClick={() => setSelectedTraceId("")}>
                      Clear trace filter ({selectedTraceId})
                    </Button>
                  )}
                </div>

                {waterfallSpans.length === 0 ? (
                  <p className="text-[#94A3B8]">No trace spans recorded for {scenario}.</p>
                ) : (
                  <div className="space-y-2">
                    {waterfallSpans.slice(0, 40).map((sp) => {
                      const durMs = sp.attributes?.duration_ms ?? null;
                      const isErr = sp.status_code === "ERROR";
                      const isSlow = durMs !== null && Number(durMs) >= 300;
                      const barPct = durMs !== null ? Math.min(100, Math.max(8, Math.round((Number(durMs) / 500) * 100))) : 15;
                      return (
                        <div
                          key={sp.id}
                          style={{ marginLeft: `${Math.min(sp.depth * 20, 80)}px` }}
                          className={`rounded-lg border p-3 ${
                            isErr
                              ? "border-[#EF4444]/40 bg-[#EF4444]/10"
                              : isSlow
                              ? "border-[#F59E0B]/40 bg-[#F59E0B]/10"
                              : "border-[#293B55] bg-[#0B1220]"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="font-mono text-[#F1F5F9]">
                                {sp.service_name} • {sp.attributes?.operation || sp.span_id}
                              </p>
                              <p className="font-mono text-[10px] text-[#94A3B8]">
                                trace={sp.trace_id} span={sp.span_id} parent={sp.parent_span_id || "root"}
                                {durMs !== null ? ` • duration=${durMs}ms` : ""}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              {isSlow && <Badge tone="warning">SLOW ({durMs}ms)</Badge>}
                              <Badge tone={isErr ? "critical" : "success"}>{sp.status_code}</Badge>
                            </div>
                          </div>
                          <div className="mt-2 h-1.5 w-full rounded bg-[#172437]">
                            <div
                              className={`h-full rounded ${isErr ? "bg-[#EF4444]" : isSlow ? "bg-[#F59E0B]" : "bg-[#1683F8]"}`}
                              style={{ width: `${barPct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {activeTab === "diagnostics" && (
              <div className="space-y-2 text-xs">
                {(diagnosticsData?.items || []).map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#293B55] bg-[#0B1220] px-3 py-2.5">
                    <div>
                      <p className="font-semibold text-[#F1F5F9]">{item.label}</p>
                      <p className="text-[#94A3B8]">{item.reason}</p>
                    </div>
                    <Badge
                      tone={
                        item.status === "PASS"
                          ? "success"
                          : item.status === "WARN" || item.status === "DEGRADED"
                          ? "warning"
                          : item.status === "NO_DATA"
                          ? "neutral"
                          : "critical"
                      }
                    >
                      {item.status}
                    </Badge>
                  </div>
                ))}
              </div>
            )}

            {activeTab === "tests" && <TestConsole />}

            {activeTab === "operations" && (
              <div className="space-y-6 text-xs">
                <div>
                  <h4 className="mb-2 font-semibold text-[#F1F5F9]">
                    Recent Remediation &amp; Verification Events ({operations.execution_events?.length || 0})
                  </h4>
                  {!operations.execution_events?.length ? (
                    <p className="text-[#94A3B8]">No operational execution events recorded yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {operations.execution_events.slice(0, 25).map((ev) => (
                        <div key={ev.id} className="rounded-lg border border-[#293B55] bg-[#0B1220] p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-[#F1F5F9]">
                              {ev.incident_code || ev.incident_id?.slice(0, 8)} • {ev.service_name || "service"} • {ev.summary}
                            </span>
                            <Badge tone={ev.event_type === "action_executed" || ev.event_type === "incident_resolved" ? "success" : ev.event_type === "action_refused" || ev.event_type === "incident_escalated" ? "warning" : "info"}>
                              {ev.event_type}
                            </Badge>
                          </div>
                          {ev.metadata?.execution_id && (
                            <p className="mt-1 font-mono text-[11px] text-cyan-300">
                              execution_id={ev.metadata.execution_id} • action={ev.metadata.action} • target={ev.metadata.target}
                              {ev.metadata.before && ev.metadata.after
                                ? ` • ${ev.metadata.before.field}: ${String(ev.metadata.before.value)} → ${String(ev.metadata.after.value)}`
                                : ""}
                            </p>
                          )}
                          <p className="mt-0.5 text-[10px] text-[#94A3B8]">
                            Actor: {ev.actor} • {new Date(ev.created_at).toLocaleString()}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <h4 className="mb-2 font-semibold text-[#F1F5F9]">
                    Resolved Incidents ({operations.resolved_incidents?.length || 0})
                  </h4>
                  {!operations.resolved_incidents?.length ? (
                    <p className="text-[#94A3B8]">No resolved incidents recorded yet.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-[#293B55] text-[#94A3B8]">
                          <tr>
                            <th className="py-2 pr-4">Code</th>
                            <th className="py-2 pr-4">Service</th>
                            <th className="py-2 pr-4">Title</th>
                            <th className="py-2 pr-4">Severity</th>
                            <th className="py-2 pr-4">Budget Consumed / Rem</th>
                            <th className="py-2">Resolved At</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#293B55]/50">
                          {operations.resolved_incidents.map((inc) => (
                            <tr key={inc.id} className="hover:bg-[#0B1220]/50">
                              <td className="py-2 pr-4 font-mono text-[#10B981]">{inc.incident_code}</td>
                              <td className="py-2 pr-4 font-mono text-[#F1F5F9]">{inc.service_name}</td>
                              <td className="py-2 pr-4 text-[#94A3B8]">{inc.title}</td>
                              <td className="py-2 pr-4 font-mono">{inc.severity}</td>
                              <td className="py-2 pr-4 font-mono">
                                {inc.error_budget_consumed ?? "0"} / {inc.error_budget_remaining ?? "0"}
                              </td>
                              <td className="py-2 text-[#94A3B8]">
                                {inc.resolved_at ? new Date(inc.resolved_at).toLocaleString() : "N/A"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
