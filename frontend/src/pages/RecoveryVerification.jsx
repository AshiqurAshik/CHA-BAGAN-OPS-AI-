import React, { useCallback, useEffect, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { CheckCircle2, RefreshCw, ShieldCheck, X } from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import { apiRequest, normalizeApiError } from "../utils/api";

const TABS = [
  { id: "control", label: "Verification Control" },
  { id: "compare", label: "Before vs After" },
  { id: "evidence", label: "Evidence" },
  { id: "history", label: "Verification History" },
];

export default function RecoveryVerification() {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const initialId = searchParams.get("incidentId") || location.state?.incidentId || "";

  const [incidents, setIncidents] = useState([]);
  const [selectedId, setSelectedId] = useState(initialId);
  const [verState, setVerState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [simNotice, setSimNotice] = useState("");
  const [closing, setClosing] = useState(false);
  const [activeTab, setActiveTab] = useState("control");
  const [showModal, setShowModal] = useState(false);
  const [rationale, setRationale] = useState("");
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;
    apiRequest("/incidents")
      .then((list) => {
        if (!active) return;
        setIncidents(list);
        if (!selectedId && list.length > 0) {
          setSelectedId(list[0].id);
        } else if (list.length === 0) {
          setLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          setError(normalizeApiError(err, "R6_INCIDENTS"));
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  const loadVerification = useCallback(async () => {
    if (!selectedId) return;
    setLoading(true);
    setError(null);
    try {
      const [res, incRes] = await Promise.all([
        apiRequest(`/incidents/${selectedId}/verification`),
        apiRequest("/incidents"),
      ]);
      setVerState(res);
      if (incRes) setIncidents(incRes);
    } catch (err) {
      setError(normalizeApiError(err, "R6_VERIFICATION"));
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    loadVerification();
  }, [loadVerification]);

  async function handleRunVerification() {
    if (!selectedId || verifying) return;
    setVerifying(true);
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedId}/verification`, { method: "POST" });
      await loadVerification();
    } catch (err) {
      setError(normalizeApiError(err, "R6_VERIFICATION"));
    } finally {
      setVerifying(false);
    }
  }

  async function handleSimulateTelemetry(health) {
    if (!selectedId || simulating) return;
    setSimulating(true);
    setError(null);
    setSimNotice("");
    try {
      const sim = await apiRequest(`/incidents/${selectedId}/verification/simulate-telemetry`, {
        method: "POST",
        body: JSON.stringify({ health, count: 50 }),
      });
      setSimNotice(
        `Simulated telemetry inserted (${sim.inserted_count} ${sim.health} observations in scenario '${sim.scenario_id}').`
      );
      await loadVerification();
    } catch (err) {
      setError(normalizeApiError(err, "R6_SIMULATED_TELEMETRY"));
    } finally {
      setSimulating(false);
    }
  }

  async function handleConfirmClose() {
    if (!selectedId || closing || !rationale.trim()) return;
    setClosing(true);
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedId}/closure`, {
        method: "POST",
        body: JSON.stringify({ rationale }),
      });
      setShowModal(false);
      setRationale("");
      await loadVerification();
    } catch (err) {
      setError(normalizeApiError(err, "R6_CLOSURE"));
    } finally {
      setClosing(false);
    }
  }

  const inc = verState?.incident;
  const exec = verState?.execution_summary;
  const latest = verState?.latest_verification;
  const history = verState?.verification_history || [];
  const closure = verState?.closure_record;

  return (
    <div className="space-y-6">
      {/* Header & Incident Selector */}
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-[#293B55] bg-[#172437] p-4 sm:flex-row sm:items-center">
        <div>
          <h2 className="text-base font-semibold text-[#F1F5F9]">
            R6 — Recovery Verification &amp; Incident Closure
          </h2>
          <p className="text-xs text-[#94A3B8]">
            Verify actual service recovery using fresh telemetry before closing the incident.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            className="rounded-lg border border-[#293B55] bg-[#0B1220] px-3 py-1.5 text-sm text-[#F1F5F9] focus:border-[#1683F8] focus:outline-none"
          >
            {incidents.map((item) => (
              <option key={item.id} value={item.id}>
                {item.incident_code} — {item.service_name || "unknown"} ({item.status})
              </option>
            ))}
          </select>

          <Button size="sm" variant="secondary" onClick={loadVerification} disabled={loading || verifying}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh Telemetry
          </Button>
        </div>
      </div>

      {/* Stepper */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#293B55] bg-[#172437] px-4 py-2.5 text-xs font-mono text-[#94A3B8]">
        <span>R1</span> → <span>R2</span> → <span>R3</span> → <span>R4</span> →{" "}
        <span className={exec ? "text-[#10B981]" : ""}>R5</span> →{" "}
        <span className={latest?.decision === "RECOVERED" ? "text-[#10B981]" : "text-[#1683F8]"}>R6</span> →{" "}
        <span className={inc?.status === "RESOLVED" ? "text-[#10B981]" : ""}>CLOSE</span>
      </div>

      {error && (
        <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-4 py-3 text-sm text-rose-300 space-y-1">
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="rounded bg-[#EF4444]/20 px-2 py-0.5 font-semibold text-rose-200">{error.code}</span>
            {error.stage && <span className="text-rose-400">Stage: {error.stage}</span>}
          </div>
          <p>{error.message}</p>
        </div>
      )}

      {simNotice && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
          <span className="font-mono font-semibold">[SIMULATED TELEMETRY]</span> {simNotice}
        </div>
      )}

      {loading ? (
        <Card><Loader label="Loading R6 verification state..." /></Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-3">
          {/* LEFT COLUMN */}
          <div className="space-y-6">
            <Card title="Execution Summary (R5)" subtitle="Read-only preceding execution">
              {!exec ? (
                <p className="text-xs text-[#94A3B8]">No R5 execution found for this incident.</p>
              ) : (
                <div className="space-y-1.5 text-xs text-[#94A3B8]">
                  <p>Execution ID: <span className="font-mono text-[#F1F5F9]">{exec.metadata?.execution_id || exec.id}</span></p>
                  <p>Incident: <span className="font-mono text-[#F1F5F9]">{inc?.incident_code}</span></p>
                  <p>Action: <span className="font-mono text-[#1683F8]">{exec.metadata?.action || exec.summary}</span></p>
                  <p>Target: <span className="font-mono text-[#F1F5F9]">{exec.metadata?.target || "N/A"}</span></p>
                  <p>Actor: <span className="font-mono text-[#F1F5F9]">{exec.actor}</span></p>
                  <p>Time: <span className="font-mono text-[#F1F5F9]">{new Date(exec.created_at).toLocaleString()}</span></p>
                </div>
              )}
            </Card>

            <Card title="Recovery Checks" subtitle="Deterministic backend checks">
              {!latest?.checks?.length ? (
                <p className="text-xs text-[#94A3B8]">Run verification to evaluate recovery checks.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {latest.checks.map((c) => (
                    <div key={c.name} className="flex items-center justify-between rounded-lg border border-[#293B55] bg-[#0B1220] px-3 py-2">
                      <span className="text-[#F1F5F9]">{c.name}</span>
                      <Badge tone={c.status === "PASS" ? "success" : c.status === "FAIL" ? "critical" : "neutral"}>
                        {c.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>

          {/* CENTER COLUMN */}
          <div className="space-y-6">
            <Card
              title="Verification Workspace"
              action={
                <Button size="sm" variant="primary" onClick={handleRunVerification} disabled={verifying || !verState?.r6_eligible}>
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {verifying ? "Evaluating..." : "Run Recovery Verification"}
                </Button>
              }
            >
              <div className="mb-4 flex flex-wrap gap-2 border-b border-[#293B55] pb-3">
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setActiveTab(t.id)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                      activeTab === t.id
                        ? "bg-[#1683F8]/20 text-[#1683F8] border border-[#1683F8]/40"
                        : "text-[#94A3B8] hover:text-[#F1F5F9]"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {activeTab === "control" && (
                <div className="space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[#94A3B8]">Incident Status</span>
                    <Badge tone="info">{inc?.status}</Badge>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#94A3B8]">Resolved Scenario</span>
                    <span className="font-mono text-[#F1F5F9]">{verState?.resolved_scenario || "LIVE"}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#94A3B8]">R6 Eligible</span>
                    <Badge tone={verState?.r6_eligible ? "success" : "warning"}>
                      {verState?.r6_eligible ? "YES" : "NO"}
                    </Badge>
                  </div>
                  {verState?.r6_eligible && (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
                      <p className="text-[11px] font-medium text-amber-200">
                        Demo Helper — Simulated Post-Action Telemetry Generator
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => handleSimulateTelemetry("healthy")}
                          disabled={simulating || verifying}
                        >
                          {simulating ? "Generating..." : "Simulate Healthy Telemetry"}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => handleSimulateTelemetry("degraded")}
                          disabled={simulating || verifying}
                        >
                          {simulating ? "Generating..." : "Simulate Degraded Telemetry"}
                        </Button>
                      </div>
                    </div>
                  )}
                  {latest && (
                    <div className="rounded-lg border border-[#293B55] bg-[#0B1220] p-3 space-y-1">
                      <p className="font-semibold text-[#F1F5F9]">Decision: {latest.decision}</p>
                      <p className="text-[#94A3B8]">{latest.reason}</p>
                      <p className="font-mono text-[11px] text-[#94A3B8]">
                        cause_removed: {String(latest.cause_removed)} • symptom_resolved: {String(latest.symptom_resolved)}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {activeTab === "compare" && (
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between"><span className="text-[#94A3B8]">SLO Objective</span><span className="font-mono text-[#F1F5F9]">{latest?.slo_objective ?? "N/A"}%</span></div>
                  <div className="flex justify-between"><span className="text-[#94A3B8]">SLI Before</span><span className="font-mono text-[#F1F5F9]">{latest?.sli_before ?? "INSUFFICIENT DATA"}</span></div>
                  <div className="flex justify-between"><span className="text-[#94A3B8]">SLI After</span><span className="font-mono text-[#10B981]">{latest?.sli_after !== null && latest?.sli_after !== undefined ? `${latest.sli_after}%` : "INSUFFICIENT DATA"}</span></div>
                  <div className="flex justify-between"><span className="text-[#94A3B8]">Error Rate After</span><span className="font-mono text-[#F1F5F9]">{latest?.error_rate_after !== null && latest?.error_rate_after !== undefined ? `${latest.error_rate_after}%` : "INSUFFICIENT DATA"}</span></div>
                </div>
              )}

              {activeTab === "evidence" && (
                <p className="text-xs text-[#94A3B8]">
                  Hold period: <span className="font-mono text-[#F1F5F9]">{latest?.hold_period ?? 300}s</span> • Execution ref: <span className="font-mono text-[#F1F5F9]">{latest?.execution_id || "N/A"}</span>
                </p>
              )}

              {activeTab === "history" && (
                <div className="space-y-2 text-xs">
                  {history.length === 0 ? (
                    <p className="text-[#94A3B8]">No verification attempts recorded yet.</p>
                  ) : (
                    history.map((h) => (
                      <div key={h.id} className="rounded-lg border border-[#293B55] bg-[#0B1220] p-2.5">
                        <div className="flex justify-between">
                          <span className="font-mono text-[#F1F5F9]">Attempt #{h.attempt_number}: {h.decision}</span>
                          <span className="text-[#94A3B8]">{new Date(h.created_at).toLocaleTimeString()}</span>
                        </div>
                        <p className="mt-1 text-[#94A3B8]">{h.reason}</p>
                      </div>
                    ))
                  )}
                </div>
              )}
            </Card>
          </div>

          {/* RIGHT COLUMN */}
          <div className="space-y-6">
            <Card title="Verification Summary">
              <div className="space-y-2 text-xs">
                <div className="flex justify-between"><span className="text-[#94A3B8]">Latest Decision</span><Badge tone={latest?.decision === "RECOVERED" ? "success" : "warning"}>{latest?.decision || "PENDING"}</Badge></div>
                <div className="flex justify-between"><span className="text-[#94A3B8]">Attempts Consumed</span><span className="font-mono text-[#F1F5F9]">{verState?.attempts_consumed ?? history.length} / {verState?.max_attempts ?? 2}</span></div>
                <div className="flex justify-between"><span className="text-[#94A3B8]">Verified At</span><span className="font-mono text-[#F1F5F9]">{latest?.verified_at ? new Date(latest.verified_at).toLocaleTimeString() : "N/A"}</span></div>
              </div>
            </Card>

            <Card
              title="Incident Closure"
              subtitle={verState?.closure_eligible ? "Recovery conditions passed. Incident closure is available." : "Incident remains open. Recovery has not yet been proven."}
            >
              {inc?.status === "RESOLVED" && closure ? (
                <div className="space-y-1.5 text-xs text-[#10B981]">
                  <p className="font-semibold">Status: RESOLVED</p>
                  <p className="text-[#94A3B8]">Closed By: <span className="font-mono text-[#F1F5F9]">{closure.closed_by}</span></p>
                  <p className="text-[#94A3B8]">Closed At: <span className="font-mono text-[#F1F5F9]">{new Date(closure.closed_at).toLocaleString()}</span></p>
                  <p className="text-[#94A3B8]">Budget Consumed / Remaining: <span className="font-mono text-[#F1F5F9]">{closure.error_budget_consumed} / {closure.error_budget_remaining}</span></p>
                  <p className="text-[#94A3B8]">Rationale: {closure.rationale}</p>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!verState?.closure_eligible}
                  onClick={() => setShowModal(true)}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Close Incident
                </Button>
              )}
            </Card>
          </div>
        </div>
      )}

      {/* Human Closure Confirmation Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#293B55] bg-[#172437] p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#F1F5F9]">Confirm Incident Closure</h3>
              <button type="button" onClick={() => setShowModal(false)} className="text-[#94A3B8] hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2 text-xs text-[#94A3B8]">
              Verification passed ({latest?.decision}). Provide a human closure rationale to mark {inc?.incident_code} as RESOLVED.
            </p>
            <textarea
              rows={3}
              value={rationale}
              onChange={(e) => setRationale(e.target.value)}
              placeholder="Closure rationale..."
              className="mt-3 w-full rounded-lg border border-[#293B55] bg-[#0B1220] px-3 py-2 text-xs text-[#F1F5F9] focus:border-[#1683F8] focus:outline-none"
            />
            <div className="mt-4 flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => setShowModal(false)}>Cancel</Button>
              <Button size="sm" variant="primary" onClick={handleConfirmClose} disabled={closing || !rationale.trim()}>
                {closing ? "Closing..." : "Confirm Close"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
