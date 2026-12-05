import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ClipboardList,
  GitMerge,
  History,
  Play,
  RotateCcw,
  ShieldCheck,
  Wrench,
  XCircle,
} from "lucide-react";
import WorkspaceContextBar from "../components/common/WorkspaceContextBar";
import { usePlatform } from "../context/PlatformContext";
import { apiRequest } from "../utils/api";

const TABS = [
  { id: "ladder", label: "Recovery Overview & Ladder", icon: ClipboardList },
  { id: "execution", label: "Approval & Execution Monitor", icon: Wrench },
  { id: "git-saga", label: "Git Remediation Saga", icon: GitMerge },
  { id: "history", label: "Execution History", icon: History },
];

const LADDER_LEVELS = [
  { level: 1, name: "Retry", desc: "Bounded retry with backoff for transient faults" },
  { level: 2, name: "Refresh", desc: "Refresh stale config, caches, or connection pools" },
  { level: 3, name: "Circuit-break", desc: "Isolate degraded downstream dependency" },
  { level: 4, name: "Fall back", desc: "Switch to degraded/safe fallback path" },
  { level: 5, name: "Roll back", desc: "Revert faulty automated config/deployment revision" },
  { level: 6, name: "Quarantine", desc: "Drain or isolate unhealthy instance/canary" },
  { level: 7, name: "Escalate", desc: "Page on-call SRE; never loop infinitely" },
];

