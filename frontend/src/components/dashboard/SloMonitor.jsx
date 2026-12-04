import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  Target,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import Card from "../common/Card";
import Badge from "../common/Badge";
import Button from "../common/Button";
import Loader from "../common/Loader";
import StatCard from "./StatCard";
import { usePlatform } from "../../context/PlatformContext";
import { apiRequest } from "../../utils/api";

function ErrorBudgetGauge({ consumedPct = 0, status = "healthy" }) {
  const clamped = Math.min(100, Math.max(0, Number(consumedPct) || 0));
  const radius = 54;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;
  const strokeColor =
    status === "exhausted" ? "#F16D78" : status === "warning" ? "#F4B95F" : "#56D6B0";

  return (
    <div className="flex flex-col items-center justify-center py-2">
      <svg width="144" height="144" viewBox="0 0 144 144" role="img" aria-label="Error budget consumption gauge">
        <circle cx="72" cy="72" r={radius} fill="none" stroke="#172638" strokeWidth="12" />
        <circle
          cx="72"
          cy="72"
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="12"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 72 72)"
        />
        <text x="72" y="68" textAnchor="middle" fill="#F1F5F9" fontSize="20" fontWeight="700" fontFamily="JetBrains Mono, monospace">
          {clamped.toFixed(1)}%
        </text>
        <text x="72" y="88" textAnchor="middle" fill="#94A3B8" fontSize="10">
          Budget Used
        </text>
      </svg>
    </div>
  );
}

