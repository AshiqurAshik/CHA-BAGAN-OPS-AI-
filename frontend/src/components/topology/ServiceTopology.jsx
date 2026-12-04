import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Maximize2, Minus, Plus, RotateCcw } from "lucide-react";
import Badge from "../common/Badge";
import Button from "../common/Button";

const BASE_NODES = [
  { id: "gateway-edge", label: "Gateway Edge", role: "Gateway", x: 110, y: 195 },
  { id: "fx-rates-service", label: "FX Rates Service", role: "Dependency", x: 340, y: 75 },
  { id: "payments-api", label: "Payments API", role: "API", x: 340, y: 225 },
  { id: "ledger-service", label: "Ledger Service", role: "Dependency", x: 590, y: 100 },
  { id: "kyc-service", label: "KYC Service", role: "Dependency", x: 590, y: 215 },
  { id: "settlement-service", label: "Settlement Service", role: "Internal", x: 590, y: 330 },
  { id: "notification-service", label: "Notification Service", role: "Internal", x: 340, y: 355 },
];

const MESH_EDGES = [
  { from: "gateway-edge", to: "payments-api", kind: "sync" },
  { from: "gateway-edge", to: "fx-rates-service", kind: "sync" },
  { from: "payments-api", to: "ledger-service", kind: "sync" },
  { from: "payments-api", to: "kyc-service", kind: "sync" },
  { from: "payments-api", to: "settlement-service", kind: "async" },
  { from: "payments-api", to: "notification-service", kind: "async" },
];

function getNodeHealth(serviceName, svcSummary, activeIncidents) {
  const openIncs = activeIncidents.filter(
    (i) => i.service_name === serviceName && i.status !== "RESOLVED"
  );
  const hasSev1 = openIncs.some((i) => i.severity === "SEV-1");
  const errRate = svcSummary?.error_rate;

  if (hasSev1 || (errRate !== null && errRate !== undefined && errRate > 5)) {
    return { key: "critical", label: "Critical", color: "#F16D78", tone: "critical" };
  }
  if (openIncs.length > 0 || svcSummary?.collection_status === "DEGRADED" || (errRate !== null && errRate > 0.5)) {
    return { key: "degraded", label: "Degraded", color: "#F4B95F", tone: "warning" };
  }
  if (!svcSummary || svcSummary.collection_status === "NO_DATA") {
    return { key: "unavailable", label: "Unavailable / No Data", color: "#94A3B8", tone: "neutral" };
  }
  return { key: "healthy", label: "Healthy", color: "#56D6B0", tone: "success" };
}

