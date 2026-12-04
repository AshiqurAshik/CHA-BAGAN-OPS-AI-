import React, { useCallback, useEffect, useState } from "react";
import { Play, RefreshCw, RotateCcw } from "lucide-react";
import Badge from "../common/Badge";
import Button from "../common/Button";
import { apiRequest, normalizeApiError } from "../../utils/api";

export default function TestConsole() {
  const [tests, setTests] = useState([]);
  const [history, setHistory] = useState([]);
  const [runningId, setRunningId] = useState(null);
  const [progressText, setProgressText] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadTests = useCallback(async (signal) => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest("/telemetry/tests", { signal });
      setTests(data.tests || []);
      setHistory(data.history || []);
    } catch (err) {
      if (err.name !== "AbortError") {
        setError(normalizeApiError(err, "R7_TEST_CONSOLE"));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadTests(controller.signal);
    return () => controller.abort();
  }, [loadTests]);

  async function handleRun(testId = null) {
    if (runningId) return;
    setRunningId(testId || "ALL");
    setError(null);
    setProgressText(testId ? `Executing ${testId} against backend + PostgreSQL...` : "Executing full R7 suite (TC01–TC15)...");
    try {
      const res = await apiRequest("/telemetry/tests/run", {
        method: "POST",
        timeoutMs: 60000,
        body: JSON.stringify(testId ? { testId } : {}),
      });
      setProgressText(
        `Run ${res.run_id.slice(0, 8)} finished: ${res.passed}/${res.total} passed (${res.failed} failed)`
      );
      await loadTests();
    } catch (err) {
      setError(normalizeApiError(err, "R7_TEST_RUN"));
      setProgressText("");
    } finally {
      setRunningId(null);
    }
  }

  async function handleRetryFailed() {
    const failedTests = tests.filter((t) => t.latest?.status === "FAIL");
    if (failedTests.length === 0 || runningId) return;
    setError(null);
    for (const ft of failedTests) {
      setRunningId(ft.id);
      setProgressText(`Retrying failed test ${ft.id}...`);
      try {
        await apiRequest("/telemetry/tests/run", {
          method: "POST",
          timeoutMs: 30000,
          body: JSON.stringify({ testId: ft.id }),
        });
      } catch (err) {
        setError(normalizeApiError(err, "R7_TEST_RETRY"));
      }
    }
    setRunningId(null);
    setProgressText("Completed retry of failed tests.");
    await loadTests();
  }

  const passedCount = tests.filter((t) => t.latest?.status === "PASS").length;
  const failedCount = tests.filter((t) => t.latest?.status === "FAIL").length;
  const completedCount = passedCount + failedCount;

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#293B55] bg-[#0B1220] p-3">
        <div>
          <p className="font-semibold text-[#F1F5F9]">R7 Backend Verification Suite (TC01–TC15)</p>
          <p className="text-[#94A3B8]">
            Executes real ingestion, Collector/exporter failure, diagnostics, and R1–R6 integration assertions in backend + Neon.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" onClick={() => handleRun(null)} disabled={Boolean(runningId) || loading}>
            <Play className="h-3.5 w-3.5" />
            {runningId === "ALL" ? "Running All..." : "Run All Tests"}
          </Button>
          {failedCount > 0 && (
            <Button size="sm" variant="secondary" onClick={handleRetryFailed} disabled={Boolean(runningId)}>
              <RotateCcw className="h-3.5 w-3.5" />
              Retry Failed ({failedCount})
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={() => loadTests()} disabled={Boolean(runningId) || loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {(progressText || completedCount > 0) && (
        <div className="rounded-lg border border-[#293B55] bg-[#0B1220] p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[#F1F5F9]">{progressText || `Latest results: ${passedCount} PASS / ${failedCount} FAIL`}</span>
            <span className="font-mono text-[#94A3B8]">{completedCount}/{tests.length || 15} run</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#172437]">
            <div
              className={`h-full transition-all ${failedCount > 0 ? "bg-[#F59E0B]" : "bg-[#10B981]"}`}
              style={{ width: `${tests.length ? Math.round((completedCount / tests.length) * 100) : 0}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-rose-200">
          <span className="font-mono font-semibold">{error.code}</span>: {error.message}
        </div>
      )}

      <div className="space-y-2">
        {tests.map((t) => {
          const st = t.latest?.status || "NOT_RUN";
          const tone = st === "PASS" ? "success" : st === "FAIL" ? "critical" : "neutral";
          return (
            <div key={t.id} className="flex flex-col justify-between gap-2 rounded-lg border border-[#293B55] bg-[#0B1220] p-3 sm:flex-row sm:items-center">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-cyan-300">{t.id}</span>
                  <span className="font-medium text-[#F1F5F9]">{t.name}</span>
                  <Badge tone={tone}>{runningId === t.id ? "RUNNING" : st}</Badge>
                </div>
                <p className="text-[#94A3B8]">{t.description}</p>
                {t.latest?.details && <p className="font-mono text-[11px] text-[#10B981]">Result: {t.latest.details}</p>}
                {t.latest?.failure_reason && <p className="font-mono text-[11px] text-[#EF4444]">Failure: {t.latest.failure_reason}</p>}
                {t.latest?.executed_at && (
                  <p className="text-[10px] text-[#94A3B8]">
                    Executed: {new Date(t.latest.executed_at).toLocaleString()} ({t.latest.duration_ms}ms)
                  </p>
                )}
              </div>
              <Button size="sm" variant="secondary" onClick={() => handleRun(t.id)} disabled={Boolean(runningId)}>
                <Play className="h-3 w-3" />
                Run
              </Button>
            </div>
          );
        })}
      </div>

      {history.length > 0 && (
        <div className="rounded-lg border border-[#293B55] bg-[#0B1220] p-3 space-y-1.5">
          <p className="font-semibold text-[#F1F5F9]">Test Execution History</p>
          {history.map((h) => (
            <div key={h.run_id} className="flex flex-wrap items-center justify-between gap-2 border-t border-[#293B55]/50 pt-1.5 text-[11px]">
              <span className="font-mono text-[#F1F5F9]">
                Run {h.run_id.slice(0, 8)} • Scope: {h.scope} • {h.passed}/{h.total} passed
              </span>
              <span className="text-[#94A3B8]">{new Date(h.completed_at).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
