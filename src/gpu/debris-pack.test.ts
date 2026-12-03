import { expect, it } from "vitest";

import {
  MAX_GPU_BODIES,
  MAX_GPU_VERTICES,
  UNIFORM_STRIDE,
} from "./debris-layout";
import { cellSize, gatherPoses, packBodies, packSubsteps } from "./debris-pack";

it("packs polygons counter-clockwise with their offsets", () => {
  const ccw = [
    [0, 0],
    [1, 0],
    [1, 1],
  ] as const;
  const cw = [
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 0],
  ] as const;
  const { meta, vertices } = packBodies([ccw, cw]);
  expect(Array.from(meta)).toEqual([0, 3, 3, 4]);
  expect(Array.from(vertices)).toEqual([
    0, 0, 1, 0, 1, 1, 1, 0, 1, 1, 0, 1, 0, 0,
  ]);
});

it("refuses more bodies or vertices than the solver holds", () => {
  const triangle = [
    [0, 0],
    [1, 0],
    [0, 1],
  ] as const;
  expect(() => packBodies(Array(MAX_GPU_BODIES + 1).fill(triangle))).toThrow(
    "Too many bodies",
  );
  const big = Array.from(
    { length: MAX_GPU_VERTICES + 1 },
    (_, i) => [Math.cos(i), Math.sin(i)] as const,
  );
  expect(() => packBodies([big])).toThrow("Too many body vertices");
});

it("gathers the listed poses in order", () => {
  const poses = Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  expect(Array.from(gatherPoses(poses, [2, 0]))).toEqual([
    9, 10, 11, 12, 1, 2, 3, 4,
  ]);
});

it("writes one parameter block per substep at a fixed stride", () => {
  const buffer = packSubsteps({
    count: 7,
    gridWidth: 8,
    gridHeight: 9,
    bodies: 2,
    dt: 0.5,
    cell: 0.25,
    friction: 0.4,
    relax: 0.8,
    gravity: { x: 1, y: -2 },
    width: 3,
    height: 4,
    damping: 0.99,
    freeDamping: 0.995,
    span: 0.1,
    speedLimit: 5,
    maxRadius: 0.01,
    spawns: 6,
    substeps: 4,
  });
  expect(buffer.byteLength).toBe(UNIFORM_STRIDE * 4);
  const ints = new Uint32Array(buffer, UNIFORM_STRIDE * 3);
  const floats = new Float32Array(buffer, UNIFORM_STRIDE * 3);
  expect(Array.from(ints.subarray(0, 4))).toEqual([7, 8, 9, 2]);
  expect(floats[4]).toBe(0.5);
  expect(floats[8]).toBe(1);
  expect(floats[9]).toBe(-2);
  expect(floats[13]).toBe(1);
  expect(floats[16]).toBeCloseTo(0.01, 7);
  expect(ints[17]).toBe(6);
  expect(ints[18]).toBe(0);
  expect(floats[19]).toBeCloseTo(0.995, 6);
  expect(new Uint32Array(buffer, 0)[18]).toBe(1);
  expect(new Float32Array(buffer, 0)[13]).toBe(0.25);
});

it("sizes the cell by two radii, or by the grid cap for a large world", () => {
  expect(cellSize(0.05, 2, 1, 1e6)).toBe(0.1);
  expect(cellSize(0.0001, 10, 10, 100)).toBe(1);
});