export default function ServiceTopology({
  services = [],
  incidents = [],
  affectedServiceNames = [],
  selectedServiceName = null,
  onSelectService,
}) {
  const [internalSelected, setInternalSelected] = useState("payments-api");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragStart, setDragStart] = useState(null);

  const selectedName = selectedServiceName ?? internalSelected;

  const svcMap = useMemo(
    () => new Map(services.map((s) => [s.service_name, s])),
    [services]
  );

  const affectedSet = useMemo(() => {
    const set = new Set(affectedServiceNames);
    for (const inc of incidents) {
      if (inc.status !== "RESOLVED" && inc.service_name) {
        set.add(inc.service_name);
      }
    }
    return set;
  }, [affectedServiceNames, incidents]);

  const enrichedNodes = useMemo(() => {
    const knownMap = new Map(BASE_NODES.map((n) => [n.id, n]));
    const extraServices = services.filter((s) => s.service_name && !knownMap.has(s.service_name));
    const combined = [
      ...BASE_NODES,
      ...extraServices.map((s, idx) => ({
        id: s.service_name,
        label: s.service_name,
        role: s.service_type || "Service",
        x: 110 + (idx % 3) * 240,
        y: 390 + Math.floor(idx / 3) * 70,
      })),
    ];

    return combined.map((n) => {
      const summary = svcMap.get(n.id) || null;
      const health = getNodeHealth(n.id, summary, incidents);
      const openCount = incidents.filter(
        (i) => i.service_name === n.id && i.status !== "RESOLVED"
      ).length;
      return { ...n, summary, health, openCount };
    });
  }, [svcMap, services, incidents]);

  const nodeMap = useMemo(
    () => new Map(enrichedNodes.map((n) => [n.id, n])),
    [enrichedNodes]
  );

  const selectedNode = nodeMap.get(selectedName) || enrichedNodes[0];

  function handleSelect(name) {
    setInternalSelected(name);
    onSelectService?.(name);
  }

  function handleFit() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  function handlePointerDown(e) {
    if (e.target.closest("[data-node='true']")) return;
    setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  }

  function handlePointerMove(e) {
    if (!dragStart) return;
    setPan({ x: e.clientX - dragStart.x, y: e.clientY - dragStart.y });
  }

  function handlePointerUp() {
    setDragStart(null);
  }

  return (
    <div className="grid gap-4 lg:grid-cols-12">
      {/* Interactive SVG Canvas */}
      <div className="lg:col-span-8 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#94A3B8]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#56D6B0]" /> Healthy
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#F4B95F]" /> Degraded
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#F16D78]" /> Critical
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-[#94A3B8]" /> No Data
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4 border-t-2 border-dashed border-[#F16D78]" /> Affected Path
            </span>
          </div>

          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.15).toFixed(2))))}
              aria-label="Zoom out"
              title="Zoom out"
            >
              <Minus className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setZoom((z) => Math.min(1.6, Number((z + 0.15).toFixed(2))))}
              aria-label="Zoom in"
              title="Zoom in"
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
            <Button size="sm" variant="secondary" onClick={handleFit} aria-label="Fit to screen" title="Fit to screen">
              <Maximize2 className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                handleFit();
                handleSelect("payments-api");
              }}
              aria-label="Reset topology"
              title="Reset view"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerUp}
          className="relative h-[380px] w-full overflow-hidden rounded-xl border border-slate-700/45 bg-[#080D16] select-none cursor-grab active:cursor-grabbing"
        >
          <svg viewBox="0 0 740 420" className="h-full w-full" role="img" aria-label="Interactive service dependency topology">
            <defs>
              <pattern id="sre-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(148,163,184,0.06)" strokeWidth="1" />
              </pattern>
            </defs>
            <rect width="740" height="420" fill="url(#sre-grid)" />

            <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
              {MESH_EDGES.map((edge) => {
                const src = nodeMap.get(edge.from);
                const dst = nodeMap.get(edge.to);
                if (!src || !dst) return null;
                const isAffected = affectedSet.has(edge.from) || affectedSet.has(edge.to);
                const isSelectedEdge = selectedNode?.id === edge.from || selectedNode?.id === edge.to;

                const midX = (src.x + dst.x) / 2;
                const d = `M ${src.x} ${src.y} C ${midX} ${src.y}, ${midX} ${dst.y}, ${dst.x} ${dst.y}`;
                return (
                  <g key={`${edge.from}->${edge.to}`}>
                    <path
                      d={d}
                      fill="none"
                      stroke={
                        isAffected
                          ? "#F16D78"
                          : isSelectedEdge
                          ? "#36B8D8"
                          : "rgba(148, 163, 184, 0.25)"
                      }
                      strokeWidth={isAffected ? 2.4 : isSelectedEdge ? 2 : 1.4}
                      strokeDasharray={edge.kind === "async" && !isAffected ? "4 4" : undefined}
                      className={isAffected ? "topology-edge-active" : ""}
                    />
                  </g>
                );
              })}

              {enrichedNodes.map((node) => {
                const isSelected = selectedNode?.id === node.id;
                const isAffected = affectedSet.has(node.id);
                return (
                  <g
                    key={node.id}
                    data-node="true"
                    transform={`translate(${node.x}, ${node.y})`}
                    onClick={() => handleSelect(node.id)}
                    className="cursor-pointer"
                  >
                    {isSelected && (
                      <rect
                        x="-86"
                        y="-34"
                        width="172"
                        height="68"
                        rx="14"
                        fill="none"
                        stroke="#36B8D8"
                        strokeWidth="2"
                        opacity="0.85"
                      />
                    )}
                    <rect
                      x="-80"
                      y="-28"
                      width="160"
                      height="56"
                      rx="11"
                      fill={isSelected ? "#172638" : "#111D2B"}
                      stroke={isAffected && node.health.key !== "healthy" ? node.health.color : isSelected ? "#36B8D8" : "rgba(148,163,184,0.28)"}
                      strokeWidth={isSelected ? 1.8 : 1.2}
                    />
                    <circle cx="-63" cy="-9" r="4.5" fill={node.health.color} />
                    <text x="-52" y="-5" fill="#F1F5F9" fontSize="11.5" fontWeight="600">
                      {node.label}
                    </text>
                    <text x="-63" y="13" fill="#94A3B8" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
                      {node.role} • {node.summary?.error_rate != null ? `${node.summary.error_rate}% err` : "no rate"}
                    </text>
                    {node.openCount > 0 && (
                      <g transform="translate(66, -24)">
                        <circle r="9" fill="#F16D78" />
                        <text textAnchor="middle" y="3.5" fill="#080D16" fontSize="9.5" fontWeight="700">
                          {node.openCount}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </g>
          </svg>
        </div>
      </div>

      {/* Selected Service Inspector */}
      <div className="sre-elevated flex flex-col justify-between p-4 lg:col-span-4 space-y-4">
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#36B8D8]">
                Selected Service Node
              </p>
              <h3 className="mt-0.5 text-sm font-semibold text-[#F1F5F9]">{selectedNode.label}</h3>
              <p className="font-mono text-[11px] text-[#94A3B8]">{selectedNode.id}</p>
            </div>
            <Badge tone={selectedNode.health.tone} dot>
              {selectedNode.health.label}
            </Badge>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-lg bg-[#080D16]/70 p-2.5">
              <span className="text-[11px] text-[#94A3B8]">Request Rate</span>
              <p className="mt-0.5 font-mono text-sm font-semibold text-[#F1F5F9]">
                {selectedNode.summary?.request_rate != null ? `${selectedNode.summary.request_rate}/s` : "N/A"}
              </p>
            </div>
            <div className="rounded-lg bg-[#080D16]/70 p-2.5">
              <span className="text-[11px] text-[#94A3B8]">Error Rate</span>
              <p className="mt-0.5 font-mono text-sm font-semibold text-[#F1F5F9]">
                {selectedNode.summary?.error_rate != null ? `${selectedNode.summary.error_rate}%` : "N/A"}
              </p>
            </div>
            <div className="rounded-lg bg-[#080D16]/70 p-2.5">
              <span className="text-[11px] text-[#94A3B8]">Latency (p50 / p95 / p99)</span>
              <p className="mt-0.5 font-mono text-xs font-semibold text-[#F1F5F9]">
                {selectedNode.summary?.latency_p95 != null
                  ? `${selectedNode.summary.latency_p50 ?? "N/A"} / ${selectedNode.summary.latency_p95} / ${selectedNode.summary.latency_p99 ?? "N/A"} ms`
                  : "NO DATA"}
              </p>
            </div>
            <div className="rounded-lg bg-[#080D16]/70 p-2.5">
              <span className="text-[11px] text-[#94A3B8]">Open Incidents</span>
              <p className="mt-0.5 font-mono text-sm font-semibold text-[#F1F5F9]">
                {selectedNode.openCount}
              </p>
            </div>
          </div>

          <div className="space-y-1 border-t border-slate-700/40 pt-3 text-xs text-[#94A3B8]">
            <p>
              Pipeline State:{" "}
              <span className="font-mono text-[#F1F5F9]">
                {selectedNode.summary?.instrumented ? "Instrumented" : "Uninstrumented"} •{" "}
                {selectedNode.summary?.actively_reporting ? "Reporting" : "Silent"}
              </span>
            </p>
            <p>
              Logs / Spans:{" "}
              <span className="font-mono text-[#F1F5F9]">
                {selectedNode.summary?.log_count ?? 0} / {selectedNode.summary?.span_count ?? 0}
              </span>
            </p>
            <p>
              Last Observed:{" "}
              <span className="font-mono text-[#F1F5F9]">
                {selectedNode.summary?.last_observed_at
                  ? new Date(selectedNode.summary.last_observed_at).toLocaleString()
                  : "NO DATA"}
              </span>
            </p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 border-t border-slate-700/40 pt-3 text-xs">
          <Link to="/slo" className="rounded-lg border border-slate-700/60 bg-[#111D2B] px-2.5 py-1.5 text-center text-[#F1F5F9] hover:border-[#56D6B0]/50">
            R1 SLO
          </Link>
          <Link to="/investigation" className="rounded-lg border border-slate-700/60 bg-[#111D2B] px-2.5 py-1.5 text-center text-[#F1F5F9] hover:border-[#8D83FF]/50">
            R2 Investigate
          </Link>
          <Link to="/blast-radius" className="rounded-lg border border-slate-700/60 bg-[#111D2B] px-2.5 py-1.5 text-center text-[#F1F5F9] hover:border-[#F4B95F]/50">
            R3 Blast Radius
          </Link>
          <Link to="/telemetry" className="rounded-lg border border-slate-700/60 bg-[#111D2B] px-2.5 py-1.5 text-center text-[#F1F5F9] hover:border-[#36B8D8]/50">
            R7 Telemetry
          </Link>
        </div>
      </div>
    </div>
  );
}
