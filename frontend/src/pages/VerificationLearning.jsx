import React, { useCallback, useEffect, useState } from "react";
import {
  Award,
  BookOpen,
  CheckCircle2,
  FileCheck,
  History,
  Lock,
  Play,
  ShieldCheck,
} from "lucide-react";
import WorkspaceContextBar from "../components/common/WorkspaceContextBar";
import { usePlatform } from "../context/PlatformContext";
import { apiRequest } from "../utils/api";

const TABS = [
  { id: "verification", label: "Verification Overview & Results", icon: ShieldCheck },
  { id: "calibration-pir", label: "Calibration & Post-Incident Reviews", icon: Award },
  { id: "learning", label: "Learning History", icon: History },
];

export default function VerificationLearning() {
  const { selectedIncidentId, refreshPlatformState } = usePlatform();
  const [tab, setTab] = useState("verification");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [banner, setBanner] = useState(null);

  const [verification, setVerification] = useState(null);
  const [errorBudget, setErrorBudget] = useState(null);
  const [calibration, setCalibration] = useState(null);
  const [reviews, setReviews] = useState([]);
  const [corrections, setCorrections] = useState([]);
  const [optHistory, setOptHistory] = useState([]);

  const [corrField, setCorrField] = useState("root_cause");
  const [corrValue, setCorrValue] = useState("");
  const [corrRationale, setCorrRationale] = useState("");

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [calRes, revRes, corRes, optRes] = await Promise.allSettled([
        apiRequest("/learning/calibration"),
        apiRequest(selectedIncidentId ? `/learning/reviews?incidentId=${selectedIncidentId}` : "/learning/reviews"),
        apiRequest(selectedIncidentId ? `/learning/corrections?incidentId=${selectedIncidentId}` : "/learning/corrections"),
        apiRequest("/optimization/history?limit=25"),
      ]);
      if (calRes.status === "fulfilled") setCalibration(calRes.value);
      if (revRes.status === "fulfilled") setReviews(Array.isArray(revRes.value) ? revRes.value : []);
      if (corRes.status === "fulfilled") setCorrections(Array.isArray(corRes.value) ? corRes.value : []);
      if (optRes.status === "fulfilled") setOptHistory(Array.isArray(optRes.value) ? optRes.value : []);

      if (selectedIncidentId) {
        const [verRes, budRes] = await Promise.allSettled([
          apiRequest(`/incidents/${selectedIncidentId}/verification`),
          apiRequest(`/incidents/${selectedIncidentId}/error-budget`),
        ]);
        if (verRes.status === "fulfilled") setVerification(verRes.value);
        if (budRes.status === "fulfilled") setErrorBudget(budRes.value);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [selectedIncidentId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleVerify = async (simulateHealthy = false) => {
    if (!selectedIncidentId) return;
    setBusy(true);
    setError(null);
    try {
      if (simulateHealthy) {
        await apiRequest(`/incidents/${selectedIncidentId}/verification/simulate-telemetry`, {
          method: "POST",
          body: JSON.stringify({ health: "healthy" }),
        });
      }
      await apiRequest(`/incidents/${selectedIncidentId}/verification`, { method: "POST" });
      setBanner("Recovery verification evaluated.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleHumanClosure = async () => {
    if (!selectedIncidentId) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/incidents/${selectedIncidentId}/closure`, {
        method: "POST",
        body: JSON.stringify({
          actor: "demo-operator",
          notes: "Human-verified cause removal and symptom resolution",
        }),
      });
      setBanner("Incident closed by human operator.");
      await Promise.all([loadData(), refreshPlatformState()]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleGeneratePir = async () => {
    if (!selectedIncidentId) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/learning/reviews", {
        method: "POST",
        body: JSON.stringify({ incidentId: selectedIncidentId }),
      });
      setBanner("Post-Incident Review generated and saved.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCorrection = async (e) => {
    e.preventDefault();
    if (!selectedIncidentId || !corrValue.trim() || !corrRationale.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest("/learning/corrections", {
        method: "POST",
        body: JSON.stringify({
          incidentId: selectedIncidentId,
          fieldCorrected: corrField,
          correctedValue: corrValue,
          rationale: corrRationale,
        }),
      });
      setCorrValue("");
      setCorrRationale("");
      setBanner("Operator correction stored for future calibration.");
      await loadData();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const latestVer = verification?.latest_verification || verification || {};

  return (
    <div className="space-y-5 text-slate-100">
      <WorkspaceContextBar
        title="Verification & Learning"
        subtitle="Cause-removal & symptom-resolution verification, human-only incident closure, calibration & post-incident reviews"
        icon={FileCheck}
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

      <div className="flex flex-wrap gap-2 border-b border-[#1E324A] pb-2">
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

      {/* TAB 1: Verification Overview & Results */}
      {tab === "verification" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div className="text-xs text-slate-300">
              An executed action does not mean the incident is resolved. Verify both cause removal and symptom recovery. Only a human can close an incident.
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => handleVerify(false)}
                disabled={busy || !selectedIncidentId}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#36B8D8] px-3 py-1.5 text-xs font-semibold text-[#080D16]"
              >
                <Play className="h-3.5 w-3.5" />
                Verify Recovery
              </button>
              <button
                onClick={() => handleVerify(true)}
                disabled={busy || !selectedIncidentId}
                className="rounded-lg border border-[#56D6B0]/40 bg-[#111D2B] px-3 py-1.5 text-xs text-[#56D6B0]"
              >
                Simulate Healthy & Verify
              </button>
              <button
                onClick={handleHumanClosure}
                disabled={busy || !selectedIncidentId}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#56D6B0] px-3.5 py-1.5 text-xs font-semibold text-[#080D16]"
              >
                <Lock className="h-3.5 w-3.5" />
                Human Close Incident
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Verification Decision</div>
              <div className="mt-1 text-xl font-bold text-[#36B8D8]">
                {latestVer.decision || latestVer.outcome || "PENDING"}
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Cause Removed</div>
              <div className={`mt-1 text-xl font-bold ${latestVer.cause_removed ? "text-[#56D6B0]" : "text-[#F4B95F]"}`}>
                {latestVer.cause_removed ? "YES" : "NO / PENDING"}
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Symptom Resolved</div>
              <div className={`mt-1 text-xl font-bold ${latestVer.symptom_resolved ? "text-[#56D6B0]" : "text-[#F4B95F]"}`}>
                {latestVer.symptom_resolved ? "YES" : "NO / PENDING"}
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Error Budget Consumed</div>
              <div className="mt-1 text-xl font-bold text-white">
                {errorBudget?.consumed_percent ?? errorBudget?.budget_consumed ?? 0}%
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
            <div className="mb-2 text-sm font-semibold text-white">Before / After Verification Details</div>
            <pre className="max-h-72 overflow-auto rounded-lg bg-[#080D16] p-3 text-xs text-slate-300">
              {JSON.stringify(latestVer, null, 2)}
            </pre>
          </div>
        </div>
      )}

      {/* TAB 2: Calibration & Post-Incident Reviews */}
      {tab === "calibration-pir" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Attribution Precision</div>
              <div className="mt-1 text-2xl font-bold text-[#56D6B0]">
                {calibration?.attribution_precision_pct != null ? `${calibration.attribution_precision_pct}%` : "N/A"}
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Correct Abstention Rate</div>
              <div className="mt-1 text-2xl font-bold text-[#36B8D8]">
                {calibration?.correct_abstention_rate_pct != null ? `${calibration.correct_abstention_rate_pct}%` : "N/A"}
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Verification Success Rate</div>
              <div className="mt-1 text-2xl font-bold text-[#8D83FF]">
                {calibration?.verification_success_rate_pct != null ? `${calibration.verification_success_rate_pct}%` : "N/A"}
              </div>
            </div>
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="text-xs text-slate-400">Optimization Success Rate</div>
              <div className="mt-1 text-2xl font-bold text-[#F4B95F]">
                {calibration?.optimization_success_rate_pct != null ? `${calibration.optimization_success_rate_pct}%` : "N/A"}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Post-Incident Reviews */}
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-semibold text-white">
                  <BookOpen className="h-4 w-4 text-[#36B8D8]" />
                  Post-Incident Reviews ({reviews.length})
                </div>
                <button
                  onClick={handleGeneratePir}
                  disabled={busy || !selectedIncidentId}
                  className="rounded-lg bg-[#56D6B0] px-3 py-1.5 text-xs font-semibold text-[#080D16]"
                >
                  Generate PIR
                </button>
              </div>
              <div className="space-y-2 text-xs">
                {reviews.length === 0 ? (
                  <div className="text-slate-400">No Post-Incident Reviews generated yet.</div>
                ) : (
                  reviews.map((r) => (
                    <div key={r.id} className="rounded-lg border border-[#172638] bg-[#111D2B] p-3">
                      <div className="font-semibold text-white">{r.summary}</div>
                      <div className="mt-1 text-slate-400">Root Cause: {r.root_cause}</div>
                      <div className="mt-0.5 text-slate-400">Action: {r.recovery_action}</div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Operator Correction Storage */}
            <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
              <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
                <CheckCircle2 className="h-4 w-4 text-[#F4B95F]" />
                Record Operator Correction ({corrections.length})
              </div>
              <form onSubmit={handleSaveCorrection} className="space-y-2.5 text-xs">
                <select
                  value={corrField}
                  onChange={(e) => setCorrField(e.target.value)}
                  className="w-full rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-2 text-slate-100 outline-none"
                >
                  <option value="root_cause">Root Cause Attribution</option>
                  <option value="severity">Severity Classification</option>
                  <option value="recovery_plan">Recovery Plan Selection</option>
                </select>
                <input
                  value={corrValue}
                  onChange={(e) => setCorrValue(e.target.value)}
                  placeholder="Corrected value..."
                  className="w-full rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-2 text-slate-100 outline-none"
                />
                <input
                  value={corrRationale}
                  onChange={(e) => setCorrRationale(e.target.value)}
                  placeholder="Rationale for future calibration..."
                  className="w-full rounded-lg border border-[#1E324A] bg-[#111D2B] px-3 py-2 text-slate-100 outline-none"
                />
                <button
                  type="submit"
                  disabled={busy || !selectedIncidentId}
                  className="rounded-lg bg-[#36B8D8] px-3.5 py-2 font-semibold text-[#080D16]"
                >
                  Save Correction
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Learning History */}
      {tab === "learning" && (
        <div className="rounded-xl border border-[#1E324A] bg-[#0C1421] p-4">
          <div className="mb-3 text-sm font-semibold text-white">Historical Decision & Optimization Learning</div>
          {optHistory.length === 0 && corrections.length === 0 ? (
            <div className="text-xs text-slate-400">No historical learning records yet.</div>
          ) : (
            <div className="space-y-2 text-xs">
              {optHistory.map((h) => (
                <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#172638] bg-[#111D2B] p-3">
                  <div>
                    <span className="font-semibold text-white">{h.service_name}</span> · {h.action_type}
                    <div className="text-[11px] text-slate-400">{h.summary}</div>
                  </div>
                  <span className="rounded bg-[#56D6B0]/15 px-2 py-0.5 font-semibold text-[#56D6B0]">
                    {h.outcome}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
