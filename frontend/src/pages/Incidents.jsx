import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, RefreshCw, Search } from "lucide-react";
import Card from "../components/common/Card";
import Badge from "../components/common/Badge";
import Button from "../components/common/Button";
import Loader from "../components/common/Loader";
import { apiRequest, normalizeApiError } from "../utils/api";

export default function Incidents() {
  const [incidents, setIncidents] = useState([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadIncidents = useCallback(async (signal) => {
    setLoading(true);
    setError(null);
    try {
      const list = await apiRequest("/incidents", { signal });
      setIncidents(list || []);
    } catch (err) {
      if (err.name !== "AbortError") {
        setError(normalizeApiError(err, "INCIDENTS"));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadIncidents(controller.signal);
    return () => controller.abort();
  }, [loadIncidents]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return incidents.filter((inc) => {
      if (statusFilter === "ACTIVE" && inc.status === "RESOLVED") return false;
      if (statusFilter !== "ALL" && statusFilter !== "ACTIVE" && inc.status !== statusFilter) return false;
      if (!q) return true;
      return `${inc.incident_code} ${inc.title} ${inc.service_name} ${inc.status} ${inc.severity}`.toLowerCase().includes(q);
    });
  }, [incidents, search, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="sre-card flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[#94A3B8]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search code, service, title, or severity..."
              className="w-full rounded-lg border border-slate-700/60 bg-[#080D16] py-1.5 pl-9 pr-3 text-xs text-[#F1F5F9]"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-700/60 bg-[#080D16] px-3 py-1.5 text-xs text-[#F1F5F9]"
          >
            <option value="ALL">All Statuses</option>
            <option value="ACTIVE">Active (Non-Resolved)</option>
            <option value="PLANNING">PLANNING</option>
            <option value="AWAITING_APPROVAL">AWAITING_APPROVAL</option>
            <option value="VERIFYING">VERIFYING</option>
            <option value="ESCALATED">ESCALATED</option>
            <option value="RESOLVED">RESOLVED</option>
          </select>
        </div>

        <Button size="sm" variant="secondary" onClick={() => loadIncidents()} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </div>

      {error && (
        <div className="rounded-xl border border-[#F16D78]/40 bg-[#F16D78]/10 px-4 py-3 text-xs text-rose-200">
          {error.code}: {error.message}
        </div>
      )}

      <Card
        title="Live Service Mesh Incident Queue"
        subtitle="Real incidents from PostgreSQL via /api/incidents"
        action={<Badge tone="info">{filtered.length} Shown</Badge>}
      >
        {loading ? (
          <Loader variant="shimmer" label="Loading incidents..." />
        ) : filtered.length === 0 ? (
          <p className="text-xs text-[#94A3B8]">No incidents match the current filter.</p>
        ) : (
          <div className="space-y-3">
            {filtered.map((item) => {
              const sevTone = item.severity === "SEV-1" ? "critical" : item.severity === "SEV-2" ? "warning" : "info";
              const stTone =
                item.status === "RESOLVED"
                  ? "success"
                  : item.status === "ESCALATED"
                  ? "critical"
                  : item.status === "VERIFYING"
                  ? "info"
                  : "warning";

              return (
                <div
                  key={item.id}
                  className="sre-elevated flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[#36B8D8]">{item.incident_code}</span>
                      <Badge tone={sevTone}>{item.severity}</Badge>
                      <Badge tone={stTone}>{item.status}</Badge>
                      <span className="font-mono text-xs text-[#94A3B8]">{item.service_name}</span>
                    </div>
                    <p className="text-sm font-medium text-[#F1F5F9]">{item.title}</p>
                    <p className="font-mono text-[11px] text-[#94A3B8]">
                      Detected: {new Date(item.detected_at).toLocaleString()}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Link to="/investigation">
                      <Button size="sm" variant="secondary">R2</Button>
                    </Link>
                    <Link to="/blast-radius">
                      <Button size="sm" variant="secondary">R3</Button>
                    </Link>
                    <Link to="/remediation-execution">
                      <Button size="sm" variant="primary">
                        R5 Execute
                        <ArrowRight className="h-3 w-3" />
                      </Button>
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
