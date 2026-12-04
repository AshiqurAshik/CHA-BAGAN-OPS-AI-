import React, { useMemo } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

function buildSeries(metrics, nameMatcher) {
  return [...metrics]
    .filter((m) => nameMatcher(String(m.metric_name || "").toLowerCase()))
    .sort((a, b) => new Date(a.window_end).getTime() - new Date(b.window_end).getTime())
    .map((m) => ({
      time: new Date(m.window_end).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
      value: Number(m.value),
      metric: m.metric_name,
      service: m.labels?.service_name || "unknown",
    }));
}

function ChartPanel({ title, data, color, unit, type = "line" }) {
  return (
    <div className="rounded-xl border border-[#293B55] bg-[#0B1220] p-4">
      <div className="mb-3 flex items-center justify-between">
        <h4 className="text-xs font-semibold text-[#F1F5F9]">{title}</h4>
        <span className="font-mono text-[10px] text-[#94A3B8]">{data.length} pts</span>
      </div>
      {data.length === 0 ? (
        <div className="flex h-44 items-center justify-center rounded-lg border border-dashed border-[#293B55] text-xs text-[#94A3B8]">
          No telemetry points available for this metric in the selected window
        </div>
      ) : (
        <div className="h-44 w-full">
          <ResponsiveContainer width="100%" height="100%">
            {type === "area" ? (
              <AreaChart data={data}>
                <CartesianGrid stroke="#293B55" strokeDasharray="3 3" />
                <XAxis dataKey="time" stroke="#94A3B8" fontSize={10} />
                <YAxis stroke="#94A3B8" fontSize={10} />
                <Tooltip
                  contentStyle={{ backgroundColor: "#172437", borderColor: "#293B55", fontSize: 11, color: "#F1F5F9" }}
                  formatter={(v) => [`${v}${unit}`, title]}
                />
                <Area type="monotone" dataKey="value" stroke={color} fill={color} fillOpacity={0.2} strokeWidth={2} />
              </AreaChart>
            ) : (
              <LineChart data={data}>
                <CartesianGrid stroke="#293B55" strokeDasharray="3 3" />
                <XAxis dataKey="time" stroke="#94A3B8" fontSize={10} />
                <YAxis stroke="#94A3B8" fontSize={10} />
                <Tooltip
                  contentStyle={{ backgroundColor: "#172437", borderColor: "#293B55", fontSize: 11, color: "#F1F5F9" }}
                  formatter={(v) => [`${v}${unit}`, title]}
                />
                <Line type="monotone" dataKey="value" stroke={color} strokeWidth={2} dot={{ r: 2.5 }} />
              </LineChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

export default function MetricsCharts({ metrics = [] }) {
  const requestData = useMemo(
    () => buildSeries(metrics, (n) => n.includes("request") && !n.includes("error") && !n.includes("duration") && !n.includes("latency")),
    [metrics]
  );
  const errorData = useMemo(
    () => buildSeries(metrics, (n) => n.includes("error") || n.includes("burn")),
    [metrics]
  );
  const latencyData = useMemo(
    () => buildSeries(metrics, (n) => n.includes("duration") || n.includes("latency")),
    [metrics]
  );
  const cpuMemData = useMemo(
    () => buildSeries(metrics, (n) => n.includes("cpu") || n.includes("memory")),
    [metrics]
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartPanel title="Request Rate / Volume" data={requestData} color="#1683F8" unit="" type="area" />
        <ChartPanel title="Error Rate / Burn Metrics" data={errorData} color="#EF4444" unit="" type="area" />
        <ChartPanel title="Latency / Duration" data={latencyData} color="#F59E0B" unit="ms" type="line" />
        <ChartPanel title="CPU & Memory Utilization" data={cpuMemData} color="#10B981" unit="" type="line" />
      </div>

      {metrics.length > 0 && (
        <div className="space-y-1.5 text-xs">
          <p className="font-semibold text-[#F1F5F9]">Latest Raw Metric Samples ({metrics.length})</p>
          {metrics.slice(0, 15).map((m) => (
            <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#293B55] bg-[#0B1220] px-3 py-2">
              <span className="font-mono text-[#F1F5F9]">
                {m.metric_name} ({m.labels?.service_name || "unknown"} · {m.labels?.instance_id || "default"})
              </span>
              <span className="font-mono text-cyan-300">
                {m.value} <span className="text-[#94A3B8]">({new Date(m.window_end).toLocaleTimeString()})</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
