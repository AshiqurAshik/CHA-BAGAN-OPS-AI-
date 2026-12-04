import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { BrainCircuit, CheckCircle2, RefreshCw, ShieldAlert } from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import { apiRequest, normalizeApiError } from "../utils/api";

const EVIDENCE_TABS = [
  { id: "metrics", label: "Metrics" },
  { id: "logs", label: "Logs" },
  { id: "traces", label: "Traces" },
  { id: "configs", label: "Config Revisions" },
];

export default function Investigation() {
  const [incidents, setIncidents] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [attributionData, setAttributionData] = useState(null);
  const [evidence, setEvidence] = useState(null);
  const [candidatesData, setCandidatesData] = useState(null);
  const [evidenceTab, setEvidenceTab] = useState("logs");
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [reviewText, setReviewText] = useState("");
  const [correctedCause, setCorrectedCause] = useState("");
  const [error, setError] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest("/incidents", { signal: controller.signal })
      .then((list) => {
        setIncidents(list);
        if (list.length > 0) setSelectedId(list[0].id);
        else setLoading(false);
      })
      .catch((err) => {
        if (err.name !== "AbortError") {
          setError(normalizeApiError(err, "R2_INCIDENTS"));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  const loadIncidentDetails = useCallback(
    async (signal) => {
      if (!selectedId) return;
      setLoading(true);
      setError(null);
      try {
        const [attr, ev, cand] = await Promise.all([
          apiRequest(`/incidents/${selectedId}/attribution`, { signal }),
          apiRequest(`/incidents/${selectedId}/evidence`, { signal }),
          apiRequest(`/incidents/${selectedId}/candidates`, { signal }),
        ]);
        setAttributionData(attr);
        setEvidence(ev);
        setCandidatesData(cand);
      } catch (err) {
        if (err.name !== "AbortError") {
          setError(normalizeApiError(err, "R2_ATTRIBUTION"));
        }
      } finally {
        setLoading(false);
      }
    },
    [selectedId]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadIncidentDetails(controller.signal);
    return () => controller.abort();
  }, [loadIncidentDetails]);

  async function handleRunAttribution() {
    if (!selectedId) return;
    setRunning(true);
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedId}/attribution`, { method: "POST" });
      await loadIncidentDetails();
    } catch (err) {
      setError(normalizeApiError(err, "R2_ATTRIBUTION"));
    } finally {
      setRunning(false);
    }
  }

  async function handleReview(action) {
    if (!selectedId) return;
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedId}/attribution/review`, {
        method: "POST",
        body: JSON.stringify({
          action,
          corrected_cause: action === "correct" ? correctedCause : undefined,
          explanation: reviewText,
        }),
      });
      setReviewText("");
      setCorrectedCause("");
      await loadIncidentDetails();
    } catch (err) {
      setError(normalizeApiError(err, "R2_REVIEW"));
    }
  }

  const inc = attributionData?.incident;
  const attr = attributionData?.attribution;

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
                {item.incident_code} — {item.service_name || "unknown"} ({item.status})
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedId && (
            <Link to={`/evidence-correlation?incidentId=${encodeURIComponent(selectedId)}`}>
              <Button size="sm" variant="secondary">
                R9 Evidence Graph
              </Button>
            </Link>
          )}
          <Button size="sm" variant="secondary" onClick={() => loadIncidentDetails()} disabled={loading || running}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button size="sm" variant="ai" onClick={handleRunAttribution} disabled={loading || running || !selectedId}>
            <BrainCircuit className="h-3.5 w-3.5" />
            {running ? "Investigating..." : "Run R2 Attribution"}
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-3 text-xs text-rose-200">
          <span className="font-mono font-semibold">{error.code}</span>: {error.message}
        </div>
      )}

      {loading ? (
        <Card><Loader variant="shimmer" label="Loading incident evidence..." /></Card>
      ) : !inc ? (
        <Card><p className="text-sm text-[#94A3B8]">No incidents found.</p></Card>
      ) : (
        <>
          <Card
            title={`${inc.incident_code}: ${inc.title}`}
            subtitle={`Service: ${inc.service_name || inc.service_id} • Detected: ${new Date(inc.detected_at).toLocaleString()}`}
            action={
              <div className="flex items-center gap-2">
                <Badge tone={inc.severity === "SEV-1" ? "critical" : "warning"}>{inc.severity}</Badge>
                <Badge tone={inc.status === "ATTRIBUTED" ? "success" : "info"}>{inc.status}</Badge>
              </div>
            }
          >
            <p className="text-xs text-[#F1F5F9]">{inc.summary}</p>
          </Card>

          {/* Latency Onset & Trace Correlation */}
          <Card
            title="Latency Onset &amp; Trace Correlation"
            subtitle="Baseline vs incident latency progression to identify degradation onset"
            action={
              <Badge
                tone={
                  evidence?.latency_analysis?.latency_spike_detected
                    ? "critical"
                    : evidence?.latency_analysis?.status === "OK"
                    ? "success"
                    : "neutral"
                }
              >
                {evidence?.latency_analysis?.status || "NO_DATA"}
              </Badge>
            }
          >
            <div className="grid gap-3 text-xs sm:grid-cols-4">
              <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                <span className="text-[#94A3B8]">Baseline p95</span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-[#F1F5F9]">
                  {evidence?.latency_analysis?.baseline_p95_ms != null ? `${evidence.latency_analysis.baseline_p95_ms}ms` : "NO_DATA"}
                </p>
              </div>
              <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                <span className="text-[#94A3B8]">Peak p95</span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-[#F4B95F]">
                  {evidence?.latency_analysis?.peak_p95_ms != null ? `${evidence.latency_analysis.peak_p95_ms}ms` : "NO_DATA"}
                </p>
              </div>
              <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                <span className="text-[#94A3B8]">Percentiles (p50/p95/p99)</span>
                <p className="mt-0.5 font-mono font-semibold text-[#F1F5F9]">
                  {evidence?.latency_analysis?.p95_ms != null
                    ? `${evidence.latency_analysis.p50_ms ?? "N/A"} / ${evidence.latency_analysis.p95_ms} / ${evidence.latency_analysis.p99_ms ?? "N/A"}ms`
                    : "NO_DATA"}
                </p>
              </div>
              <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                <span className="text-[#94A3B8]">Onset Timestamp</span>
                <p className="mt-0.5 font-mono text-[#36B8D8]">
                  {evidence?.latency_analysis?.degradation_started_bst || evidence?.latency_analysis?.degradation_started_at || "Not detected"}
                </p>
              </div>
            </div>
            {evidence?.latency_analysis?.reason && (
              <p className="mt-2.5 text-xs text-[#94A3B8]">{evidence.latency_analysis.reason}</p>
            )}
            {evidence?.correlated_trace_ids?.length > 0 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
                <span className="text-[#94A3B8]">Correlated Traces:</span>
                {evidence.correlated_trace_ids.slice(0, 5).map((tid) => (
                  <Link
                    key={tid}
                    to={`/telemetry?traceId=${encodeURIComponent(tid)}`}
                    className="rounded border border-[#36B8D8]/40 bg-[#36B8D8]/10 px-2 py-0.5 font-mono text-[11px] text-[#36B8D8] hover:bg-[#36B8D8]/20"
                  >
                    {tid.slice(0, 16)}...
                  </Link>
                ))}
              </div>
            )}
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card
              variant="holographic"
              title="Backend Validation & AI Attribution"
              subtitle="Confirmed deterministic classification vs AI proposal"
              action={
                <Badge tone={attr?.investigation_status === "ATTRIBUTED" ? "success" : "warning"}>
                  {attr?.investigation_status || "PENDING"}
                </Badge>
              }
            >
              {!attr ? (
                <p className="text-xs text-[#94A3B8]">Run R2 Attribution to analyze this incident.</p>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg border border-[#56D6B0]/30 bg-[#080D16]/70 p-3">
                    <span className="text-[#56D6B0] font-semibold">Confirmed Mechanism (Deterministic):</span>
                    <p className="mt-1 font-mono text-[#F1F5F9]">
                      {attr.deterministic_mechanism?.mechanism || attr.detail || "Ambiguous / None"}
                    </p>
                  </div>
                  {attr.backend_validation?.reasons?.length > 0 && (
                    <div className="rounded-lg border border-[#F4B95F]/35 bg-[#F4B95F]/10 p-3 text-[#F4B95F]">
                      <p className="font-semibold">Validation Notes:</p>
                      <ul className="mt-1 list-disc pl-4">
                        {attr.backend_validation.reasons.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {attr.ai_proposed?.explanation && (
                    <div className="rounded-lg border border-[#8D83FF]/35 bg-[#8D83FF]/10 p-3">
                      <span className="font-semibold text-[#A9A1FF]">AI Explanation (Advisory):</span>
                      <p className="mt-1 text-[#F1F5F9]">{attr.ai_proposed.explanation}</p>
                    </div>
                  )}
                  {(evidence?.missing_evidence?.length > 0 || attr.disproved_hypotheses?.length > 0) && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="rounded-lg border border-slate-700/50 bg-[#080D16]/70 p-2.5">
                        <span className="font-semibold text-[#F4B95F]">Missing Telemetry (NOT Disproof)</span>
                        <p className="mt-1 text-[#94A3B8]">
                          {evidence?.missing_evidence?.length
                            ? evidence.missing_evidence.join(", ")
                            : "None (all signals present)"}
                        </p>
                      </div>
                      <div className="rounded-lg border border-slate-700/50 bg-[#080D16]/70 p-2.5">
                        <span className="font-semibold text-[#36B8D8]">Disproved Hypotheses</span>
                        <p className="mt-1 text-[#94A3B8]">
                          {attr.disproved_hypotheses?.length
                            ? attr.disproved_hypotheses.map((d) => `${d.object_name}.${d.field}: ${d.reason}`).join(" | ")
                            : "None explicitly disproved"}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Card>

            <Card title="Human Review" subtitle="Confirm, correct, or reject attribution">
              <div className="space-y-3 text-xs">
                <input
                  type="text"
                  placeholder="Corrected cause (required if Correct)"
                  value={correctedCause}
                  onChange={(e) => setCorrectedCause(e.target.value)}
                  className="w-full rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-2 text-[#F1F5F9] placeholder:text-[#94A3B8]/60 focus:border-[#36B8D8] focus:outline-none"
                />
                <textarea
                  rows={2}
                  placeholder="Reviewer explanation..."
                  value={reviewText}
                  onChange={(e) => setReviewText(e.target.value)}
                  className="w-full rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-2 text-[#F1F5F9] placeholder:text-[#94A3B8]/60 focus:border-[#36B8D8] focus:outline-none"
                />
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" onClick={() => handleReview("confirm")}>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Confirm
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => handleReview("correct")}>
                    Correct
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => handleReview("reject")}>
                    <ShieldAlert className="h-3.5 w-3.5" />
                    Reject
                  </Button>
                </div>
                {attr?.human_review && (
                  <p className="font-mono text-[11px] text-[#56D6B0]">
                    Last review: {attr.human_review.action} by {attr.human_review.reviewer}
                  </p>
                )}
              </div>
            </Card>
          </div>

          {/* Latency Onset & Trace Correlation */}
          <Card
            title="Latency Onset &amp; Trace Correlation"
            subtitle="Baseline vs incident latency progression to identify degradation onset"
            action={
              <Badge
                tone={
                  evidence?.latency_analysis?.latency_spike_detected
                    ? "critical"
                    : evidence?.latency_analysis?.status === "OK"
                    ? "success"
                    : "neutral"
                }
              >
                {evidence?.latency_analysis?.status || "NO_DATA"}
              </Badge>
            }
          >
            <div className="grid gap-3 text-xs sm:grid-cols-4">
              <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                <span className="text-[#94A3B8]">Baseline p95</span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-[#F1F5F9]">
                  {evidence?.latency_analysis?.baseline_p95_ms != null ? `${evidence.latency_analysis.baseline_p95_ms}ms` : "NO_DATA"}
                </p>
              </div>
              <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                <span className="text-[#94A3B8]">Peak p95</span>
                <p className="mt-0.5 font-mono text-sm font-semibold text-[#F4B95F]">
                  {evidence?.latency_analysis?.peak_p95_ms != null ? `${evidence.latency_analysis.peak_p95_ms}ms` : "NO_DATA"}
                </p>
              </div>
              <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                <span className="text-[#94A3B8]">Percentiles (p50/p95/p99)</span>
                <p className="mt-0.5 font-mono font-semibold text-[#F1F5F9]">
                  {evidence?.latency_analysis?.p95_ms != null
                    ? `${evidence.latency_analysis.p50_ms ?? "N/A"} / ${evidence.latency_analysis.p95_ms} / ${evidence.latency_analysis.p99_ms ?? "N/A"}ms`
                    : "NO_DATA"}
                </p>
              </div>
              <div className="rounded-lg bg-[#080D16]/70 p-2.5">
                <span className="text-[#94A3B8]">Onset Timestamp</span>
                <p className="mt-0.5 font-mono text-[#36B8D8]">
                  {evidence?.latency_analysis?.degradation_started_bst || evidence?.latency_analysis?.degradation_started_at || "Not detected"}
                </p>
              </div>
            </div>
            {evidence?.latency_analysis?.reason && (
              <p className="mt-2.5 text-xs text-[#94A3B8]">{evidence.latency_analysis.reason}</p>
            )}
            {evidence?.correlated_trace_ids?.length > 0 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
                <span className="text-[#94A3B8]">Correlated Traces:</span>
                {evidence.correlated_trace_ids.slice(0, 5).map((tid) => (
                  <Link
                    key={tid}
                    to={`/telemetry?traceId=${encodeURIComponent(tid)}`}
                    className="rounded border border-[#36B8D8]/40 bg-[#36B8D8]/10 px-2 py-0.5 font-mono text-[11px] text-[#36B8D8] hover:bg-[#36B8D8]/20"
                  >
                    {tid.slice(0, 16)}...
                  </Link>
                ))}
              </div>
            )}
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Evidence Explorer" subtitle="Inspect collected metrics, logs, traces & config revisions">
              <div className="mb-3 flex flex-wrap gap-2 border-b border-slate-700/40 pb-2.5">
                {EVIDENCE_TABS.map((t) => {
                  const cnt =
                    t.id === "metrics"
                      ? evidence?.metrics?.length ?? 0
                      : t.id === "logs"
                      ? evidence?.logs?.length ?? 0
                      : t.id === "traces"
                      ? evidence?.traces?.length ?? 0
                      : evidence?.config_revisions?.length ?? 0;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setEvidenceTab(t.id)}
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                        evidenceTab === t.id
                          ? "border border-[#36B8D8]/40 bg-[#36B8D8]/15 text-[#36B8D8]"
                          : "text-[#94A3B8] hover:text-[#F1F5F9]"
                      }`}
                    >
                      {t.label} ({cnt})
                    </button>
                  );
                })}
              </div>

              <div className="max-h-64 space-y-2 overflow-y-auto text-xs">
                {evidenceTab === "metrics" &&
                  (evidence?.metrics?.length ? (
                    evidence.metrics.slice(0, 12).map((m) => (
                      <div key={m.id} className="flex justify-between rounded-lg bg-[#080D16]/75 px-3 py-2">
                        <span className="font-mono text-[#F1F5F9]">{m.metric_name}</span>
                        <span className="font-mono text-[#36B8D8]">{m.value}</span>
                      </div>
                    ))
                  ) : (
                    <p className="text-[#94A3B8]">No metric_series evidence found for this scenario.</p>
                  ))}

                {evidenceTab === "logs" &&
                  (evidence?.logs?.length ? (
                    evidence.logs.slice(0, 12).map((l) => (
                      <div key={l.id} className="rounded-lg bg-[#080D16]/75 p-2.5">
                        <span className="font-mono text-[#F4B95F]">[{l.level}]</span>{" "}
                        <span className="font-mono text-[#94A3B8]">{new Date(l.logged_at).toLocaleTimeString()}</span>
                        <p className="mt-0.5 text-[#F1F5F9]">{l.message}</p>
                      </div>
                    ))
                  ) : (
                    <p className="text-[#94A3B8]">No log_lines evidence found for this scenario.</p>
                  ))}

                {evidenceTab === "traces" &&
                  (evidence?.traces?.length ? (
                    evidence.traces.slice(0, 12).map((sp) => (
                      <div key={sp.id} className="flex justify-between rounded-lg bg-[#080D16]/75 px-3 py-2">
                        <span className="font-mono text-[#F1F5F9]">
                          {sp.service_name} ({sp.span_kind})
                        </span>
                        <Badge tone={sp.status_code === "ERROR" ? "critical" : "success"}>{sp.status_code}</Badge>
                      </div>
                    ))
                  ) : (
                    <p className="text-[#94A3B8]">No trace_spans evidence found for this scenario.</p>
                  ))}

                {evidenceTab === "configs" &&
                  (evidence?.config_revisions?.length ? (
                    evidence.config_revisions.slice(0, 12).map((c) => (
                      <div key={c.id} className="rounded-lg bg-[#080D16]/75 p-2.5">
                        <p className="font-mono text-[#F1F5F9]">{c.object_kind}/{c.object_name}.{c.field}</p>
                        <p className="font-mono text-[11px] text-[#94A3B8]">
                          {c.previous_value} → {c.current_value} ({c.commit_sha?.slice(0, 7)})
                        </p>
                      </div>
                    ))
                  ) : (
                    <p className="text-[#94A3B8]">No config_revisions found for this scenario.</p>
                  ))}
              </div>
            </Card>

            <Card title="Candidate Configuration Changes" subtitle="Compared against failure mechanism & timeline">
              {!candidatesData?.candidates?.length ? (
                <p className="text-xs text-[#94A3B8]">No configuration revisions found for this scenario.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {candidatesData.candidates.slice(0, 6).map((c) => (
                    <div key={c.id} className="sre-elevated p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-semibold text-[#F1F5F9]">
                          {c.object_kind}/{c.object_name}.{c.field}
                        </span>
                        <Badge tone={c.selected ? "info" : "neutral"}>
                          {c.selected ? "Candidate" : "Excluded"}
                        </Badge>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-[#94A3B8]">
                        {c.previous_value} → {c.current_value} ({c.commit_sha?.slice(0, 7)})
                        {c.exclusion_reason ? ` • ${c.exclusion_reason}` : ""}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
