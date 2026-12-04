import {
  getOperationalOverview,
  getTelemetryDiagnostics,
  getTelemetryRoutesSummary,
  getTelemetryServiceDetail,
  getTelemetryServicesSummary,
  getTelemetryStatus,
  ingestLogs,
  ingestMetrics,
  ingestTraces,
  queryLogs,
  queryMetrics,
  queryTraces,
} from "../services/telemetryService.js";
import {
  executeR7Tests,
  getTestRunOrCaseResults,
  getTestSuiteOverview,
} from "../services/r7TestRunnerService.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parsePagination(query) {
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const offset = Math.max(0, Number(query.offset) || 0);
  return { limit, offset };
}

function ok(res, data, scenario = "LIVE", extraMeta = {}, statusCode = 200) {
  return res.status(statusCode).json({
    success: true,
    data,
    meta: {
      timestamp: new Date().toISOString(),
      scenario,
      ...extraMeta,
    },
  });
}

function fail(res, status, code, message) {
  return res.status(status).json({
    success: false,
    message,
    error: {
      code,
      message,
      stage: "R7_TELEMETRY",
    },
  });
}

export async function getStatus(req, res) {
  const scenario = req.query.scenarioId || "LIVE";
  try {
    const data = await getTelemetryStatus(scenario);
    return ok(res, data, scenario);
  } catch (error) {
    return fail(res, 500, "TELEMETRY_STATUS_ERROR", error.message);
  }
}

export async function getDiagnostics(req, res) {
  const scenario = req.query.scenarioId || "LIVE";
  try {
    const data = await getTelemetryDiagnostics(scenario);
    return ok(res, data, scenario);
  } catch (error) {
    return fail(res, 500, "TELEMETRY_DIAGNOSTICS_ERROR", error.message);
  }
}

export async function getMetrics(req, res) {
  const scenario = req.query.scenarioId || "LIVE";
  const serviceId = req.params.serviceId || req.query.serviceId;
  if (serviceId && !UUID_REGEX.test(serviceId)) {
    return fail(res, 400, "INVALID_SERVICE_ID", "serviceId must be a valid UUID");
  }
  try {
    const { limit, offset } = parsePagination(req.query);
    const data = await queryMetrics({
      serviceId,
      scenarioId: scenario,
      range: req.query.range || "all",
      from: req.query.from || null,
      to: req.query.to || null,
      limit,
      offset,
    });
    return ok(res, data, scenario, { count: data.length, limit, offset });
  } catch (error) {
    return fail(res, 500, "METRICS_QUERY_ERROR", error.message);
  }
}

export async function getLogs(req, res) {
  const scenario = req.query.scenarioId || "LIVE";
  const serviceId = req.params.serviceId || req.query.serviceId;
  if (serviceId && !UUID_REGEX.test(serviceId)) {
    return fail(res, 400, "INVALID_SERVICE_ID", "serviceId must be a valid UUID");
  }
  try {
    const { limit, offset } = parsePagination(req.query);
    const data = await queryLogs({
      serviceId,
      scenarioId: scenario,
      level: req.query.level,
      search: req.query.search,
      range: req.query.range || "all",
      from: req.query.from || null,
      to: req.query.to || null,
      limit,
      offset,
    });
    return ok(res, data, scenario, { count: data.length, limit, offset });
  } catch (error) {
    return fail(res, 500, "LOGS_QUERY_ERROR", error.message);
  }
}

export async function getTraces(req, res) {
  const scenario = req.query.scenarioId || "LIVE";
  const serviceId = req.query.serviceId;
  if (serviceId && !UUID_REGEX.test(serviceId)) {
    return fail(res, 400, "INVALID_SERVICE_ID", "serviceId must be a valid UUID");
  }
  try {
    const { limit, offset } = parsePagination(req.query);
    const data = await queryTraces({
      serviceId,
      traceId: req.params.traceId || req.query.traceId,
      statusCode: req.query.statusCode,
      scenarioId: scenario,
      limit,
      offset,
    });
    return ok(res, data, scenario, { count: data.length, limit, offset });
  } catch (error) {
    return fail(res, 500, "TRACES_QUERY_ERROR", error.message);
  }
}

