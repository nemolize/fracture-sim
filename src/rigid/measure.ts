import type { ToolAction } from "./tools";
import type { Snapshot } from "./types";

interface UpdateSample {
  at: number;
  steps: number;
  workerMs: number;
  loopMs: number;
  speed: number;
  skipped: number;
}

export interface MeasureHook {
  samples: UpdateSample[];
  latest: Snapshot | undefined;
  action: (action: ToolAction) => void;
  circles: () => Promise<Float32Array<ArrayBuffer>>;
}

export const measureSeed = (search: string): number | undefined => {
  const value = Number(new URLSearchParams(search).get("measure"));
  return Number.isInteger(value) && value > 0 ? value : undefined;
};
