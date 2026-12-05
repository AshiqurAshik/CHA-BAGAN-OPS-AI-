import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Clock,
  Loader2,
  Lock,
  Network,
  Pause,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  Wrench,
  XCircle,
} from "lucide-react";
import WorkspaceContextBar from "../components/common/WorkspaceContextBar";
import { usePlatform } from "../context/PlatformContext";
import { apiRequest } from "../utils/api";

const STAGE_DEFS = [
  { key: "R1", title: "SLO & Error Budget", icon: Activity },
  { key: "R2", title: "Root Cause Investigation", icon: Search },
  { key: "R3", title: "Blast Radius & Severity", icon: Network },
  { key: "R4", title: "Recovery Planning", icon: ClipboardList },
  { key: "R5", title: "Remediation Execution", icon: Wrench },
  { key: "R6", title: "Recovery Verification", icon: ShieldCheck },
];

const OVERALL_BADGE = {
  IDLE: "border-slate-600/40 bg-slate-700/30 text-slate-300",
  RUNNING: "border-[#36B8D8]/50 bg-[#36B8D8]/15 text-[#36B8D8]",
  COMPLETED: "border-[#56D6B0]/50 bg-[#56D6B0]/15 text-[#56D6B0]",
  AWAITING_APPROVAL: "border-[#F4B95F]/50 bg-[#F4B95F]/15 text-[#F4B95F]",
  PAUSED: "border-slate-500/50 bg-slate-600/20 text-slate-200",
  FAILED: "border-[#F16D78]/50 bg-[#F16D78]/15 text-[#F16D78]",
};

