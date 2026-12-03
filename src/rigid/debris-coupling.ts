import { gatherPoses } from "@/gpu/debris-pack";
import type { SolveInput, SolveResult } from "@/gpu/debris-solver";

import { SPAWN_STRIDE, TIME_STEP } from "./constants";
import { DebrisSleep } from "./debris-sleep";
import type { GpuGeometry, Reaction, Snapshot } from "./types";

export interface SolverPort {
  setBodies(geometry: Pick<GpuGeometry, "meta" | "vertices">): void;
  solve(input: SolveInput): Promise<SolveResult>;
}

const merge = (batches: readonly Float32Array[]): Float32Array<ArrayBuffer> => {
  const slots = new Map<number, Float32Array>();
  for (const batch of batches)
    for (let i = 0; i < batch.length; i += SPAWN_STRIDE)
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- the loop stays inside the batch.
      slots.set(batch[i]!, batch.subarray(i, i + SPAWN_STRIDE));
  const out = new Float32Array(slots.size * SPAWN_STRIDE);
  let k = 0;
  for (const entry of slots.values()) out.set(entry, k++ * SPAWN_STRIDE);
  return out;
};

export class DebrisCoupling {
  private readonly port: SolverPort;
  private readonly sleep = new DebrisSleep();
  private poseIndex: readonly number[] = [];
  private handles = new Float64Array(0);
  private previous: Float32Array = new Float32Array(0);
  private time = 0;
  private pending: Float32Array<ArrayBuffer>[] = [];
  skipped = 0;
  lastSpeed = 0;

  constructor(port: SolverPort) {
    this.port = port;
  }

  async update(snapshot: Snapshot): Promise<Reaction | undefined> {
    const { gpu, poses, stats } = snapshot;
    if (gpu === undefined)
      throw new Error("Snapshot carries no GPU debris frame");
    if (gpu.geometry !== undefined) {
      this.port.setBodies(gpu.geometry);
      this.poseIndex = Array.from(gpu.geometry.poseIndex);
      this.handles = gpu.geometry.handles;
      this.previous = gatherPoses(poses, this.poseIndex);
    }
    const current = gatherPoses(poses, this.poseIndex);
    const steps = Math.round((stats.time - this.time) / TIME_STEP);
    this.time = stats.time;
    if (gpu.spawned.length > 0) this.pending.push(gpu.spawned);
    const previous = this.previous;
    this.previous = current;
    if (steps < 1) return undefined;
    const spawns = merge(this.pending);
    if (
      !this.sleep.shouldSolve({
        bodiesAwake: stats.bodies > stats.sleeping,
        wakeRevision: gpu.wakeRevision,
        spawned: spawns.length > 0,
      })
    ) {
      this.skipped++;
      return undefined;
    }
    this.pending = [];
    const result = await this.port.solve({
      poses: current,
      previous,
      steps,
      gravity: gpu.gravity,
      width: gpu.width,
      height: gpu.height,
      spawns,
      friction: gpu.friction,
    });
    this.lastSpeed = result.maxSpeed;
    this.sleep.observe(result.maxSpeed);
    return {
      handles: this.handles,
      values: result.reaction,
      span: steps * TIME_STEP,
    };
  }
}
