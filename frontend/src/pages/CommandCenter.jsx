import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertOctagon,
  ArrowRight,
  BrainCircuit,
  Clock,
  Gauge,
  RefreshCw,
  Server,
  ShieldCheck,
} from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import StatCard from "../components/dashboard/StatCard";
import ServiceTopology from "../components/topology/ServiceTopology";
import { usePlatform } from "../context/PlatformContext";
import { apiRequest, normalizeApiError } from "../utils/api";

function classifyTimelineStage(eventType) {
  const t = String(eventType || "").toLowerCase();
  if (t.includes("detect") || t.includes("incident_created")) return { label: "Detection", tone: "critical" };
  if (t.includes("r2_") || t.includes("attribution")) return { label: "Attribution", tone: "ai" };
  if (t.includes("r3_") || t.includes("blast")) return { label: "Blast Radius", tone: "warning" };
  if (t.includes("r4_plan_approved") || t.includes("r4_plan_rejected")) return { label: "Approval", tone: "info" };
  if (t.includes("r4_") || t.includes("resume")) return { label: "Planning", tone: "info" };
  if (t.includes("action_") || t.includes("human_review")) return { label: "Remediation", tone: "warning" };
  if (t.includes("recovery_verified") || t.includes("verification") || t.includes("resolved")) {
    return { label: "Verification & Closure", tone: "success" };
  }
  return { label: "Operation", tone: "neutral" };
}

