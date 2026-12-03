import { expect, it, vi } from "vitest";

import type { SolveInput, SolveResult } from "@/gpu/debris-solver";

import { SPAWN_STRIDE, TIME_STEP } from "./constants";
import { DebrisCoupling, type SolverPort } from "./debris-coupling";
import { CALM_UPDATES } from "./debris-sleep";
import type { Snapshot } from "./types";

const spawn = (slot: number): Float32Array<ArrayBuffer> =>
  Float32Array.from([slot, 1, 2, 0, 0, 0.05, 1]);

const frame = (
  over: {
    time?: number;
    spawned?: Float32Array<ArrayBuffer>;
    geometry?: boolean;
    awake?: boolean;
    wake?: number;
  } = {},
): Snapshot => ({
  poses: Float32Array.from([0, 0, 1, 0, 5, 6, 0, 1]),
  particles: new Float32Array(0),
  stats: {
    mass: 0,
    bodies: 2,
    sleeping: over.awake === false ? 2 : 1,
    particles: 0,
    stepMs: 0,
    time: over.time ?? TIME_STEP,
  },
  gpu: {
    spawned: over.spawned ?? new Float32Array(0),
    friction: 0.4,
    gravity: { x: 0, y: -9.8 },
    wakeRevision: over.wake ?? 0,
    width: 2,
    height: 1,
    ...(over.geometry === false
      ? {}
      : {
          geometry: {
            meta: Uint32Array.from([0, 3]),
            vertices: new Float32Array(6),
            poseIndex: Uint32Array.from([1]),
            handles: Float64Array.from([77]),
          },
        }),
  },
});

const port = (maxSpeed = 1) => {
  const inputs: SolveInput[] = [];
  const setBodies = vi.fn();
  const solve = vi.fn((input: SolveInput): Promise<SolveResult> => {
    inputs.push(input);
    return Promise.resolve({
      reaction: Float32Array.from([1, 2, 3]),
      maxSpeed,
    });
  });
  const impl: SolverPort = { setBodies, solve };
  return { impl, inputs, setBodies, solve };
};

it("solves the steps the worker took and returns the reaction for the next update", async () => {
  const { impl, inputs, setBodies } = port();
  const coupling = new DebrisCoupling(impl);
  const first = await coupling.update(frame({ spawned: spawn(0) }));
  expect(setBodies).toHaveBeenCalledOnce();
  expect(first).toEqual({
    handles: Float64Array.from([77]),
    values: Float32Array.from([1, 2, 3]),
    span: TIME_STEP,
  });
  expect(Array.from(inputs[0]?.poses ?? [])).toEqual([5, 6, 0, 1]);
  expect(Array.from(inputs[0]?.previous ?? [])).toEqual([5, 6, 0, 1]);
  expect(inputs[0]?.spawns).toHaveLength(SPAWN_STRIDE);
  const second = await coupling.update(
    frame({ time: 3 * TIME_STEP, geometry: false }),
  );
  expect(second?.span).toBeCloseTo(2 * TIME_STEP, 12);
  expect(inputs[1]?.steps).toBe(2);
  expect(inputs[1]?.gravity).toEqual({ x: 0, y: -9.8 });
  expect(inputs[1]?.friction).toBe(0.4);
  expect(coupling.lastSpeed).toBe(1);
  expect(setBodies).toHaveBeenCalledOnce();
});

it("keeps queued circles until time moves, and the newest per slot", async () => {
  const { impl, inputs, solve } = port();
  const coupling = new DebrisCoupling(impl);
  expect(
    await coupling.update(frame({ time: 0, spawned: spawn(4) })),
  ).toBeUndefined();
  expect(solve).not.toHaveBeenCalled();
  const newer = spawn(4);
  newer[1] = 9;
  await coupling.update(frame({ geometry: false, spawned: newer }));
  expect(inputs[0]?.spawns).toHaveLength(SPAWN_STRIDE);
  expect(inputs[0]?.spawns[1]).toBe(9);
});

it("skips the solve once calm and wakes on a wake request", async () => {
  const { impl, solve } = port(0);
  const coupling = new DebrisCoupling(impl);
  let time = 0;
  const quiet = (wake = 0) =>
    frame({
      time: (time += TIME_STEP),
      awake: false,
      geometry: time < 1e-3 + TIME_STEP,
      wake,
    });
  for (let i = 0; i < CALM_UPDATES; i++) await coupling.update(quiet());
  expect(solve).toHaveBeenCalledTimes(CALM_UPDATES);
  expect(await coupling.update(quiet())).toBeUndefined();
  expect(coupling.skipped).toBe(1);
  expect(await coupling.update(quiet(1))).toBeDefined();
});

it("rejects a snapshot with no GPU frame", async () => {
  const coupling = new DebrisCoupling(port().impl);
  const { gpu: _gpu, ...plain } = frame();
  await expect(coupling.update(plain)).rejects.toThrow("no GPU debris frame");
});
