import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  Target,
} from "lucide-react";
import Card from "../common/Card";
import Badge from "../common/Badge";
import Button from "../common/Button";
import Loader from "../common/Loader";
import StatCard from "./StatCard";
import { apiRequest } from "../../utils/api";

function SliChart({ points = [], target = 99.9 }) {
  if (!points.length) {
    return (
      <div className="flex h-48 items-center justify-center rounded-lg border border-dashed border-slate-800 bg-slate-900/30 text-xs text-slate-400">
        Insufficient time-series data for chart
      </div>
    );
  }

  const width = 640;
  const height = 180;
  const pad = 24;
  const minVal = Math.min(target - 1, ...points.map((p) => p.sli));
  const maxVal = 100;
  const range = Math.max(0.5, maxVal - minVal);

  const toX = (idx) =>
    points.length === 1
      ? width / 2
      : pad + (idx / (points.length - 1)) * (width - pad * 2);
  const toY = (val) =>
    height - pad - ((val - minVal) / range) * (height - pad * 2);

  const pathD = points
    .map((p, idx) => `${idx === 0 ? "M" : "L"} ${toX(idx)} ${toY(p.sli)}`)
    .join(" ");
  const targetY = toY(target);

  return (
    <div className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-48 w-full min-w-[420px]"
        role="img"
        aria-label="SLI performance over time"
      >
        <line
          x1={pad}
          y1={targetY}
          x2={width - pad}
          y2={targetY}
          stroke="#22d3ee"
          strokeDasharray="4 4"
          strokeWidth="1.5"
        />
        <text x={width - pad - 4} y={targetY - 6} textAnchor="end" fill="#22d3ee" fontSize="10">
          Target {target}%
        </text>
        <path d={pathD} fill="none" stroke="#38bdf8" strokeWidth="2.5" strokeLinecap="round" />
        {points.map((p, idx) => (
          <circle key={p.timestamp} cx={toX(idx)} cy={toY(p.sli)} r="3.5" fill="#0ea5e9" />
        ))}
      </svg>
    </div>
  );
}