export default function RecoveryCenter() {
  const { selectedIncidentId } = usePlatform();
  const [tab, setTab] = useState("ladder");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [banner, setBanner] = useState(null);

  const [plan, setPlan] = useState(null);
  const [actions, setActions] = useState([]);
  const [saga, setSaga] = useState(null);
  const [execResult, setExecResult] = useState(null);

  const loadData = useCallback(async () => {
    if (!selectedIncidentId) return;
    setLoading(true);
    setError(null);
    try {
      const [planRes, actRes, sagaRes] = await Promise.allSettled([
        apiRequest(`/incidents/${selectedIncidentId}/recovery-plan`),
        apiRequest(`/incidents/${selectedIncidentId}/actions`),
        apiRequest(`/incidents/${selectedIncidentId}/git-saga`),
      ]);
      if (planRes.status === "fulfilled") setPlan(planRes.value?.plan || planRes.value);
      if (actRes.status === "fulfilled") {
        setActions(Array.isArray(actRes.value) ? actRes.value : actRes.value?.actions || []);
      }
      if (sagaRes.status === "fulfilled") setSaga(sagaRes.value?.saga || sagaRes.value);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [selectedIncidentId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleGeneratePlan = async () => {
    if (!selectedIncidentId) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedIncidentId}/recovery-plan`, {
        method: "POST",
        body: JSON.stringify({ force: true }),
      });
      setBanner("Recovery plan generated from R4 safety ladder.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleDecision = async (decision) => {
    if (!selectedIncidentId) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedIncidentId}/recovery-plan/${decision}`, {
        method: "POST",
        body: JSON.stringify({ actor: "demo-operator", reason: `Operator ${decision}d plan` }),
      });
      setBanner(`Recovery plan ${decision}d.`);
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteRecovery = async () => {
    if (!selectedIncidentId || !plan) return;
    setBusy(true);
    setError(null);
    try {
      const rec = plan?.actions?.recommended || {};
      const res = await apiRequest(`/incidents/${selectedIncidentId}/actions`, {
        method: "POST",
        body: JSON.stringify({
          plan_id: plan.id,
          action_id: `act-${plan.ladder_level || 5}`,
          action: rec.action || "roll_back",
          target: rec.target || "service",
          actor: "demo-operator",
          idempotency_key: `rc-${plan.id}`,
        }),
      });
      setExecResult(res);
      setBanner("Guarded recovery execution completed and recorded in audit trail.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleSagaAction = async (endpoint, body = {}) => {
    if (!selectedIncidentId) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(endpoint, { method: "POST", body: JSON.stringify({ actor: "demo-operator", ...body }) });
      setBanner("Git remediation saga updated.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const rec = plan?.actions?.recommended || {};
  const activeLevel = Number(plan?.ladder_level || 0);
  const canExecute =
    plan &&
    (!plan.requires_approval || plan.approval_status === "APPROVED") &&
    plan.approval_status !== "REJECTED";

  return (
    <div className="space-y-5 text-slate-100">
      <WorkspaceContextBar
        title="Recovery Center"
        subtitle="7-level safety recovery ladder, human approval gates, guarded execution & GitOps compensating saga"
        icon={Wrench}
        showServiceSelector={false}
        onRefresh={loadData}
        loading={loading}
      />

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

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E324A] pb-2">
        <div className="flex flex-wrap gap-2">
          {TABS.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition ${
                  tab === t.id
                    ? "bg-[#56D6B0] text-[#080D16]"
                    : "border border-[#1E324A] bg-[#0C1421] text-slate-300 hover:border-[#36B8D8]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        <button
          onClick={handleGeneratePlan}
          disabled={busy || !selectedIncidentId}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#36B8D8] px-3.5 py-2 text-xs font-semibold text-[#080D16] hover:bg-[#2ca7c7] disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" />
          Generate Recovery Plan
        </button>
      </div>

      {/* TAB 1: Recovery Overview & Ladder */}
      {tab === "ladder" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4 lg:col-span-2">
            <div className="mb-3 flex items-center justify-between">
              <div className="text-sm font-semibold text-white">Recommended Recovery Plan</div>
              <span className="rounded bg-[#111D2B] px-2.5 py-0.5 text-xs text-[#56D6B0]">
                {plan?.approval_status || (plan ? "PROPOSED" : "NO_PLAN")}
              </span>
            </div>

            {!plan ? (
              <div className="text-xs text-slate-400">
                No recovery plan generated yet for this incident. Click <span className="text-[#36B8D8]">Generate Recovery Plan</span>.
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg bg-[#111D2B] p-3">
                    <div className="text-[11px] text-slate-400">Action</div>
                    <div className="mt-1 font-semibold text-white">{rec.action || "roll_back"}</div>
                  </div>
                  <div className="rounded-lg bg-[#111D2B] p-3">
                    <div className="text-[11px] text-slate-400">Idempotency</div>
                    <div className="mt-1 font-semibold text-[#56D6B0]">{plan.idempotency_class || "IDEMPOTENT"}</div>
                  </div>
                  <div className="rounded-lg bg-[#111D2B] p-3">
                    <div className="text-[11px] text-slate-400">Reversibility</div>
                    <div className="mt-1 font-semibold text-[#36B8D8]">{plan.reversibility_class || "REVERSIBLE"}</div>
                  </div>
                  <div className="rounded-lg bg-[#111D2B] p-3">
                    <div className="text-[11px] text-slate-400">Self-Heal Conflict</div>
                    <div className="mt-1 font-semibold text-[#F4B95F]">
                      {plan?.blast_radius?.controller_conflict ? "DETECTED" : "CLEAR"}
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-[#172638] bg-[#080D16] p-3">
                  <div className="font-semibold text-white">Selection Rationale & Safety Guardrails</div>
                  <p className="mt-1 text-slate-300">{rec.reason || "Selected from R4 safety ladder based on attributed cause and blast radius."}</p>
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px] text-slate-400">
                    <li>Service restart is never selected as the default first action.</li>
                    <li>Recent human and emergency changes are protected from automatic revert.</li>
                    <li>Failed recovery escalates to human operators rather than entering an infinite retry loop.</li>
                  </ul>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div className="mb-3 text-sm font-semibold text-white">7-Level Recovery Ladder</div>
            <div className="space-y-2">
              {LADDER_LEVELS.map((item) => {
                const active = activeLevel === item.level;
                return (
                  <div
                    key={item.level}
                    className={`rounded-lg border p-2.5 text-xs ${
                      active
                        ? "border-[#56D6B0]/50 bg-[#56D6B0]/15 text-white"
                        : "border-[#172638] bg-[#111D2B] text-slate-400"
                    }`}
                  >
                    <div className="flex items-center justify-between font-semibold">
                      <span>L{item.level} · {item.name}</span>
                      {active && <span className="text-[10px] text-[#56D6B0]">SELECTED</span>}
                    </div>
                    <div className="mt-0.5 text-[11px]">{item.desc}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Approval & Execution Monitor */}
      {tab === "execution" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-white">Approval & Single-Action Execution Control</div>
                <div className="mt-0.5 text-xs text-slate-400">
                  Actor: <span className="text-[#36B8D8]">demo-operator</span> · Plan Status:{" "}
                  <span className="text-white">{plan?.approval_status || "NO_PLAN"}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {plan && plan.approval_status !== "APPROVED" && (
                  <>
                    <button
                      onClick={() => handleDecision("approve")}
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#36B8D8] px-3.5 py-2 text-xs font-semibold text-[#080D16] hover:bg-[#2ca7c7]"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Approve Plan
                    </button>
                    <button
                      onClick={() => handleDecision("reject")}
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/15 px-3.5 py-2 text-xs font-medium text-[#F16D78]"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Reject Plan
                    </button>
                  </>
                )}

                <button
                  onClick={handleExecuteRecovery}
                  disabled={busy || !canExecute}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#56D6B0] px-4 py-2 text-xs font-semibold text-[#080D16] hover:bg-[#45c29d] disabled:opacity-40"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {busy ? "Executing..." : "EXECUTE RECOVERY"}
                </button>
              </div>
            </div>

            {execResult && (
              <pre className="mt-4 max-h-64 overflow-auto rounded-lg bg-[#080D16] p-3 text-xs text-slate-300">
                {JSON.stringify(execResult, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Git Remediation Saga */}
      {tab === "git-saga" && (
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold text-white">Git Revert PR, CI Validation & Compensating Saga</div>
              <div className="text-xs text-slate-400">
                Manages GitOps revert pull requests, CI checks, Argo/Flux sync confirmation, and reverse compensations.
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => handleSagaAction(`/incidents/${selectedIncidentId}/git-saga`)}
                disabled={busy || !selectedIncidentId}
                className="rounded-lg bg-[#36B8D8] px-3 py-1.5 text-xs font-semibold text-[#080D16]"
              >
                Plan Git Saga
              </button>
              {saga?.id && (
                <>
                  <button
                    onClick={() => handleSagaAction(`/incidents/${selectedIncidentId}/git-saga/${saga.id}/approve`)}
                    disabled={busy}
                    className="rounded-lg bg-[#56D6B0] px-3 py-1.5 text-xs font-semibold text-[#080D16]"
                  >
                    Approve Saga
                  </button>
                  <button
                    onClick={() => handleSagaAction(`/incidents/${selectedIncidentId}/git-saga/${saga.id}/advance`)}
                    disabled={busy}
                    className="rounded-lg border border-[#36B8D8]/40 bg-[#111D2B] px-3 py-1.5 text-xs text-[#36B8D8]"
                  >
                    Advance Step
                  </button>
                  <button
                    onClick={() => handleSagaAction(`/incidents/${selectedIncidentId}/git-saga/${saga.id}/compensate`)}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/15 px-3 py-1.5 text-xs text-[#F16D78]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Compensate
                  </button>
                </>
              )}
            </div>
          </div>

          {!saga ? (
            <div className="text-xs text-slate-400">No Git remediation saga planned for this incident yet.</div>
          ) : (
            <pre className="max-h-80 overflow-auto rounded-lg bg-[#080D16] p-4 text-xs text-slate-300">
              {JSON.stringify(saga, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* TAB 4: Execution History */}
      {tab === "history" && (
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="mb-3 text-sm font-semibold text-white">Execution Audit Trail ({actions.length})</div>
          {actions.length === 0 ? (
            <div className="text-xs text-slate-400">No recovery actions executed for this incident yet.</div>
          ) : (
            <div className="space-y-2 text-xs">
              {actions.map((act, i) => (
                <div key={act.id || i} className="rounded-lg border border-[#172638] bg-[#111D2B] p-3">
                  <div className="flex items-center justify-between font-semibold text-white">
                    <span>{act.action_type || act.action || "ACTION"}</span>
                    <span className="text-[#56D6B0]">{act.status || "RECORDED"}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">
                    Actor: {act.actor || "demo-operator"} · Key: {act.idempotency_key || "—"}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
