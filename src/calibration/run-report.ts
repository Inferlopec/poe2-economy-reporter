import { Worker } from "node:worker_threads";
import type { MarketConfig } from "../market-data/config.js";
import type { CalibrationReport, CalibrationReportOptions } from "./report.js";

export interface CalibrationReportRequest {
  path: string;
  config: MarketConfig;
  now: number;
  options: Omit<CalibrationReportOptions, "onReplayOutcome">;
}

export function runCalibrationReport(request: CalibrationReportRequest): Promise<CalibrationReport> {
  return new Promise((resolve, reject) => {
    // Keep the command's allocation budget independent of the reporter's V8 settings.
    const worker = new Worker(new URL("./report-worker.js", import.meta.url), {
      workerData: request,
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 24 },
    });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", code => reject(Error(`Calibration report exited without a result (code ${code})`)));
  });
}
