import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Play,
  RefreshCw,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import { apiRequest } from "../utils/api";

export default function IncidentRecovery() {
  const [incidents, setIncidents] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [plan, setPlan] = useState(null);
  const [actions, setActions] = useState([]);
  const [clusterState, setClusterState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState("");
  const [actionResult, setActionResult] = useState(null);
  const [rationale, setRationale] = useState("");
  const [r6Message, setR6Message] = useState("");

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
    setR6Message("");
    try {
      const [planRes, actRes, clRes] = await Promise.all([
        apiRequest(`/incidents/${selectedId}/recovery-plan`).catch(() => null),
        apiRequest(`/incidents/${selectedId}/actions`).catch(() => []),
        apiRequest("/simulated-cluster/state").catch(() => null),
      ]);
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
  const canExecute = plan?.approval_state === "APPROVED";

  async function handleExecute() {
    if (!selectedId || !plan || !canExecute) return;
    setExecuting(true);
    setError("");
    setActionResult(null);
    try {
      const rec = plan.actions?.recommended;
      const res = await apiRequest(`/incidents/${selectedId}/actions`, {
        method: "POST",
        body: JSON.stringify({
          plan_id: plan.id,
          action_id: `act-${plan.ladder_level}`,
          action: "roll_back",
          target: rec?.target || "payments-pool",
          actor: "sre-operator",
          idempotency_key: `idem-${plan.id}-${Date.now()}`,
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

  async function handleRunVerification() {
    setR6Message("");
    try {
      await apiRequest(`/incidents/${selectedId}/verification`, { method: "POST" });
      await loadData();
    } catch (err) {
      setR6Message(`Verification endpoint unavailable or failed: ${err.message}`);
    }
  }

  async function handleCloseIncident() {
    setR6Message("");
    try {
      await apiRequest(`/incidents/${selectedId}/closure`, {
        method: "POST",
        body: JSON.stringify({ rationale }),
      });
      setRationale("");
      await loadData();
    } catch (err) {
      setR6Message(`Closure endpoint unavailable or failed: ${err.message}`);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header & Incident Selector */}
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800/90 bg-[#0b1220] p-4 sm:flex-row sm:items-center">
        <div>
          <label className="block text-[11px] font-medium text-slate-400">Select Incident</label>
          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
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

      {/* Progress Tracker */}
      <div className="grid gap-3 sm:grid-cols-4 text-xs">
        <div className="rounded-lg border border-slate-800 bg-[#0b1220] p-3">
          <span className="text-slate-400">1. R4 Plan</span>
          <p className="mt-1 font-semibold text-slate-100">{plan?.approval_state || "NONE"}</p>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#0b1220] p-3">
          <span className="text-slate-400">2. R5 Execution</span>
          <p className="mt-1 font-semibold text-slate-100">{actions.length > 0 ? actions[0].event_type : "PENDING"}</p>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#0b1220] p-3">
          <span className="text-slate-400">3. R6 Verification</span>
          <p className="mt-1 font-semibold text-slate-100">{selectedIncident?.status === "VERIFYING" ? "READY" : selectedIncident?.status || "PENDING"}</p>
        </div>
        <div className="rounded-lg border border-slate-800 bg-[#0b1220] p-3">
          <span className="text-slate-400">4. Human Closure</span>
          <p className="mt-1 font-semibold text-slate-100">{selectedIncident?.status === "RESOLVED" ? "RESOLVED" : "OPEN"}</p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <Card><Loader label="Loading R5 execution & R6 verification state..." /></Card>
      ) : (
        <>
          {/* Stage 1 — R5: Remediation Execution */}
          <Card
            title="R5 — Remediation Execution"
            subtitle="Executes only R4-approved actions against the simulated cluster"
            action={
              <Button
                size="sm"
                variant="primary"
                onClick={handleExecute}
                disabled={!canExecute || executing}
              >
                <Play className="h-3.5 w-3.5" />
                {executing ? "Executing..." : "Execute Action"}
              </Button>
            }
          >
            {!plan ? (
              <p className="text-xs text-slate-400">No R4 recovery plan found for this incident.</p>
            ) : !canExecute ? (
              <p className="text-xs text-amber-300">
                Execution unavailable: R4 plan approval_state is <span className="font-mono">{plan.approval_state}</span> (must be APPROVED).
              </p>
            ) : (
              <div className="space-y-2 text-xs text-slate-300">
                <p>Approved Action: <span className="font-mono text-cyan-300">{plan.actions?.recommended?.action_name}</span></p>
                <p>Target: <span className="font-mono">{plan.actions?.recommended?.target}</span></p>
              </div>
            )}

            {actionResult && (
              <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
                Execution status: <span className="font-mono">{actionResult.status}</span> (Execution success does not mean recovery succeeded — run R6 verification next.)
              </div>
            )}

            {actions.length > 0 && (
              <div className="mt-4 space-y-2 border-t border-slate-800/80 pt-3 text-xs">
                <p className="font-semibold text-slate-200">Execution History</p>
                {actions.map((a) => (
                  <div key={a.id} className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/40 px-3 py-2">
                    <span className="text-slate-200">{a.summary}</span>
                    <Badge tone={a.event_type === "action_executed" ? "success" : a.event_type === "action_replayed" ? "info" : "critical"}>
                      {a.event_type}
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

          {/* Stage 2 — R6: Recovery Verification & Human Closure */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card
              title="R6 — Recovery Verification"
              subtitle="Evaluates post-action telemetry against SLO objective"
              action={
                <Button size="sm" variant="secondary" onClick={handleRunVerification}>
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Run Verification
                </Button>
              }
            >
              <p className="text-xs text-slate-400">
                Current Incident Status: <span className="font-mono text-slate-200">{selectedIncident?.status}</span>
              </p>
              {r6Message && <p className="mt-2 text-xs text-amber-300">{r6Message}</p>}
            </Card>

            <Card
              title="Human Incident Closure"
              subtitle="Allowed only when status is VERIFYING and recovery is verified"
            >
              <div className="space-y-3 text-xs">
                <textarea
                  rows={2}
                  placeholder="Human closure rationale..."
                  value={rationale}
                  onChange={(e) => setRationale(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                />
                <Button
                  size="sm"
                  variant="primary"
                  onClick={handleCloseIncident}
                  disabled={selectedIncident?.status !== "VERIFYING" || !rationale.trim()}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Close Incident
                </Button>
              </div>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
