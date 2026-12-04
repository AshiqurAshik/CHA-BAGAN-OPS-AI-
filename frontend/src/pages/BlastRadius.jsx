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
import { apiRequest } from "../utils/api";

const EVIDENCE_TABS = [
  { id: "requests", label: "Request Observations" },
  { id: "metrics", label: "Metrics" },
  { id: "replicas", label: "Replica Records" },
  { id: "dependencies", label: "Dependency Evidence" },
  { id: "retries", label: "Retry Counters" },
  { id: "r2", label: "R2 Attribution" },
];

export default function BlastRadius() {
  const [incidents, setIncidents] = useState([]);
  const [services, setServices] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [selectedService, setSelectedService] = useState("");
  const [selectedScenario, setSelectedScenario] = useState("DEMO");

  const [data, setData] = useState(null);
  const [evidenceData, setEvidenceData] = useState(null);
  const [attributionData, setAttributionData] = useState(null);

  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [lastUpdated, setLastUpdated] = useState(null);

  const [showSeverityWhy, setShowSeverityWhy] = useState(false);
  const [activeTab, setActiveTab] = useState("requests");
  const [selectedEntity, setSelectedEntity] = useState(null);

  useEffect(() => {
    let active = true;
    Promise.all([apiRequest("/incidents"), apiRequest("/slo/services")])
      .then(([incList, svcList]) => {
        if (!active) return;
        setIncidents(incList);
        setServices(svcList);
        if (incList.length > 0) {
          setSelectedId(incList[0].id);
          setSelectedService(incList[0].service_id || "");
        } else {
          setLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          setError(err.message);
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const loadBlastRadius = useCallback(async () => {
    if (!selectedId) return;
    setLoading(true);
    setError("");
    setData(null);
    setSelectedEntity(null);
    try {
      const [brRes, evRes, attrRes] = await Promise.all([
        apiRequest(`/incidents/${selectedId}/blast-radius`),
        apiRequest(`/incidents/${selectedId}/impact-evidence`).catch(() => null),
        apiRequest(`/incidents/${selectedId}/attribution`).catch(() => null),
      ]);
      setData(brRes);
      setEvidenceData(evRes);
      setAttributionData(attrRes);
      setLastUpdated(new Date().toLocaleTimeString());
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    loadBlastRadius();
  }, [loadBlastRadius]);

  async function handleRun() {
    if (!selectedId) return;
    setRunning(true);
    setError("");
    try {
      await apiRequest(`/incidents/${selectedId}/blast-radius`, { method: "POST" });
      await loadBlastRadius();
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  }

  const inc = data?.incident;
  const br = data?.blast_radius;
  const sevTone =
    br?.severity === "SEV-1" ? "critical" : br?.severity === "SEV-2" ? "warning" : "info";

  return (
    <div className="space-y-6">
      {/* A. Header and Controls */}
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800/90 bg-[#0b1220] p-4 lg:flex-row lg:items-center">
        <div>
          <h2 className="text-base font-semibold text-slate-100">
            Blast Radius Assessment
          </h2>
          <p className="text-xs text-slate-400">
            Incident Impact &amp; Severity Analysis
            {lastUpdated ? ` • Updated ${lastUpdated}` : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-400">Incident</label>
            <select
              value={selectedId}
              onChange={(e) => {
                setSelectedId(e.target.value);
                const found = incidents.find((x) => x.id === e.target.value);
                if (found?.service_id) setSelectedService(found.service_id);
              }}
              className="mt-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
            >
              {incidents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.incident_code} — {item.service_name || "unknown"}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-400">Service</label>
            <select
              value={selectedService}
              onChange={(e) => setSelectedService(e.target.value)}
              className="mt-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
            >
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.service_name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-400">Scenario</label>
            <select
              value={selectedScenario}
              onChange={(e) => setSelectedScenario(e.target.value)}
              className="mt-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
            >
              <option value="DEMO">DEMO</option>
              <option value="LIVE">LIVE</option>
            </select>
          </div>

          <Button size="sm" variant="secondary" onClick={loadBlastRadius} disabled={loading || running}>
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
        <div className="flex items-center justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          <span>{error}</span>
          <Button size="sm" variant="secondary" onClick={loadBlastRadius}>Retry</Button>
        </div>
      )}

      {loading ? (
        <Card><Loader label="Loading blast radius assessment..." /></Card>
      ) : !inc ? (
        <Card><p className="text-sm text-slate-400">No incidents available.</p></Card>
      ) : !br ? (
        <Card title={`${inc.incident_code}: ${inc.title}`} subtitle="No assessment saved yet">
          <p className="text-xs text-slate-400">Click "Run Assessment" to evaluate blast radius and severity.</p>
        </Card>
      ) : (
        <>
          {/* B. Incident Information */}
          <Card
            title={`${inc.incident_code}: ${inc.title}`}
            subtitle={`Service: ${inc.service_name || inc.service_id} • Scenario: ${br.scenario_id}`}
            action={
              <div className="flex items-center gap-2">
                <Badge tone="neutral">{inc.status}</Badge>
                <Badge tone={sevTone}>{br.severity}</Badge>
              </div>
            }
          >
            <p className="text-xs text-slate-300">{inc.summary}</p>
          </Card>

          {/* C. Impact Overview — Four Metric Cards */}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="User-Visible Error Rate"
              value={br.user_visible_error_rate !== null ? `${br.user_visible_error_rate}%` : "insufficient_data"}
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
              label="Affected Replicas"
              value={
                br.replica_impact?.status === "ok"
                  ? `${br.replica_impact.failed_replicas} / ${br.replica_impact.total_replicas}`
                  : "insufficient_data"
              }
              delta={
                br.replica_impact?.status === "ok"
                  ? `${br.replica_impact.healthy_replicas} healthy`
                  : "Replica telemetry unavailable"
              }
              icon={Server}
              tone="info"
            />
            <StatCard
              label="Internal Attempts"
              value={br.total_internal_attempts ?? "insufficient_data"}
              delta={
                br.total_internal_attempts !== null
                  ? `${br.failed_internal_attempts} failed • ${br.retry_attempts} retries`
                  : "No attempt counters"
              }
              icon={Cpu}
              tone="info"
            />
          </div>

          {/* 3. Replica Health Visualization */}
          <Card
            title="Replica Health"
            subtitle="Pod-level readiness and isolation"
            action={<Badge tone="neutral">{br.replica_impact?.status || "insufficient_data"}</Badge>}
          >
            {br.replica_impact?.status !== "ok" ? (
              <p className="text-xs text-slate-400">
                Replica telemetry is unavailable (`insufficient_data`). Pod cards will render dynamically when replica observations are provided by the backend.
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {(br.replica_impact.failed_pods || []).map((pod) => (
                  <button
                    key={pod}
                    type="button"
                    onClick={() => setSelectedEntity({ type: "Pod", name: pod, status: "Failed" })}
                    className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-left text-xs hover:bg-rose-500/20"
                  >
                    <p className="font-mono font-semibold text-rose-300 truncate">{pod}</p>
                    <p className="mt-1 text-rose-400">Failed</p>
                  </button>
                ))}
              </div>
            )}
          </Card>

          {/* 4. User-Visible vs Internal Impact */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="User-Visible Impact" subtitle="Logical user requests">
              <div className="space-y-2 text-xs">
                <div className="flex justify-between"><span className="text-slate-400">Eligible Requests</span><span className="font-mono text-slate-100">{br.total_user_visible_requests}</span></div>
                <div className="flex justify-between"><span className="text-slate-400">Successful</span><span className="font-mono text-emerald-400">{br.successful_user_visible_requests}</span></div>
                <div className="flex justify-between"><span className="text-slate-400">Failed</span><span className="font-mono text-rose-400">{br.failed_user_visible_requests}</span></div>
                <div className="flex justify-between"><span className="text-slate-400">Error Rate</span><span className="font-mono text-slate-100">{br.user_visible_error_rate ?? "N/A"}%</span></div>
              </div>
            </Card>

            <Card title="Internal Service Impact" subtitle="Internal attempts &amp; retries">
              <div className="space-y-2 text-xs">
                <div className="flex justify-between"><span className="text-slate-400">Total Attempts</span><span className="font-mono text-slate-100">{br.total_internal_attempts ?? "insufficient_data"}</span></div>
                <div className="flex justify-between"><span className="text-slate-400">Failed Attempts</span><span className="font-mono text-purple-300">{br.failed_internal_attempts ?? "insufficient_data"}</span></div>
                <div className="flex justify-between"><span className="text-slate-400">Internal Error Rate</span><span className="font-mono text-purple-300">{br.internal_error_rate !== null ? `${br.internal_error_rate}%` : "insufficient_data"}</span></div>
                <div className="flex justify-between"><span className="text-slate-400">Retry Attempts</span><span className="font-mono text-slate-100">{br.retry_attempts ?? "insufficient_data"}</span></div>
                <p className="mt-2 border-t border-slate-800/80 pt-2 text-[11px] text-slate-400">
                  Internal retry attempts are not necessarily separate user-visible failures. User-visible impact and internal service activity must be measured and displayed separately.
                </p>
              </div>
            </Card>
          </div>

          {/* 5 & 6. Blast Radius Services/Routes + Retry Amplification */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Affected Services &amp; Routes" subtitle="Click an item to inspect details">
              {!br.affected_services?.length && !br.affected_routes?.length ? (
                <p className="text-xs text-slate-400">No affected services or routes recorded.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {(br.affected_services || []).map((svc) => (
                    <button
                      key={svc.service_id}
                      type="button"
                      onClick={() => setSelectedEntity({ type: "Service", ...svc })}
                      className="flex w-full items-center justify-between rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-left hover:bg-rose-500/15"
                    >
                      <span className="font-mono font-semibold text-slate-100">{svc.service_name}</span>
                      <Badge tone="critical">{svc.user_visible_error_rate}% err</Badge>
                    </button>
                  ))}
                  {(br.affected_routes || []).map((r) => (
                    <button
                      key={r.route}
                      type="button"
                      onClick={() => setSelectedEntity({ type: "Route", ...r })}
                      className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2 text-left hover:border-slate-700"
                    >
                      <span className="font-mono text-slate-200">{r.route}</span>
                      <span className="font-mono text-rose-300">{r.failed} / {r.total} failed</span>
                    </button>
                  ))}
                  {selectedEntity && (
                    <div className="mt-3 rounded-lg border border-cyan-500/30 bg-cyan-500/5 p-3 text-[11px] text-slate-300">
                      <p className="font-semibold text-cyan-300">{selectedEntity.type} Detail</p>
                      <pre className="mt-1 overflow-x-auto font-mono">{JSON.stringify(selectedEntity, null, 2)}</pre>
                    </div>
                  )}
                </div>
              )}
            </Card>

            <Card title="Retry Analysis" subtitle="Attempts per failed request vs load amplification">
              <div className="space-y-2 text-xs">
                <div className="flex justify-between"><span className="text-slate-400">Original Logical Requests</span><span className="font-mono text-slate-100">{br.original_logical_requests ?? "insufficient_data"}</span></div>
                <div className="flex justify-between"><span className="text-slate-400">Attempts / Failed Request</span><span className="font-mono text-slate-100">{br.attempts_per_failed_request ?? "insufficient_data"}</span></div>
                <div className="flex justify-between"><span className="text-slate-400">Load Amplification Factor</span><span className="font-mono text-cyan-300">{br.load_amplification_factor !== null ? `${br.load_amplification_factor}x` : "insufficient_data"}</span></div>
                <p className="mt-2 border-t border-slate-800/80 pt-2 font-mono text-[11px] text-slate-400">
                  Load Amplification = Total attempts / (Total attempts - Retry attempts)
                </p>
              </div>
            </Card>
          </div>

          {/* 7. Severity Assessment */}
          <Card
            title={`Severity Assessment: ${br.severity}`}
            subtitle={`Root-cause attribution: ${br.attribution_status}`}
            action={
              <Button size="sm" variant="ghost" onClick={() => setShowSeverityWhy((v) => !v)}>
                <ShieldAlert className="h-3.5 w-3.5" />
                Why was this severity assigned?
                {showSeverityWhy ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </Button>
            }
          >
            <p className="text-xs text-slate-200">{br.severity_reason}</p>
            {showSeverityWhy && (
              <div className="mt-3 space-y-1.5 rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-xs text-slate-300">
                <p>User-visible error rate: <span className="font-mono">{br.user_visible_error_rate ?? "N/A"}%</span></p>
                <p>Page threshold: <span className="font-mono">{br.page_threshold ?? "N/A"}x</span></p>
                <p>Assessment status: <span className="font-mono">{br.assessment_status}</span></p>
              </div>
            )}
          </Card>

          {/* 8. Evidence Explorer */}
          <Card title="Evidence Explorer" subtitle="Inspect backend telemetry &amp; R2 attribution">
            <div className="mb-4 flex flex-wrap gap-2 border-b border-slate-800 pb-3">
              {EVIDENCE_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    activeTab === tab.id
                      ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                      : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="text-xs text-slate-300">
              {activeTab === "metrics" && (
                <p>Metrics available: <span className="font-mono">{evidenceData?.metrics?.length ?? 0}</span></p>
              )}
              {activeTab === "requests" && (
                <p>Eligible logical requests: <span className="font-mono">{br.total_user_visible_requests}</span> ({br.failed_user_visible_requests} failed)</p>
              )}
              {activeTab === "replicas" && (
                <p>Replica status: <span className="font-mono">{br.replica_impact?.status || "insufficient_data"}</span></p>
              )}
              {activeTab === "dependencies" && (
                <p>Dependency evidence: <span className="font-mono">{br.affected_services?.length ?? 0}</span> direct service(s) in blast radius.</p>
              )}
              {activeTab === "retries" && (
                <p>Retry attempts: <span className="font-mono">{br.retry_attempts ?? "insufficient_data"}</span> • Load amplification: <span className="font-mono">{br.load_amplification_factor ?? "insufficient_data"}x</span></p>
              )}
              {activeTab === "r2" && (
                <p>R2 Attribution Status: <span className="font-mono">{attributionData?.attribution?.investigation_status || br.attribution_status}</span></p>
              )}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
