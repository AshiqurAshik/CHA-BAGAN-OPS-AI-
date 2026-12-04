import React, { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, Play, RefreshCw, ShieldAlert } from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import { apiRequest } from "../utils/api";

export default function Remediation() {
  const navigate = useNavigate();
  const [incidents, setIncidents] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [plan, setPlan] = useState(null);
  const [actions, setActions] = useState([]);
  const [clusterState, setClusterState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState("");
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
          setError(err.message);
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
    setError("");
    try {
      const [incRes, planRes, actRes, clRes] = await Promise.all([
        apiRequest("/incidents").catch(() => null),
        apiRequest(`/incidents/${selectedId}/recovery-plan`).catch(() => null),
        apiRequest(`/incidents/${selectedId}/actions`).catch(() => []),
        apiRequest("/simulated-cluster/state").catch(() => null),
      ]);
      if (incRes) setIncidents(incRes);
      setPlan(planRes);
      setActions(actRes || []);
      setClusterState(clRes);
    } catch (err) {
      setError(err.message);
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
  const isApproved = plan?.approval_state === "APPROVED";
  const alreadyEscalated =
    isEscalation &&
    (selectedIncident?.status === "ESCALATED" ||
      actions.some((a) => a.event_type === "human_review_required"));
  const canSubmit = Boolean(plan && isApproved && !alreadyEscalated);
  const executionCompleted =
    !isEscalation &&
    (actionResult?.status === "succeeded" || selectedIncident?.status === "VERIFYING");

  async function handleExecute() {
    if (!selectedId || !plan || !canSubmit) return;
    setExecuting(true);
    setError("");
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
      setError(err.message);
    } finally {
      setExecuting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800/90 bg-[#0b1220] p-4 sm:flex-row sm:items-center">
        <div>
          <label className="block text-[11px] font-medium text-slate-400">Select Incident</label>
          <select
            value={selectedId}
            onChange={(e) => {
              setSelectedId(e.target.value);
              setActionResult(null);
            }}
            className="mt-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            {incidents.map((item) => (
              <option key={item.id} value={item.id}>
                {item.incident_code} — {item.service_name || "unknown"} ({item.status})
              </option>
            ))}
          </select>
        </div>

        <Button size="sm" variant="secondary" onClick={loadData} disabled={loading || executing}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <Card><Loader label="Loading R5 execution console..." /></Card>
      ) : (
        <Card
          title="R5 — Remediation Execution"
          subtitle="Executes R4-approved actions or records approved workflow escalations"
          action={
            <div className="flex items-center gap-2">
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
                  variant="secondary"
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
            <p className="text-xs text-slate-400">No R4 recovery plan found for this incident. Generate one in Recovery Planning first.</p>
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
              </div>
              <p>Target: <span className="font-mono">{rec?.target}</span></p>
              {isEscalation && (
                <p className="text-amber-300">
                  Workflow decision ({rec?.reason}). No simulated cluster mutation will occur.
                </p>
              )}
              {!isApproved && (
                <p className="text-amber-300">
                  Approval required: R4 plan approval_state is <span className="font-mono">{plan.approval_state}</span> (approve in Recovery Planning first).
                </p>
              )}
            </div>
          )}

          {actionResult && (
            <div
              className={`mt-3 rounded-lg border p-3 text-xs ${
                actionResult.status === "HUMAN_REVIEW_REQUIRED"
                  ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
                  : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
              }`}
            >
              Outcome: <span className="font-mono">{actionResult.status}</span>
              {actionResult.status === "HUMAN_REVIEW_REQUIRED"
                ? " — Human review recorded; cluster state untouched."
                : " — Proceed to R6 Recovery Verification to confirm service recovery."}
            </div>
          )}

          {actions.length > 0 && (
            <div className="mt-4 space-y-2 border-t border-slate-800/80 pt-3 text-xs">
              <p className="font-semibold text-slate-200">Execution &amp; Audit History</p>
              {actions.map((a) => (
                <div key={a.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2">
                  <div>
                    <span className="text-slate-200">{a.summary}</span>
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
