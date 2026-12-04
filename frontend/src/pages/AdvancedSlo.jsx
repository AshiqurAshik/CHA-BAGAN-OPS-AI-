import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import StatCard from "../components/dashboard/StatCard";
import { usePlatform } from "../context/PlatformContext";
import { apiRequest, normalizeApiError } from "../utils/api";

export default function AdvancedSlo() {
  const { environment } = usePlatform();
  const [services, setServices] = useState([]);
  const [scenarios, setScenarios] = useState([]);
  const [selectedService, setSelectedService] = useState("");
  const [selectedScenario, setSelectedScenario] = useState(environment);
  const [sloEval, setSloEval] = useState(null);
  const [metrics, setMetrics] = useState([]);
  const [serviceSummaries, setServiceSummaries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const seqRef = useRef(0);

  useEffect(() => {
    setSelectedScenario(environment);
  }, [environment]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      apiRequest("/slo/services", { signal: controller.signal }),
      apiRequest("/slo/scenarios", { signal: controller.signal }),
    ])
      .then(([svcs, scens]) => {
        setServices(svcs);
        setScenarios(scens);
        if (svcs.length > 0) {
          const pay = svcs.find((s) => s.service_name === "payments-api");
          setSelectedService(pay ? pay.id : svcs[0].id);
        } else {
          setLoading(false);
        }
      })
      .catch((err) => {
        if (err.name !== "AbortError") {
          setError(normalizeApiError(err, "R8_SLO"));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  const loadAdvanced = useCallback(
    async (signal) => {
      if (!selectedService) return;
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        const [evRes, metRes, svcTel] = await Promise.all([
          apiRequest(`/slo/evaluate/${selectedService}?scenarioId=${encodeURIComponent(selectedScenario)}`, { signal }),
          apiRequest(`/telemetry/metrics/${selectedService}?scenarioId=${encodeURIComponent(selectedScenario)}&limit=100`, { signal }),
          apiRequest(`/telemetry/services?scenarioId=${encodeURIComponent(selectedScenario)}`, { signal }),
        ]);
        if (seq !== seqRef.current) return;
        setSloEval(evRes);
        setMetrics(metRes || []);
        setServiceSummaries(svcTel || []);
      } catch (err) {
        if (err.name !== "AbortError" && seq === seqRef.current) {
          setError(normalizeApiError(err, "R8_SLO"));
        }
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [selectedService, selectedScenario]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadAdvanced(controller.signal);
    return () => controller.abort();
  }, [loadAdvanced]);

  const availSeries = useMemo(
    () =>
      (sloEval?.time_series || []).map((p) => ({
        time: new Date(p.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        availability: Number(p.sli),
      })),
    [sloEval]
  );

  const latencySeries = useMemo(
    () =>
      metrics
        .filter((m) => /latency|duration/i.test(String(m.metric_name || "")))
        .sort((a, b) => new Date(a.window_end) - new Date(b.window_end))
        .map((m) => ({
          time: new Date(m.window_end).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
          ms: Number(m.value),
        })),
    [metrics]
  );

  const burnCompare = useMemo(
    () =>
      (sloEval?.burn_rate?.tiers || []).map((t) => ({
        tier: `Tier ${t.tier}`,
        long: Number(t.long_burn_rate || 0),
        short: Number(t.short_burn_rate || 0),
        threshold: Number(t.threshold || 0),
      })),
    [sloEval]
  );

  const cls = sloEval?.classification;
  const completenessPct =
    cls && cls.total_requests > 0
      ? Number(((cls.eligible_requests / cls.total_requests) * 100).toFixed(1))
      : null;

  const selectedTel = serviceSummaries.find((s) => s.id === selectedService);

  return (
    <div className="space-y-6">
      <div className="sre-card flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center">
        <div>
          <h2 className="text-base font-semibold text-[#F1F5F9]">R8 — Advanced SLO Evaluation</h2>
          <p className="text-xs text-[#94A3B8]">
            Availability trend, latency series, rolling error budget, burn-rate comparison &amp; data completeness
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedService}
            onChange={(e) => setSelectedService(e.target.value)}
            className="rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9]"
          >
            {services.map((s) => (
              <option key={s.id} value={s.id}>{s.service_name}</option>
            ))}
          </select>

          <select
            value={selectedScenario}
            onChange={(e) => setSelectedScenario(e.target.value)}
            className="rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9]"
          >
            {scenarios.map((sc) => (
              <option key={sc} value={sc}>{sc}</option>
            ))}
          </select>

          <Button size="sm" variant="secondary" onClick={() => loadAdvanced()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-3 text-xs text-rose-200">
          {error.code}: {error.message}
        </div>
      )}

      {loading ? (
        <Card><Loader variant="shimmer" label="Evaluating advanced SLO metrics..." /></Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Rolling Window Availability"
              value={sloEval?.sli?.sli_percentage != null ? `${sloEval.sli.sli_percentage}%` : "No Data"}
              delta={`Target ${sloEval?.sli?.slo_target ?? 99.9}%`}
              tone={sloEval?.sli?.meets_slo === false ? "critical" : "success"}
            />
            <StatCard
              label="Data Completeness"
              value={completenessPct != null ? `${completenessPct}%` : "No Data"}
              delta={`${cls?.eligible_requests ?? 0} eligible / ${cls?.total_requests ?? 0} total`}
              tone="info"
            />
            <StatCard
              label="Observed p95 Latency"
              value={selectedTel?.latency_p95 != null ? `${selectedTel.latency_p95}ms` : "No Data"}
              delta="From R7 request observations"
              tone="warning"
            />
            <StatCard
              label="Error Budget Remaining"
              value={sloEval?.sli?.error_budget?.remaining_failures ?? "N/A"}
              delta={`${sloEval?.sli?.error_budget?.consumption_percentage ?? 0}% consumed`}
              tone={sloEval?.sli?.error_budget?.remaining_failures < 0 ? "critical" : "success"}
            />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Availability Reliability Timeline" subtitle="Bucketed SLI percentages returned by R1 evaluator">
              {availSeries.length === 0 ? (
                <div className="flex h-52 items-center justify-center rounded-lg border border-dashed border-slate-700/60 text-xs text-[#94A3B8]">
                  No time-series buckets available for {selectedScenario}
                </div>
              ) : (
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={availSeries}>
                      <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                      <XAxis dataKey="time" stroke="#94A3B8" fontSize={10} />
                      <YAxis domain={[Math.max(0, Math.floor((sloEval?.sli?.slo_target || 99) - 5)), 100]} stroke="#94A3B8" fontSize={10} />
                      <Tooltip contentStyle={{ backgroundColor: "#172638", borderColor: "#56D6B0", fontSize: 11, color: "#F1F5F9" }} />
                      <Area type="monotone" dataKey="availability" stroke="#56D6B0" fill="#56D6B0" fillOpacity={0.2} strokeWidth={2} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>

            <Card title="Latency Metric Series" subtitle="Duration / latency series from R7 metric_series">
              {latencySeries.length === 0 ? (
                <div className="flex h-52 items-center justify-center rounded-lg border border-dashed border-slate-700/60 text-xs text-[#94A3B8]">
                  No OTLP duration metric series ingested yet for this service/scenario
                </div>
              ) : (
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={latencySeries}>
                      <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                      <XAxis dataKey="time" stroke="#94A3B8" fontSize={10} />
                      <YAxis stroke="#94A3B8" fontSize={10} />
                      <Tooltip contentStyle={{ backgroundColor: "#172638", borderColor: "#F4B95F", fontSize: 11, color: "#F1F5F9" }} />
                      <Area type="monotone" dataKey="ms" stroke="#F4B95F" fill="#F4B95F" fillOpacity={0.2} strokeWidth={2} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card title="Burn-Rate Tier Comparison" subtitle="Long vs short window burn rates against tier thresholds">
              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={burnCompare}>
                    <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                    <XAxis dataKey="tier" stroke="#94A3B8" fontSize={10} />
                    <YAxis stroke="#94A3B8" fontSize={10} />
                    <Tooltip contentStyle={{ backgroundColor: "#172638", borderColor: "#36B8D8", fontSize: 11, color: "#F1F5F9" }} />
                    <Bar dataKey="long" name="Long (x)" fill="#36B8D8" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="short" name="Short (x)" fill="#8D83FF" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="threshold" name="Threshold (x)" fill="#F16D78" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card
              title="Backend Scope & Merchant Reliability Notice"
              subtitle="Explicit data contract status"
              action={<Badge tone="neutral">Backend Read-Only</Badge>}
            >
              <div className="space-y-3 text-xs text-[#94A3B8]">
                <p>
                  <span className="font-semibold text-[#F1F5F9]">Data Completeness:</span>{" "}
                  Evaluated {cls?.total_requests ?? 0} total request observations ({cls?.total_excluded ?? 0} excluded for canary, mesh rate-limit, or retries).
                </p>
                <div className="rounded-lg border border-slate-700/50 bg-[#080D16]/75 p-3">
                  <p className="font-semibold text-[#F4B95F]">72-Hour Archive &amp; Merchant Reliability</p>
                  <p className="mt-1">
                    Per-merchant reliability segmentation and dedicated 72-hour archival SLO endpoints are not exposed by the existing backend (`/api/slo/evaluate/:serviceId` provides 15-minute buckets and rolling window budgets).
                  </p>
                </div>
              </div>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
