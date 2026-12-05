import React from "react";
import { NavLink } from "react-router-dom";
import { ArrowRight, RefreshCw } from "lucide-react";
import { usePlatform } from "../../context/PlatformContext";

const WORKFLOW_STEPS = [
  { label: "1. Observability", path: "/observability" },
  { label: "2. Incident Intelligence", path: "/incidents-intelligence" },
  { label: "3. Recovery Center", path: "/recovery-center" },
  { label: "4. Verification & Learning", path: "/verification-learning" },
];

export default function WorkspaceContextBar({
  title,
  subtitle,
  icon: Icon,
  showServiceSelector = true,
  showIncidentSelector = true,
  onRefresh = null,
  loading = false,
}) {
  const {
    environment,
    incidents,
    selectedIncidentId,
    setSelectedIncidentId,
    services,
    selectedServiceId,
    setSelectedServiceId,
    refreshPlatformState,
  } = usePlatform();

  return (
    <div className="space-y-3 rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            {Icon && <Icon className="h-5 w-5 text-[#56D6B0]" />}
            <h1 className="text-lg font-semibold text-white">{title}</h1>
            <span className="rounded-full border border-[#36B8D8]/40 bg-[#36B8D8]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#36B8D8]">
              {environment}
            </span>
          </div>
          {subtitle && <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showServiceSelector && (
            <select
              value={selectedServiceId}
              onChange={(e) => setSelectedServiceId(e.target.value)}
              className="rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-[#36B8D8]"
            >
              {services.length === 0 ? (
                <option value="">No services</option>
              ) : (
                services.map((svc) => (
                  <option key={svc.id} value={svc.id}>
                    Service: {svc.name || svc.service_name || svc.id.slice(0, 8)}
                  </option>
                ))
              )}
            </select>
          )}

          {showIncidentSelector && (
            <select
              value={selectedIncidentId}
              onChange={(e) => setSelectedIncidentId(e.target.value)}
              className="max-w-xs rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-[#36B8D8]"
            >
              {incidents.length === 0 ? (
                <option value="">No incidents</option>
              ) : (
                incidents.map((inc) => (
                  <option key={inc.id} value={inc.id}>
                    {inc.incident_key || inc.id.slice(0, 8)} · {inc.service_name || "service"} ({inc.status})
                  </option>
                ))
              )}
            </select>
          )}

          <button
            onClick={() => {
              refreshPlatformState();
              if (onRefresh) onRefresh();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-1.5 text-xs text-slate-200 hover:border-[#36B8D8]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Cross-Module Workflow Bar */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-[#172638] pt-2.5 text-[11px]">
        {WORKFLOW_STEPS.map((step, idx) => (
          <React.Fragment key={step.path}>
            <NavLink
              to={step.path}
              className={({ isActive }) =>
                `rounded-md px-2.5 py-1 font-medium transition ${
                  isActive
                    ? "bg-[#56D6B0]/15 text-[#56D6B0] border border-[#56D6B0]/30"
                    : "text-slate-400 hover:bg-[#111D2B] hover:text-slate-200"
                }`
              }
            >
              {step.label}
            </NavLink>
            {idx < WORKFLOW_STEPS.length - 1 && <ArrowRight className="h-3 w-3 text-slate-600" />}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}
