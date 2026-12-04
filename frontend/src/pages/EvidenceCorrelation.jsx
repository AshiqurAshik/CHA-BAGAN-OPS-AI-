import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  BrainCircuit,
  Database,
  Download,
  FileSearch,
  GitBranch,
  Layers,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import StatCard from "../components/dashboard/StatCard";
import { usePlatform } from "../context/PlatformContext";
import { apiRequest, normalizeApiError } from "../utils/api";

const WORKSPACE_TABS = [
  { id: "graph", label: "Correlation Graph" },
  { id: "timeline", label: "Chronological Timeline" },
  { id: "explorer", label: "Evidence Explorer" },
  { id: "quality", label: "Data Quality & Conflicts" },
  { id: "context", label: "Unified Incident Context" },
];

const NODE_STYLE = {
  incident: { color: "#F16D78", label: "Incident", ring: 18 },
  metric: { color: "#36B8D8", label: "Metric", ring: 12 },
  slo_evaluation: { color: "#56D6B0", label: "SLO Eval", ring: 13 },
  log: { color: "#F4B95F", label: "Log", ring: 11 },
  trace: { color: "#8D83FF", label: "Trace Span", ring: 12 },
  request: { color: "#60A5FA", label: "Request", ring: 10 },
  service_observation: { color: "#34D399", label: "Service Obs", ring: 11 },
  config_revision: { color: "#FB923C", label: "Config Rev", ring: 13 },
  remediation: { color: "#C084FC", label: "Remediation", ring: 12 },
  verification: { color: "#2DD4BF", label: "Verification", ring: 12 },
  history_event: { color: "#94A3B8", label: "Audit Event", ring: 10 },
};

const EDGE_STYLE = {
  TRACE_HIERARCHY: { color: "#8D83FF", dash: undefined },
  LOG_TO_TRACE: { color: "#F4B95F", dash: "4 3" },
  REQUEST_CORRELATION: { color: "#60A5FA", dash: "2 3" },
  CONFIG_TO_SERVICE: { color: "#FB923C", dash: undefined },
  TEMPORAL_PROXIMITY: { color: "#94A3B8", dash: "6 4" },
  SERVICE_MATCH: { color: "#36B8D8", dash: undefined },
  METRIC_TO_WINDOW: { color: "#56D6B0", dash: "3 3" },
  CONFLICTING_OBSERVATION: { color: "#F16D78", dash: "5 2" },
  LIFECYCLE_LINK: { color: "#C084FC", dash: undefined },
};

function moduleLinkForRecord(rec) {
  if (!rec) return null;
  if (rec.evidence_type === "slo_evaluation") return { to: "/advanced-slo", label: "Open R8/R1 SLO" };
  if (rec.evidence_type === "metric" || rec.evidence_type === "log") return { to: "/telemetry", label: "Open R7 Telemetry" };
  if (rec.evidence_type === "trace") {
    return {
      to: rec.trace_id ? `/telemetry?traceId=${encodeURIComponent(rec.trace_id)}` : "/telemetry",
      label: "Inspect Trace in R7",
    };
  }
  if (rec.evidence_type === "config_revision") return { to: "/investigation", label: "Review in R2" };
  if (rec.evidence_type === "remediation") return { to: "/remediation-execution", label: "Open R5 Execution" };
  if (rec.evidence_type === "verification") return { to: "/recovery-verification", label: "Open R6 Verification" };
  return { to: "/investigation", label: "Open R2 Attribution" };
}

function layoutCorrelationGraph(rawNodes = [], rawEdges = []) {
  // Prioritize incident anchor + nodes that actually participate in edges (plus up to 36 total nodes for clarity)
  const incidentNode = rawNodes.find((n) => n.evidence_type === "incident");
  const degreeMap = new Map();
  for (const e of rawEdges) {
    degreeMap.set(e.source_evidence_id, (degreeMap.get(e.source_evidence_id) || 0) + 1);
    degreeMap.set(e.target_evidence_id, (degreeMap.get(e.target_evidence_id) || 0) + 1);
  }

  const prioritized = [...rawNodes]
    .sort((a, b) => {
      if (a.evidence_type === "incident") return -1;
      if (b.evidence_type === "incident") return 1;
      return (degreeMap.get(b.id) || 0) - (degreeMap.get(a.id) || 0);
    })
    .slice(0, 36);

  const keptIds = new Set(prioritized.map((n) => n.id));
  const edges = rawEdges.filter((e) => keptIds.has(e.source_evidence_id) && keptIds.has(e.target_evidence_id));

  const cx = 380;
  const cy = 210;
  const nonIncident = prioritized.filter((n) => n.id !== incidentNode?.id);

  // Arrange connected vs isolated nodes cleanly around incident anchor
  const positioned = [];
  if (incidentNode) {
    positioned.push({ ...incidentNode, x: cx, y: cy });
  }

  const innerRing = nonIncident.filter((n) => (degreeMap.get(n.id) || 0) > 0);
  const outerRing = nonIncident.filter((n) => (degreeMap.get(n.id) || 0) === 0);

  innerRing.forEach((n, idx) => {
    const angle = (idx / Math.max(1, innerRing.length)) * Math.PI * 2 - Math.PI / 2;
    const rx = 185;
    const ry = 125;
    positioned.push({
      ...n,
      x: Number((cx + Math.cos(angle) * rx).toFixed(1)),
      y: Number((cy + Math.sin(angle) * ry).toFixed(1)),
    });
  });

  outerRing.forEach((n, idx) => {
    const angle = (idx / Math.max(1, outerRing.length)) * Math.PI * 2;
    const rx = 295;
    const ry = 175;
    positioned.push({
      ...n,
      x: Number((cx + Math.cos(angle) * rx).toFixed(1)),
      y: Number((cy + Math.sin(angle) * ry).toFixed(1)),
    });
  });

  return { nodes: positioned, edges };
}

