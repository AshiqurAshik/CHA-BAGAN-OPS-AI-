import React, { useCallback, useEffect, useState } from "react";
import { Activity, RefreshCw, Server, Terminal } from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import StatCard from "../components/dashboard/StatCard";
import { apiRequest } from "../utils/api";

const TABS = [
  { id: "services", label: "Service Telemetry" },
  { id: "operations", label: "Executions & Resolved" },
  { id: "metrics", label: "Metrics Explorer" },
  { id: "logs", label: "Logs Explorer" },
  { id: "traces", label: "Distributed Traces" },
  { id: "diagnostics", label: "Diagnostics" },
];

export default function Telemetry() {
  const [scenario, setScenario] = useState("LIVE");
  const [selectedService, setSelectedService] = useState("");
  const [selectedTraceId, setSelectedTraceId] = useState("");
  const [activeTab, setActiveTab] = useState("services");

  const [statusData, setStatusData] = useState(null);
  const [services, setServices] = useState([]);
  const [operations, setOperations] = useState({ execution_events: [], resolved_incidents: [], incident_status_counts: {} });
  const [metrics, setMetrics] = useState([]);
  const [logs, setLogs] = useState([]);
  const [traces, setTraces] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadTelemetry = useCallback(async () => {
    setLoading(true);
    setError("");
    const svcQuery = selectedService ? `&serviceId=${encodeURIComponent(selectedService)}` : "";
    const opsQuery = selectedService ? `?serviceId=${encodeURIComponent(selectedService)}` : "";
    const traceQuery = selectedTraceId ? `&traceId=${encodeURIComponent(selectedTraceId)}` : "";
    try {
      const [st, svcs, ops, mets, lgs, trs] = await Promise.all([
        apiRequest(`/telemetry/status?scenarioId=${encodeURIComponent(scenario)}`),
        apiRequest(`/telemetry/services?scenarioId=${encodeURIComponent(scenario)}`),
        apiRequest(`/telemetry/operations${opsQuery}`),
        apiRequest(`/telemetry/metrics?scenarioId=${encodeURIComponent(scenario)}${svcQuery}`),
        apiRequest(`/telemetry/logs?scenarioId=${encodeURIComponent(scenario)}${svcQuery}`),
        apiRequest(`/telemetry/traces?scenarioId=${encodeURIComponent(scenario)}${svcQuery}${traceQuery}`),
      ]);
      setStatusData(st);
      setServices(svcs);
      setOperations(ops || { execution_events: [], resolved_incidents: [], incident_status_counts: {} });
      setMetrics(mets);
      setLogs(lgs);
      setTraces(trs);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [scenario, selectedService, selectedTraceId]);

  useEffect(() => {
    loadTelemetry();
  }, [loadTelemetry]);

  const collectorTone = statusData?.collector?.status === "CONNECTED" ? "success" : "critical";

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-[#293B55] bg-[#172437] p-4 sm:flex-row sm:items-center">
        <div>
          <h2 className="text-base font-semibold text-[#F1F5F9]">
            R7 — Operational Telemetry Center
          </h2>
          <p className="text-xs text-[#94A3B8]">
            OpenTelemetry collection pipeline, service health, metrics, logs, and distributed traces
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={scenario}
            onChange={(e) => setScenario(e.target.value)}
            className="rounded-lg border border-[#293B55] bg-[#0B1220] px-3 py-1.5 text-xs text-[#F1F5F9]"
          >
            <option value="LIVE">LIVE (Production)</option>
            <option value="DEMO">DEMO (Fixtures)</option>
          </select>

          <select
            value={selectedService}
            onChange={(e) => setSelectedService(e.target.value)}
            className="rounded-lg border border-[#293B55] bg-[#0B1220] px-3 py-1.5 text-xs text-[#F1F5F9]"
          >
            <option value="">All Services</option>
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {s.service_name}
              </option>
            ))}
          </select>

          <Button size="sm" variant="secondary" onClick={loadTelemetry} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <Card><Loader label="Loading OpenTelemetry pipeline status..." /></Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Collector Status"
              value={statusData?.collector?.status || "UNKNOWN"}
              delta={statusData?.collector?.endpoint || "Not configured"}
              icon={Server}
              tone={collectorTone}
            />
            <StatCard
              label="Metrics Signal"
              value={statusData?.signals?.metrics?.status || "NO_DATA"}
              delta={`${statusData?.signals?.metrics?.count ?? 0} series (${scenario})`}
              icon={Activity}
              tone={statusData?.signals?.metrics?.count > 0 ? "info" : "warning"}
            />
            <StatCard
              label="Logs Signal"
              value={statusData?.signals?.logs?.status || "NO_DATA"}
              delta={`${statusData?.signals?.logs?.count ?? 0} lines (${scenario})`}
              icon={Terminal}
              tone={statusData?.signals?.logs?.count > 0 ? "info" : "warning"}
            />
            <StatCard
              label="Traces Signal"
              value={statusData?.signals?.traces?.status || "NO_DATA"}
              delta={`${statusData?.signals?.traces?.count ?? 0} spans (${scenario})`}
              icon={Activity}
              tone={statusData?.signals?.traces?.count > 0 ? "info" : "warning"}
            />
          </div>

          <Card title="Telemetry Explorer">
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
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#293B55] text-[#94A3B8]">
                    <tr>
                      <th className="py-2 pr-4">Service</th>
                      <th className="py-2 pr-4">Instances</th>
                      <th className="py-2 pr-4">Logs</th>
                      <th className="py-2 pr-4">Spans</th>
                      <th className="py-2">Last Observed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#293B55]/50">
                    {services.map((s) => (
                      <tr key={s.id} className="hover:bg-[#0B1220]/50">
                        <td className="py-2 pr-4 font-mono text-[#F1F5F9]">{s.service_name}</td>
                        <td className="py-2 pr-4 font-mono">{s.instance_count}</td>
                        <td className="py-2 pr-4 font-mono">{s.log_count}</td>
                        <td className="py-2 pr-4 font-mono">{s.span_count}</td>
                        <td className="py-2 text-[#94A3B8]">
                          {s.last_observed_at ? new Date(s.last_observed_at).toLocaleString() : "NO DATA"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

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

            {activeTab === "metrics" && (
              metrics.length === 0 ? (
                <p className="text-xs text-[#94A3B8]">No metrics recorded for {scenario}.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {metrics.slice(0, 20).map((m) => (
                    <div key={m.id} className="flex justify-between rounded-lg border border-[#293B55] bg-[#0B1220] px-3 py-2">
                      <span className="font-mono text-[#F1F5F9]">{m.metric_name} ({m.labels?.service_name || m.labels?.service_id || "unknown"})</span>
                      <span className="font-mono text-cyan-300">{m.value}</span>
                    </div>
                  ))}
                </div>
              )
            )}

            {activeTab === "logs" && (
              logs.length === 0 ? (
                <p className="text-xs text-[#94A3B8]">No logs recorded for {scenario}.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {logs.slice(0, 25).map((l) => (
                    <div key={l.id} className="rounded-lg border border-[#293B55] bg-[#0B1220] p-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-[#F1F5F9]">[{l.level}] {l.service_name}</span>
                        {l.trace_id && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedTraceId(l.trace_id);
                              setActiveTab("traces");
                            }}
                            className="font-mono text-cyan-400 underline"
                          >
                            trace:{l.trace_id.slice(0, 12)}
                          </button>
                        )}
                      </div>
                      <p className="mt-1 text-[#94A3B8]">{l.message}</p>
                    </div>
                  ))}
                </div>
              )
            )}

            {activeTab === "traces" && (
              traces.length === 0 ? (
                <p className="text-xs text-[#94A3B8]">No trace spans recorded for {scenario}.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {selectedTraceId && (
                    <Button size="sm" variant="ghost" onClick={() => setSelectedTraceId("")}>
                      Clear trace filter ({selectedTraceId})
                    </Button>
                  )}
                  {traces.slice(0, 25).map((sp) => (
                    <div key={sp.id} className="flex items-center justify-between rounded-lg border border-[#293B55] bg-[#0B1220] px-3 py-2">
                      <div>
                        <p className="font-mono text-[#F1F5F9]">
                          {sp.service_name} • {sp.attributes?.operation || sp.span_id}
                        </p>
                        <p className="font-mono text-[10px] text-[#94A3B8]">
                          trace={sp.trace_id} span={sp.span_id} parent={sp.parent_span_id || "root"}
                        </p>
                      </div>
                      <Badge tone={sp.status_code === "ERROR" ? "critical" : "success"}>
                        {sp.status_code}
                      </Badge>
                    </div>
                  ))}
                </div>
              )
            )}

            {activeTab === "diagnostics" && (
              <div className="space-y-2 text-xs text-[#94A3B8]">
                <p>Collector Reachability: <Badge tone={collectorTone}>{statusData?.collector?.status}</Badge></p>
                {statusData?.collector?.reason && <p>Reason: {statusData.collector.reason}</p>}
                <p>Accepted (session): Metrics={statusData?.diagnostics?.accepted?.metrics}, Logs={statusData?.diagnostics?.accepted?.logs}, Traces={statusData?.diagnostics?.accepted?.traces}</p>
                <p>Rejected (session): Metrics={statusData?.diagnostics?.rejected?.metrics}, Logs={statusData?.diagnostics?.rejected?.logs}, Traces={statusData?.diagnostics?.rejected?.traces}</p>
                <p>Unknown Services: {statusData?.diagnostics?.unknown_services?.length ? statusData.diagnostics.unknown_services.join(", ") : "None"}</p>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
