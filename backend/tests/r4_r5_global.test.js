import test from "node:test";
import assert from "node:assert/strict";
import {
  getSimulatedClusterState,
  resetSimulatedCluster,
  resolveExactTarget,
  resolveTargetForService,
  setSimulatedTargetState,
} from "../adapters/simulatedClusterAdapter.js";
import { getMonitoredServices } from "../services/sloService.js";

test("Global R4/R5: Exact target resolution distinguishes service names from cluster resources", () => {
  assert.ok(resolveExactTarget("payments-pool") !== null);
  assert.ok(resolveExactTarget("gateway-edge") !== null);
  assert.ok(resolveExactTarget("kyc-service") !== null);
  assert.equal(resolveExactTarget("payments-api"), null);
  assert.equal(resolveExactTarget("fx-rates-service"), null);
  assert.equal(resolveExactTarget("fx-rates-cashe"), null);
});

test("Global R4/R5: Inventory check across all 7 monitored services", async () => {
  const services = await getMonitoredServices();
  assert.equal(services.length, 7);
  for (const svc of services) {
    const res = resolveExactTarget(svc.service_name);
    if (svc.service_name === "gateway-edge" || svc.service_name === "kyc-service") {
      assert.ok(res !== null, `${svc.service_name} should resolve to exact simulated resource`);
    } else {
      assert.equal(res, null, `${svc.service_name} has no direct simulated resource by service name`);
    }
  }
});

test("Global R4/R5: resolveTargetForService maps all 7 services and resetSimulatedCluster restores defaults", () => {
  assert.equal(resolveTargetForService("payments-api")?.target, "payments-pool");
  assert.equal(resolveTargetForService("gateway-edge")?.target, "gateway-edge");
  assert.equal(resolveTargetForService("kyc-service")?.target, "kyc-service");
  assert.equal(resolveTargetForService("ledger-service")?.target, "ledger-pool");
  assert.equal(resolveTargetForService("fx-rates-service")?.target, "fx-rates-cache");
  assert.equal(resolveTargetForService("notification-service")?.target, "notification-limiter");
  assert.equal(resolveTargetForService("settlement-service")?.target, "settlement-worker");
  assert.equal(resolveTargetForService("fx-rates-cashe"), null);

  setSimulatedTargetState("payments-pool", { kind: "DestinationRule", field: "max_connections", value: 999, safe_default: 200 });
  assert.equal(getSimulatedClusterState()["payments-pool"].value, 999);
  resetSimulatedCluster();
  assert.equal(getSimulatedClusterState()["payments-pool"].value, 20);
});