export default function CommandCenter() {
  const { environment, refreshPlatformState } = usePlatform();

  const [incidents, setIncidents] = useState([]);
  const [services, setServices] = useState([]);
  const [telemetryStatus, setTelemetryStatus] = useState(null);
  const [sloEval, setSloEval] = useState(null);
  const [historyEvents, setHistoryEvents] = useState([]);

  const [selectedIncidentId, setSelectedIncidentId] = useState("");
  const [selectedServiceName, setSelectedServiceName] = useState("payments-api");
  const [incidentPlan, setIncidentPlan] = useState(null);
  const [incidentAttribution, setIncidentAttribution] = useState(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const reqSeqRef = useRef(0);

  const loadOverview = useCallback(
    async (signal) => {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const [incRes, svcRes, telRes, sloSvcs, histRes] = await Promise.all([
          apiRequest("/incidents", { signal }),
          apiRequest(`/telemetry/services?scenarioId=${encodeURIComponent(environment)}`, { signal }),
          apiRequest(`/telemetry/status?scenarioId=${encodeURIComponent(environment)}`, { signal }),
          apiRequest("/slo/services", { signal }),
          apiRequest("/platform/history", { signal }),
        ]);

        if (seq !== reqSeqRef.current) return;

        setIncidents(incRes || []);
        setServices(svcRes || []);
        setTelemetryStatus(telRes);
        setHistoryEvents(histRes || []);

        const defaultInc =
          (incRes || []).find((i) => i.status !== "RESOLVED") || (incRes || [])[0] || null;
        if (defaultInc && !selectedIncidentId) {
          setSelectedIncidentId(defaultInc.id);
          if (defaultInc.service_name) setSelectedServiceName(defaultInc.service_name);
        }

        const primarySloSvc =
          (sloSvcs || []).find((s) => s.service_name === "payments-api") ||
          (sloSvcs || []).find((s) => s.service_name === "gateway-edge") ||
          (sloSvcs || [])[0];
        if (primarySloSvc) {
          const evalRes = await apiRequest(
            `/slo/evaluate/${primarySloSvc.id}?scenarioId=${encodeURIComponent(environment)}`,
            { signal }
          ).catch(() => null);
          if (seq === reqSeqRef.current) setSloEval(evalRes);
        }
      } catch (err) {
        if (err.name === "AbortError" || seq !== reqSeqRef.current) return;
        setError(normalizeApiError(err, "COMMAND_CENTER"));
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [environment, selectedIncidentId]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadOverview(controller.signal);
    return () => controller.abort();
  }, [loadOverview]);

  useEffect(() => {
    if (!selectedIncidentId) return undefined;
    const controller = new AbortController();
    Promise.all([
      apiRequest(`/incidents/${selectedIncidentId}/attribution`, { signal: controller.signal }).catch(() => null),
      apiRequest(`/incidents/${selectedIncidentId}/recovery-plan`, { signal: controller.signal }).catch(() => null),
    ]).then(([attr, plan]) => {
      if (!controller.signal.aborted) {
        setIncidentAttribution(attr);
        setIncidentPlan(plan);
      }
    });
    return () => controller.abort();
  }, [selectedIncidentId]);

  const activeIncidents = useMemo(
    () => incidents.filter((i) => i.status !== "RESOLVED"),
    [incidents]
  );
  const sev1Count = activeIncidents.filter((i) => i.severity === "SEV-1").length;
  const healthyServices = services.filter((s) => s.collection_status === "ACTIVE").length;
  const sliPct = sloEval?.sli?.sli_percentage;
  const budgetRem = sloEval?.sli?.error_budget?.remaining_failures;
  const budgetPct = sloEval?.sli?.error_budget?.consumption_percentage;
  const sliTrend = useMemo(
    () => (sloEval?.time_series || []).map((p) => Number(p.sli)).filter((n) => !Number.isNaN(n)),
    [sloEval]
  );
  const activeSvcLatency = useMemo(() => {
    const p95List = services.map((s) => s.latency_p95).filter((v) => v !== null && v !== undefined);
    const maxP95 = p95List.length ? Math.max(...p95List) : null;
    const avgP50List = services.map((s) => s.latency_p50).filter((v) => v !== null && v !== undefined);
    const avgP50 = avgP50List.length ? Number((avgP50List.reduce((a, b) => a + b, 0) / avgP50List.length).toFixed(1)) : null;
    return { maxP95, avgP50 };
  }, [services]);

  const focusedIncident =
    incidents.find((i) => i.id === selectedIncidentId) || activeIncidents[0] || incidents[0] || null;
  const attrPayload = incidentAttribution?.attribution || focusedIncident?.attributed_cause;
  const recAction = incidentPlan?.actions?.recommended;

  return (
    <div className="space-y-6">
      {/* Command Center Action Bar */}
      <div className="sre-card flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-[#F1F5F9]">Executive Reliability Command Center</h2>
            <Badge tone={environment === "LIVE" ? "success" : "warning"}>{environment}</Badge>
          </div>
          <p className="text-xs text-[#94A3B8]">
            Unified view across R1–R8 backend services, live incident topology, and verified operational history
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              loadOverview();
              refreshPlatformState();
            }}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh All
          </Button>
          <Link to="/remediation-execution">
            <Button size="sm" variant="primary">
              Remediation Console
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </Link>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-3 text-xs text-rose-200">
          <span className="font-mono font-semibold">{error.code}</span>: {error.message}
        </div>
      )}

      {telemetryStatus?.collector?.status === "UNAVAILABLE" && (
        <div className="rounded-xl border border-[#F4B95F]/40 bg-[#F4B95F]/10 px-4 py-2.5 text-xs text-[#F4B95F]">
          <span className="font-mono font-semibold">[{telemetryStatus?.pipeline_mode || "DEGRADED_DIRECT_INGEST"}]</span>{" "}
          OpenTelemetry Collector is offline; real request telemetry &amp; latency are flowing through labelled degraded direct-ingestion mode.
        </div>
      )}

      {loading && incidents.length === 0 ? (
        <Card><Loader variant="shimmer" label="Loading Command Center..." /></Card>
      ) : (
        <>
          {/* A. Executive KPI Strip */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <StatCard
              label="Active Incidents"
              value={activeIncidents.length}
              delta={`${sev1Count} SEV-1 • ${incidents.length} total tracked`}
              icon={AlertOctagon}
              tone={sev1Count > 0 ? "critical" : activeIncidents.length > 0 ? "warning" : "success"}
            />
            <StatCard
              label="Service Health"
              value={services.length ? `${healthyServices}/${services.length}` : "N/A"}
              delta={`Active services in ${environment}`}
              icon={Server}
              tone={healthyServices === services.length && services.length > 0 ? "success" : "warning"}
            />
            <StatCard
              label="SLO Compliance"
              value={sliPct !== null && sliPct !== undefined ? `${sliPct}%` : "No Data"}
              delta={sloEval ? `Target ${sloEval.sli.slo_target}% (${sloEval.service?.service_name})` : "Evaluate R1 SLO"}
              icon={Gauge}
              tone={sloEval?.sli?.meets_slo === false ? "critical" : "success"}
              trend={sliTrend}
            />
            <StatCard
              label="Error Budget Remaining"
              value={budgetRem !== undefined ? `${budgetRem} req` : "N/A"}
              delta={budgetPct !== null && budgetPct !== undefined ? `${budgetPct}% consumed` : "No eligible samples"}
              icon={ShieldCheck}
              tone={budgetRem < 0 ? "critical" : "info"}
            />
            <StatCard
              label="Telemetry &amp; Latency"
              value={
                activeSvcLatency.maxP95 !== null
                  ? `${activeSvcLatency.maxP95}ms p95`
                  : telemetryStatus?.collector?.status || "UNAVAILABLE"
              }
              delta={`Collector: ${telemetryStatus?.collector?.status || "UNAVAILABLE"} • M:${telemetryStatus?.signals?.metrics?.count ?? 0} L:${telemetryStatus?.signals?.logs?.count ?? 0} T:${telemetryStatus?.signals?.traces?.count ?? 0}`}
              icon={Activity}
              tone={telemetryStatus?.collector?.status === "CONNECTED" ? "success" : "warning"}
            />
          </div>

          {/* B. Interactive Service Topology */}
          <Card
            title="Interactive Service Mesh Topology"
            subtitle="Live dependency layout with health-based nodes, incident path highlighting, pan/zoom, and service inspector"
            action={<Badge tone="info">{services.length} Monitored Services</Badge>}
          >
            <ServiceTopology
              services={services}
              incidents={incidents}
              selectedServiceName={selectedServiceName}
              onSelectService={(name) => setSelectedServiceName(name)}
            />
          </Card>

          {/* C. Holographic AI Intelligence + D. Activity Timeline */}
          <div className="grid gap-6 lg:grid-cols-12">
            {/* AI Intelligence Panel */}
            <div className="lg:col-span-6">
              <Card
                variant="holographic"
                title="AI & Deterministic Attribution Intelligence"
                subtitle="Separates confirmed backend findings from AI-proposed analysis"
                action={
                  <select
                    aria-label="Inspect incident"
                    value={focusedIncident?.id || ""}
                    onChange={(e) => setSelectedIncidentId(e.target.value)}
                    className="rounded-lg border border-[#8D83FF]/35 bg-[#080D16] px-2.5 py-1 text-xs text-[#F1F5F9]"
                  >
                    {incidents.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.incident_code} — {item.service_name} ({item.status})
                      </option>
                    ))}
                  </select>
                }
              >
                {!focusedIncident ? (
                  <p className="text-xs text-[#94A3B8]">No incidents available to analyze.</p>
                ) : (
                  <div className="space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#080D16]/75 p-3">
                      <div>
                        <p className="font-mono font-semibold text-[#36B8D8]">
                          {focusedIncident.incident_code} • {focusedIncident.service_name}
                        </p>
                        <p className="mt-0.5 text-sm font-medium text-[#F1F5F9]">{focusedIncident.title}</p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Badge tone={focusedIncident.severity === "SEV-1" ? "critical" : "warning"}>
                          {focusedIncident.severity}
                        </Badge>
                        <Badge tone="info">{focusedIncident.status}</Badge>
                      </div>
                    </div>

                    {/* Confirmed Backend Findings */}
                    <div className="rounded-lg border border-[#56D6B0]/25 bg-[#080D16]/60 p-3 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[#56D6B0]">Confirmed Backend Findings</span>
                        <Badge tone="success">{attrPayload?.investigation_status || "RECORDED"}</Badge>
                      </div>
                      <p className="text-[#F1F5F9]">
                        Mechanism:{" "}
                        <span className="font-mono text-[#36B8D8]">
                          {attrPayload?.deterministic_mechanism?.mechanism || attrPayload?.detail || "Pending R2 run"}
                        </span>
                      </p>
                      {attrPayload?.type && (
                        <p className="text-[#94A3B8]">
                          Category: <span className="font-mono text-[#F1F5F9]">{attrPayload.type}</span>
                          {attrPayload.confidence ? ` (confidence ${Math.round(attrPayload.confidence * 100)}%)` : ""}
                        </p>
                      )}
                      {incidentAttribution?.incident?.severity_reason && (
                        <p className="text-[#94A3B8]">Impact: {incidentAttribution.incident.severity_reason}</p>
                      )}
                    </div>

                    {/* AI-Generated Suggestion */}
                    <div className="rounded-lg border border-[#8D83FF]/30 bg-[#8D83FF]/8 p-3 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#A9A1FF]">
                          <BrainCircuit className="h-3.5 w-3.5" />
                          AI-Proposed Insight
                        </span>
                        <Badge tone="ai">
                          {attrPayload?.human_review ? `Reviewed: ${attrPayload.human_review.action}` : "Advisory"}
                        </Badge>
                      </div>
                      <p className="text-[#F1F5F9]">
                        {attrPayload?.ai_proposed?.explanation ||
                          attrPayload?.ai_proposed?.error ||
                          "Run R2 Attribution to generate Gemini-assisted hypothesis backed by telemetry evidence."}
                      </p>
                    </div>

                    {/* Recommended Next Action */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#36B8D8]/25 bg-[#080D16]/70 p-3">
                      <div>
                        <p className="text-[11px] text-[#94A3B8]">Recommended Next Action</p>
                        <p className="font-mono font-semibold text-[#F1F5F9]">
                          {recAction
                            ? `${recAction.action_name} (${recAction.target}) — ${incidentPlan.approval_state}`
                            : "Generate R4 Recovery Plan"}
                        </p>
                      </div>
                      <Link
                        to={
                          focusedIncident.status === "VERIFYING"
                            ? `/recovery-verification?incidentId=${focusedIncident.id}`
                            : incidentPlan
                            ? "/remediation-execution"
                            : "/recovery-planning"
                        }
                      >
                        <Button size="sm" variant="ai">
                          Open Workflow
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Button>
                      </Link>
                    </div>
                  </div>
                )}
              </Card>
            </div>

            {/* Operational Activity Timeline */}
            <div className="lg:col-span-6">
              <Card
                title="Operational Activity Timeline"
                subtitle="Real backend audit trail from detection through verification & closure"
                action={<Badge tone="neutral">{historyEvents.length} events</Badge>}
              >
                {historyEvents.length === 0 ? (
                  <p className="text-xs text-[#94A3B8]">No platform history events recorded yet.</p>
                ) : (
                  <div className="max-h-[380px] space-y-2.5 overflow-y-auto pr-1 text-xs">
                    {historyEvents.slice(0, 20).map((ev) => {
                      const stage = classifyTimelineStage(ev.event_type);
                      return (
                        <div key={ev.id} className="relative rounded-xl border border-slate-700/40 bg-[#080D16]/75 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Badge tone={stage.tone}>{stage.label}</Badge>
                              <span className="font-mono text-[11px] text-[#36B8D8]">{ev.event_type}</span>
                            </div>
                            <span className="inline-flex items-center gap-1 font-mono text-[10px] text-[#94A3B8]">
                              <Clock className="h-3 w-3" />
                              {new Date(ev.created_at).toLocaleString()}
                            </span>
                          </div>
                          <p className="mt-1.5 text-[#F1F5F9]">{ev.summary}</p>
                          <p className="mt-0.5 font-mono text-[10px] text-[#94A3B8]">actor: {ev.actor}</p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Card>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
