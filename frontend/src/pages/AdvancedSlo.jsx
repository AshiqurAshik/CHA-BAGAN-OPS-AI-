import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  Clock,
  Download,
  FileCode2,
  Gauge,
  RefreshCw,
  ShieldAlert,
  Users,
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
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import StatCard from "../components/dashboard/StatCard";
import { usePlatform } from "../context/PlatformContext";
import { apiRequest, normalizeApiError } from "../utils/api";

function statusTone(st) {
  if (st === "HEALTHY" || st === "PASS" || st === "OK" || st === "RECOVERED") return "success";
  if (st === "BREACHING" || st === "FIRING" || st === "NO_DATA") return "critical";
  if (st === "INSUFFICIENT_TRAFFIC" || st === "WARN" || st === "INSUFFICIENT_DATA") return "warning";
  return "neutral";
}

export default function AdvancedSlo() {
  const { environment } = usePlatform();
  const [services, setServices] = useState([]);
  const [scenarios, setScenarios] = useState([]);
  const [selectedService, setSelectedService] = useState("");
  const [selectedScenario, setSelectedScenario] = useState(environment);
  const [hours, setHours] = useState(72);
  const [latencyObjectiveMs, setLatencyObjectiveMs] = useState(250);
  const [minTrafficRequests, setMinTrafficRequests] = useState(100);
  const [selectedMerchant, setSelectedMerchant] = useState("");
  const [sloType, setSloType] = useState("all");
  const [exportFormat, setExportFormat] = useState("prometheus");

  const [evalData, setEvalData] = useState(null);
  const [exportData, setExportData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [persisting, setPersisting] = useState(false);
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
        setServices(svcs || []);
        setScenarios(scens || []);
        if ((svcs || []).length > 0) {
          const pay = svcs.find((s) => s.service_name === "payments-api");
          setSelectedService(pay ? pay.id : svcs[0].id);
        } else {
          setLoading(false);
        }
      })
      .catch((err) => {
        if (err.name !== "AbortError") {
          setError(normalizeApiError(err, "R8_INIT"));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  const loadEvaluation = useCallback(
    async (persist = false, externalSignal) => {
      if (!selectedService) return;
      const seq = ++seqRef.current;
      if (persist) setPersisting(true);
      else setLoading(true);
      setError(null);

      const qs = new URLSearchParams({
        scenarioId: selectedScenario,
        hours: String(hours),
        latencyObjectiveMs: String(latencyObjectiveMs),
        minTrafficRequests: String(minTrafficRequests),
        sloType,
      });
      if (selectedMerchant) qs.set("merchantId", selectedMerchant);

      try {
        const [adv, exp] = await Promise.all([
          apiRequest(`/slo/advanced/${selectedService}?${qs.toString()}`, {
            method: persist ? "POST" : "GET",
            signal: externalSignal,
          }),
          apiRequest(
            `/slo/advanced/${selectedService}/export?format=${encodeURIComponent(
              exportFormat
            )}&latencyObjectiveMs=${latencyObjectiveMs}&minTrafficRequests=${minTrafficRequests}`,
            { signal: externalSignal }
          ),
        ]);
        if (seq !== seqRef.current) return;
        setEvalData(adv);
        setExportData(exp);
      } catch (err) {
        if (err.name !== "AbortError" && seq === seqRef.current) {
          setError(normalizeApiError(err, "R8_EVALUATION"));
        }
      } finally {
        if (seq === seqRef.current) {
          setLoading(false);
          setPersisting(false);
        }
      }
    },
    [selectedService, selectedScenario, hours, latencyObjectiveMs, minTrafficRequests, selectedMerchant, sloType, exportFormat]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadEvaluation(false, controller.signal);
    return () => controller.abort();
  }, [loadEvaluation]);

  function handleDownloadYaml() {
    if (!exportData?.yaml) return;
    const blob = new Blob([exportData.yaml], { type: "application/yaml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = exportData.filename || `slo-rules-${exportFormat}.yaml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const availSeries = useMemo(
    () =>
      (evalData?.time_series_1m || []).map((b) => ({
        time: b.minute_bst ? b.minute_bst.slice(11, 16) : "",
        sli: b.sli_percentage ?? 0,
        requests: b.requests,
        errors: b.errors,
      })),
    [evalData]
  );

  const latencySeries = useMemo(
    () =>
      (evalData?.latency_slo?.time_series || []).map((b) => ({
        time: b.minute_bst ? b.minute_bst.slice(11, 16) : "",
        p95: b.p95_ms,
      })),
    [evalData]
  );

  const tierChartData = useMemo(
    () =>
      (evalData?.alerts?.tiers || []).map((t) => ({
        name: `T${t.tier} (${t.short_window})`,
        long: Number(t.long_burn_rate || 0),
        short: Number(t.short_burn_rate || 0),
        threshold: Number(t.threshold || 0),
      })),
    [evalData]
  );

  const ov = evalData?.overview;
  const integrity = evalData?.telemetry_integrity;
  const lat = evalData?.latency_slo;
  const merch = evalData?.merchant_slo;
  const lowGuard = evalData?.low_traffic_guard;
  const persp = evalData?.occurrences_vs_timeslices;

  return (
    <div className="space-y-6">
      {/* Global R8 Controls Bar */}
      <div className="sre-card flex flex-col justify-between gap-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-[#F1F5F9]">
                R8 — Advanced 72-Hour SLO Evaluation &amp; Multi-Dimensional Observability
              </h2>
              <Badge tone={selectedScenario === "LIVE" ? "success" : "warning"}>{selectedScenario}</Badge>
              {evalData && <Badge tone={statusTone(evalData.status)}>{evalData.status}</Badge>}
            </div>
            <p className="mt-0.5 font-mono text-[11px] text-[#94A3B8]">
              Timezone: Asia/Dhaka (UTC+6 BST)
              {evalData?.evaluated_at_bst_label && ` • Evaluated: ${evalData.evaluated_at_bst_label}`}
              {evalData?.window && ` • Intervals: ${evalData.window.total_one_minute_intervals}×1m (${evalData.window.hours}h)`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => loadEvaluation(false)} disabled={loading || persisting}>
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </Button>
            <Button size="sm" variant="primary" onClick={() => loadEvaluation(true)} disabled={loading || persisting}>
              <Activity className="h-3.5 w-3.5" />
              {persisting ? "Persisting..." : "Evaluate & Persist Alerts"}
            </Button>
          </div>
        </div>

        <div className="grid gap-3 border-t border-slate-700/40 pt-3 sm:grid-cols-2 lg:grid-cols-6">
          <div>
            <label className="block text-[11px] text-[#94A3B8]">Service</label>
            <select
              value={selectedService}
              onChange={(e) => {
                setSelectedService(e.target.value);
                setSelectedMerchant("");
              }}
              className="mt-1 w-full rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            >
              {services.map((s) => (
                <option key={s.id} value={s.id}>{s.service_name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#94A3B8]">Scenario / Env</label>
            <select
              value={selectedScenario}
              onChange={(e) => setSelectedScenario(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            >
              {[...new Set(["LIVE", "DEMO", ...scenarios])].map((sc) => (
                <option key={sc} value={sc}>{sc}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#94A3B8]">Window</label>
            <select
              value={hours}
              onChange={(e) => setHours(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            >
              <option value={1}>1h (60×1m)</option>
              <option value={6}>6h (360×1m)</option>
              <option value={24}>24h (1,440×1m)</option>
              <option value={72}>72h (4,320×1m)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-[#94A3B8]">Latency Target (ms)</label>
            <input
              type="number"
              min={10}
              value={latencyObjectiveMs}
              onChange={(e) => setLatencyObjectiveMs(Number(e.target.value) || 250)}
              className="mt-1 w-full rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 font-mono text-xs text-[#F1F5F9]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#94A3B8]">Low-Traffic Min Req</label>
            <input
              type="number"
              min={1}
              value={minTrafficRequests}
              onChange={(e) => setMinTrafficRequests(Number(e.target.value) || 100)}
              className="mt-1 w-full rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 font-mono text-xs text-[#F1F5F9]"
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#94A3B8]">Perspective SLO Type</label>
            <select
              value={sloType}
              onChange={(e) => setSloType(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1.5 text-xs text-[#F1F5F9]"
            >
              <option value="all">Availability</option>
              <option value="latency">Latency</option>
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-3 text-xs text-rose-200">
          <span className="font-mono font-semibold">{error.code}</span>: {error.message}
        </div>
      )}

      {loading && !evalData ? (
        <Card><Loader variant="shimmer" label="Evaluating 72h one-minute SLOs..." /></Card>
      ) : !evalData ? (
        <Card><p className="text-xs text-[#94A3B8]">Select a service with an active SLO configuration.</p></Card>
      ) : (
        <>
          {/* 1. 72-Hour SLO Overview */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <StatCard
              label="72h Overall SLI"
              value={ov?.overall_sli != null ? `${ov.overall_sli}%` : "NO_DATA"}
              delta={`Objective: ${ov?.slo_objective}% • Source: ${ov?.source}`}
              icon={Gauge}
              tone={statusTone(evalData.status)}
            />
            <StatCard
              label="Error Budget Remaining"
              value={ov?.error_budget?.remaining_failures != null ? `${ov.error_budget.remaining_failures} req` : "N/A"}
              delta={`${ov?.error_budget?.consumption_percentage ?? 0}% consumed`}
              icon={AlertTriangle}
              tone={ov?.error_budget?.remaining_failures < 0 ? "critical" : "success"}
            />
            <StatCard
              label="Current Burn Rate"
              value={ov?.current_burn_rate != null ? `${ov.current_burn_rate}x` : "N/A"}
              delta={`Alert status: ${evalData.alerts?.overall_status}`}
              icon={Activity}
              tone={statusTone(evalData.alerts?.overall_status)}
            />
            <StatCard
              label="Evaluation Coverage"
              value={`${integrity?.coverage_percentage ?? 0}%`}
              delta={`${integrity?.observed_intervals ?? 0} observed / ${integrity?.missing_intervals ?? 0} missing`}
              icon={Clock}
              tone={integrity?.no_data_alert?.status === "FIRING" ? "critical" : "info"}
            />
            <StatCard
              label="Latency p95 SLI"
              value={lat?.p95_ms != null ? `${lat.p95_ms}ms` : "NO_DATA"}
              delta={`Target: ≤${lat?.objective_ms}ms • ${lat?.status}`}
              icon={ShieldAlert}
              tone={statusTone(lat?.status)}
            />
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card
              title="1-Minute Availability Timeline (BST / UTC+6)"
              subtitle={`Window: ${evalData.window.start_bst_label} → ${evalData.window.end_bst_label}`}
            >
              {availSeries.length === 0 ? (
                <div className="flex h-52 items-center justify-center rounded-lg border border-dashed border-slate-700/60 text-xs text-[#94A3B8]">
                  No one-minute counter samples available in {selectedScenario}
                </div>
              ) : (
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={availSeries}>
                      <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                      <XAxis dataKey="time" stroke="#94A3B8" fontSize={10} />
                      <YAxis domain={[Math.max(0, Math.floor((ov?.slo_objective || 99) - 5)), 100]} stroke="#94A3B8" fontSize={10} />
                      <Tooltip contentStyle={{ backgroundColor: "#172638", borderColor: "#56D6B0", fontSize: 11, color: "#F1F5F9" }} />
                      <ReferenceLine y={ov?.slo_objective} stroke="#56D6B0" strokeDasharray="4 4" />
                      <Area type="monotone" dataKey="sli" stroke="#36B8D8" fill="#36B8D8" fillOpacity={0.18} strokeWidth={2} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>

            {/* 4. Latency SLO */}
            <Card
              title="4. Independent Latency SLO"
              subtitle={lat?.reason}
              action={<Badge tone={statusTone(lat?.status)}>{lat?.status}</Badge>}
            >
              <div className="mb-3 grid grid-cols-3 gap-2 text-xs">
                <div className="sre-elevated p-2.5">
                  <span className="text-[#94A3B8]">p50 Latency</span>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-[#F1F5F9]">
                    {lat?.p50_ms != null ? `${lat.p50_ms}ms` : "N/A"}
                  </p>
                </div>
                <div className="sre-elevated p-2.5">
                  <span className="text-[#94A3B8]">p95 Latency</span>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-[#F4B95F]">
                    {lat?.p95_ms != null ? `${lat.p95_ms}ms` : "N/A"}
                  </p>
                </div>
                <div className="sre-elevated p-2.5">
                  <span className="text-[#94A3B8]">p99 Latency</span>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-[#F1F5F9]">
                    {lat?.p99_ms != null ? `${lat.p99_ms}ms` : "N/A"}
                  </p>
                </div>
              </div>
              {lat?.queueing_detected && (
                <div className="mb-3 rounded-lg border border-[#F4B95F]/40 bg-[#F4B95F]/10 px-3 py-2 text-xs text-[#F4B95F]">
                  Queueing Detected: Latency exceeded objective while HTTP availability error rate is still 0%.
                </div>
              )}
              {latencySeries.length === 0 ? (
                <div className="flex h-36 items-center justify-center rounded-lg border border-dashed border-slate-700/60 text-xs text-[#94A3B8]">
                  No per-minute latency percentile points available
                </div>
              ) : (
                <div className="h-36 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={latencySeries}>
                      <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                      <XAxis dataKey="time" stroke="#94A3B8" fontSize={10} />
                      <YAxis stroke="#94A3B8" fontSize={10} />
                      <Tooltip contentStyle={{ backgroundColor: "#172638", borderColor: "#F4B95F", fontSize: 11, color: "#F1F5F9" }} />
                      <ReferenceLine y={lat?.objective_ms} stroke="#F16D78" strokeDasharray="4 4" />
                      <Area type="monotone" dataKey="p95" stroke="#F4B95F" fill="#F4B95F" fillOpacity={0.2} strokeWidth={2} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>
          </div>

          {/* 2. Four-Tier Alert Evaluation */}
          <Card
            title="2. Four-Tier Multi-Window Burn-Rate Evaluation"
            subtitle="Evaluates configured R1 ladder tiers without overwriting R1 rules"
            action={<Badge tone={statusTone(evalData.alerts?.overall_status)}>{evalData.alerts?.overall_status}</Badge>}
          >
            <div className="grid gap-4 lg:grid-cols-12">
              <div className="grid gap-3 sm:grid-cols-2 lg:col-span-7">
                {(evalData.alerts?.tiers || []).map((t) => (
                  <div key={t.tier} className="sre-elevated p-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-[#F1F5F9]">
                        Tier {t.tier} ({t.long_window} / {t.short_window})
                      </span>
                      <Badge tone={statusTone(t.status)}>{t.status}</Badge>
                    </div>
                    <p className="font-mono text-[#94A3B8]">
                      Long: <span className="text-[#F1F5F9]">{t.long_burn_rate ?? "N/A"}x</span> • Short:{" "}
                      <span className="text-[#F1F5F9]">{t.short_burn_rate ?? "N/A"}x</span> • Threshold:{" "}
                      <span className="text-[#36B8D8]">{t.threshold}x</span>
                    </p>
                    <p className="font-mono text-[11px] text-[#94A3B8]">
                      Cause: <span className="text-[#F1F5F9]">{t.failure_cause}</span>
                    </p>
                  </div>
                ))}
              </div>
              <div className="h-52 lg:col-span-5">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={tierChartData}>
                    <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 3" />
                    <XAxis dataKey="name" stroke="#94A3B8" fontSize={10} />
                    <YAxis stroke="#94A3B8" fontSize={10} />
                    <Tooltip contentStyle={{ backgroundColor: "#172638", borderColor: "#36B8D8", fontSize: 11, color: "#F1F5F9" }} />
                    <Bar dataKey="long" name="Long (x)" fill="#36B8D8" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="short" name="Short (x)" fill="#8D83FF" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="threshold" name="Threshold (x)" fill="#F4B95F" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </Card>

          {/* 3. Telemetry Integrity + 6. Low-Traffic Guard */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card
              title="3. Telemetry Integrity (Scrape Gaps, No-Data &amp; Counter Resets)"
              subtitle="Missing intervals are never treated as zero failures"
              action={<Badge tone={statusTone(integrity?.no_data_alert?.status)}>{integrity?.no_data_alert?.status}</Badge>}
            >
              <div className="space-y-3 text-xs">
                <div className={`rounded-lg border p-3 ${integrity?.no_data_alert?.status === "FIRING" ? "border-[#F16D78]/40 bg-[#F16D78]/10 text-rose-200" : "border-slate-700/50 bg-[#080D16]/75 text-[#F1F5F9]"}`}>
                  <p className="font-semibold">No-Data Alert: {integrity?.no_data_alert?.code}</p>
                  <p className="mt-0.5 text-[#94A3B8]">{integrity?.no_data_alert?.reason}</p>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="sre-elevated p-2.5">
                    <span className="text-[#94A3B8]">Missing Mins</span>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-[#F1F5F9]">{integrity?.missing_intervals}</p>
                  </div>
                  <div className="sre-elevated p-2.5">
                    <span className="text-[#94A3B8]">Scrape Gaps</span>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-[#F4B95F]">{integrity?.gaps?.length ?? 0}</p>
                  </div>
                  <div className="sre-elevated p-2.5">
                    <span className="text-[#94A3B8]">Counter Resets</span>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-[#36B8D8]">{integrity?.counter_reset_count ?? 0}</p>
                  </div>
                </div>

                {(integrity?.gaps || []).slice(0, 4).map((g, i) => (
                  <div key={i} className="rounded-lg bg-[#080D16]/75 p-2.5 font-mono text-[11px]">
                    <span className="text-[#F4B95F]">[{g.scope}]</span> {g.start_bst_label} → {g.end_bst_label} ({g.duration_minutes}m; missing: {g.missing_metrics.join(", ")})
                  </div>
                ))}

                {(integrity?.counter_resets || []).slice(0, 4).map((r, i) => (
                  <div key={i} className="rounded-lg bg-[#080D16]/75 p-2.5 font-mono text-[11px] text-[#36B8D8]">
                    Reset on {r.metric_name} ({r.instance_id}): {r.previous_value} → {r.new_value} (credited +{r.delta_credited}) at {r.reset_at_bst_label}
                  </div>
                ))}
              </div>
            </Card>

            <Card
              title="6. Low-Traffic Guard &amp; 7. Occurrences vs Timeslices"
              subtitle="Prevents tiny-sample burn alerts while surfacing merchant failures"
              action={<Badge tone={statusTone(lowGuard?.status)}>{lowGuard?.status}</Badge>}
            >
              <div className="space-y-4 text-xs">
                <div className="sre-elevated p-3 space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#94A3B8]">Actual / Minimum Requests</span>
                    <span className="font-mono text-[#F1F5F9]">
                      {lowGuard?.actual_requests} / {lowGuard?.min_requests_threshold}
                    </span>
                  </div>
                  <p className="text-[#94A3B8]">{lowGuard?.reason}</p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="sre-elevated p-3 space-y-1">
                    <p className="font-semibold text-[#36B8D8]">Occurrences (Event SLI)</p>
                    <p className="font-mono text-lg font-semibold text-[#F1F5F9]">
                      {persp?.occurrences?.sli_percentage != null ? `${persp.occurrences.sli_percentage}%` : "NO_DATA"}
                    </p>
                    <p className="text-[11px] text-[#94A3B8]">
                      {persp?.occurrences?.good_events} / {persp?.occurrences?.total_events} good events
                    </p>
                  </div>
                  <div className="sre-elevated p-3 space-y-1">
                    <p className="font-semibold text-[#8D83FF]">Timeslices (1m Buckets)</p>
                    <p className="font-mono text-lg font-semibold text-[#F1F5F9]">
                      {persp?.timeslices?.sli_percentage != null ? `${persp.timeslices.sli_percentage}%` : "NO_DATA"}
                    </p>
                    <p className="text-[11px] text-[#94A3B8]">
                      {persp?.timeslices?.good_slices} / {persp?.timeslices?.observed_slices} good slices ({persp?.timeslices?.missing_slices} missing)
                    </p>
                  </div>
                </div>
              </div>
            </Card>
          </div>

          {/* 5. Per-Merchant SLO */}
          <Card
            title="5. Per-Merchant SLO Evaluation"
            subtitle="Healthy aggregate service SLIs never mask failing individual merchants"
            action={
              <div className="flex items-center gap-2">
                <Users className="h-3.5 w-3.5 text-[#36B8D8]" />
                <select
                  value={selectedMerchant}
                  onChange={(e) => setSelectedMerchant(e.target.value)}
                  className="rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1 text-xs text-[#F1F5F9]"
                >
                  <option value="">All Merchants ({merch?.merchants?.length || 0})</option>
                  {(merch?.merchants || []).map((m) => (
                    <option key={m.merchant_id} value={m.merchant_id}>{m.merchant_id}</option>
                  ))}
                </select>
              </div>
            }
          >
            {merch?.hidden_failure_detected && (
              <div className="mb-3 flex items-center gap-2 rounded-lg border border-[#F16D78]/40 bg-[#F16D78]/10 px-3 py-2 text-xs text-rose-200">
                <AlertOctagon className="h-4 w-4 text-[#F16D78] shrink-0" />
                <span>
                  Aggregate service SLI is {merch.aggregate_sli}% (HEALTHY), but {merch.breaching_merchants.length} merchant(s) are BREACHING:{" "}
                  <span className="font-mono font-semibold">
                    {merch.breaching_merchants.map((m) => `${m.merchant_id} (${m.sli_percentage}%)`).join(", ")}
                  </span>
                </span>
              </div>
            )}

            {!merch?.merchants?.length ? (
              <p className="text-xs text-[#94A3B8]">
                No merchant-labelled telemetry (`labels.merchant_id` or `attributes.merchant_id`) ingested yet for {selectedScenario}.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-700/50 text-[#94A3B8]">
                    <tr>
                      <th className="py-2 pr-4">Merchant ID</th>
                      <th className="py-2 pr-4">Total Req</th>
                      <th className="py-2 pr-4">Successful</th>
                      <th className="py-2 pr-4">Failed</th>
                      <th className="py-2 pr-4">Merchant SLI</th>
                      <th className="py-2 pr-4">Aggregate SLI</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-700/35">
                    {merch.merchants.map((m) => (
                      <tr key={m.merchant_id} className="hover:bg-[#172638]/50">
                        <td className="py-2 pr-4 font-mono font-semibold text-[#36B8D8]">{m.merchant_id}</td>
                        <td className="py-2 pr-4 font-mono text-[#F1F5F9]">{m.total_requests}</td>
                        <td className="py-2 pr-4 font-mono text-[#56D6B0]">{m.successful_requests}</td>
                        <td className="py-2 pr-4 font-mono text-[#F16D78]">{m.failed_requests}</td>
                        <td className="py-2 pr-4 font-mono text-[#F1F5F9]">
                          {m.sli_percentage != null ? `${m.sli_percentage}%` : "NO_DATA"}
                        </td>
                        <td className="py-2 pr-4 font-mono text-[#94A3B8]">
                          {merch.aggregate_sli != null ? `${merch.aggregate_sli}%` : "N/A"}
                        </td>
                        <td className="py-2">
                          <Badge tone={statusTone(m.status)}>{m.status}</Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* 8. SLO Rule Export */}
          <Card
            title="8. OpenSLO / Prometheus Alerting Rule YAML Export"
            subtitle="Generated directly from active PostgreSQL slo_configs + R8 latency/gap thresholds"
            action={
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={exportFormat}
                  onChange={(e) => setExportFormat(e.target.value)}
                  className="rounded-lg border border-slate-700/60 bg-[#080D16] px-2.5 py-1 text-xs text-[#F1F5F9]"
                >
                  <option value="prometheus">Prometheus Rules YAML</option>
                  <option value="openslo">OpenSLO v1 YAML</option>
                </select>
                <Button size="sm" variant="primary" onClick={handleDownloadYaml} disabled={!exportData?.yaml}>
                  <Download className="h-3.5 w-3.5" />
                  Download YAML
                </Button>
              </div>
            }
          >
            {exportData && (
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#94A3B8]">
                  <FileCode2 className="h-3.5 w-3.5 text-[#36B8D8]" />
                  <span>{exportData.filename}</span>
                  <span>• Objective: {exportData.objective}%</span>
                  <span>• Tiers: {exportData.tiers_count}</span>
                  <span>• Latency p95: ≤{exportData.latency_objective_ms}ms</span>
                </div>
                <pre className="max-h-72 overflow-auto rounded-xl border border-slate-700/50 bg-[#080D16] p-4 font-mono text-[11px] leading-relaxed text-[#56D6B0]">
                  {exportData.yaml}
                </pre>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