export default function SloMonitor() {
  const { environment } = usePlatform();
  const [services, setServices] = useState([]);
  const [scenarios, setScenarios] = useState([]);
  const [selectedService, setSelectedService] = useState("");
  const [selectedScenario, setSelectedScenario] = useState(environment);
  const [latencyObjectiveMs, setLatencyObjectiveMs] = useState("");
  const [data, setData] = useState(null);
  const [serviceTableRows, setServiceTableRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState("");
  const reqSeqRef = useRef(0);

  useEffect(() => {
    setSelectedScenario(environment);
  }, [environment]);

  useEffect(() => {
    const controller = new AbortController();
    async function init() {
      try {
        const [svcList, scenList] = await Promise.all([
          apiRequest("/slo/services", { signal: controller.signal }),
          apiRequest("/slo/scenarios", { signal: controller.signal }),
        ]);
        setServices(svcList);
        setScenarios(scenList);
        if (scenList.length > 0 && !scenList.includes(selectedScenario)) {
          setSelectedScenario(scenList[0]);
        }
        if (svcList.length > 0) {
          const gw = svcList.find((s) => s.service_name === "gateway-edge");
          setSelectedService(gw ? gw.id : svcList[0].id);
        } else {
          setLoading(false);
        }
      } catch (err) {
        if (err.name !== "AbortError") {
          setError(err.message);
          setLoading(false);
        }
      }
    }
    init();
    return () => controller.abort();
  }, []);

  const fetchEvaluation = useCallback(
    async (persist = false, externalSignal) => {
      if (!selectedService) return;
      const seq = ++reqSeqRef.current;
      setError("");
      if (persist) setEvaluating(true);
      else {
        setData(null);
        setLoading(true);
      }

      try {
        const latQ = latencyObjectiveMs && Number(latencyObjectiveMs) > 0
          ? `&latencyObjectiveMs=${encodeURIComponent(latencyObjectiveMs)}`
          : "";
        const path = `/slo/evaluate/${selectedService}?scenarioId=${encodeURIComponent(
          selectedScenario
        )}${latQ}`;
        const result = await apiRequest(path, {
          method: persist ? "POST" : "GET",
          signal: externalSignal,
        });
        if (seq !== reqSeqRef.current) return;
        setData(result);
      } catch (err) {
        if (err.name !== "AbortError" && seq === reqSeqRef.current) {
          setError(err.message);
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
          setEvaluating(false);
        }
      }
    },
    [selectedService, selectedScenario, latencyObjectiveMs]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchEvaluation(false, controller.signal);
    return () => controller.abort();
  }, [fetchEvaluation]);

  useEffect(() => {
    if (!services.length || !selectedScenario) return undefined;
    const controller = new AbortController();
    Promise.all(
      services.map((s) =>
        apiRequest(`/slo/evaluate/${s.id}?scenarioId=${encodeURIComponent(selectedScenario)}`, {
          signal: controller.signal,
        })
          .then((res) => ({ service: s, eval: res }))
          .catch(() => ({ service: s, eval: null }))
      )
    ).then((rows) => {
      if (!controller.signal.aborted) {
        setServiceTableRows(rows);
      }
    });
    return () => controller.abort();
  }, [services, selectedScenario]);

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

  const latency = data?.latency;
  const chartData = useMemo(
    () =>
      (data?.time_series || []).map((p) => ({
        time: new Date(p.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        sli: Number(p.sli),
        p50: p.p50_ms != null ? Number(p.p50_ms) : null,
        p95: p.p95_ms != null ? Number(p.p95_ms) : null,
        p99: p.p99_ms != null ? Number(p.p99_ms) : null,
      })),
    [data]
  );
  const hasLatencyPoints = useMemo(() => chartData.some((c) => c.p95 !== null), [chartData]);

  const burnChartData = useMemo(
    () =>
      (burn?.tiers || []).map((t) => ({
        name: `T${t.tier} (${t.short_window})`,
        long: Number(t.long_burn_rate || 0),
        short: Number(t.short_burn_rate || 0),
        threshold: Number(t.threshold || 0),
      })),
    [burn]
  );

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="sre-card flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">Service</label>
            <select
              value={selectedService}
              onChange={(e) => setSelectedService(e.target.value)}
              className="mt-1 rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9] focus:border-[#36B8D8] focus:outline-none"
            >
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.service_name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">Scenario</label>
            <select
              value={selectedScenario}
              onChange={(e) => setSelectedScenario(e.target.value)}
              className="mt-1 rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9] focus:border-[#36B8D8] focus:outline-none"
            >
              {scenarios.map((sc) => (
                <option key={sc} value={sc}>
                  {sc}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[#94A3B8]">Latency Target (ms, opt)</label>
            <input
              type="number"
              min="1"
              placeholder="e.g. 250"
              value={latencyObjectiveMs}
              onChange={(e) => setLatencyObjectiveMs(e.target.value)}
              className="mt-1 w-28 rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 text-xs text-[#F1F5F9] placeholder:text-[#94A3B8]/50 focus:border-[#36B8D8] focus:outline-none"
            />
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
        <div className="rounded-xl border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {loading ? (
        <Card><Loader variant="shimmer" label="Loading SLO telemetry..." /></Card>
      ) : !data ? (
        <Card><p className="text-sm text-[#94A3B8]">No SLO configuration found.</p></Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <StatCard
              label="Current SLI"
              value={sli.sli_percentage !== null ? `${sli.sli_percentage}%` : "Insufficient Data"}
              delta={`Target: ${sli.slo_target}% (${sli.window_days}d)`}
              icon={Target}
              tone={statusTone}
            />
            <StatCard
              label="Error Rate"
              value={sli.error_rate_percentage !== null ? `${sli.error_rate_percentage}%` : "N/A"}
              delta={`${cls.failed_requests} failed / ${cls.eligible_requests} eligible`}
              icon={AlertTriangle}
              tone={sli.meets_slo === false ? "critical" : "info"}
            />
            <StatCard
              label="Error Budget Remaining"
              value={budget.status === "insufficient_data" ? "N/A" : `${budget.remaining_failures} req`}
              delta={
                budget.consumption_percentage !== null
                  ? `${budget.consumption_percentage}% consumed`
                  : "No eligible requests"
              }
              icon={ShieldCheck}
              tone={budget.status === "exhausted" ? "critical" : budget.status === "warning" ? "warning" : "success"}
            />
            <StatCard
              label="Latency (p50 / p95 / p99)"
              value={latency?.p95_ms != null ? `${latency.p95_ms}ms p95` : "No Data"}
              delta={
                latency?.p95_ms != null
                  ? `p50=${latency.p50_ms ?? "N/A"}ms • p99=${latency.p99_ms ?? "N/A"}ms${latency.objective_ms ? ` (obj <=${latency.objective_ms}ms)` : ""}`
                  : `Source: ${data?.telemetry_source || "NO_DATA"}`
              }
              icon={Activity}
              tone={
                latency?.status === "BREACHING"
                  ? "critical"
                  : latency?.status === "HEALTHY"
                  ? "success"
                  : "info"
              }
            />
            <StatCard
              label="Alert Tier"
              value={
                burn.triggered_tier
                  ? `Tier ${burn.triggered_tier.tier}`
                  : burn.alert_status === "insufficient_data"
                  ? "No Data"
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

          {/* Separate Latency Trend Chart when duration samples exist */}
          <Card
            title="Latency Trend (p50 / p95 / p99)"
            subtitle={`Measured request latency percentiles (${data?.telemetry_source || "NO_DATA"})`}
            action={
              <Badge tone={latency?.status === "BREACHING" ? "critical" : latency?.status === "HEALTHY" ? "success" : "neutral"}>
                {latency?.status || "NO_DATA"}
              </Badge>
            }
          >
            {!hasLatencyPoints ? (
              <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-slate-700/60 bg-[#080D16]/60 text-xs text-[#94A3B8]">
                No latency samples available in {selectedScenario} for this service.
              </div>
            ) : (
              <div className="h-44 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData}>
                    <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                    <XAxis dataKey="time" stroke="#94A3B8" fontSize={10} />
                    <YAxis stroke="#94A3B8" fontSize={10} unit="ms" />
                    <Tooltip contentStyle={{ backgroundColor: "#172638", borderColor: "#F4B95F", fontSize: 11, color: "#F1F5F9" }} />
                    {latency?.objective_ms && <ReferenceLine y={latency.objective_ms} stroke="#F16D78" strokeDasharray="4 4" />}
                    <Area type="monotone" dataKey="p95" name="p95 ms" stroke="#F4B95F" fill="#F4B95F" fillOpacity={0.18} strokeWidth={2} />
                    <Area type="monotone" dataKey="p50" name="p50 ms" stroke="#56D6B0" fill="#56D6B0" fillOpacity={0.1} strokeWidth={1.5} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </Card>

          {/* SLI Chart + Error Budget Gauge */}
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <Card
                title="SLO Achievement Over Time"
                subtitle="15-minute bucketed SLI against configured SLO objective"
                action={<Badge tone={statusTone}>{sli.status}</Badge>}
              >
                {chartData.length === 0 ? (
                  <div className="flex h-52 items-center justify-center rounded-lg border border-dashed border-slate-700/60 bg-[#080D16]/60 text-xs text-[#94A3B8]">
                    Insufficient time-series data for chart
                  </div>
                ) : (
                  <div className="h-52 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart data={chartData}>
                        <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                        <XAxis dataKey="time" stroke="#94A3B8" fontSize={10} />
                        <YAxis domain={[Math.max(0, Math.floor(sli.slo_target - 5)), 100]} stroke="#94A3B8" fontSize={10} />
                        <Tooltip contentStyle={{ backgroundColor: "#172638", borderColor: "#36B8D8", fontSize: 11, color: "#F1F5F9" }} />
                        <ReferenceLine y={sli.slo_target} stroke="#56D6B0" strokeDasharray="4 4" />
                        <Area type="monotone" dataKey="sli" stroke="#36B8D8" fill="#36B8D8" fillOpacity={0.18} strokeWidth={2} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </Card>
            </div>

            <Card
              title="Error Budget Gauge"
              subtitle={`Rolling ${sli.window_days}-day window`}
              action={
                <Badge tone={budget.status === "exhausted" ? "critical" : budget.status === "warning" ? "warning" : "success"}>
                  {budget.status}
                </Badge>
              }
            >
              <ErrorBudgetGauge consumedPct={budget.consumption_percentage ?? 0} status={budget.status} />
              <div className="mt-2 space-y-2 border-t border-slate-700/40 pt-3 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#94A3B8]">Allowed Failures</span>
                  <span className="font-mono text-[#F1F5F9]">{budget.allowed_failures}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#94A3B8]">Consumed Failures</span>
                  <span className="font-mono text-[#F1F5F9]">{budget.consumed_failures}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#94A3B8]">Remaining Budget</span>
                  <span className={`font-mono ${budget.remaining_failures < 0 ? "text-[#F16D78]" : "text-[#56D6B0]"}`}>
                    {budget.remaining_failures}
                  </span>
                </div>
              </div>
            </Card>
          </div>

          {/* Burn Rate Chart + Request Classification */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card
              title="Multi-Window Burn Rate Comparison"
              subtitle="Triggers only when BOTH long and short windows exceed threshold"
            >
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={burnChartData}>
                    <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                    <XAxis dataKey="name" stroke="#94A3B8" fontSize={10} />
                    <YAxis stroke="#94A3B8" fontSize={10} />
                    <Tooltip contentStyle={{ backgroundColor: "#172638", borderColor: "#36B8D8", fontSize: 11, color: "#F1F5F9" }} />
                    <Bar dataKey="long" name="Long Window (x)" fill="#36B8D8" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="short" name="Short Window (x)" fill="#8D83FF" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="threshold" name="Threshold (x)" fill="#F4B95F" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card title="Request Classification" subtitle="Eligible vs excluded observations">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="sre-elevated p-3">
                  <span className="text-[#94A3B8]">Total Observations</span>
                  <p className="mt-1 font-mono text-lg font-semibold text-[#F1F5F9]">{cls.total_requests}</p>
                </div>
                <div className="sre-elevated p-3">
                  <span className="text-[#94A3B8]">Eligible Requests</span>
                  <p className="mt-1 font-mono text-lg font-semibold text-[#36B8D8]">{cls.eligible_requests}</p>
                </div>
                <div className="sre-elevated p-3">
                  <span className="text-[#94A3B8]">Successful</span>
                  <p className="mt-1 font-mono text-base font-semibold text-[#56D6B0]">{cls.successful_requests}</p>
                </div>
                <div className="sre-elevated p-3">
                  <span className="text-[#94A3B8]">Failed</span>
                  <p className="mt-1 font-mono text-base font-semibold text-[#F16D78]">{cls.failed_requests}</p>
                </div>
              </div>

              <div className="mt-4 space-y-2 border-t border-slate-700/40 pt-3 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#94A3B8]">Excluded: Canary</span>
                  <span className="font-mono text-[#F1F5F9]">{cls.excluded_canary}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#94A3B8]">Excluded: Mesh Rejected</span>
                  <span className="font-mono text-[#F1F5F9]">{cls.excluded_mesh_rejected}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#94A3B8]">Excluded: Retry Attempts</span>
                  <span className="font-mono text-[#F1F5F9]">{cls.excluded_retry}</span>
                </div>
                <div className="flex justify-between font-medium">
                  <span className="text-[#F1F5F9]">Total Excluded</span>
                  <span className="font-mono text-[#36B8D8]">{cls.total_excluded}</span>
                </div>
              </div>
            </Card>
          </div>

          {/* Service Reliability Table */}
          <Card title="Service Reliability Table" subtitle={`SLO compliance across edge-path services (${selectedScenario})`}>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-700/50 text-[#94A3B8]">
                  <tr>
                    <th className="py-2 pr-4">Service</th>
                    <th className="py-2 pr-4">SLI</th>
                    <th className="py-2 pr-4">Objective</th>
                    <th className="py-2 pr-4">Budget Remaining</th>
                    <th className="py-2 pr-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/35">
                  {serviceTableRows.map(({ service, eval: ev }) => {
                    const rowSli = ev?.sli;
                    const tone =
                      rowSli?.status === "healthy"
                        ? "success"
                        : rowSli?.status === "breached"
                        ? "critical"
                        : "neutral";
                    return (
                      <tr
                        key={service.id}
                        onClick={() => setSelectedService(service.id)}
                        className={`cursor-pointer hover:bg-[#172638]/60 ${selectedService === service.id ? "bg-[#172638]" : ""}`}
                      >
                        <td className="py-2.5 pr-4 font-mono text-[#36B8D8]">{service.service_name}</td>
                        <td className="py-2.5 pr-4 font-mono text-[#F1F5F9]">
                          {rowSli?.sli_percentage != null ? `${rowSli.sli_percentage}%` : "N/A"}
                        </td>
                        <td className="py-2.5 pr-4 font-mono text-[#94A3B8]">
                          {rowSli?.slo_target != null ? `${rowSli.slo_target}%` : "99.9%"}
                        </td>
                        <td className="py-2.5 pr-4 font-mono text-[#F1F5F9]">
                          {rowSli?.error_budget?.remaining_failures ?? "N/A"}
                        </td>
                        <td className="py-2.5 pr-4">
                          <Badge tone={tone}>{rowSli?.status || "no_config"}</Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
