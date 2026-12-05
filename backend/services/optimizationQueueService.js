import { Server as SocketIOServer } from "socket.io";
import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import { getLiveApiMetricsSnapshot } from "./monitoringMetricsService.js";

const QUEUE_NAME = "cha-bagan-optimization";

let ioInstance = null;
let broadcastTimer = null;
let redisConnection = null;
let optimizationQueue = null;
let optimizationWorker = null;
let queueMode = "in-process-fallback";
let registeredProcessor = null;

export function initOptimizationSocket(httpServer, corsOrigin = process.env.FRONTEND_URL || "http://localhost:5173") {
  if (ioInstance) return ioInstance;
  ioInstance = new SocketIOServer(httpServer, {
    cors: {
      origin: corsOrigin,
      methods: ["GET", "POST", "PUT"],
    },
  });

  ioInstance.on("connection", (socket) => {
    socket.emit("optimization:connected", {
      queue_mode: queueMode,
      timestamp: new Date().toISOString(),
    });
  });

  startLiveMetricsBroadcast();
  return ioInstance;
}

export function emitOptimizationEvent(event, payload) {
  if (!ioInstance) return;
  ioInstance.emit(event, {
    ...payload,
    timestamp: payload?.timestamp || new Date().toISOString(),
  });
}

function startLiveMetricsBroadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setInterval(async () => {
    if (!ioInstance || ioInstance.engine.clientsCount === 0) return;
    try {
      const snapshot = await getLiveApiMetricsSnapshot();
      emitOptimizationEvent("optimization:metrics", snapshot);
    } catch {
      // Non-fatal background broadcast
    }
  }, 5000);
  if (typeof broadcastTimer.unref === "function") {
    broadcastTimer.unref();
  }
}

export async function initOptimizationQueue(processorFn) {
  registeredProcessor = processorFn;
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) {
    queueMode = "in-process-fallback";
    return { mode: queueMode };
  }

  try {
    redisConnection = new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
      connectTimeout: 1500,
      retryStrategy: () => null,
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Redis connect timeout")), 1500);
      redisConnection.once("ready", () => {
        clearTimeout(timer);
        resolve();
      });
      redisConnection.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    optimizationQueue = new Queue(QUEUE_NAME, { connection: redisConnection });
    optimizationWorker = new Worker(
      QUEUE_NAME,
      async (job) => {
        if (registeredProcessor) {
          return registeredProcessor(job.data);
        }
        return null;
      },
      { connection: redisConnection }
    );
    queueMode = "bullmq-redis";
    return { mode: queueMode };
  } catch {
    if (redisConnection) {
      try {
        redisConnection.disconnect();
      } catch {
        // ignore
      }
      redisConnection = null;
    }
    queueMode = "in-process-fallback";
    return { mode: queueMode };
  }
}

export async function enqueueOptimizationJob(jobName, data) {
  if (queueMode === "bullmq-redis" && optimizationQueue) {
    const job = await optimizationQueue.add(jobName, data, {
      attempts: 2,
      removeOnComplete: 50,
      removeOnFail: 50,
    });
    return { queued: true, mode: queueMode, job_id: String(job.id) };
  }

  if (registeredProcessor) {
    const result = await registeredProcessor(data);
    return { queued: false, mode: queueMode, executed_inline: true, result };
  }
  return { queued: false, mode: queueMode };
}

export function getQueueStatus() {
  return {
    mode: queueMode,
    socket_connected_clients: ioInstance ? ioInstance.engine.clientsCount : 0,
    redis_configured: Boolean(process.env.REDIS_URL),
  };
}
