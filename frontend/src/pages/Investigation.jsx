import React, { useCallback, useEffect, useState } from "react";
import { BrainCircuit, CheckCircle2, RefreshCw, ShieldAlert } from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import { apiRequest } from "../utils/api";

export default function Investigation() {
  const [incidents, setIncidents] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [attributionData, setAttributionData] = useState(null);
  const [evidence, setEvidence] = useState(null);
  const [candidatesData, setCandidatesData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [reviewText, setReviewText] = useState("");
  const [correctedCause, setCorrectedCause] = useState("");
  const [error, setError] = useState("");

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

  const loadIncidentDetails = useCallback(async () => {
    if (!selectedId) return;
    setLoading(true);
    setError("");
    try {
      const [attr, ev, cand] = await Promise.all([
        apiRequest(`/incidents/${selectedId}/attribution`),
        apiRequest(`/incidents/${selectedId}/evidence`),
        apiRequest(`/incidents/${selectedId}/candidates`),
      ]);
      setAttributionData(attr);
      setEvidence(ev);
      setCandidatesData(cand);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    loadIncidentDetails();
  }, [loadIncidentDetails]);

  async function handleRunAttribution() {
    if (!selectedId) return;
    setRunning(true);
    setError("");
    try {
      await apiRequest(`/incidents/${selectedId}/attribution`, { method: "POST" });
      await loadIncidentDetails();
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  }

  async function handleReview(action) {
    if (!selectedId) return;
    setError("");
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
      setError(err.message);
    }
  }

  const inc = attributionData?.incident;
  const attr = attributionData?.attribution;

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800/90 bg-[#0b1220] p-4 sm:flex-row sm:items-center">
        <div>
          <label className="block text-[11px] font-medium text-slate-400">
            Select Incident
          </label>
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

        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={loadIncidentDetails} disabled={loading || running}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button size="sm" variant="primary" onClick={handleRunAttribution} disabled={loading || running || !selectedId}>
            <BrainCircuit className="h-3.5 w-3.5" />
            {running ? "Investigating..." : "Run R2 Attribution"}
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <Card>
          <Loader label="Loading incident evidence..." />
        </Card>
      ) : !inc ? (
        <Card>
          <p className="text-sm text-slate-400">No incidents found.</p>
        </Card>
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
            <p className="text-xs text-slate-300">{inc.summary}</p>
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card
              title="Backend Validation & Final Attribution"
              subtitle="Deterministic verification of AI-proposed root cause"
              action={
                <Badge tone={attr?.investigation_status === "ATTRIBUTED" ? "success" : "warning"}>
                  {attr?.investigation_status || "PENDING"}
                </Badge>
              }
            >
              {!attr ? (
                <p className="text-xs text-slate-400">Run R2 Attribution to analyze this incident.</p>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                    <span className="text-slate-400">Detected Mechanism:</span>
                    <p className="mt-1 font-mono text-slate-100">
                      {attr.deterministic_mechanism?.mechanism || "Ambiguous / None"}
                    </p>
                  </div>
                  {attr.backend_validation?.reasons?.length > 0 && (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-amber-200">
                      <p className="font-semibold">Validation Notes:</p>
                      <ul className="mt-1 list-disc pl-4">
                        {attr.backend_validation.reasons.map((r, i) => (
                          <li key={i}>{r}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {attr.ai_proposed?.explanation && (
                    <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                      <span className="text-slate-400">AI Explanation:</span>
                      <p className="mt-1 text-slate-200">{attr.ai_proposed.explanation}</p>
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
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
                />
                <textarea
                  rows={2}
                  placeholder="Reviewer explanation..."
                  value={reviewText}
                  onChange={(e) => setReviewText(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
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
                  <p className="text-[11px] text-emerald-400">
                    Last review: {attr.human_review.action} by {attr.human_review.reviewer}
                  </p>
                )}
              </div>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Evidence Explorer" subtitle="Collected telemetry counts">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                  <span className="text-slate-400">Metrics</span>
                  <p className="mt-1 font-mono text-base text-slate-100">{evidence?.metrics?.length ?? 0}</p>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                  <span className="text-slate-400">Logs</span>
                  <p className="mt-1 font-mono text-base text-slate-100">{evidence?.logs?.length ?? 0}</p>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                  <span className="text-slate-400">Trace Spans</span>
                  <p className="mt-1 font-mono text-base text-slate-100">{evidence?.traces?.length ?? 0}</p>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                  <span className="text-slate-400">Config Revisions</span>
                  <p className="mt-1 font-mono text-base text-slate-100">{evidence?.config_revisions?.length ?? 0}</p>
                </div>
              </div>
            </Card>

            <Card title="Candidate Configuration Changes" subtitle="Compared against failure mechanism & timeline">
              {!candidatesData?.candidates?.length ? (
                <p className="text-xs text-slate-400">No configuration revisions found for this scenario.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {candidatesData.candidates.slice(0, 5).map((c) => (
                    <div key={c.id} className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-semibold text-slate-100">
                          {c.object_kind}/{c.object_name}.{c.field}
                        </span>
                        <Badge tone={c.selected ? "info" : "neutral"}>
                          {c.selected ? "Candidate" : "Excluded"}
                        </Badge>
                      </div>
                      <p className="mt-1 font-mono text-[11px] text-slate-400">
                        {c.previous_value} → {c.current_value} ({c.commit_sha?.slice(0, 7)})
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