export default function EvidenceCorrelation() {
  const [searchParams] = useSearchParams();
  const initialIncidentParam = searchParams.get("incidentId") || "";
  const { environment } = usePlatform();

  const [scenarioId, setScenarioId] = useState(environment);
  useEffect(() => {
    setScenarioId(environment);
  }, [environment]);

  const [incidents, setIncidents] = useState([]);
  const [selectedIncidentId, setSelectedIncidentId] = useState(initialIncidentParam);
  const [activeTab, setActiveTab] = useState("graph");

  // Stage outputs
  const [discoveryData, setDiscoveryData] = useState(null);
  const [graphData, setGraphData] = useState({ nodes: [], edges: [] });
  const [timelineData, setTimelineData] = useState([]);
  const [explorerData, setExplorerData] = useState({ records: [], pagination: { total: 0, limit: 25, offset: 0 } });
  const [contextData, setContextData] = useState(null);

  // Filters
  const [timelinePhase, setTimelinePhase] = useState("ALL");
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [relevanceFilter, setRelevanceFilter] = useState("ALL");
  const [validationFilter, setValidationFilter] = useState("ALL");
  const [searchTerm, setSearchTerm] = useState("");
  const [pageOffset, setPageOffset] = useState(0);

  // Graph interaction & detail drawer
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [drawerRecord, setDrawerRecord] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragStart, setDragStart] = useState(null);

  const [loading, setLoading] = useState(true);
  const [busyStage, setBusyStage] = useState("");
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState("");
  const reqSeqRef = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest("/incidents", { signal: controller.signal })
      .then((list) => {
        setIncidents(list || []);
        if (!selectedIncidentId && list?.length > 0) {
          setSelectedIncidentId(list[0].id);
        } else if (!list?.length) {
          setLoading(false);
        }
      })
      .catch((err) => {
        if (err.name !== "AbortError") {
          setError(normalizeApiError(err, "R9_INCIDENTS"));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [selectedIncidentId]);

  const loadWorkspaceData = useCallback(
    async (externalSignal) => {
      if (!selectedIncidentId) return;
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError(null);

      const qs = `scenarioId=${encodeURIComponent(scenarioId)}`;
      const expParams = new URLSearchParams({
        scenarioId,
        limit: "25",
        offset: String(pageOffset),
      });
      if (typeFilter !== "ALL") expParams.set("evidenceType", typeFilter);
      if (relevanceFilter !== "ALL") expParams.set("relevanceLevel", relevanceFilter);
      if (validationFilter !== "ALL") expParams.set("validationStatus", validationFilter);
      if (searchTerm.trim()) expParams.set("search", searchTerm.trim());

      const tlParams = new URLSearchParams({ scenarioId });
      if (timelinePhase !== "ALL") tlParams.set("phase", timelinePhase);
      if (typeFilter !== "ALL") tlParams.set("evidenceType", typeFilter);

      try {
        const [disc, rels, tl, exp, ctx] = await Promise.all([
          apiRequest(`/incidents/${selectedIncidentId}/evidence/sources?${qs}`, { signal: externalSignal }),
          apiRequest(`/incidents/${selectedIncidentId}/evidence/relationships?${qs}`, { signal: externalSignal }),
          apiRequest(`/incidents/${selectedIncidentId}/evidence/timeline?${tlParams.toString()}`, { signal: externalSignal }),
          apiRequest(`/incidents/${selectedIncidentId}/evidence/records?${expParams.toString()}`, { signal: externalSignal }),
          apiRequest(`/incidents/${selectedIncidentId}/evidence/context?${qs}`, { signal: externalSignal }),
        ]);

        if (seq !== reqSeqRef.current) return;
        setDiscoveryData(disc);
        setGraphData(rels || { nodes: [], edges: [] });
        setTimelineData(tl?.events || []);
        setExplorerData(exp || { records: [], pagination: { total: 0, limit: 25, offset: 0 } });
        setContextData(ctx || null);
      } catch (err) {
        if (err.name === "AbortError" || seq !== reqSeqRef.current) return;
        setError(normalizeApiError(err, "R9_EVIDENCE"));
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [selectedIncidentId, scenarioId, pageOffset, typeFilter, relevanceFilter, validationFilter, searchTerm, timelinePhase]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadWorkspaceData(controller.signal);
    return () => controller.abort();
  }, [loadWorkspaceData]);

  async function runWorkflowStage(stageKey, endpoint, body = {}) {
    if (!selectedIncidentId || busyStage) return;
    setBusyStage(stageKey);
    setError(null);
    setNotice("");
    try {
      const res = await apiRequest(`/incidents/${selectedIncidentId}/evidence/${endpoint}?scenarioId=${encodeURIComponent(scenarioId)}`, {
        method: "POST",
        body: JSON.stringify({ scenarioId, ...body }),
      });
      if (stageKey === "discover") {
        setDiscoveryData(res);
        setNotice(`Discovered ${res?.summary?.total_discovered_records ?? 0} candidate records across ${res?.summary?.available_sources?.length ?? 0} active sources.`);
      } else if (stageKey === "collect") {
        setNotice(`Collected & normalized ${res?.evidence_count ?? 0} evidence records into the incident index.`);
      } else if (stageKey === "correlate") {
        setNotice(`Computed ${res?.correlation_count ?? 0} explainable correlation relationships.`);
        setActiveTab("graph");
      } else if (stageKey === "context") {
        setContextData(res);
        setNotice(`Persisted Unified Evidence Context (${res?.evidence_count ?? 0} records, completeness=${res?.completeness_status}).`);
        setActiveTab("context");
      }
      await loadWorkspaceData();
    } catch (err) {
      setError(normalizeApiError(err, `R9_${stageKey.toUpperCase()}`));
    } finally {
      setBusyStage("");
    }
  }

  async function openEvidenceDrawer(evidenceId) {
    if (!evidenceId) return;
    try {
      const detail = await apiRequest(`/evidence/${evidenceId}?scenarioId=${encodeURIComponent(scenarioId)}`);
      setDrawerRecord(detail);
    } catch (err) {
      setError(normalizeApiError(err, "R9_DETAIL"));
    }
  }

  function handleExportContextJson() {
    if (!contextData) return;
    const blob = new Blob([JSON.stringify(contextData, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `r9-evidence-context-${selectedIncidentId.slice(0, 8)}-${scenarioId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const laidOut = useMemo(
    () => layoutCorrelationGraph(graphData?.nodes || [], graphData?.edges || []),
    [graphData]
  );

  const nodePosMap = useMemo(
    () => new Map(laidOut.nodes.map((n) => [n.id, n])),
    [laidOut]
  );

  const selectedNode = nodePosMap.get(selectedNodeId) || null;
  const neighborIds = useMemo(() => {
    if (!selectedNodeId) return new Set();
    const s = new Set([selectedNodeId]);
    for (const e of laidOut.edges) {
      if (e.source_evidence_id === selectedNodeId) s.add(e.target_evidence_id);
      if (e.target_evidence_id === selectedNodeId) s.add(e.source_evidence_id);
    }
    return s;
  }, [selectedNodeId, laidOut]);

  const selectedEdges = useMemo(
    () =>
      selectedNodeId
        ? laidOut.edges.filter(
            (e) => e.source_evidence_id === selectedNodeId || e.target_evidence_id === selectedNodeId
          )
        : [],
    [selectedNodeId, laidOut]
  );

  const quality = contextData?.context_data?.data_quality;
  const ctxPayload = contextData?.context_data;
  const totalPages = Math.max(1, Math.ceil((explorerData.pagination?.total || 0) / (explorerData.pagination?.limit || 25)));
  const currentPage = Math.floor((explorerData.pagination?.offset || 0) / (explorerData.pagination?.limit || 25)) + 1;

  return (
    <div className="space-y-6">
      {/* Top Control & Guided R9 Workflow Header */}
      <div className="sre-card space-y-4 p-4">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-[#F1F5F9]">
                R9 — Evidence Intelligence, Correlation &amp; Retrieval
              </h2>
              <Badge tone={scenarioId === "LIVE" ? "success" : "warning"}>{scenarioId}</Badge>
            </div>
            <p className="text-xs text-[#94A3B8]">
              Deterministic cross-signal correlation across metrics, logs, traces, requests, config revisions, SLOs &amp; remediation history
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              aria-label="Incident selector"
              value={selectedIncidentId}
              onChange={(e) => {
                setSelectedIncidentId(e.target.value);
                setSelectedNodeId(null);
                setDrawerRecord(null);
                setPageOffset(0);
              }}
              className="rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9] focus:border-[#36B8D8] focus:outline-none"
            >
              {incidents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.incident_code} — {item.service_name || "unknown"} ({item.severity} · {item.status})
                </option>
              ))}
            </select>

            <select
              aria-label="Scenario selector"
              value={scenarioId}
              onChange={(e) => {
                setScenarioId(e.target.value);
                setPageOffset(0);
              }}
              className="rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            >
              <option value="LIVE">LIVE</option>
              <option value="DEMO">DEMO</option>
            </select>

            <Button size="sm" variant="secondary" onClick={() => loadWorkspaceData()} disabled={loading || Boolean(busyStage)}>
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
        </div>

        {/* Guided 4-Step Action Bar */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-700/40 pt-3">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => runWorkflowStage("discover", "discover")}
            disabled={!selectedIncidentId || Boolean(busyStage)}
          >
            <Search className="h-3.5 w-3.5" />
            {busyStage === "discover" ? "Discovering..." : "1. Discover Evidence"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => runWorkflowStage("collect", "collect")}
            disabled={!selectedIncidentId || Boolean(busyStage)}
          >
            <Database className="h-3.5 w-3.5" />
            {busyStage === "collect" ? "Collecting..." : "2. Collect & Normalize"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => runWorkflowStage("correlate", "correlate")}
            disabled={!selectedIncidentId || Boolean(busyStage)}
          >
            <GitBranch className="h-3.5 w-3.5" />
            {busyStage === "correlate" ? "Correlating..." : "3. Correlate Evidence"}
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => runWorkflowStage("context", "context")}
            disabled={!selectedIncidentId || Boolean(busyStage)}
          >
            <Layers className="h-3.5 w-3.5" />
            {busyStage === "context" ? "Building Context..." : "4. Generate Unified Context"}
          </Button>
          <Link to="/investigation" className="ml-auto text-xs font-medium text-[#8D83FF] hover:underline">
            Proceed to R2 Attribution →
          </Link>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-3 text-xs text-rose-200">
          <span className="font-mono font-semibold">{error.code}</span>: {error.message}
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-[#56D6B0]/40 bg-[#56D6B0]/10 px-4 py-2.5 text-xs text-[#56D6B0]">
          {notice}
        </div>
      )}

      {loading && !discoveryData ? (
        <Card><Loader variant="shimmer" label="Loading R9 Evidence Intelligence..." /></Card>
      ) : (
        <>
          {/* A. Overview KPI Strip */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Indexed Evidence Records"
              value={explorerData.pagination?.total ?? graphData.nodes?.length ?? 0}
              delta={`Discovered raw: ${discoveryData?.summary?.total_discovered_records ?? 0}`}
              icon={Database}
              tone="info"
            />
            <StatCard
              label="Correlated Relationships"
              value={graphData.edges?.length ?? 0}
              delta="Trace, Log, Request, Config & Temporal"
              icon={GitBranch}
              tone={(graphData.edges?.length ?? 0) > 0 ? "success" : "neutral"}
            />
            <StatCard
              label="Sources Available"
              value={`${discoveryData?.summary?.available_sources?.length ?? 0} / ${discoveryData?.sources?.length ?? 9}`}
              delta={
                discoveryData?.summary?.no_data_sources?.length
                  ? `Missing: ${discoveryData.summary.no_data_sources.slice(0, 3).join(", ")}`
                  : "All signal sources reporting"
              }
              icon={Activity}
              tone={(discoveryData?.summary?.unavailable_sources?.length ?? 0) > 0 ? "warning" : "success"}
            />
            <StatCard
              label="Unified Context Status"
              value={contextData?.completeness_status || "NOT BUILT"}
              delta={
                contextData?.updated_at
                  ? `Updated ${new Date(contextData.updated_at).toLocaleTimeString()}`
                  : "Run step 4 to persist context"
              }
              icon={Layers}
              tone={
                contextData?.completeness_status === "COMPLETE"
                  ? "success"
                  : contextData?.completeness_status === "PARTIAL"
                  ? "warning"
                  : "neutral"
              }
            />
          </div>

          {/* B. Evidence Source Explorer Cards */}
          <Card
            title="Evidence Source Discovery Explorer"
            subtitle="Click an available source card to filter Evidence Explorer records by type"
          >
            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
              {(discoveryData?.sources || []).map((src) => {
                const mapType = {
                  metrics: "metric",
                  logs: "log",
                  traces: "trace",
                  requests: "request",
                  service_observations: "service_observation",
                  config_revisions: "config_revision",
                  slo_evaluations: "slo_evaluation",
                  remediation: "remediation",
                  history_events: "history_event",
                }[src.source_key] || "ALL";

                return (
                  <button
                    key={src.source_key}
                    type="button"
                    onClick={() => {
                      setTypeFilter(mapType);
                      setPageOffset(0);
                      setActiveTab("explorer");
                    }}
                    className="rounded-xl border border-slate-700/50 bg-[#080D16]/75 p-3 text-left transition hover:border-[#36B8D8]/60"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-semibold text-[#F1F5F9]">{src.source_key}</span>
                      <Badge
                        tone={
                          src.status === "AVAILABLE"
                            ? "success"
                            : src.status === "UNAVAILABLE"
                            ? "critical"
                            : "neutral"
                        }
                      >
                        {src.status}
                      </Badge>
                    </div>
                    <p className="mt-1.5 font-mono text-lg font-bold text-[#36B8D8]">{src.record_count}</p>
                    <p className="text-[10px] text-[#94A3B8] truncate">{src.module}</p>
                    <p className="mt-0.5 text-[10px] text-[#94A3B8]">
                      {src.last_observed_at ? new Date(src.last_observed_at).toLocaleTimeString() : "No timestamp"}
                    </p>
                  </button>
                );
              })}
            </div>
          </Card>

          {/* Main R9 Interactive Workspace Tabs */}
          <Card title="R9 Correlation &amp; Retrieval Workspace">
            <div className="mb-4 flex flex-wrap gap-2 border-b border-slate-700/40 pb-3">
              {WORKSPACE_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                    activeTab === t.id
                      ? "border border-[#36B8D8]/45 bg-[#36B8D8]/15 text-[#36B8D8]"
                      : "text-[#94A3B8] hover:text-[#F1F5F9]"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* C. CORRELATION WORKSPACE (Interactive Graph) */}
            {activeTab === "graph" && (
              <div className="grid gap-4 lg:grid-cols-12">
                <div className="space-y-3 lg:col-span-8">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#94A3B8]">
                      {Object.entries(NODE_STYLE).slice(0, 7).map(([k, st]) => (
                        <span key={k} className="inline-flex items-center gap-1">
                          <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: st.color }} />
                          {st.label}
                        </span>
                      ))}
                    </div>
                    <div className="flex items-center gap-1">
                      <Button size="sm" variant="secondary" onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.15).toFixed(2))))}>
                        <Minus className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))}>
                        <Plus className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>
                        <Maximize2 className="h-3.5 w-3.5" />
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); setSelectedNodeId(null); }}>
                        <RotateCcw className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  {laidOut.nodes.length === 0 ? (
                    <div className="flex h-80 flex-col items-center justify-center rounded-xl border border-dashed border-slate-700/60 bg-[#080D16] p-6 text-center text-xs text-[#94A3B8]">
                      <p>No indexed evidence nodes found for this incident in scenario {scenarioId}.</p>
                      <p className="mt-1">Run steps 2 (Collect) and 3 (Correlate) above to construct the deterministic correlation graph.</p>
                    </div>
                  ) : (
                    <div
                      onPointerDown={(e) => {
                        if (e.target.closest("[data-ev-node='true']")) return;
                        setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
                      }}
                      onPointerMove={(e) => {
                        if (!dragStart) return;
                        setPan({ x: e.clientX - dragStart.x, y: e.clientY - dragStart.y });
                      }}
                      onPointerUp={() => setDragStart(null)}
                      onPointerLeave={() => setDragStart(null)}
                      className="relative h-[420px] w-full overflow-hidden rounded-xl border border-slate-700/50 bg-[#080D16] select-none cursor-grab active:cursor-grabbing"
                    >
                      <svg viewBox="0 0 760 420" className="h-full w-full" role="img" aria-label="Evidence correlation graph">
                        <defs>
                          <pattern id="r9-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                            <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(148,163,184,0.06)" strokeWidth="1" />
                          </pattern>
                        </defs>
                        <rect width="760" height="420" fill="url(#r9-grid)" />
                        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
                          {laidOut.edges.map((edge) => {
                            const src = nodePosMap.get(edge.source_evidence_id);
                            const dst = nodePosMap.get(edge.target_evidence_id);
                            if (!src || !dst) return null;
                            const est = EDGE_STYLE[edge.relationship_type] || { color: "#64748B", dash: undefined };
                            const isLit =
                              selectedNodeId &&
                              (edge.source_evidence_id === selectedNodeId || edge.target_evidence_id === selectedNodeId);
                            const dimmed = selectedNodeId && !isLit;
                            return (
                              <line
                                key={edge.id}
                                x1={src.x}
                                y1={src.y}
                                x2={dst.x}
                                y2={dst.y}
                                stroke={est.color}
                                strokeWidth={isLit ? 2.4 : 1.2}
                                strokeDasharray={est.dash}
                                opacity={dimmed ? 0.14 : isLit ? 0.95 : 0.55}
                              />
                            );
                          })}

                          {laidOut.nodes.map((node) => {
                            const st = NODE_STYLE[node.evidence_type] || { color: "#94A3B8", ring: 10 };
                            const isSel = selectedNodeId === node.id;
                            const isNeighbor = neighborIds.has(node.id);
                            const dimmed = selectedNodeId && !isNeighbor;
                            return (
                              <g
                                key={node.id}
                                data-ev-node="true"
                                transform={`translate(${node.x}, ${node.y})`}
                                onClick={() => setSelectedNodeId(node.id)}
                                onDoubleClick={() => openEvidenceDrawer(node.id)}
                                className="cursor-pointer"
                                opacity={dimmed ? 0.25 : 1}
                              >
                                {isSel && (
                                  <circle r={st.ring + 5} fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeDasharray="3 2" />
                                )}
                                <circle
                                  r={st.ring}
                                  fill="#0F172A"
                                  stroke={st.color}
                                  strokeWidth={isSel ? 3 : 2}
                                />
                                <text
                                  textAnchor="middle"
                                  y="3.5"
                                  fill="#F1F5F9"
                                  fontSize="8"
                                  fontFamily="JetBrains Mono, monospace"
                                  fontWeight="700"
                                >
                                  {node.evidence_type.slice(0, 3).toUpperCase()}
                                </text>
                                <text
                                  textAnchor="middle"
                                  y={st.ring + 11}
                                  fill="#94A3B8"
                                  fontSize="8.5"
                                  fontFamily="JetBrains Mono, monospace"
                                >
                                  {String(node.source_record_id).slice(0, 12)}
                                </text>
                              </g>
                            );
                          })}
                        </g>
                      </svg>
                    </div>
                  )}
                </div>

                {/* Selected Node Relationship Inspector */}
                <div className="sre-elevated flex flex-col justify-between space-y-3 p-4 lg:col-span-4 text-xs">
                  {!selectedNode ? (
                    <div className="text-[#94A3B8] space-y-2">
                      <p className="font-semibold text-[#F1F5F9]">Relationship Inspector</p>
                      <p>Click any node in the graph to highlight connected records, timestamps, and explainable matching rules.</p>
                      <p className="font-mono text-[11px] text-[#36B8D8]">
                        Showing {laidOut.nodes.length} nodes &amp; {laidOut.edges.length} verified edges (no arbitrary links).
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <Badge tone="info">{selectedNode.evidence_type}</Badge>
                          <p className="mt-1 font-mono font-semibold text-[#F1F5F9]">
                            {selectedNode.source_table}:{String(selectedNode.source_record_id).slice(0, 18)}
                          </p>
                          <p className="text-[11px] text-[#94A3B8]">
                            {selectedNode.service_name || "unknown"} •{" "}
                            {selectedNode.timestamp ? new Date(selectedNode.timestamp).toLocaleString() : "MISSING TIMESTAMP"}
                          </p>
                        </div>
                        <Button size="sm" variant="secondary" onClick={() => openEvidenceDrawer(selectedNode.id)}>
                          <FileSearch className="h-3.5 w-3.5" />
                          Inspect
                        </Button>
                      </div>

                      <p className="rounded-lg bg-[#080D16]/75 p-2 text-[#F1F5F9]">
                        {selectedNode.normalized_data?.summary}
                      </p>

                      <div className="max-h-60 space-y-2 overflow-y-auto">
                        <p className="font-semibold text-[#94A3B8]">Connected Relationships ({selectedEdges.length})</p>
                        {selectedEdges.length === 0 ? (
                          <p className="text-[#94A3B8]">No direct correlation relationships attached to this node.</p>
                        ) : (
                          selectedEdges.map((e) => (
                            <div key={e.id} className="rounded-lg border border-slate-700/50 bg-[#080D16]/70 p-2 space-y-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-mono text-[10px] font-semibold text-[#36B8D8]">{e.relationship_type}</span>
                                <span className="font-mono text-[10px] text-[#94A3B8]">
                                  {e.matching_criteria?.strength || "RULE"}
                                </span>
                              </div>
                              <p className="text-[11px] text-[#F1F5F9]">{e.explanation}</p>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* D. EVIDENCE TIMELINE */}
            {activeTab === "timeline" && (
              <div className="space-y-4 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  {["ALL", "BEFORE", "DURING", "AFTER", "UNKNOWN_TIMESTAMP"].map((ph) => (
                    <button
                      key={ph}
                      type="button"
                      onClick={() => setTimelinePhase(ph)}
                      className={`rounded-lg px-2.5 py-1 font-mono text-[11px] ${
                        timelinePhase === ph
                          ? "border border-[#56D6B0]/50 bg-[#56D6B0]/15 text-[#56D6B0]"
                          : "border border-slate-700/50 text-[#94A3B8] hover:text-[#F1F5F9]"
                      }`}
                    >
                      {ph}
                    </button>
                  ))}
                  <select
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}
                    className="ml-auto rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1 text-xs text-[#F1F5F9]"
                  >
                    <option value="ALL">All Evidence Types</option>
                    {Object.keys(NODE_STYLE).map((k) => (
                      <option key={k} value={k}>{k}</option>
                    ))}
                  </select>
                </div>

                {timelineData.length === 0 ? (
                  <p className="text-[#94A3B8]">No timeline events collected for the selected filter.</p>
                ) : (
                  <div className="max-h-[420px] space-y-2 overflow-y-auto">
                    {timelineData.map((ev) => (
                      <div
                        key={ev.id}
                        onClick={() => openEvidenceDrawer(ev.id)}
                        className="cursor-pointer rounded-lg border border-slate-700/50 bg-[#080D16]/70 p-3 hover:border-[#36B8D8]/50"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge tone="info">{ev.normalized_data?.timeline_phase || "UNKNOWN"}</Badge>
                            <Badge tone="neutral">{ev.evidence_type}</Badge>
                            <span className="font-mono text-[#36B8D8]">{ev.service_name || "unknown"}</span>
                          </div>
                          <span className="font-mono text-[11px] text-[#94A3B8]">
                            {ev.timestamp ? new Date(ev.timestamp).toLocaleString() : "MISSING TIMESTAMP"}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[#F1F5F9]">{ev.normalized_data?.summary}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* E. EVIDENCE EXPLORER TABLE */}
            {activeTab === "explorer" && (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => { setSearchTerm(e.target.value); setPageOffset(0); }}
                    placeholder="Search source ID, service, trace ID, request ID, or summary..."
                    className="min-w-[220px] flex-1 rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-[#F1F5F9]"
                  />
                  <select
                    value={typeFilter}
                    onChange={(e) => { setTypeFilter(e.target.value); setPageOffset(0); }}
                    className="rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 text-[#F1F5F9]"
                  >
                    <option value="ALL">All Types</option>
                    {Object.keys(NODE_STYLE).map((k) => (
                      <option key={k} value={k}>{k}</option>
                    ))}
                  </select>
                  <select
                    value={relevanceFilter}
                    onChange={(e) => { setRelevanceFilter(e.target.value); setPageOffset(0); }}
                    className="rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 text-[#F1F5F9]"
                  >
                    <option value="ALL">All Relevance</option>
                    <option value="HIGH_RELEVANCE">HIGH_RELEVANCE</option>
                    <option value="MEDIUM_RELEVANCE">MEDIUM_RELEVANCE</option>
                    <option value="CONFLICTING">CONFLICTING</option>
                    <option value="LOW_RELEVANCE">LOW_RELEVANCE</option>
                    <option value="UNRELATED">UNRELATED</option>
                    <option value="INSUFFICIENT_DATA">INSUFFICIENT_DATA</option>
                  </select>
                  <select
                    value={validationFilter}
                    onChange={(e) => { setValidationFilter(e.target.value); setPageOffset(0); }}
                    className="rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 text-[#F1F5F9]"
                  >
                    <option value="ALL">All Validation</option>
                    <option value="VALID">VALID</option>
                    <option value="PARTIAL">PARTIAL</option>
                    <option value="CONFLICTING">CONFLICTING</option>
                    <option value="STALE">STALE</option>
                    <option value="DUPLICATE">DUPLICATE</option>
                    <option value="UNVERIFIED">UNVERIFIED</option>
                  </select>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead className="border-b border-slate-700/60 text-[#94A3B8]">
                      <tr>
                        <th className="py-2 pr-3">Source Ref</th>
                        <th className="py-2 pr-3">Type</th>
                        <th className="py-2 pr-3">Service</th>
                        <th className="py-2 pr-3">Timestamp</th>
                        <th className="py-2 pr-3">Relevance</th>
                        <th className="py-2 pr-3">Validation</th>
                        <th className="py-2">Links</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {(explorerData.records || []).length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-6 text-center text-[#94A3B8]">
                            No evidence records match the current filters. Run "2. Collect &amp; Normalize" first.
                          </td>
                        </tr>
                      ) : (
                        explorerData.records.map((rec) => (
                          <tr
                            key={rec.id}
                            onClick={() => openEvidenceDrawer(rec.id)}
                            className="cursor-pointer hover:bg-[#080D16]/75"
                          >
                            <td className="py-2 pr-3 font-mono text-cyan-300 underline">
                              {rec.source_table}:{String(rec.source_record_id).slice(0, 12)}
                            </td>
                            <td className="py-2 pr-3 font-mono text-[#F1F5F9]">{rec.evidence_type}</td>
                            <td className="py-2 pr-3 font-mono text-[#F1F5F9]">
                              {rec.service_name || "unknown"}
                              {!rec.service_id && <span className="ml-1 text-[10px] text-[#F4B95F]">(unmapped)</span>}
                            </td>
                            <td className="py-2 pr-3 font-mono text-[#94A3B8]">
                              {rec.timestamp ? new Date(rec.timestamp).toLocaleString() : "MISSING"}
                            </td>
                            <td className="py-2 pr-3">
                              <Badge
                                tone={
                                  rec.relevance_level === "HIGH_RELEVANCE"
                                    ? "success"
                                    : rec.relevance_level === "CONFLICTING"
                                    ? "critical"
                                    : "neutral"
                                }
                              >
                                {rec.relevance_level}
                              </Badge>
                            </td>
                            <td className="py-2 pr-3">
                              <Badge
                                tone={
                                  rec.validation_status === "VALID"
                                    ? "success"
                                    : rec.validation_status === "CONFLICTING"
                                    ? "critical"
                                    : "warning"
                                }
                              >
                                {rec.validation_status}
                              </Badge>
                            </td>
                            <td className="py-2 font-mono text-[#36B8D8]">{rec.correlation_count ?? 0}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-between pt-2 text-[#94A3B8]">
                  <span>
                    Page {currentPage} of {totalPages} ({explorerData.pagination?.total ?? 0} total indexed records)
                  </span>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={pageOffset === 0}
                      onClick={() => setPageOffset(Math.max(0, pageOffset - 25))}
                    >
                      Previous
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={currentPage >= totalPages}
                      onClick={() => setPageOffset(pageOffset + 25)}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* G. EVIDENCE QUALITY PANEL */}
            {activeTab === "quality" && (
              <div className="grid gap-4 md:grid-cols-2 text-xs">
                <div className="sre-elevated p-4 space-y-2">
                  <p className="font-semibold text-[#F1F5F9]">Validation Status Distribution</p>
                  {!quality ? (
                    <p className="text-[#94A3B8]">Generate Unified Context (Step 4) to view data quality diagnostics.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {Object.entries(quality.validation_distribution || {}).map(([k, v]) => (
                        <div key={k} className="flex justify-between rounded bg-[#080D16]/70 px-2.5 py-1.5">
                          <span className="font-mono text-[#94A3B8]">{k}</span>
                          <span className="font-mono font-semibold text-[#F1F5F9]">{v}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="sre-elevated p-4 space-y-3">
                  <p className="font-semibold text-[#F1F5F9]">Conflicts, Missing Identifiers &amp; Stale Telemetry</p>
                  {!quality ? (
                    <p className="text-[#94A3B8]">No context diagnostics available yet.</p>
                  ) : (
                    <div className="space-y-2">
                      <div>
                        <span className="font-semibold text-[#F16D78]">
                          Conflicting Observations ({quality.conflicting_evidence?.length || 0}):
                        </span>
                        <p className="text-[#94A3B8]">
                          {quality.conflicting_evidence?.length
                            ? quality.conflicting_evidence.map((c) => `${c.source_table}: ${c.summary}`).join(" | ")
                            : "None detected"}
                        </p>
                      </div>
                      <div>
                        <span className="font-semibold text-[#F4B95F]">
                          Missing Identifiers / Partial ({quality.missing_identifiers?.length || 0}):
                        </span>
                        <p className="text-[#94A3B8]">
                          {quality.missing_identifiers?.length
                            ? quality.missing_identifiers.slice(0, 4).map((m) => `${m.evidence_type} missing [${m.missing_fields.join(", ")}]`).join(" • ")
                            : "All collected records include core identifiers"}
                        </p>
                      </div>
                      <div>
                        <span className="font-semibold text-[#94A3B8]">
                          Stale Records ({quality.stale_records?.length || 0}) • Duplicates Flagged ({quality.duplicate_records_flagged || 0})
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* H. UNIFIED INCIDENT CONTEXT */}
            {activeTab === "context" && (
              <div className="space-y-4 text-xs">
                {!ctxPayload ? (
                  <p className="text-[#94A3B8]">
                    No unified context persisted yet. Click "4. Generate Unified Context" above to consolidate and persist evidence for downstream R2/R3/R4 modules.
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#8D83FF]/35 bg-[#8D83FF]/10 p-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <BrainCircuit className="h-4 w-4 text-[#A9A1FF]" />
                          <span className="font-semibold text-[#A9A1FF]">
                            AI-Assisted Evidence Summary ({ctxPayload.ai_assisted_summary?.status})
                          </span>
                        </div>
                        <p className="text-[#F1F5F9]">
                          {ctxPayload.ai_assisted_summary?.summary?.executive_summary ||
                            ctxPayload.ai_assisted_summary?.fallback_summary}
                        </p>
                      </div>
                      <Button size="sm" variant="secondary" onClick={handleExportContextJson}>
                        <Download className="h-3.5 w-3.5" />
                        Export JSON
                      </Button>
                    </div>

                    <div className="grid gap-4 md:grid-cols-3">
                      <div className="sre-elevated p-3 space-y-1.5">
                        <p className="font-semibold text-[#F1F5F9]">Evidence Inventory</p>
                        {Object.entries(ctxPayload.evidence_inventory || {}).map(([k, v]) => (
                          <div key={k} className="flex justify-between font-mono">
                            <span className="text-[#94A3B8]">{k}</span>
                            <span className="text-[#36B8D8]">{v}</span>
                          </div>
                        ))}
                      </div>
                      <div className="sre-elevated p-3 space-y-1.5">
                        <p className="font-semibold text-[#F1F5F9]">Correlated Groups</p>
                        {Object.entries(ctxPayload.correlated_groups?.relationships_by_type || {}).map(([k, v]) => (
                          <div key={k} className="flex justify-between font-mono">
                            <span className="text-[#94A3B8]">{k}</span>
                            <span className="text-[#56D6B0]">{v}</span>
                          </div>
                        ))}
                        <p className="pt-1 font-mono text-[11px] text-[#94A3B8]">
                          Logical failed requests (deduped): {ctxPayload.correlated_groups?.logical_failed_requests_deduped ?? 0}
                        </p>
                      </div>
                      <div className="sre-elevated p-3 space-y-1.5">
                        <p className="font-semibold text-[#F1F5F9]">Missing Evidence &amp; Services</p>
                        <p className="text-[#F4B95F]">
                          Missing: {ctxPayload.missing_evidence?.length ? ctxPayload.missing_evidence.join(", ") : "None"}
                        </p>
                        <p className="text-[#94A3B8]">
                          Services: {(ctxPayload.affected_services || []).map((s) => s.service_name).join(", ") || "None"}
                        </p>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </Card>
        </>
      )}

      {/* F. EVIDENCE DETAIL DRAWER MODAL */}
      {drawerRecord && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs">
          <div className="h-full w-full max-w-xl overflow-y-auto border-l border-slate-700/70 bg-[#0B1220] p-5 text-xs space-y-4">
            <div className="flex items-start justify-between gap-2 border-b border-slate-700/50 pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <Badge tone="info">{drawerRecord.evidence_type}</Badge>
                  <Badge tone={drawerRecord.validation_status === "VALID" ? "success" : "warning"}>
                    {drawerRecord.validation_status}
                  </Badge>
                  <Badge tone="neutral">{drawerRecord.relevance_level}</Badge>
                </div>
                <p className="mt-1.5 font-mono text-sm font-semibold text-[#F1F5F9]">
                  {drawerRecord.source_table}:{drawerRecord.source_record_id}
                </p>
                <p className="text-[#94A3B8]">
                  Service: {drawerRecord.service_name || "unknown"} • Scenario: {drawerRecord.scenario_id}
                </p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setDrawerRecord(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="sre-elevated p-3 space-y-1">
              <p className="font-semibold text-[#36B8D8]">Normalized Summary</p>
              <p className="text-[#F1F5F9]">{drawerRecord.normalized_data?.summary}</p>
              <p className="font-mono text-[11px] text-[#94A3B8]">
                Phase: {drawerRecord.normalized_data?.timeline_phase} • Completeness: {drawerRecord.normalized_data?.completeness}
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sre-elevated p-3 space-y-1">
                <p className="font-semibold text-[#56D6B0]">Relevance Reasons</p>
                {(drawerRecord.normalized_data?.relevance_reasons || []).map((r, i) => (
                  <p key={i} className="text-[#94A3B8]">• {r}</p>
                ))}
              </div>
              <div className="sre-elevated p-3 space-y-1">
                <p className="font-semibold text-[#F4B95F]">Validation Checks</p>
                {(drawerRecord.normalized_data?.validation_reasons || []).map((r, i) => (
                  <p key={i} className="text-[#94A3B8]">• {r}</p>
                ))}
              </div>
            </div>

            {drawerRecord.relationships?.length > 0 && (
              <div className="sre-elevated p-3 space-y-2">
                <p className="font-semibold text-[#F1F5F9]">Correlated Records ({drawerRecord.relationships.length})</p>
                {drawerRecord.relationships.map((rel) => (
                  <div key={rel.id} className="rounded bg-[#080D16] p-2">
                    <span className="font-mono text-[10px] text-[#36B8D8]">{rel.relationship_type}</span>
                    <p className="text-[#F1F5F9]">{rel.explanation}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="sre-elevated p-3 space-y-1">
              <p className="font-semibold text-[#94A3B8]">Original Source Record (Sanitized)</p>
              <pre className="max-h-64 overflow-x-auto rounded bg-[#080D16] p-2.5 font-mono text-[11px] text-cyan-200">
                {JSON.stringify(drawerRecord.normalized_data?.original_record || {}, null, 2)}
              </pre>
            </div>

            {moduleLinkForRecord(drawerRecord) && (
              <div className="pt-2">
                <Link to={moduleLinkForRecord(drawerRecord).to}>
                  <Button size="sm" variant="primary">
                    {moduleLinkForRecord(drawerRecord).label} →
                  </Button>
                </Link>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
