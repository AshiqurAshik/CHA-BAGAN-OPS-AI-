import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Cpu,
  Network,
  RefreshCw,
  Server,
  ShieldAlert,
} from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import StatCard from "../components/dashboard/StatCard";
import ServiceTopology from "../components/topology/ServiceTopology";
import { usePlatform } from "../context/PlatformContext";
import { apiRequest, normalizeApiError } from "../utils/api";

const EVIDENCE_TABS = [
  { id: "requests", label: "Request Observations" },
  { id: "metrics", label: "Metrics" },
  { id: "replicas", label: "Replica Records" },
  { id: "dependencies", label: "Dependency Evidence" },
  { id: "retries", label: "Retry Counters" },
  { id: "r2", label: "R2 Attribution" },
];

export default function BlastRadius() {
  const { environment } = usePlatform();
  const [incidents, setIncidents] = useState([]);
  const [services, setServices] = useState([]);
  const [telServices, setTelServices] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [selectedService, setSelectedService] = useState("");
  const [selectedScenario, setSelectedScenario] = useState(environment);

  useEffect(() => {
    setSelectedScenario(environment);
  }, [environment]);

  const [data, setData] = useState(null);
  const [evidenceData, setEvidenceData] = useState(null);
  const [attributionData, setAttributionData] = useState(null);

  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(null);
  const [lastUpdated, setLastUpdated] = useState(null);

  const [showSeverityWhy, setShowSeverityWhy] = useState(false);
  const [activeTab, setActiveTab] = useState("requests");
  const [selectedEntity, setSelectedEntity] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      apiRequest("/incidents", { signal: controller.signal }),
      apiRequest("/slo/services", { signal: controller.signal }),
      apiRequest(`/telemetry/services?scenarioId=${encodeURIComponent(selectedScenario)}`, { signal: controller.signal }).catch(() => []),
    ])
      .then(([incList, svcList, telList]) => {
        setIncidents(incList);
        setServices(svcList);
        setTelServices(telList || []);
        if (incList.length > 0) {
          setSelectedId(incList[0].id);
          setSelectedService(incList[0].service_id || "");
        } else {
          setLoading(false);
        }
      })
      .catch((err) => {
        if (err.name !== "AbortError") {
          setError(normalizeApiError(err, "R3_BLAST_RADIUS"));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [selectedScenario]);

  const loadBlastRadius = useCallback(
    async (signal) => {
      if (!selectedId) return;
      setLoading(true);
      setError(null);
      setData(null);
      setSelectedEntity(null);
      try {
        const [brRes, evRes, attrRes] = await Promise.all([
          apiRequest(`/incidents/${selectedId}/blast-radius`, { signal }),
          apiRequest(`/incidents/${selectedId}/impact-evidence`, { signal }).catch(() => null),
          apiRequest(`/incidents/${selectedId}/attribution`, { signal }).catch(() => null),
        ]);
        setData(brRes);
        setEvidenceData(evRes);
        setAttributionData(attrRes);
        setLastUpdated(new Date().toLocaleTimeString());
      } catch (err) {
        if (err.name !== "AbortError") {
          setError(normalizeApiError(err, "R3_BLAST_RADIUS"));
        }
      } finally {
        setLoading(false);
      }
    },
    [selectedId]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadBlastRadius(controller.signal);
    return () => controller.abort();
  }, [loadBlastRadius]);

  async function handleRun() {
    if (!selectedId) return;
    setRunning(true);
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedId}/blast-radius`, { method: "POST" });
      await loadBlastRadius();
    } catch (err) {
      setError(normalizeApiError(err, "R3_BLAST_RADIUS"));
    } finally {
      setRunning(false);
    }
  }

  const inc = data?.incident;
  const br = data?.blast_radius;
  const sevTone = br?.severity === "SEV-1" ? "critical" : br?.severity === "SEV-2" ? "warning" : "info";
  const affectedNames = [
    inc?.service_name,
    ...((br?.affected_services || []).map((s) => s.service_name)),
    ...((br?.services || [])),
  ].filter(Boolean);

  return (
    <div className="space-y-6">
      <div className="sre-card flex flex-col justify-between gap-4 p-4 lg:flex-row lg:items-center">
        <div>
          <h2 className="text-base font-semibold text-[#F1F5F9]">R3 — Blast Radius &amp; Severity</h2>
          <p className="text-xs text-[#94A3B8]">
            Interactive dependency impact &amp; severity explanation
            {lastUpdated ? ` • Updated ${lastUpdated}` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">Incident</label>
            <select
              value={selectedId}
              onChange={(e) => {
                setSelectedId(e.target.value);
                const found = incidents.find((x) => x.id === e.target.value);
                if (found?.service_id) setSelectedService(found.service_id);
              }}
              className="mt-1 rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9]"
            >
              {incidents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.incident_code} — {item.service_name || "unknown"}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">Service</label>
            <select
              value={selectedService}
              onChange={(e) => setSelectedService(e.target.value)}
              className="mt-1 rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9]"
            >
              {services.map((s) => (
                <option key={s.id} value={s.id}>{s.service_name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">Scenario</label>
            <select
              value={selectedScenario}
              onChange={(e) => setSelectedScenario(e.target.value)}
              className="mt-1 rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9]"
            >
              <option value="DEMO">DEMO</option>
              <option value="LIVE">LIVE</option>
            </select>
          </div>

          <Button size="sm" variant="secondary" onClick={() => loadBlastRadius()} disabled={loading || running}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button size="sm" variant="primary" onClick={handleRun} disabled={loading || running || !selectedId}>
            <Network className="h-3.5 w-3.5" />
            {running ? "Running..." : "Run Assessment"}
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between rounded-xl border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-3 text-xs text-rose-200">
          <span>{error.code}: {error.message}</span>
          <Button size="sm" variant="secondary" onClick={() => loadBlastRadius()}>Retry</Button>
        </div>
      )}

      {loading ? (
        <Card><Loader variant="shimmer" label="Loading blast radius assessment..." /></Card>
      ) : !inc ? (
        <Card><p className="text-sm text-[#94A3B8]">No incidents available.</p></Card>
      ) : !br ? (
        <Card title={`${inc.incident_code}: ${inc.title}`} subtitle="No assessment saved yet">
          <p className="text-xs text-[#94A3B8]">Click "Run Assessment" to evaluate blast radius and severity.</p>
        </Card>
      ) : (
        <>
          <Card
            title={`${inc.incident_code}: ${inc.title}`}
            subtitle={`Service: ${inc.service_name || inc.service_id} • Scenario: ${br.scenario_id || selectedScenario}`}
            action={
              <div className="flex items-center gap-2">
                <Badge tone="neutral">{inc.status}</Badge>
                <Badge tone={sevTone}>{br.severity || inc.severity}</Badge>
              </div>
            }
          >
            <p className="text-xs text-[#F1F5F9]">{inc.summary}</p>
          </Card>

          <Card
            title="Blast Radius Service Topology"
            subtitle="Affected service path highlighted against live service-mesh health"
          >
            <ServiceTopology
              services={telServices}
              incidents={incidents}
              affectedServiceNames={affectedNames}
              selectedServiceName={inc.service_name}
            />
          </Card>

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="User-Visible Error Rate"
              value={br.user_visible_error_rate !== null && br.user_visible_error_rate !== undefined ? `${br.user_visible_error_rate}%` : "insufficient_data"}
              delta={`${br.failed_user_visible_requests ?? 0} failed / ${br.total_user_visible_requests ?? 0} eligible`}
              icon={AlertTriangle}
              tone={br.user_visible_error_rate > 0 ? "critical" : "success"}
            />
            <StatCard
              label="Failed User Requests"
              value={br.failed_user_visible_requests ?? "insufficient_data"}
              delta={`${br.successful_user_visible_requests ?? 0} successful`}
              icon={Activity}
              tone={br.failed_user_visible_requests > 0 ? "warning" : "info"}
            />
            <StatCard
              label="Latency Impact (p95)"
              value={br.latency_impact?.p95_ms != null ? `${br.latency_impact.p95_ms}ms` : "insufficient_data"}
              delta={
                br.latency_impact?.p95_ms != null
                  ? `p50=${br.latency_impact.p50_ms ?? "N/A"}ms • p99=${br.latency_impact.p99_ms ?? "N/A"}ms`
                  : "No duration samples"
              }
              icon={Activity}
              tone={br.latency_impact?.p95_ms > 250 ? "warning" : "info"}
            />
            <StatCard
              label="Affected Replicas"
              value={
                br.replica_impact?.status === "ok"
                  ? `${br.replica_impact.failed_replicas} / ${br.replica_impact.total_replicas}`
                  : "insufficient_data"
              }
              delta={br.replica_impact?.status === "ok" ? `${br.replica_impact.healthy_replicas} healthy` : "Replica telemetry unavailable"}
              icon={Server}
              tone="info"
            />
            <StatCard
              label="Internal Attempts"
              value={br.total_internal_attempts ?? "insufficient_data"}
              delta={
                br.total_internal_attempts != null
                  ? `${br.failed_internal_attempts} failed • ${br.retry_attempts} retries`
                  : "No attempt counters"
              }
              icon={Cpu}
              tone="ai"
            />
          </div>

          <Card
            title="Replica Health"
            subtitle="Pod-level readiness and isolation"
            action={<Badge tone="neutral">{br.replica_impact?.status || "insufficient_data"}</Badge>}
          >
            {br.replica_impact?.status !== "ok" ? (
              <p className="text-xs text-[#94A3B8]">
                Replica telemetry is unavailable (`insufficient_data`). Pod cards render dynamically when replica observations are reported.
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {(br.replica_impact.failed_pods || []).map((pod) => (
                  <button
                    key={pod}
                    type="button"
                    onClick={() => setSelectedEntity({ type: "Pod", name: pod, status: "Failed" })}
                    className="rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/10 p-3 text-left text-xs hover:bg-[#F16D78]/20"
                  >
                    <p className="font-mono font-semibold text-[#F16D78] truncate">{pod}</p>
                    <p className="mt-1 text-rose-300">Failed</p>
                  </button>
                ))}
              </div>
            )}
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="User-Visible Impact" subtitle="Logical user requests">
              <div className="space-y-2 text-xs">
                <div className="flex justify-between"><span className="text-[#94A3B8]">Eligible Requests</span><span className="font-mono text-[#F1F5F9]">{br.total_user_visible_requests ?? "N/A"}</span></div>
                <div className="flex justify-between"><span className="text-[#94A3B8]">Successful</span><span className="font-mono text-[#56D6B0]">{br.successful_user_visible_requests ?? "N/A"}</span></div>
                <div className="flex justify-between"><span className="text-[#94A3B8]">Failed</span><span className="font-mono text-[#F16D78]">{br.failed_user_visible_requests ?? "N/A"}</span></div>
                <div className="flex justify-between"><span className="text-[#94A3B8]">Error Rate</span><span className="font-mono text-[#F1F5F9]">{br.user_visible_error_rate ?? "N/A"}%</span></div>
              </div>
            </Card>

            <Card title="Internal Service Impact" subtitle="Internal attempts & retries">
              <div className="space-y-2 text-xs">
                <div className="flex justify-between"><span className="text-[#94A3B8]">Total Attempts</span><span className="font-mono text-[#F1F5F9]">{br.total_internal_attempts ?? "insufficient_data"}</span></div>
                <div className="flex justify-between"><span className="text-[#94A3B8]">Failed Attempts</span><span className="font-mono text-[#A9A1FF]">{br.failed_internal_attempts ?? "insufficient_data"}</span></div>
                <div className="flex justify-between"><span className="text-[#94A3B8]">Internal Error Rate</span><span className="font-mono text-[#A9A1FF]">{br.internal_error_rate != null ? `${br.internal_error_rate}%` : "insufficient_data"}</span></div>
                <div className="flex justify-between"><span className="text-[#94A3B8]">Retry Attempts</span><span className="font-mono text-[#F1F5F9]">{br.retry_attempts ?? "insufficient_data"}</span></div>
              </div>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Affected Services & Routes" subtitle="Click an item to inspect details">
              {!br.affected_services?.length && !br.affected_routes?.length ? (
                <p className="text-xs text-[#94A3B8]">No affected services or routes recorded.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {(br.affected_services || []).map((svc) => (
                    <button
                      key={svc.service_id}
                      type="button"
                      onClick={() => setSelectedEntity({ type: "Service", ...svc })}
                      className="flex w-full items-center justify-between rounded-lg border border-[#F16D78]/35 bg-[#F16D78]/10 px-3 py-2 text-left hover:bg-[#F16D78]/15"
                    >
                      <span className="font-mono font-semibold text-[#F1F5F9]">{svc.service_name}</span>
                      <Badge tone="critical">{svc.user_visible_error_rate}% err</Badge>
                    </button>
                  ))}
                  {(br.affected_routes || []).map((r) => (
                    <button
                      key={r.route}
                      type="button"
                      onClick={() => setSelectedEntity({ type: "Route", ...r })}
                      className="sre-elevated flex w-full items-center justify-between px-3 py-2 text-left hover:border-[#36B8D8]/40"
                    >
                      <span className="font-mono text-[#F1F5F9]">{r.route}</span>
                      <span className="font-mono text-xs text-[#94A3B8]">
                        {r.latency_p95_ms != null ? `p95=${r.latency_p95_ms}ms • ` : ""}
                        <span className="text-[#F16D78]">{r.failed} / {r.total} failed</span>
                      </span>
                    </button>
                  ))}
                  {selectedEntity && (
                    <div className="mt-3 rounded-lg border border-[#36B8D8]/35 bg-[#36B8D8]/8 p-3 text-[11px] text-[#F1F5F9]">
                      <p className="font-semibold text-[#36B8D8]">{selectedEntity.type} Detail</p>
                      <pre className="mt-1 overflow-x-auto font-mono">{JSON.stringify(selectedEntity, null, 2)}</pre>
                    </div>
                  )}
                </div>
              )}
            </Card>

            <Card title="Retry Analysis" subtitle="Attempts per failed request vs load amplification">
              <div className="space-y-2 text-xs">
                <div className="flex justify-between"><span className="text-[#94A3B8]">Original Logical Requests</span><span className="font-mono text-[#F1F5F9]">{br.original_logical_requests ?? "insufficient_data"}</span></div>
                <div className="flex justify-between"><span className="text-[#94A3B8]">Attempts / Failed Request</span><span className="font-mono text-[#F1F5F9]">{br.attempts_per_failed_request ?? "insufficient_data"}</span></div>
                <div className="flex justify-between"><span className="text-[#94A3B8]">Load Amplification Factor</span><span className="font-mono text-[#36B8D8]">{br.load_amplification_factor != null ? `${br.load_amplification_factor}x` : "insufficient_data"}</span></div>
              </div>
            </Card>
          </div>

          <Card
            title={`Severity Assessment: ${br.severity || inc.severity}`}
            subtitle={`Root-cause attribution: ${br.attribution_status || "UNATTRIBUTED"}`}
            action={
              <Button size="sm" variant="ghost" onClick={() => setShowSeverityWhy((v) => !v)}>
                <ShieldAlert className="h-3.5 w-3.5" />
                Why was this severity assigned?
                {showSeverityWhy ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </Button>
            }
          >
            <p className="text-xs text-[#F1F5F9]">{br.severity_reason || inc.severity_reason}</p>
            {showSeverityWhy && (
              <div className="sre-elevated mt-3 space-y-1.5 p-3 text-xs text-[#94A3B8]">
                <p>User-visible error rate: <span className="font-mono text-[#F1F5F9]">{br.user_visible_error_rate ?? "N/A"}%</span></p>
                <p>Page threshold: <span className="font-mono text-[#F1F5F9]">{br.page_threshold ?? "N/A"}x</span></p>
                <p>Assessment status: <span className="font-mono text-[#F1F5F9]">{br.assessment_status}</span></p>
              </div>
            )}
          </Card>

          <Card title="Evidence Explorer" subtitle="Inspect backend telemetry & R2 attribution">
            <div className="mb-4 flex flex-wrap gap-2 border-b border-slate-700/40 pb-3">
              {EVIDENCE_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                    activeTab === tab.id
                      ? "border border-[#36B8D8]/35 bg-[#36B8D8]/15 text-[#36B8D8]"
                      : "text-[#94A3B8] hover:text-[#F1F5F9]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="text-xs text-[#F1F5F9]">
              {activeTab === "metrics" && <p>Metrics available: <span className="font-mono">{evidenceData?.metrics?.length ?? 0}</span></p>}
              {activeTab === "requests" && <p>Eligible logical requests: <span className="font-mono">{br.total_user_visible_requests ?? 0}</span> ({br.failed_user_visible_requests ?? 0} failed)</p>}
              {activeTab === "replicas" && <p>Replica status: <span className="font-mono">{br.replica_impact?.status || "insufficient_data"}</span></p>}
              {activeTab === "dependencies" && <p>Dependency evidence: <span className="font-mono">{br.affected_services?.length ?? 0}</span> direct service(s) in blast radius.</p>}
              {activeTab === "retries" && <p>Retry attempts: <span className="font-mono">{br.retry_attempts ?? "insufficient_data"}</span> • Load amplification: <span className="font-mono">{br.load_amplification_factor ?? "insufficient_data"}x</span></p>}
              {activeTab === "r2" && <p>R2 Attribution Status: <span className="font-mono">{attributionData?.attribution?.investigation_status || br.attribution_status}</span></p>}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
