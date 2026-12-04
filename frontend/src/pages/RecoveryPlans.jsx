import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ClipboardList, RefreshCw, RotateCcw, ShieldAlert } from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import { apiRequest, normalizeApiError } from "../utils/api";

export default function RecoveryPlans() {
  const [incidents, setIncidents] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState(null);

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
          setError(normalizeApiError(err, "R4_INCIDENTS"));
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const loadPlan = useCallback(async () => {
    if (!selectedId) return;
    setLoading(true);
    setError(null);
    try {
      const [res, incList] = await Promise.all([
        apiRequest(`/incidents/${selectedId}/recovery-plan`),
        apiRequest("/incidents"),
      ]);
      setPlan(res);
      if (incList) setIncidents(incList);
    } catch (err) {
      setError(normalizeApiError(err, "R4_PLANNING"));
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    loadPlan();
  }, [loadPlan]);

  async function handleGenerate(force = false) {
    if (!selectedId) return;
    setGenerating(true);
    setError(null);
    try {
      const res = await apiRequest(`/incidents/${selectedId}/recovery-plan`, {
        method: "POST",
        body: JSON.stringify({ force }),
      });
      setPlan(res);
      const incList = await apiRequest("/incidents");
      if (incList) setIncidents(incList);
    } catch (err) {
      setError(normalizeApiError(err, "R4_PLANNING"));
    } finally {
      setGenerating(false);
    }
  }

  async function handleResumeAndRegenerate() {
    if (!selectedId) return;
    setResuming(true);
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedId}/resume`, {
        method: "POST",
        body: JSON.stringify({ actor: "sre-operator", reason: "Resumed in Recovery Planning" }),
      });
      const res = await apiRequest(`/incidents/${selectedId}/recovery-plan`, {
        method: "POST",
        body: JSON.stringify({ force: true }),
      });
      setPlan(res);
      const incList = await apiRequest("/incidents");
      if (incList) setIncidents(incList);
    } catch (err) {
      setError(normalizeApiError(err, "R4_RESUME"));
    } finally {
      setResuming(false);
    }
  }

  async function handleDecision(action) {
    if (!selectedId) return;
    setError(null);
    try {
      const res = await apiRequest(`/incidents/${selectedId}/recovery-plan/${action}`, {
        method: "POST",
        body: JSON.stringify({ actor: "sre-operator" }),
      });
      setPlan(res);
    } catch (err) {
      setError(normalizeApiError(err, "R4_APPROVAL"));
    }
  }

  const selectedIncident = incidents.find((i) => i.id === selectedId) || null;
  const rec = plan?.actions?.recommended;
  const gates = plan?.actions?.safety_gates || [];
  const ladder = plan?.actions?.ladder || [];
  const isHumanEscalation =
    rec?.action_type === "WORKFLOW_ACTION" || rec?.action_name === "Escalate to Human";
  const escalationReason = plan?.actions?.escalation_reason || rec?.reason;

  return (
    <div className="space-y-6">
      <div className="sre-card flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center">
        <div>
          <label className="block text-[11px] font-medium text-[#94A3B8]">Select Incident</label>
          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            className="mt-1 rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9] focus:border-[#36B8D8] focus:outline-none"
          >
            {incidents.map((item) => (
              <option key={item.id} value={item.id}>
                {item.incident_code} — {item.service_name || "unknown"} ({item.severity} · {item.status})
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={loadPlan} disabled={loading || generating || resuming}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          {selectedIncident?.status === "ESCALATED" && (
            <Button size="sm" variant="secondary" onClick={handleResumeAndRegenerate} disabled={loading || generating || resuming}>
              <RotateCcw className="h-3.5 w-3.5" />
              {resuming ? "Resuming..." : "Resume to Planning"}
            </Button>
          )}
          {plan ? (
            <Button size="sm" variant="primary" onClick={() => handleGenerate(true)} disabled={loading || generating || resuming || !selectedId}>
              <ClipboardList className="h-3.5 w-3.5" />
              {generating ? "Regenerating..." : "Regenerate Plan"}
            </Button>
          ) : (
            <Button size="sm" variant="primary" onClick={() => handleGenerate(false)} disabled={loading || generating || resuming || !selectedId}>
              <ClipboardList className="h-3.5 w-3.5" />
              {generating ? "Generating..." : "Generate Recovery Plan"}
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300 space-y-1">
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="rounded bg-rose-500/20 px-2 py-0.5 font-semibold text-rose-200">{error.code}</span>
            {error.stage && <span className="text-rose-400">Stage: {error.stage}</span>}
          </div>
          <p>{error.message}</p>
        </div>
      )}

      {loading ? (
        <Card><Loader label="Loading recovery plan..." /></Card>
      ) : !plan ? (
        <Card title="No Recovery Plan" subtitle="Generate a plan from R2/R3 results">
          <p className="text-xs text-slate-400">Click "Generate Recovery Plan" to classify safety gates and recommend the least-invasive recovery action.</p>
        </Card>
      ) : (
        <>
          {isHumanEscalation && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 space-y-1">
              <p className="font-semibold text-amber-300">Why "Escalate to Human" Was Chosen</p>
              <p>{escalationReason}</p>
            </div>
          )}

          {plan.actions?.telemetry_context && (
            <Card
              title="Live Telemetry &amp; Latency Context"
              subtitle={`Measured at plan generation (${plan.actions.telemetry_context.scenario_id} • ${plan.actions.telemetry_context.source})`}
              action={
                <Badge
                  tone={
                    plan.actions.telemetry_context.impact_dimension === "BOTH"
                      ? "critical"
                      : plan.actions.telemetry_context.impact_dimension === "LATENCY" ||
                        plan.actions.telemetry_context.impact_dimension === "AVAILABILITY"
                      ? "warning"
                      : "success"
                  }
                >
                  Impact: {plan.actions.telemetry_context.impact_dimension}
                </Badge>
              }
            >
              <div className="grid gap-3 text-xs sm:grid-cols-4">
                <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                  <span className="text-[#94A3B8]">Availability SLI</span>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-[#F1F5F9]">
                    {plan.actions.telemetry_context.sli_percentage != null
                      ? `${plan.actions.telemetry_context.sli_percentage}%`
                      : "NO_DATA"}
                  </p>
                </div>
                <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                  <span className="text-[#94A3B8]">Error Rate</span>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-[#F16D78]">
                    {plan.actions.telemetry_context.error_rate_percentage != null
                      ? `${plan.actions.telemetry_context.error_rate_percentage}%`
                      : "NO_DATA"}
                  </p>
                </div>
                <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                  <span className="text-[#94A3B8]">Latency p50 / p95</span>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-[#F1F5F9]">
                    {plan.actions.telemetry_context.latency_p95_ms != null
                      ? `${plan.actions.telemetry_context.latency_p50_ms ?? "N/A"} / ${plan.actions.telemetry_context.latency_p95_ms} ms`
                      : "NO_DATA"}
                  </p>
                </div>
                <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                  <span className="text-[#94A3B8]">Latency p99</span>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-[#F4B95F]">
                    {plan.actions.telemetry_context.latency_p99_ms != null
                      ? `${plan.actions.telemetry_context.latency_p99_ms} ms`
                      : "NO_DATA"}
                  </p>
                </div>
              </div>
            </Card>
          )}

          {/* Classification Cards */}
          <div className="grid gap-4 sm:grid-cols-3">
            <Card title="Idempotency">
              <Badge tone={plan.idempotency_class === "IDEMPOTENT" ? "success" : "warning"}>
                {plan.idempotency_class}
              </Badge>
            </Card>
            <Card title="Reversibility">
              <Badge tone={plan.reversibility_class === "REVERSIBLE" ? "success" : "warning"}>
                {plan.reversibility_class}
              </Badge>
            </Card>
            <Card title="Blast Radius">
              <Badge tone={plan.blast_radius?.level === "LOW" ? "success" : "critical"}>
                {plan.blast_radius?.level || "UNKNOWN"}
              </Badge>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            {/* 7-Level Recovery Ladder */}
            <Card title="Recovery Ladder" subtitle="Least-invasive suitable action">
              <div className="space-y-2 text-xs">
                {ladder.map((step) => {
                  const active = step.level === plan.ladder_level;
                  return (
                    <div
                      key={step.level}
                      className={`flex items-center justify-between rounded-lg border px-3 py-2 ${
                        active
                          ? "border-cyan-500/40 bg-cyan-500/10 text-cyan-200"
                          : "border-slate-800 bg-slate-900/40 text-slate-400"
                      }`}
                    >
                      <span>Level {step.level}: {step.name}</span>
                      {active && <Badge tone="info">Recommended</Badge>}
                    </div>
                  );
                })}
              </div>
            </Card>

            {/* Safety Gate Panel */}
            <Card
              title="Safety Gate Panel"
              subtitle="Deterministic backend safety checks"
              action={
                <Badge tone={plan.actions?.safety_overall === "PASS" ? "success" : plan.actions?.safety_overall === "BLOCKED" ? "critical" : "warning"}>
                  {plan.actions?.safety_overall}
                </Badge>
              }
            >
              <div className="space-y-2 text-xs">
                {gates.map((g) => (
                  <div key={g.gate} className="flex items-start justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/40 p-2.5">
                    <div>
                      <p className="font-semibold text-slate-200">{g.gate}</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">{g.reason}</p>
                    </div>
                    <Badge tone={g.status === "PASS" ? "success" : g.status === "BLOCKED" ? "critical" : "warning"}>
                      {g.status}
                    </Badge>
                  </div>
                ))}
              </div>
            </Card>
          </div>

          {/* Action Details & Human Approval */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card
              title={`Recommended Action: ${rec?.action_name}`}
              subtitle={`Target: ${rec?.target}`}
              action={
                <Badge tone={isHumanEscalation ? "warning" : "info"}>
                  {rec?.action_type || (isHumanEscalation ? "WORKFLOW_ACTION" : "CLUSTER_ACTION")}
                </Badge>
              }
            >
              <div className="space-y-2 text-xs text-slate-300">
                <p><span className="text-slate-400">Reason:</span> {rec?.reason}</p>
                <p><span className="text-slate-400">Expected Outcome:</span> {rec?.expected_outcome}</p>
                <p><span className="text-slate-400">Undo Procedure:</span> {rec?.undo_procedure}</p>
              </div>
            </Card>

            <Card
              title="Human Approval"
              subtitle={plan.requires_approval ? "Approval required before R5 execution" : "Eligible for automatic progression"}
              action={<Badge tone={plan.approval_state === "APPROVED" ? "success" : plan.approval_state === "REJECTED" ? "critical" : "warning"}>{plan.approval_state}</Badge>}
            >
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" onClick={() => handleDecision("approve")} disabled={plan.actions?.safety_overall === "BLOCKED"}>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Approve
                </Button>
                <Button size="sm" variant="danger" onClick={() => handleDecision("reject")}>
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Reject
                </Button>
              </div>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
