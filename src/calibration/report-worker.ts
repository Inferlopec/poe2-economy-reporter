import { parentPort, workerData } from "node:worker_threads";
import { MarketStore } from "../market-data/store.js";
import { buildCalibrationReport } from "./report.js";
import type { CalibrationReport } from "./report.js";
import type { CalibrationReportRequest } from "./run-report.js";

if (!parentPort) throw Error("Calibration requires a worker");

const { path, config, now, options } = workerData as CalibrationReportRequest;
const store = new MarketStore(path, true);
let report: CalibrationReport;
try {
  report = buildCalibrationReport(store, config, now, options);
} finally {
  store.close();
}
parentPort.postMessage(report);