export default function IncidentIntelligence() {
  const { incidents, selectedIncidentId, refreshPlatformState } = usePlatform();

  const selectedIncident = useMemo(
    () => incidents.find((i) => i.id === selectedIncidentId) || null,
    [incidents, selectedIncidentId]
  );

  const [workflow, setWorkflow] = useState(null);
  const [selectedStage, setSelectedStage] = useState("R1");
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState(null);
  const [banner, setBanner] = useState(null);

  const loadWorkflow = useCallback(async () => {
    if (!selectedIncidentId) return;
    setLoading(true);
    try {
      const data = await apiRequest(`/incidents/${selectedIncidentId}/workflow`);
      setWorkflow(data);
      if (data?.current_stage) {
        setSelectedStage(data.current_stage);
      }
      setError(null);
    } catch (err) {
      setError(err.message || "Failed to load incident workflow");
    } finally {
      setLoading(false);
    }
  }, [selectedIncidentId]);

  useEffect(() => {
    setWorkflow(null);
    setSelectedStage("R1");
    setBanner(null);
    setError(null);
    loadWorkflow();
  }, [selectedIncidentId, loadWorkflow]);

  // Real-time polling while workflow is running
  useEffect(() => {
    if (!selectedIncidentId) return undefined;
    if (!actionBusy && workflow?.overall_status !== "RUNNING") return undefined;

    const timer = setInterval(async () => {
      try {
        const data = await apiRequest(`/incidents/${selectedIncidentId}/workflow`);
        setWorkflow(data);
        if (data?.current_stage) {
          setSelectedStage(data.current_stage);
        }
      } catch {
        // ignore transient poll error
      }
    }, 1200);

    return () => clearInterval(timer);
  }, [selectedIncidentId, actionBusy, workflow?.overall_status]);

  const callWorkflowAction = async (endpoint, body = {}, message = null) => {
    if (!selectedIncidentId) return;
    setActionBusy(true);
    setError(null);
    setBanner(null);
    try {
      const data = await apiRequest(`/incidents/${selectedIncidentId}/workflow/${endpoint}`, {
        method: "POST",
        timeoutMs: 45000,
        body: JSON.stringify({ actor: "demo-operator", ...body }),
      });
      setWorkflow(data);
      if (data?.current_stage) setSelectedStage(data.current_stage);
      if (message) setBanner(message);
      await refreshPlatformState();
    } catch (err) {
      setError(err.message || `Workflow ${endpoint} failed`);
      await loadWorkflow();
    } finally {
      setActionBusy(false);
    }
  };

  const handleCloseIncident = async () => {
    if (!selectedIncidentId) return;
    setActionBusy(true);
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedIncidentId}/closure`, {
        method: "POST",
        body: JSON.stringify({
          actor: "demo-operator",
          rationale: "Verified cause removal and symptom recovery in R6",
        }),
      });
      setBanner("Incident closed by human operator.");
      await Promise.all([loadWorkflow(), refreshPlatformState()]);
    } catch (err) {
      setError(err.message);
    } finally {
      setActionBusy(false);
    }
  };

  const handleSimulateHealthyAndVerify = async () => {
    if (!selectedIncidentId) return;
    setActionBusy(true);
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedIncidentId}/verification/simulate-telemetry`, {
        method: "POST",
        body: JSON.stringify({ health: "healthy" }),
      });
      const data = await apiRequest(`/incidents/${selectedIncidentId}/workflow/retry`, {
        method: "POST",
        timeoutMs: 30000,
        body: JSON.stringify({ actor: "demo-operator" }),
      });
      setWorkflow(data);
      setBanner("Healthy telemetry simulated and R6 verification re-evaluated.");
      await refreshPlatformState();
    } catch (err) {
      setError(err.message);
    } finally {
      setActionBusy(false);
    }
  };

  const overallStatus = workflow?.overall_status || "IDLE";
  const currentStage = workflow?.current_stage || "R1";
  const stages = workflow?.stages || {};
  const activeStageObj = stages[selectedStage] || { status: "PENDING" };
  const auditTrail = workflow?.audit_trail || [];

  return (
    <div className="space-y-5 text-slate-100">
      {/* TOP: Incident Selector & Incident Summary */}
      <WorkspaceContextBar
        title="Incident Intelligence"
        subtitle="One-Click Sequential R1–R6 Incident Lifecycle Orchestrator"
        icon={AlertOctagon}
        showServiceSelector={false}
        onRefresh={loadWorkflow}
        loading={loading}
      />

      {/* Central One-Click Control Bar */}
      <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-sm font-semibold text-white">
                {selectedIncident
                  ? `${selectedIncident.incident_key || selectedIncident.id.slice(0, 8)} · ${selectedIncident.service_name || "service"}`
                  : "Select an incident"}
              </span>
              <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${OVERALL_BADGE[overallStatus] || OVERALL_BADGE.IDLE}`}>
                {overallStatus}
              </span>
              {selectedIncident && (
                <span className="rounded bg-[#111D2B] px-2 py-0.5 text-[11px] text-slate-300">
                  Incident: {selectedIncident.status}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-400">
              <span>Current Stage: <strong className="text-[#36B8D8]">{currentStage}</strong></span>
              <span>Started: {workflow?.started_at ? new Date(workflow.started_at).toLocaleTimeString() : "—"}</span>
              <span>Last Update: {workflow?.updated_at ? new Date(workflow.updated_at).toLocaleTimeString() : "—"}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => callWorkflowAction("start", {}, "Complete R1–R6 workflow executed.")}
              disabled={actionBusy || !selectedIncidentId || overallStatus === "COMPLETED"}
              className="inline-flex items-center gap-2 rounded-lg bg-[#36B8D8] px-4 py-2.5 text-xs font-bold text-[#080D16] shadow-[0_0_20px_rgba(54,184,216,0.25)] transition hover:bg-[#2ca7c7] disabled:opacity-40"
            >
              {actionBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              START COMPLETE INCIDENT WORKFLOW
            </button>

            {overallStatus === "RUNNING" && (
              <button
                onClick={() => callWorkflowAction("pause", {}, "Pause requested between stages.")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-500/40 bg-[#111D2B] px-3 py-2 text-xs font-medium text-slate-200 hover:border-slate-400"
              >
                <Pause className="h-3.5 w-3.5" />
                PAUSE WORKFLOW
              </button>
            )}

            {overallStatus === "PAUSED" && (
              <button
                onClick={() => callWorkflowAction("resume", {}, "Resumed workflow from last completed stage.")}
                disabled={actionBusy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#56D6B0] px-3 py-2 text-xs font-semibold text-[#080D16]"
              >
                <Play className="h-3.5 w-3.5" />
                RESUME WORKFLOW
              </button>
            )}

            {overallStatus === "FAILED" && (
              <button
                onClick={() => callWorkflowAction("retry", {}, "Retried failed stage.")}
                disabled={actionBusy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/15 px-3 py-2 text-xs font-semibold text-[#F16D78]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                RETRY FAILED STAGE
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Approval Gate Banner */}
      {overallStatus === "AWAITING_APPROVAL" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F4B95F]/50 bg-[#F4B95F]/10 px-4 py-3 text-xs">
          <div className="flex items-center gap-2 text-[#F4B95F]">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              <strong>Approval Required at {currentStage}:</strong>{" "}
              {stages[currentStage]?.error || "Human approval is required before executing remediation."}
            </span>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => callWorkflowAction("approve", {}, "Approved and resumed workflow.")}
              disabled={actionBusy}
              className="inline-flex items-center gap-1 rounded-lg bg-[#56D6B0] px-3 py-1.5 font-semibold text-[#080D16]"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              Approve & Resume
            </button>
            <button
              onClick={() => callWorkflowAction("reject", { reason: "Rejected by SRE operator" }, "Plan rejected.")}
              disabled={actionBusy}
              className="inline-flex items-center gap-1 rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/15 px-3 py-1.5 text-[#F16D78]"
            >
              <XCircle className="h-3.5 w-3.5" />
              Reject
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-2.5 text-xs text-[#F16D78]">
          {error}
        </div>
      )}
      {banner && (
        <div className="rounded-lg border border-[#56D6B0]/40 bg-[#56D6B0]/10 px-4 py-2.5 text-xs text-[#56D6B0]">
          {banner}
        </div>
      )}

      {/* MIDDLE: Connected R1 -> R2 -> R3 -> R4 -> R5 -> R6 Timeline */}
      <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {STAGE_DEFS.map((stage, idx) => {
            const st = stages[stage.key] || { status: "PENDING" };
            const status = st.status || "PENDING";
            const Icon = stage.icon;
            const isCurrent = currentStage === stage.key && overallStatus !== "COMPLETED";
            const isViewing = selectedStage === stage.key;

            const cardClass =
              status === "RUNNING" || (isCurrent && overallStatus !== "FAILED" && status !== "AWAITING_APPROVAL")
                ? "border-[#36B8D8] bg-[#102438] shadow-[0_0_22px_rgba(54,184,216,0.28)] -translate-y-0.5 text-white"
                : status === "COMPLETED"
                  ? "border-[#56D6B0]/50 bg-[#0E1F24] text-slate-100"
                  : status === "FAILED"
                    ? "border-[#F16D78]/60 bg-[#251319] text-[#F16D78]"
                    : status === "AWAITING_APPROVAL"
                      ? "border-[#F4B95F]/60 bg-[#231B12] text-[#F4B95F]"
                      : status === "PAUSED"
                        ? "border-slate-500/50 bg-[#131B26] text-slate-300"
                        : "border-[#172638] bg-[#09101B]/70 text-slate-500 opacity-75 hover:opacity-100";

            return (
              <div key={stage.key} className="relative flex items-stretch">
                <button
                  type="button"
                  onClick={() => setSelectedStage(stage.key)}
                  className={`relative flex w-full flex-col justify-between rounded-xl border p-3.5 text-left transition-all duration-200 ${cardClass} ${
                    isViewing ? "ring-1 ring-[#36B8D8]/70" : ""
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded bg-[#080D16]/70 px-1.5 py-0.5 text-[10px] font-bold">
                      {stage.key}
                    </span>

                    {status === "COMPLETED" ? (
                      <CheckCircle2 className="h-4 w-4 text-[#56D6B0]" />
                    ) : status === "RUNNING" ? (
                      <Loader2 className="h-4 w-4 animate-spin text-[#36B8D8]" />
                    ) : status === "FAILED" ? (
                      <XCircle className="h-4 w-4 text-[#F16D78]" />
                    ) : status === "AWAITING_APPROVAL" ? (
                      <AlertTriangle className="h-4 w-4 text-[#F4B95F]" />
                    ) : isCurrent ? (
                      <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[#36B8D8]" />
                    ) : (
                      <Icon className="h-4 w-4 opacity-60" />
                    )}
                  </div>

                  <div className="mt-2.5">
                    <div className="text-xs font-semibold leading-snug">{stage.title}</div>
                    <div className="mt-1 flex items-center justify-between text-[10px] opacity-80">
                      <span>{status}</span>
                      {st.duration_ms != null && <span>{st.duration_ms}ms</span>}
                    </div>
                  </div>
                </button>

                {idx < STAGE_DEFS.length - 1 && (
                  <div
                    className={`hidden xl:block absolute -right-3 top-1/2 h-0.5 w-3 -translate-y-1/2 ${
                      status === "COMPLETED" ? "bg-[#56D6B0]" : isCurrent ? "bg-[#36B8D8]" : "bg-[#1E324A]"
                    }`}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* BOTTOM: Stage Result Inspector + Audit Trail */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <AnimatePresence mode="wait">
          <motion.div
            key={`${selectedIncidentId}-${selectedStage}-${activeStageObj.status}`}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.16 }}
            className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-5 lg:col-span-2"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  {selectedStage} — {STAGE_DEFS.find((s) => s.key === selectedStage)?.title}
                </h2>
                <div className="mt-0.5 flex flex-wrap gap-3 text-[11px] text-slate-400">
                  <span>Status: <strong className="text-[#36B8D8]">{activeStageObj.status || "PENDING"}</strong></span>
                  {activeStageObj.started_at && (
                    <span>Started: {new Date(activeStageObj.started_at).toLocaleTimeString()}</span>
                  )}
                  {activeStageObj.duration_ms != null && (
                    <span>Duration: {activeStageObj.duration_ms} ms</span>
                  )}
                </div>
              </div>

              {selectedStage === "R6" && activeStageObj.status === "FAILED" && (
                <button
                  onClick={handleSimulateHealthyAndVerify}
                  disabled={actionBusy}
                  className="rounded-lg border border-[#56D6B0]/40 bg-[#111D2B] px-3 py-1.5 text-xs text-[#56D6B0]"
                >
                  Simulate Healthy & Re-verify R6
                </button>
              )}

              {selectedStage === "R6" && activeStageObj.status === "COMPLETED" && selectedIncident?.status !== "RESOLVED" && (
                <button
                  onClick={handleCloseIncident}
                  disabled={actionBusy}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#56D6B0] px-3 py-1.5 text-xs font-semibold text-[#080D16]"
                >
                  <Lock className="h-3.5 w-3.5" />
                  Human Close Incident
                </button>
              )}
            </div>

            {activeStageObj.error && (
              <div className="mb-3 rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/10 px-3 py-2 text-xs text-[#F16D78]">
                {activeStageObj.error}
              </div>
            )}

            {!activeStageObj.result ? (
              <div className="rounded-lg border border-[#172638] bg-[#080D16] p-4 text-xs text-slate-400">
                No output recorded for {selectedStage} yet. Click{" "}
                <strong className="text-[#36B8D8]">START COMPLETE INCIDENT WORKFLOW</strong> above to execute.
              </div>
            ) : (
              <pre className="max-h-80 overflow-auto rounded-lg border border-[#172638] bg-[#080D16] p-4 text-xs text-slate-300">
                {JSON.stringify(activeStageObj.result, null, 2)}
              </pre>
            )}
          </motion.div>
        </AnimatePresence>

        {/* Completed Stage History / Audit Trail */}
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
            <Clock className="h-4 w-4 text-[#8D83FF]" />
            Workflow Audit Trail ({auditTrail.length})
          </div>
          <div className="max-h-80 space-y-2 overflow-y-auto text-xs">
            {auditTrail.length === 0 ? (
              <div className="text-slate-400">No workflow events recorded for this incident yet.</div>
            ) : (
              [...auditTrail].reverse().map((ev, idx) => (
                <div key={idx} className="rounded-lg border border-[#172638] bg-[#111D2B] p-2.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-[#36B8D8]">
                      {ev.stage} · {ev.event}
                    </span>
                    <span className="text-slate-500">
                      {ev.timestamp ? new Date(ev.timestamp).toLocaleTimeString() : ""}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-300">{ev.detail}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
