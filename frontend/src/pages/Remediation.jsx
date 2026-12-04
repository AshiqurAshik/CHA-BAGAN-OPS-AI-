import React, { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, CheckCircle2, Play, RefreshCw, RotateCcw, ShieldAlert } from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import { apiRequest, normalizeApiError } from "../utils/api";

export default function Remediation() {
  const navigate = useNavigate();
  const [incidents, setIncidents] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [plan, setPlan] = useState(null);
  const [actions, setActions] = useState([]);
  const [clusterState, setClusterState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState("");
  const [actionResult, setActionResult] = useState(null);

  useEffect(() => {
    let active = true;
    apiRequest("/incidents")
      .then((list) => {
        if (!active) return;
        setIncidents(list);
        if (list.length > 0) setSelectedId(list[0].id);
        else setLoading(false);
      })
      .catch((err) => {
        if (active) {
          setError(normalizeApiError(err, "R5_INCIDENTS"));
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const loadData = useCallback(async () => {
    if (!selectedId) return;
    setLoading(true);
    setError(null);
    try {
      const [incRes, planRes, actRes, clRes] = await Promise.all([
        apiRequest("/incidents"),
        apiRequest(`/incidents/${selectedId}/recovery-plan`),
        apiRequest(`/incidents/${selectedId}/actions`),
        apiRequest("/simulated-cluster/state"),
      ]);
      if (incRes) setIncidents(incRes);
      setPlan(planRes);
      setActions(actRes || []);
      setClusterState(clRes);
    } catch (err) {
      setError(normalizeApiError(err, "R5_EXECUTION"));
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const selectedIncident = incidents.find((i) => i.id === selectedId) || null;
  const rec = plan?.actions?.recommended;
  const isEscalation =
    rec?.action_type === "WORKFLOW_ACTION" ||
    rec?.action_name === "Escalate to Human" ||
    rec?.executable === false;
  const isPending = plan?.approval_state === "PENDING";
  const isApproved = plan?.approval_state === "APPROVED";
  const isEscalatedStatus = selectedIncident?.status === "ESCALATED";
  const isBlockedStatus = ["RESOLVED", "ESCALATED", "VERIFYING", "EXECUTING"].includes(
    selectedIncident?.status
  );
  const alreadyEscalated =
    isEscalation &&
    (isEscalatedStatus || actions.some((a) => a.event_type === "human_review_required"));
  const canSubmit = Boolean(plan && isApproved && !alreadyEscalated && !isBlockedStatus);

  const latestExecuted = actions.find((a) => a.event_type === "action_executed");
  const executionCompleted =
    !isEscalation &&
    (actionResult?.status === "succeeded" || selectedIncident?.status === "VERIFYING");

  const executedOutcome =
    actionResult?.outcome?.before && actionResult?.outcome?.after
      ? {
          execution_id: actionResult.outcome.execution_id || actionResult.id,
          action: rec?.action_name,
          target: actionResult.target || rec?.target,
          before: actionResult.outcome.before,
          after: actionResult.outcome.after,
          telemetry_before: actionResult.outcome.telemetry_before,
          telemetry_after: actionResult.outcome.telemetry_after,
          trace_id: actionResult.outcome.trace_id,
        }
      : latestExecuted?.metadata?.before && latestExecuted?.metadata?.after
      ? {
          execution_id: latestExecuted.metadata.execution_id || latestExecuted.id,
          action: latestExecuted.metadata.action,
          target: latestExecuted.metadata.target,
          before: latestExecuted.metadata.before,
          after: latestExecuted.metadata.after,
          telemetry_before: latestExecuted.metadata.telemetry_before,
          telemetry_after: latestExecuted.metadata.telemetry_after,
          trace_id: latestExecuted.metadata.trace_id,
        }
      : null;

  let blockingReason = null;
  if (plan) {
    if (isEscalatedStatus) {
      blockingReason = "Incident is currently ESCALATED. Use 'Resume to Planning' below to re-enter R4/R5.";
    } else if (selectedIncident?.status === "RESOLVED") {
      blockingReason = "Incident is RESOLVED; no further R5 actions can execute unless reopened.";
    } else if (selectedIncident?.status === "VERIFYING") {
      blockingReason = "Cluster action already completed; proceed to R6 Recovery Verification.";
    } else if (!isApproved) {
      blockingReason = `APPROVAL_REQUIRED: Plan approval_state is '${plan.approval_state}'. Approve the plan before R5 execution.`;
    } else if (alreadyEscalated) {
      blockingReason = "Human escalation already recorded for this workflow plan.";
    }
  }

  async function handleExecute() {
    if (!selectedId || !plan || !canSubmit) return;
    setExecuting(true);
    setError(null);
    setNotice("");
    setActionResult(null);
    try {
      const actionSlug = String(rec?.action_name || "roll_back")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "");
      const res = await apiRequest(`/incidents/${selectedId}/actions`, {
        method: "POST",
        body: JSON.stringify({
          plan_id: plan.id,
          action_id: `act-${plan.ladder_level}`,
          action: actionSlug,
          target: rec?.target || selectedIncident?.service_name,
          actor: "sre-operator",
          idempotency_key: isEscalation
            ? `idem-wf-${plan.id}`
            : `idem-${plan.id}-${Date.now()}`,
        }),
      });
      setActionResult(res);
      await loadData();
    } catch (err) {
      setError(normalizeApiError(err, "R5_EXECUTION"));
    } finally {
      setExecuting(false);
    }
  }

  async function handleApprovePlan() {
    if (!selectedId || busyAction) return;
    setBusyAction("approve");
    setError(null);
    setNotice("");
    try {
      await apiRequest(`/incidents/${selectedId}/recovery-plan/approve`, {
        method: "POST",
        body: JSON.stringify({ actor: "sre-operator" }),
      });
      setNotice("Recovery plan approved. Ready to execute in R5.");
      await loadData();
    } catch (err) {
      setError(normalizeApiError(err, "R4_APPROVAL"));
    } finally {
      setBusyAction("");
    }
  }

  async function handleRegeneratePlan() {
    if (!selectedId || busyAction) return;
    setBusyAction("regenerate");
    setError(null);
    setNotice("");
    try {
      await apiRequest(`/incidents/${selectedId}/recovery-plan`, {
        method: "POST",
        body: JSON.stringify({ force: true }),
      });
      setNotice("Fresh R4 recovery plan generated.");
      await loadData();
    } catch (err) {
      setError(normalizeApiError(err, "R4_PLANNING"));
    } finally {
      setBusyAction("");
    }
  }

  async function handleResumeIncident() {
    if (!selectedId || busyAction) return;
    setBusyAction("resume");
    setError(null);
    setNotice("");
    try {
      await apiRequest(`/incidents/${selectedId}/resume`, {
        method: "POST",
        body: JSON.stringify({ actor: "sre-operator", reason: "Resumed from R5 UI for remediation" }),
      });
      await apiRequest(`/incidents/${selectedId}/recovery-plan`, {
        method: "POST",
        body: JSON.stringify({ force: true }),
      });
      setNotice("Incident resumed to PLANNING and fresh R4 recovery plan generated.");
      await loadData();
    } catch (err) {
      setError(normalizeApiError(err, "R5_RESUME"));
    } finally {
      setBusyAction("");
    }
  }

  async function handleDemoReset() {
    if (busyAction) return;
    setBusyAction("reset");
    setError(null);
    setNotice("");
    setActionResult(null);
    try {
      const res = await apiRequest("/demo/reset", { method: "POST" });
      setNotice(
        `[DEMO ONLY] Reset ${res.reset_count} incident(s) to PLANNING with fresh PENDING plans and restored default cluster state (audit history preserved).`
      );
      await loadData();
    } catch (err) {
      setError(normalizeApiError(err, "DEMO_RESET"));
    } finally {
      setBusyAction("");
    }
  }

  return (
    <div className="space-y-6">
      <div className="sre-card flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center">
        <div>
          <label className="block text-[11px] font-medium text-[#94A3B8]">Select Incident</label>
          <select
            value={selectedId}
            onChange={(e) => {
              setSelectedId(e.target.value);
              setActionResult(null);
              setNotice("");
            }}
            className="mt-1 rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9] focus:border-[#36B8D8] focus:outline-none"
          >
            {incidents.map((item) => (
              <option key={item.id} value={item.id}>
                {item.incident_code} — {item.service_name || "unknown"} ({item.status})
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={handleDemoReset} disabled={loading || executing || Boolean(busyAction)}>
            <RotateCcw className="h-3.5 w-3.5" />
            {busyAction === "reset" ? "Resetting..." : "Reset Demo (Demo Only)"}
          </Button>
          <Button size="sm" variant="secondary" onClick={loadData} disabled={loading || executing || Boolean(busyAction)}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300 space-y-1">
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="rounded bg-rose-500/20 px-2 py-0.5 font-semibold text-rose-200">{error.code}</span>
            {error.stage && <span className="text-rose-400">Stage: {error.stage}</span>}
          </div>
          <p>{error.message}</p>
          {error.detail && (
            <pre className="mt-1 overflow-x-auto rounded bg-slate-950/60 p-2 font-mono text-[11px] text-rose-200">
              {JSON.stringify(error.detail, null, 2)}
            </pre>
          )}
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-4 py-2.5 text-xs text-cyan-200">
          {notice}
        </div>
      )}

      {loading ? (
        <Card><Loader label="Loading R5 execution console..." /></Card>
      ) : (
        <Card
          title="R5 — Remediation Execution"
          subtitle="Executes R4-approved actions or records approved workflow escalations"
          action={
            <div className="flex flex-wrap items-center gap-2">
              {isEscalatedStatus && (
                <Button size="sm" variant="secondary" onClick={handleResumeIncident} disabled={Boolean(busyAction)}>
                  <RotateCcw className="h-3.5 w-3.5" />
                  {busyAction === "resume" ? "Resuming..." : "Resume to Planning"}
                </Button>
              )}
              {isPending && !isEscalatedStatus && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleApprovePlan}
                  disabled={Boolean(busyAction) || plan?.actions?.safety_overall === "BLOCKED"}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {busyAction === "approve" ? "Approving..." : "Approve Plan"}
                </Button>
              )}
              {isEscalation ? (
                <Button size="sm" variant="secondary" onClick={handleExecute} disabled={!canSubmit || executing}>
                  <ShieldAlert className="h-3.5 w-3.5" />
                  {executing ? "Recording..." : "Record Human Escalation"}
                </Button>
              ) : (
                <Button size="sm" variant="primary" onClick={handleExecute} disabled={!canSubmit || executing}>
                  <Play className="h-3.5 w-3.5" />
                  {executing ? "Executing..." : "Execute Action"}
                </Button>
              )}
              {executionCompleted && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    navigate(`/recovery-verification?incidentId=${encodeURIComponent(selectedId)}`, {
                      state: { incidentId: selectedId },
                    })
                  }
                >
                  Continue to Recovery Verification
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          }
        >
          {!plan ? (
            <div className="space-y-2 text-xs text-slate-400">
              <p>No R4 recovery plan found for this incident.</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" onClick={handleRegeneratePlan} disabled={Boolean(busyAction)}>
                  Generate Recovery Plan
                </Button>
                <Link to="/recovery-planning" className="text-cyan-400 underline">
                  Go to Recovery Planning
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-2 text-xs text-slate-300">
              <div className="flex flex-wrap items-center gap-2">
                <span>Action: <span className="font-mono text-cyan-300">{rec?.action_name}</span></span>
                <Badge tone={isEscalation ? "warning" : "info"}>
                  {isEscalation ? "WORKFLOW_ACTION" : "CLUSTER_ACTION"}
                </Badge>
                <Badge tone={isApproved ? "success" : "warning"}>{plan.approval_state}</Badge>
                <Badge tone={plan.actions?.safety_overall === "PASS" ? "success" : "warning"}>
                  Safety: {plan.actions?.safety_overall}
                </Badge>
                {isPending && (
                  <Link to="/recovery-planning" className="text-cyan-400 underline ml-1">
                    Review in Recovery Planning
                  </Link>
                )}
              </div>
              <p>Target: <span className="font-mono">{rec?.target}</span></p>
              {rec?.reason && <p className="text-slate-400">Plan reason: {rec.reason}</p>}
              {isEscalation && !isEscalatedStatus && (
                <div className="flex flex-wrap items-center gap-2 text-amber-300">
                  <span>Workflow decision ({rec?.reason}). No simulated cluster mutation will occur.</span>
                  <Button size="sm" variant="ghost" onClick={handleRegeneratePlan} disabled={Boolean(busyAction)}>
                    Regenerate Plan
                  </Button>
                </div>
              )}
              {blockingReason && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-200">
                  {blockingReason}
                </div>
              )}
            </div>
          )}

          {actionResult?.status === "HUMAN_REVIEW_REQUIRED" && (
            <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
              Outcome: <span className="font-mono">{actionResult.status}</span> — Human review recorded; cluster state untouched.
            </div>
          )}

          {executionCompleted && (
            <div className="mt-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-100 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-emerald-300">
                    Cluster Action Executed — Incident Moved to VERIFYING
                  </p>
                  {executedOutcome && (
                    <div className="space-y-1">
                      <p className="mt-0.5 font-mono text-[11px] text-emerald-200">
                        target={executedOutcome.target} • {executedOutcome.before.kind}.{executedOutcome.before.field}:{" "}
                        <span className="text-rose-300">{String(executedOutcome.before.value)}</span> →{" "}
                        <span className="text-emerald-300 font-semibold">{String(executedOutcome.after.value)}</span>
                      </p>
                      {(executedOutcome.telemetry_before || executedOutcome.telemetry_after) && (
                        <p className="font-mono text-[11px] text-cyan-200">
                          Telemetry: SLI {executedOutcome.telemetry_before?.sli_percentage ?? "N/A"}% (p95={executedOutcome.telemetry_before?.latency_p95_ms ?? "N/A"}ms)
                          {" → "}SLI {executedOutcome.telemetry_after?.sli_percentage ?? "N/A"}% (p95={executedOutcome.telemetry_after?.latency_p95_ms ?? "N/A"}ms)
                          {executedOutcome.trace_id ? ` • trace=${executedOutcome.trace_id.slice(0, 12)}` : ""}
                        </p>
                      )}
                    </div>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() =>
                    navigate(`/recovery-verification?incidentId=${encodeURIComponent(selectedId)}`, {
                      state: { incidentId: selectedId },
                    })
                  }
                >
                  Continue to Recovery Verification
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}

          {actions.length > 0 && (
            <div className="mt-4 space-y-2 border-t border-slate-800/80 pt-3 text-xs">
              <p className="font-semibold text-slate-200">Execution &amp; Audit History</p>
              {actions.map((a) => (
                <div key={a.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2">
                  <div>
                    <span className="text-slate-200">{a.summary}</span>
                    {a.metadata?.before && a.metadata?.after && (
                      <p className="mt-0.5 font-mono text-[11px] text-cyan-300">
                        {a.metadata.target} ({a.metadata.before.field}): {String(a.metadata.before.value)} → {String(a.metadata.after.value)}
                      </p>
                    )}
                    <p className="mt-0.5 text-[10px] text-slate-400">
                      {new Date(a.created_at).toLocaleString()}
                    </p>
                  </div>
                  <Badge tone={a.event_type === "action_executed" ? "success" : a.event_type === "human_review_required" ? "warning" : a.event_type === "action_replayed" ? "info" : "neutral"}>
                    {a.event_type === "action_refused" ? "historical_refusal" : a.event_type}
                  </Badge>
                </div>
              ))}
            </div>
          )}

          {clusterState && (
            <div className="mt-4 border-t border-slate-800/80 pt-3 text-xs">
              <p className="font-semibold text-slate-200">Simulated Cluster State</p>
              <pre className="mt-1 overflow-x-auto rounded-lg bg-slate-900/60 p-2 font-mono text-[11px] text-slate-300">
                {JSON.stringify(clusterState, null, 2)}
              </pre>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