export async function getServices(req, res) {
  const scenario = req.query.scenarioId || "LIVE";
  const range = req.query.range || "all";
  if (req.params.serviceId) {
    if (!UUID_REGEX.test(req.params.serviceId)) {
      return fail(res, 400, "INVALID_SERVICE_ID", "serviceId must be a valid UUID");
    }
    try {
      const detail = await getTelemetryServiceDetail(req.params.serviceId, { scenarioId: scenario, range });
      if (!detail) return fail(res, 404, "SERVICE_NOT_FOUND", "Service not found");
      return ok(res, detail, scenario);
    } catch (error) {
      return fail(res, 500, "SERVICE_DETAIL_ERROR", error.message);
    }
  }
  try {
    const data = await getTelemetryServicesSummary(scenario, { range, from: req.query.from || null, to: req.query.to || null });
    return ok(res, data, scenario, { count: data.length });
  } catch (error) {
    return fail(res, 500, "SERVICES_SUMMARY_ERROR", error.message);
  }
}

export async function getRoutes(req, res) {
  const scenario = req.query.scenarioId || "LIVE";
  const range = req.query.range || "all";
  const serviceId = req.query.serviceId || null;
  if (serviceId && !UUID_REGEX.test(serviceId)) {
    return fail(res, 400, "INVALID_SERVICE_ID", "serviceId must be a valid UUID");
  }
  try {
    const data = await getTelemetryRoutesSummary(scenario, {
      serviceId,
      range,
      from: req.query.from || null,
      to: req.query.to || null,
    });
    return ok(res, data, scenario, { count: data.length });
  } catch (error) {
    return fail(res, 500, "ROUTES_SUMMARY_ERROR", error.message);
  }
}

export async function getOperations(req, res) {
  const serviceId = req.query.serviceId || null;
  if (serviceId && !UUID_REGEX.test(serviceId)) {
    return fail(res, 400, "INVALID_SERVICE_ID", "serviceId must be a valid UUID");
  }
  try {
    const { limit } = parsePagination(req.query);
    const data = await getOperationalOverview({ serviceId, limit });
    return ok(res, data, "ALL");
  } catch (error) {
    return fail(res, 500, "OPERATIONS_QUERY_ERROR", error.message);
  }
}

export async function getTests(req, res) {
  try {
    return ok(res, getTestSuiteOverview(), "TEST");
  } catch (error) {
    return fail(res, 500, "TESTS_LIST_ERROR", error.message);
  }
}

export async function postRunTests(req, res) {
  try {
    const testId = req.body?.testId || null;
    const result = await executeR7Tests({ testId });
    if (result.error) {
      return fail(res, result.status || 400, result.code || "INVALID_TEST_RUN", result.error);
    }
    return ok(res, result, "TEST");
  } catch (error) {
    return fail(res, 500, "TEST_EXECUTION_ERROR", error.message);
  }
}

export async function getTestResults(req, res) {
  try {
    const result = getTestRunOrCaseResults(req.params.testId);
    if (!result) return fail(res, 404, "TEST_RESULTS_NOT_FOUND", "Test case or run ID not found");
    return ok(res, result, "TEST");
  } catch (error) {
    return fail(res, 500, "TEST_RESULTS_ERROR", error.message);
  }
}

export async function postIngestMetrics(req, res) {
  try {
    const result = await ingestMetrics(req.body);
    if (result.error) return fail(res, result.status || 400, result.code || "METRICS_INGEST_ERROR", result.error);
    return ok(res, result, "INGEST");
  } catch (error) {
    return fail(res, 500, "METRICS_INGEST_ERROR", error.message);
  }
}

export async function postIngestLogs(req, res) {
  try {
    const result = await ingestLogs(req.body);
    if (result.error) return fail(res, result.status || 400, result.code || "LOGS_INGEST_ERROR", result.error);
    return ok(res, result, "INGEST");
  } catch (error) {
    return fail(res, 500, "LOGS_INGEST_ERROR", error.message);
  }
}

export async function postIngestTraces(req, res) {
  try {
    const result = await ingestTraces(req.body);
    if (result.error) return fail(res, result.status || 400, result.code || "TRACES_INGEST_ERROR", result.error);
    return ok(res, result, "INGEST");
  } catch (error) {
    return fail(res, 500, "TRACES_INGEST_ERROR", error.message);
  }
}
