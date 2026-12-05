import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Network,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import { apiRequest } from "../utils/api";

const STAGES = [
  { key: "R1", title: "SLO & Error Budget", icon: Activity },
  { key: "R2", title: "Root Cause Attribution", icon: Search },
  { key: "R3", title: "Blast Radius & Severity", icon: Network },
  { key: "R4", title: "Recovery Plan", icon: ClipboardCheck },
  { key: "R5", title: "Safe Execution", icon: Wrench },
  { key: "R6", title: "Recovery Verification", icon: ShieldCheck },
];

export default function DemoWorkflowR1toR6() {
  const [incidents, setIncidents] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [autoApprove, setAutoApprove] = useState(true);
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadIncidents = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest("/incidents");
      const list = Array.isArray(data) ? data : data?.incidents || [];
      setIncidents(list);
      if (list.length > 0 && !selectedId) {
        setSelectedId(list[0].id);
      }
      setError(null);
    } catch (err) {
      setError(err.message || "Failed to load incidents");
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    loadIncidents();
  }, [loadIncidents]);

  const runWorkflow = async () => {
    if (!selectedId) return;
    setRunning(true);
    setError(null);
    try {
      const data = await apiRequest(`/incidents/${selectedId}/r1-r6-chain`, {
        method: "POST",
        body: JSON.stringify({
          autoApproveForDemo: autoApprove,
          actor: "demo-operator",
        }),
      });
      setResult(data);
    } catch (err) {
      setError(err.message || "Failed to execute incident workflow");
    } finally {
      setRunning(false);
    }
  };

  const stages = result?.stages || {};

  return (
    <div className="space-y-6 text-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#1E324A] bg-[#0C1421] p-5">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="h-5 w-5 text-[#56D6B0]" />
            <h1 className="text-xl font-semibold text-white">Incident Response Workflow</h1>
            <span className="rounded-full border border-[#36B8D8]/40 bg-[#36B8D8]/15 px-2.5 py-0.5 text-xs text-[#36B8D8]">
              DEMO MODE
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            End-to-end incident workflow: SLO evaluation → Attribution → Blast radius → Planning → Guarded execution → Verification
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            disabled={loading || incidents.length === 0}
            className="max-w-xs rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-2 text-xs text-slate-100 outline-none focus:border-[#36B8D8]"
          >
            {incidents.length === 0 ? (
              <option value="">No incidents available</option>
            ) : (
              incidents.map((inc) => (
                <option key={inc.id} value={inc.id}>
                  {inc.incident_key || inc.id.slice(0, 8)} · {inc.service_name || "service"} ({inc.status})
                </option>
              ))
            )}
          </select>

          <label className="flex items-center gap-1.5 rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-2 text-xs text-slate-200">
            <input
              type="checkbox"
              checked={autoApprove}
              onChange={(e) => setAutoApprove(e.target.checked)}
              className="accent-[#56D6B0]"
            />
            Auto-approve & verify
          </label>

          <button
            onClick={runWorkflow}
            disabled={running || !selectedId}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#56D6B0] px-4 py-2 text-xs font-semibold text-[#080D16] hover:bg-[#45c29d] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            {running ? "Running Workflow..." : "Run Full Workflow"}
          </button>

          <button
            onClick={loadIncidents}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-2 text-xs text-slate-200 hover:border-[#36B8D8]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-3 text-xs text-[#F16D78]">
          {error}
        </div>
      )}

      {result && (
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <CheckCircle2 className="h-4 w-4 text-[#56D6B0]" />
              Workflow Summary · Status: <span className="text-[#36B8D8]">{result.incident_status}</span>
            </div>
            {result.untrusted_instruction_detected && (
              <span className="inline-flex items-center gap-1 rounded bg-[#F4B95F]/15 px-2 py-0.5 text-xs text-[#F4B95F]">
                <AlertTriangle className="h-3.5 w-3.5" />
                Untrusted instruction sanitized
              </span>
            )}
          </div>
          <p className="mt-1.5 text-xs text-slate-300">{result.narrative}</p>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {STAGES.map((stage) => {
          const Icon = stage.icon;
          const payload = stages[stage.key];
          const status = payload?.status || payload?.decision || "READY";
          return (
            <div key={stage.key} className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <Icon className="h-4 w-4 text-[#36B8D8]" />
                  {stage.title}
                </div>
                <span className="rounded border border-[#1E324A] bg-[#111D2B] px-2 py-0.5 text-[11px] font-medium text-[#56D6B0]">
                  {status}
                </span>
              </div>

              {!payload ? (
                <p className="mt-3 text-xs text-slate-400">
                  Select an incident and click <span className="text-[#56D6B0]">Run Full Workflow</span> to execute this stage.
                </p>
              ) : (
                <pre className="mt-3 max-h-48 overflow-auto rounded-lg bg-[#080D16] p-3 text-[11px] text-slate-300">
                  {JSON.stringify(payload, null, 2)}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
