import React, { useCallback, useEffect, useState } from "react";
import {
  AlertOctagon,
  GitCommit,
  Layers,
  Network,
  Play,
  Search,
  ShieldAlert,
} from "lucide-react";
import WorkspaceContextBar from "../components/common/WorkspaceContextBar";
import { usePlatform } from "../context/PlatformContext";
import { apiRequest } from "../utils/api";

const TABS = [
  { id: "attribution", label: "Attribution & Root Cause", icon: Search },
  { id: "changes", label: "Change Timeline & Config Diff", icon: GitCommit },
  { id: "blast-radius", label: "Blast Radius & Severity", icon: Network },
];

export default function IncidentIntelligence() {
  const { selectedIncidentId } = usePlatform();
  const [tab, setTab] = useState("attribution");
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(null);
  const [banner, setBanner] = useState(null);

  const [r2Attr, setR2Attr] = useState(null);
  const [r10Attr, setR10Attr] = useState(null);
  const [hypotheses, setHypotheses] = useState([]);
  const [causalChain, setCausalChain] = useState(null);
  const [blastRadius, setBlastRadius] = useState(null);
  const [reviewNote, setReviewNote] = useState("");

  const loadData = useCallback(async () => {
    if (!selectedIncidentId) return;
    setLoading(true);
    setError(null);
    try {
      const [r2Res, r10Res, hypRes, chainRes, brRes] = await Promise.allSettled([
        apiRequest(`/incidents/${selectedIncidentId}/attribution`),
        apiRequest(`/incidents/${selectedIncidentId}/multi-source-attribution`),
        apiRequest(`/incidents/${selectedIncidentId}/attribution/hypotheses`),
        apiRequest(`/incidents/${selectedIncidentId}/attribution/causal-chain`),
        apiRequest(`/incidents/${selectedIncidentId}/blast-radius`),
      ]);
      if (r2Res.status === "fulfilled") setR2Attr(r2Res.value);
      if (r10Res.status === "fulfilled") setR10Attr(r10Res.value);
      if (hypRes.status === "fulfilled") {
        setHypotheses(Array.isArray(hypRes.value) ? hypRes.value : hypRes.value?.hypotheses || []);
      }
      if (chainRes.status === "fulfilled") setCausalChain(chainRes.value);
      if (brRes.status === "fulfilled") setBlastRadius(brRes.value);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [selectedIncidentId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRunAttribution = async () => {
    if (!selectedIncidentId) return;
    setRunning(true);
    setBanner(null);
    try {
      await apiRequest(`/incidents/${selectedIncidentId}/attribution`, { method: "POST" });
      await apiRequest(`/incidents/${selectedIncidentId}/multi-source-attribution`, { method: "POST" }).catch(() => null);
      await apiRequest(`/incidents/${selectedIncidentId}/blast-radius`, { method: "POST" }).catch(() => null);
      setBanner("Root cause attribution and blast radius assessment completed.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  };

  const handleHumanReview = async (decision) => {
    if (!selectedIncidentId) return;
    setRunning(true);
    try {
      await apiRequest(`/incidents/${selectedIncidentId}/attribution/review`, {
        method: "POST",
        body: JSON.stringify({
          decision,
          reviewer: "sre-operator",
          notes: reviewNote || `Operator review: ${decision}`,
        }),
      });
      setBanner(`Human review recorded (${decision}).`);
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  };

  const primaryCause = r10Attr?.primary_attribution || r2Attr?.attribution || r2Attr || {};
  const configDiff = primaryCause?.config_change || r2Attr?.config_change || {};
  const needsHumanReview =
    r2Attr?.status === "NEEDS_REVIEW" ||
    r2Attr?.status === "UNATTRIBUTED" ||
    r10Attr?.status === "NEEDS_REVIEW";

  return (
    <div className="space-y-5 text-slate-100">
      <WorkspaceContextBar
        title="Incident Intelligence"
        subtitle="Configuration change attribution, multi-source hypothesis ranking, blast radius & severity assessment"
        icon={AlertOctagon}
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
          onClick={handleRunAttribution}
          disabled={running || !selectedIncidentId}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#36B8D8] px-3.5 py-2 text-xs font-semibold text-[#080D16] hover:bg-[#2ca7c7] disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" />
          {running ? "Analyzing..." : "Run Attribution & Blast Radius"}
        </button>
      </div>

      {/* TAB 1: Attribution & Root Cause */}
      {tab === "attribution" && (
        <div className="space-y-4">
          {needsHumanReview && (
            <div className="rounded-xl border border-[#F4B95F]/40 bg-[#F4B95F]/10 p-4 text-xs">
              <div className="flex items-center gap-2 font-semibold text-[#F4B95F]">
                <ShieldAlert className="h-4 w-4" />
                Insufficient Evidence — Human Review Required
              </div>
              <p className="mt-1 text-slate-300">
                The attribution engine abstained from confirming a single root cause due to missing or conflicting evidence.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  placeholder="Enter operator review notes..."
                  className="min-w-[240px] flex-1 rounded-lg border border-[#1E324A] bg-[#0C1421] px-3 py-1.5 text-xs text-white outline-none"
                />
                <button
                  onClick={() => handleHumanReview("confirm")}
                  className="rounded-lg bg-[#56D6B0] px-3 py-1.5 font-semibold text-[#080D16]"
                >
                  Confirm Attribution
                </button>
                <button
                  onClick={() => handleHumanReview("request_more_evidence")}
                  className="rounded-lg border border-[#F4B95F]/40 bg-[#111D2B] px-3 py-1.5 text-[#F4B95F]"
                >
                  Request More Evidence
                </button>
              </div>
            </div>
          )}

          {/* Attribution Details Card */}
          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div className="mb-3 flex items-center justify-between">
              <div className="text-sm font-semibold text-white">Root Cause Attribution Details</div>
              <span className="rounded bg-[#111D2B] px-2.5 py-0.5 text-xs text-[#36B8D8]">
                Status: {r2Attr?.status || r10Attr?.status || "NOT_RUN"}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 text-xs md:grid-cols-2 lg:grid-cols-3">
              <div className="rounded-lg border border-[#172638] bg-[#111D2B] p-3">
                <div className="text-[11px] text-slate-400">Configuration Object & Field</div>
                <div className="mt-1 font-semibold text-white">
                  {configDiff.config_object || primaryCause.config_object || "N/A"} ·{" "}
                  <span className="text-[#36B8D8]">{configDiff.changed_field || primaryCause.changed_field || "N/A"}</span>
                </div>
              </div>
              <div className="rounded-lg border border-[#172638] bg-[#111D2B] p-3">
                <div className="text-[11px] text-slate-400">Previous → Current Value</div>
                <div className="mt-1 font-mono text-white">
                  <span className="text-[#F16D78]">{String(configDiff.previous_value ?? "—")}</span>
                  {" → "}
                  <span className="text-[#56D6B0]">{String(configDiff.current_value ?? "—")}</span>
                </div>
              </div>
              <div className="rounded-lg border border-[#172638] bg-[#111D2B] p-3">
                <div className="text-[11px] text-slate-400">Change Event / Failure Mode</div>
                <div className="mt-1 text-white">
                  {configDiff.change_event_id || primaryCause.change_event_id || "—"} ·{" "}
                  {primaryCause.failure_mechanism || r2Attr?.failure_mechanism || "Pending"}
                </div>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 text-xs md:grid-cols-4">
              <div className="rounded-lg bg-[#080D16] p-3">
                <div className="text-[11px] text-slate-400">Supporting Metric</div>
                <div className="mt-1 text-slate-200">{r2Attr?.evidence_summary?.metric || primaryCause?.supporting_metric || "See Evidence tab"}</div>
              </div>
              <div className="rounded-lg bg-[#080D16] p-3">
                <div className="text-[11px] text-slate-400">Supporting Log</div>
                <div className="mt-1 text-slate-200">{r2Attr?.evidence_summary?.log || primaryCause?.supporting_log || "See Evidence tab"}</div>
              </div>
              <div className="rounded-lg bg-[#080D16] p-3">
                <div className="text-[11px] text-slate-400">Supporting Trace</div>
                <div className="mt-1 text-slate-200">{r2Attr?.evidence_summary?.trace || primaryCause?.supporting_trace || "See Evidence tab"}</div>
              </div>
              <div className="rounded-lg bg-[#080D16] p-3">
                <div className="text-[11px] text-slate-400">Ruled-Out Alternatives</div>
                <div className="mt-1 text-slate-200">
                  {(r2Attr?.ruled_out || []).length > 0
                    ? r2Attr.ruled_out.map((r) => r.cause || r).join(", ")
                    : "None recorded"}
                </div>
              </div>
            </div>
          </div>

          {/* Ranked Hypotheses */}
          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
              <Layers className="h-4 w-4 text-[#8D83FF]" />
              Ranked Root-Cause Candidates ({hypotheses.length})
            </div>
            {hypotheses.length === 0 ? (
              <div className="text-xs text-slate-400">Run Attribution to generate ranked multi-source hypotheses.</div>
            ) : (
              <div className="space-y-2">
                {hypotheses.map((h, i) => (
                  <div key={h.id || i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#172638] bg-[#111D2B] p-3 text-xs">
                    <div>
                      <div className="font-semibold text-white">
                        #{h.rank || i + 1} · {h.title || h.mechanism || h.hypothesis_key}
                      </div>
                      <div className="mt-0.5 text-slate-400">{h.rationale || h.summary}</div>
                    </div>
                    <div className="text-right">
                      <span className="rounded bg-[#56D6B0]/15 px-2 py-0.5 font-semibold text-[#56D6B0]">
                        Score: {h.score ?? h.confidence ?? "—"}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Change Timeline & Config Diff */}
      {tab === "changes" && (
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="mb-3 text-sm font-semibold text-white">
            Causal Chain, GitOps, Kubernetes Audit & Feature Flag Changes
          </div>
          {!causalChain ? (
            <div className="text-xs text-slate-400">No causal chain available yet. Run Attribution first.</div>
          ) : (
            <pre className="max-h-96 overflow-auto rounded-lg bg-[#080D16] p-4 text-xs text-slate-300">
              {JSON.stringify(causalChain, null, 2)}
            </pre>
          )}
        </div>
      )}

      {/* TAB 3: Blast Radius & Severity */}
      {tab === "blast-radius" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Severity Classification</div>
              <div className="mt-1 text-2xl font-bold text-[#F16D78]">
                {blastRadius?.severity || "UNATTRIBUTED"}
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">User-Visible Error Rate</div>
              <div className="mt-1 text-2xl font-bold text-[#F4B95F]">
                {blastRadius?.user_visible_error_rate_pct ?? blastRadius?.user_error_rate ?? 0}%
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Internal Error Rate</div>
              <div className="mt-1 text-2xl font-bold text-[#36B8D8]">
                {blastRadius?.internal_error_rate_pct ?? blastRadius?.internal_error_rate ?? 0}%
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Retry Amplification</div>
              <div className="mt-1 text-2xl font-bold text-[#8D83FF]">
                {blastRadius?.retry_amplification_factor ?? blastRadius?.amplification ?? 1}x
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div className="mb-2 text-sm font-semibold text-white">Affected Services & Routes</div>
            {!blastRadius ? (
              <div className="text-xs text-slate-400">No blast radius assessment recorded yet.</div>
            ) : (
              <pre className="max-h-80 overflow-auto rounded-lg bg-[#080D16] p-4 text-xs text-slate-300">
                {JSON.stringify(blastRadius, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