export default function SloMonitor() {
  const [services, setServices] = useState([]);
  const [scenarios, setScenarios] = useState([]);
  const [selectedService, setSelectedService] = useState("");
  const [selectedScenario, setSelectedScenario] = useState("");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const [svcList, scenList] = await Promise.all([
          apiRequest("/slo/services"),
          apiRequest("/slo/scenarios"),
        ]);
        if (!active) return;
        setServices(svcList);
        setScenarios(scenList);
        if (scenList.length > 0) {
          setSelectedScenario(scenList[0]);
        }
        if (svcList.length > 0) {
          const gw = svcList.find((s) => s.service_name === "gateway-edge");
          setSelectedService(gw ? gw.id : svcList[0].id);
        } else {
          setLoading(false);
        }
      } catch (err) {
        if (active) {
          setError(err.message);
          setLoading(false);
        }
      }
    }
    init();
    return () => {
      active = false;
    };
  }, []);

  const fetchEvaluation = useCallback(
    async (persist = false) => {
      if (!selectedService) return;
      setError("");
      if (persist) setEvaluating(true);
      else {
        setData(null);
        setLoading(true);
      }

      try {
        const path = `/slo/evaluate/${selectedService}?scenarioId=${encodeURIComponent(
          selectedScenario
        )}`;
        const result = await apiRequest(path, {
          method: persist ? "POST" : "GET",
        });
        setData(result);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
        setEvaluating(false);
      }
    },
    [selectedService, selectedScenario]
  );

  useEffect(() => {
    fetchEvaluation(false);
  }, [fetchEvaluation]);

  const sli = data?.sli;
  const budget = sli?.error_budget;
  const burn = data?.burn_rate;
  const cls = data?.classification;

  const statusTone =
    sli?.status === "healthy"
      ? "success"
      : sli?.status === "breached"
      ? "critical"
      : "warning";

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800/90 bg-[#0b1220] p-4 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-400">
              Service
            </label>
            <select
              value={selectedService}
              onChange={(e) => setSelectedService(e.target.value)}
              className="mt-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
            >
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.service_name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-400">
              Scenario
            </label>
            <select
              value={selectedScenario}
              onChange={(e) => setSelectedScenario(e.target.value)}
              className="mt-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
            >
              {scenarios.map((sc) => (
                <option key={sc} value={sc}>
                  {sc}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => fetchEvaluation(false)}
            disabled={loading || evaluating}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => fetchEvaluation(true)}
            disabled={loading || evaluating}
          >
            <Activity className="h-3.5 w-3.5" />
            {evaluating ? "Evaluating..." : "Evaluate & Save"}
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
          <Loader label="Loading SLO telemetry..." />
        </Card>
      ) : !data ? (
        <Card>
          <p className="text-sm text-slate-400">No SLO configuration found.</p>
        </Card>
      ) : (
        <>
          {/* A. SLO Overview */}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label="Current SLI"
              value={
                sli.sli_percentage !== null ? `${sli.sli_percentage}%` : "Insufficient Data"
              }
              delta={`Target: ${sli.slo_target}% (${sli.window_days}d)`}
              icon={Target}
              tone={statusTone}
            />
            <StatCard
              label="Error Rate"
              value={
                sli.error_rate_percentage !== null
                  ? `${sli.error_rate_percentage}%`
                  : "N/A"
              }
              delta={`${cls.failed_requests} failed / ${cls.eligible_requests} eligible`}
              icon={AlertTriangle}
              tone={sli.meets_slo === false ? "critical" : "info"}
            />
            <StatCard
              label="Error Budget Remaining"
              value={
                budget.status === "insufficient_data"
                  ? "N/A"
                  : `${budget.remaining_failures} req`
              }
              delta={
                budget.consumption_percentage !== null
                  ? `${budget.consumption_percentage}% consumed`
                  : "No eligible requests"
              }
              icon={ShieldCheck}
              tone={
                budget.status === "exhausted"
                  ? "critical"
                  : budget.status === "warning"
                  ? "warning"
                  : "success"
              }
            />
            <StatCard
              label="Alert Tier"
              value={
                burn.triggered_tier
                  ? `Tier ${burn.triggered_tier.tier}`
                  : burn.alert_status === "insufficient_data"
                  ? "Insufficient Data"
                  : "Healthy"
              }
              delta={
                burn.triggered_tier
                  ? `Threshold ${burn.triggered_tier.threshold}x`
                  : "No active burn-rate alert"
              }
              icon={CheckCircle2}
              tone={burn.triggered_tier ? "critical" : "success"}
            />
          </div>

          {/* B & C. SLI Chart + Error Budget */}
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <Card
                title="SLI Performance Over Time"
                subtitle="15-minute bucketed SLI against configured SLO target"
                action={<Badge tone={statusTone}>{sli.status}</Badge>}
              >
                <SliChart points={data.time_series} target={sli.slo_target} />
              </Card>
            </div>

            <Card
              title="Error Budget"
              subtitle={`Rolling ${sli.window_days}-day window`}
              action={
                <Badge
                  tone={
                    budget.status === "exhausted"
                      ? "critical"
                      : budget.status === "warning"
                      ? "warning"
                      : "success"
                  }
                >
                  {budget.status}
                </Badge>
              }
            >
              <div className="space-y-4">
                <div>
                  <div className="mb-1.5 flex justify-between text-xs">
                    <span className="text-slate-400">Consumption</span>
                    <span className="font-mono text-slate-200">
                      {budget.consumption_percentage ?? 0}%
                    </span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full rounded-full transition-all ${
                        budget.status === "exhausted"
                          ? "bg-rose-500"
                          : budget.status === "warning"
                          ? "bg-amber-400"
                          : "bg-cyan-400"
                      }`}
                      style={{
                        width: `${Math.min(100, Math.max(0, budget.consumption_percentage || 0))}%`,
                      }}
                    />
                  </div>
                </div>

                <div className="space-y-2 border-t border-slate-800/80 pt-3 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Allowed Failures</span>
                    <span className="font-mono text-slate-200">{budget.allowed_failures}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Consumed Failures</span>
                    <span className="font-mono text-slate-200">{budget.consumed_failures}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Remaining Budget</span>
                    <span
                      className={`font-mono ${
                        budget.remaining_failures < 0 ? "text-rose-400" : "text-emerald-400"
                      }`}
                    >
                      {budget.remaining_failures}
                    </span>
                  </div>
                </div>
              </div>
            </Card>
          </div>

          {/* D & E. Burn Rate Ladder + Request Classification */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card
              title="Multi-Window Burn Rate Ladder"
              subtitle="Triggers only when BOTH long and short windows exceed threshold"
            >
              <div className="space-y-2.5">
                {burn.tiers.map((t) => (
                  <div
                    key={t.tier}
                    className={`flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-xs ${
                      t.triggered
                        ? "border-rose-500/40 bg-rose-500/10"
                        : "border-slate-800 bg-slate-900/40"
                    }`}
                  >
                    <div>
                      <p className="font-semibold text-slate-100">
                        Tier {t.tier}{" "}
                        <span className="font-normal text-slate-400">
                          ({t.long_window} / {t.short_window})
                        </span>
                      </p>
                      <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                        Long: {t.long_burn_rate ?? "N/A"}x • Short: {t.short_burn_rate ?? "N/A"}x •
                        Req: {t.threshold}x
                      </p>
                    </div>
                    <Badge
                      tone={
                        t.triggered
                          ? "critical"
                          : t.status === "insufficient_data"
                          ? "warning"
                          : "neutral"
                      }
                    >
                      {t.triggered ? "Triggered" : t.status === "insufficient_data" ? "No Data" : "OK"}
                    </Badge>
                  </div>
                ))}
              </div>
            </Card>

            <Card
              title="Request Classification"
              subtitle="Eligible vs excluded observations"
            >
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                  <span className="text-slate-400">Total Observations</span>
                  <p className="mt-1 font-mono text-lg font-semibold text-slate-100">
                    {cls.total_requests}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                  <span className="text-slate-400">Eligible Requests</span>
                  <p className="mt-1 font-mono text-lg font-semibold text-cyan-300">
                    {cls.eligible_requests}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                  <span className="text-slate-400">Successful</span>
                  <p className="mt-1 font-mono text-base font-semibold text-emerald-400">
                    {cls.successful_requests}
                  </p>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3">
                  <span className="text-slate-400">Failed</span>
                  <p className="mt-1 font-mono text-base font-semibold text-rose-400">
                    {cls.failed_requests}
                  </p>
                </div>
              </div>

              <div className="mt-4 space-y-2 border-t border-slate-800/80 pt-3 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-400">Excluded: Canary</span>
                  <span className="font-mono text-slate-200">{cls.excluded_canary}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Excluded: Mesh Rejected</span>
                  <span className="font-mono text-slate-200">{cls.excluded_mesh_rejected}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Excluded: Retry Attempts</span>
                  <span className="font-mono text-slate-200">{cls.excluded_retry}</span>
                </div>
                <div className="flex justify-between font-medium">
                  <span className="text-slate-300">Total Excluded</span>
                  <span className="font-mono text-slate-100">{cls.total_excluded}</span>
                </div>
              </div>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
