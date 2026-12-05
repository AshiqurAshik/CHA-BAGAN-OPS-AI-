import React, { useCallback, useEffect, useState } from "react";
import { io } from "socket.io-client";
import {
  Activity,
  AlertTriangle,
  Cpu,
  FileText,
  Gauge,
  GitBranch,
  Layers,
  Network,
  Search,
  Server,
} from "lucide-react";
import WorkspaceContextBar from "../components/common/WorkspaceContextBar";
import { usePlatform } from "../context/PlatformContext";
import { API_ORIGIN, apiRequest } from "../utils/api";

const TABS = [
  { id: "overview", label: "Overview & Live Metrics", icon: Cpu },
  { id: "slo", label: "SLI / SLO & Burn Rate", icon: Gauge },
  { id: "logs-traces", label: "Logs & Distributed Tracing", icon: FileText },
  { id: "evidence", label: "Evidence Correlation", icon: GitBranch },
];

export default function ObservabilityIntelligence() {
  const { environment, selectedServiceId, selectedIncidentId, collectorStatus, collectorReason, pipelineMode } =
    usePlatform();

  const [tab, setTab] = useState("overview");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [metrics, setMetrics] = useState(null);
  const [health, setHealth] = useState(null);
  const [sloEval, setSloEval] = useState(null);
  const [advSlo, setAdvSlo] = useState(null);
  const [merchants, setMerchants] = useState([]);
  const [logs, setLogs] = useState([]);
  const [logSearch, setLogSearch] = useState("");
  const [traces, setTraces] = useState([]);
  const [evidenceRecords, setEvidenceRecords] = useState([]);
  const [evidenceTimeline, setEvidenceTimeline] = useState([]);
  const [correlating, setCorrelating] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [metricsRes, healthRes, logsRes, tracesRes] = await Promise.allSettled([
        apiRequest("/monitoring/metrics"),
        apiRequest("/monitoring/health"),
        apiRequest("/monitoring/logs?limit=40"),
        apiRequest("/monitoring/traces?limit=25"),
      ]);

      if (metricsRes.status === "fulfilled") setMetrics(metricsRes.value);
      if (healthRes.status === "fulfilled") setHealth(healthRes.value);
      if (logsRes.status === "fulfilled") {
        setLogs(Array.isArray(logsRes.value) ? logsRes.value : logsRes.value?.logs || []);
      }
      if (tracesRes.status === "fulfilled") {
        setTraces(Array.isArray(tracesRes.value) ? tracesRes.value : tracesRes.value?.traces || []);
      }

      if (selectedServiceId) {
        const [sloRes, advRes, merchRes] = await Promise.allSettled([
          apiRequest(`/slo/evaluate/${selectedServiceId}?scenarioId=${encodeURIComponent(environment)}`),
          apiRequest(`/slo/advanced/${selectedServiceId}?scenarioId=${encodeURIComponent(environment)}`),
          apiRequest(`/slo/advanced/${selectedServiceId}/merchants?scenarioId=${encodeURIComponent(environment)}`),
        ]);
        if (sloRes.status === "fulfilled") setSloEval(sloRes.value);
        if (advRes.status === "fulfilled") setAdvSlo(advRes.value);
        if (merchRes.status === "fulfilled") {
          setMerchants(Array.isArray(merchRes.value) ? merchRes.value : merchRes.value?.merchants || []);
        }
      }

      if (selectedIncidentId) {
        const [recRes, tlRes] = await Promise.allSettled([
          apiRequest(`/incidents/${selectedIncidentId}/evidence/records`),
          apiRequest(`/incidents/${selectedIncidentId}/evidence/timeline`),
        ]);
        if (recRes.status === "fulfilled") {
          setEvidenceRecords(Array.isArray(recRes.value) ? recRes.value : recRes.value?.records || []);
        }
        if (tlRes.status === "fulfilled") {
          setEvidenceTimeline(Array.isArray(tlRes.value) ? tlRes.value : tlRes.value?.timeline || []);
        }
      }
    } catch (err) {
      setError(err.message || "Failed to load observability data");
    } finally {
      setLoading(false);
    }
  }, [environment, selectedServiceId, selectedIncidentId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (/\.vercel\.app$/i.test(new URL(API_ORIGIN).hostname)) return undefined;
    const socket = io(API_ORIGIN, { transports: ["websocket", "polling"], reconnectionAttempts: 3 });
    socket.on("optimization:metrics", (snapshot) => {
      if (snapshot) setMetrics(snapshot);
    });
    return () => socket.disconnect();
  }, []);

  const handleRunCorrelation = async () => {
    if (!selectedIncidentId) return;
    setCorrelating(true);
    try {
      await apiRequest(`/incidents/${selectedIncidentId}/evidence/discover`, { method: "POST" });
      await apiRequest(`/incidents/${selectedIncidentId}/evidence/collect`, { method: "POST" });
      await apiRequest(`/incidents/${selectedIncidentId}/evidence/correlate`, { method: "POST" });
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setCorrelating(false);
    }
  };

  const infraHost = metrics?.infrastructure?.host || {};
  const infraProc = metrics?.infrastructure?.process || {};
  const filteredLogs = logs.filter((l) =>
    !logSearch.trim() ? true : JSON.stringify(l).toLowerCase().includes(logSearch.toLowerCase())
  );

  return (
    <div className="space-y-5 text-slate-100">
      <WorkspaceContextBar
        title="Observability Intelligence"
        subtitle="Unified infrastructure telemetry, user-visible SLI/SLO burn-rate, distributed tracing & evidence correlation"
        icon={Activity}
        onRefresh={loadData}
        loading={loading}
      />

      {error && (
        <div className="rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-2.5 text-xs text-[#F16D78]">
          {error}
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[#1E324A] pb-2">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition ${
                tab === t.id
                  ? "bg-[#56D6B0] text-[#080D16]"
                  : "border border-[#1E324A] bg-[#0C1421] text-slate-300 hover:border-[#36B8D8]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Overview & Live Metrics */}
      {tab === "overview" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Host & Process CPU</div>
              <div className="mt-1 text-2xl font-bold text-white">{infraProc.cpu_usage_pct ?? 0}%</div>
              <div className="mt-1 text-[11px] text-slate-400">
                Host Load Est: {infraHost.cpu_estimate_pct ?? 0}% · {infraHost.cpus ?? 1} vCPUs
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Memory & Heap</div>
              <div className="mt-1 text-2xl font-bold text-[#36B8D8]">{infraHost.memory_used_pct ?? 0}%</div>
              <div className="mt-1 text-[11px] text-slate-400">
                Heap: {infraProc.heap_used_mb ?? 0}MB / {infraProc.heap_total_mb ?? 0}MB
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">API P95 / P99 Latency</div>
              <div className="mt-1 text-2xl font-bold text-[#56D6B0]">{metrics?.p95_latency_ms ?? 0} ms</div>
              <div className="mt-1 text-[11px] text-slate-400">
                Avg: {metrics?.avg_response_time_ms ?? 0}ms · P99: {metrics?.p99_latency_ms ?? 0}ms
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Throughput & Error Rate</div>
              <div className="mt-1 text-2xl font-bold text-[#F4B95F]">{metrics?.error_rate_pct ?? 0}%</div>
              <div className="mt-1 text-[11px] text-slate-400">
                RPS: {metrics?.requests_per_second ?? 0} · Total: {metrics?.total_requests ?? 0}
              </div>
            </div>
          </div>

          {/* Collector Health & Infrastructure Stack */}
          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Server className="h-4 w-4 text-[#36B8D8]" />
                Telemetry Collection Health & Degraded-Mode Status
              </div>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  collectorStatus === "CONNECTED" || collectorStatus === "HEALTHY"
                    ? "bg-[#56D6B0]/15 text-[#56D6B0]"
                    : "bg-[#F4B95F]/15 text-[#F4B95F]"
                }`}
              >
                Collector: {collectorStatus} {pipelineMode ? `(${pipelineMode})` : ""}
              </span>
            </div>
            {collectorReason && (
              <div className="mb-3 flex items-center gap-2 rounded-lg border border-[#F4B95F]/30 bg-[#F4B95F]/10 px-3 py-2 text-xs text-[#F4B95F]">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{collectorReason}</span>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {(health?.services || []).map((svc) => (
                <div key={svc.name} className="rounded-lg border border-[#172638] bg-[#111D2B] p-3 text-xs">
                  <div className="flex items-center justify-between font-semibold text-white">
                    <span>{svc.name}</span>
                    <span className={svc.healthy ? "text-[#56D6B0]" : "text-[#F16D78]"}>
                      {svc.status || (svc.healthy ? "UP" : "DOWN")}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">{svc.endpoint || svc.detail || "Configured"}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SLI/SLO & Burn Rate */}
      {tab === "slo" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">User-Visible SLI</div>
              <div className="mt-1 text-2xl font-bold text-[#56D6B0]">
                {sloEval?.sli?.sli_percent != null ? `${sloEval.sli.sli_percent}%` : "N/A"}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                User Error Rate: {sloEval?.sli?.error_rate_percent ?? 0}% · Raw: {sloEval?.sli?.raw_error_rate_percent ?? 0}%
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Error Budget Remaining</div>
              <div className="mt-1 text-2xl font-bold text-[#36B8D8]">
                {sloEval?.error_budget?.remaining_percent != null ? `${sloEval.error_budget.remaining_percent}%` : "N/A"}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                Decision: {sloEval?.decision?.status || sloEval?.burn_rate?.status || "EVALUATED"}
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">4-Tier Burn-Rate Status</div>
              <div className="mt-1 text-2xl font-bold text-[#F4B95F]">
                {advSlo?.burn_rate?.highest_tier || sloEval?.burn_rate?.tier || "NOMINAL"}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                Multi-window evaluation across short & long windows
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
              <Layers className="h-4 w-4 text-[#8D83FF]" />
              Per-Merchant SLI Breakdown
            </div>
            {merchants.length === 0 ? (
              <div className="text-xs text-slate-400">No per-merchant SLI records returned for the selected service.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#1E324A] text-[11px] uppercase text-slate-400">
                    <tr>
                      <th className="py-2 pr-3">Merchant</th>
                      <th className="py-2 pr-3">Requests</th>
                      <th className="py-2 pr-3">SLI %</th>
                      <th className="py-2 pr-3">Error Rate %</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#172638]">
                    {merchants.map((m, i) => (
                      <tr key={m.merchant_id || i}>
                        <td className="py-2 pr-3 font-medium text-white">{m.merchant_id || m.merchant}</td>
                        <td className="py-2 pr-3">{m.total_requests ?? m.requests ?? 0}</td>
                        <td className="py-2 pr-3 text-[#56D6B0]">{m.sli_percent ?? "—"}%</td>
                        <td className="py-2 pr-3 text-[#F4B95F]">{m.error_rate_percent ?? "—"}%</td>
                        <td className="py-2">{m.status || "OK"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Logs & Distributed Tracing */}
      {tab === "logs-traces" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <FileText className="h-4 w-4 text-[#36B8D8]" />
                Logs Explorer
              </div>
              <div className="relative">
                <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                <input
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Filter logs..."
                  className="rounded-lg border border-[#1E324A] bg-[#111D2B] py-1.5 pl-8 pr-3 text-xs text-slate-100 outline-none focus:border-[#36B8D8]"
                />
              </div>
            </div>
            <div className="max-h-96 space-y-1.5 overflow-y-auto text-[11px]">
              {filteredLogs.length === 0 ? (
                <div className="text-slate-400">No logs matching filter.</div>
              ) : (
                filteredLogs.map((log, i) => (
                  <div key={log.id || i} className="rounded border border-[#172638] bg-[#080D16] p-2">
                    <div className="flex items-center justify-between text-slate-400">
                      <span className={log.level === "error" ? "text-[#F16D78] font-semibold" : "text-[#56D6B0]"}>
                        {String(log.level || "info").toUpperCase()} · {log.service || "backend"}
                      </span>
                      <span>{log.timestamp ? new Date(log.timestamp).toLocaleTimeString() : ""}</span>
                    </div>
                    <div className="mt-0.5 text-slate-200">{log.message}</div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
              <Network className="h-4 w-4 text-[#8D83FF]" />
              Distributed Tracing
            </div>
            <div className="max-h-96 space-y-2 overflow-y-auto text-[11px]">
              {traces.length === 0 ? (
                <div className="text-slate-400">No distributed trace spans captured yet.</div>
              ) : (
                traces.map((tr, i) => (
                  <div key={tr.trace_id || i} className="rounded border border-[#172638] bg-[#111D2B] p-2.5">
                    <div className="flex items-center justify-between font-medium text-white">
                      <span>{tr.operation_name || tr.name || tr.route || "HTTP Span"}</span>
                      <span className="text-[#36B8D8]">{tr.duration_ms ?? 0} ms</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-slate-400">
                      <span>trace: {String(tr.trace_id || "").slice(0, 16)}</span>
                      <span>status: {tr.status_code || tr.status || "OK"}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Evidence Correlation */}
      {tab === "evidence" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div>
              <div className="text-sm font-semibold text-white">Cross-Signal Evidence Correlation</div>
              <div className="text-xs text-slate-400">
                Discovers, collects, and correlates metrics, logs, traces, and config changes for the active incident.
              </div>
            </div>
            <button
              onClick={handleRunCorrelation}
              disabled={correlating || !selectedIncidentId}
              className="rounded-lg bg-[#56D6B0] px-3.5 py-2 text-xs font-semibold text-[#080D16] hover:bg-[#45c29d] disabled:opacity-50"
            >
              {correlating ? "Correlating..." : "Run Evidence Correlation"}
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="mb-2 text-sm font-semibold text-white">Collected Evidence ({evidenceRecords.length})</div>
              <div className="max-h-80 space-y-2 overflow-y-auto text-xs">
                {evidenceRecords.length === 0 ? (
                  <div className="text-slate-400">No correlated evidence records for this incident yet.</div>
                ) : (
                  evidenceRecords.map((ev) => (
                    <div key={ev.id} className="rounded-lg border border-[#172638] bg-[#111D2B] p-2.5">
                      <div className="flex items-center justify-between text-[11px] text-[#36B8D8]">
                        <span>{ev.source_type || ev.signal_type || "EVIDENCE"}</span>
                        <span>{ev.service_name || ""}</span>
                      </div>
                      <div className="mt-1 text-slate-200">{ev.summary || ev.title || JSON.stringify(ev.payload).slice(0, 140)}</div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="mb-2 text-sm font-semibold text-white">Evidence Timeline ({evidenceTimeline.length})</div>
              <div className="max-h-80 space-y-2 overflow-y-auto text-xs">
                {evidenceTimeline.length === 0 ? (
                  <div className="text-slate-400">No timeline events yet.</div>
                ) : (
                  evidenceTimeline.map((item, idx) => (
                    <div key={item.id || idx} className="rounded-lg border border-[#172638] bg-[#080D16] p-2.5">
                      <div className="text-[11px] text-slate-400">{item.timestamp || item.created_at}</div>
                      <div className="mt-0.5 text-slate-200">{item.summary || item.event || item.title}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
