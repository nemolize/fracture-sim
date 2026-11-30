/* eslint-disable @typescript-eslint/dot-notation -- Inspect real engine fixtures without exposing mutation APIs to the app. */
import { afterEach, beforeAll, expect, it } from "vitest";

import { DEFAULT_FLOOR_MATERIAL } from "@/sim/floor-material";
import { DEFAULT_MATERIAL, liveMaterials } from "@/sim/material";

import { SPAWN_STRIDE, TIME_STEP } from "./constants";
import { DEFAULT_ENVIRONMENT } from "./environment";
import { initializePhysics, RigidWorld } from "./world";

beforeAll(initializePhysics);
const GRAVITY = { x: 0, y: -9.8 };
const live = liveMaterials({
  floor: DEFAULT_FLOOR_MATERIAL,
  object: DEFAULT_MATERIAL,
});
let world: RigidWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

const make = (gpu = true): RigidWorld => {
  world = new RigidWorld(
    DEFAULT_ENVIRONMENT,
    undefined,
    undefined,
    { floor: DEFAULT_FLOOR_MATERIAL, object: DEFAULT_MATERIAL },
    gpu,
  );
  return world;
};

const throwBall = (target: RigidWorld): void => {
  target.apply({
    type: "throw",
    point: { x: 5, y: 3 },
    velocity: { x: 0, y: 0 },
  });
};

const ball = (target: RigidWorld) => {
  const shape = target["shapes"].at(-1);
  if (shape === undefined) throw new Error("No ball");
  return shape.body;
};

it("reports no GPU frame while Rapier solves the debris", () => {
  expect(make(false).snapshot().gpu).toBeUndefined();
});

it("reports the shapes once, the dynamic bodies only, and queues spawns", () => {
  const target = make();
  const first = target.snapshot().gpu;
  expect(first?.geometry?.meta).toHaveLength(2);
  expect(Array.from(first?.geometry?.poseIndex ?? [])).toEqual([4]);
  expect(first?.width).toBe(DEFAULT_ENVIRONMENT.width);
  expect(first?.gravity).toEqual(GRAVITY);
  target["external"]?.spawn({
    position: { x: 1, y: 1 },
    velocity: { x: 0, y: 0 },
    angularVelocity: 0,
    radius: 0.05,
    mass: 1,
    friction: 0.5,
    restitution: 0,
  });
  const second = target.snapshot();
  expect(second.gpu?.geometry).toBeUndefined();
  expect(second.gpu?.spawned).toHaveLength(SPAWN_STRIDE);
  expect(second.particles).toHaveLength(0);
  expect(second.stats.particles).toBe(1);
  throwBall(target);
  expect(target.snapshot().gpu?.geometry?.meta).toHaveLength(4);
});

it("applies a bounded reaction to an awake body", () => {
  const target = make();
  throwBall(target);
  const revision = target.geometryRevision;
  const body = ball(target);
  target.advance(TIME_STEP, GRAVITY, live, {
    revision,
    values: Float32Array.from([0, 0, 0, 0, 1e6, 0]),
    span: TIME_STEP,
  });
  expect(body.linvel().y).toBeLessThan(1);
  expect(body.linvel().y).toBeGreaterThan(-9.8 * TIME_STEP);
});

it("drops a reaction from an older shape revision and skips sleeping bodies", () => {
  const target = make();
  throwBall(target);
  const body = ball(target);
  const before = body.linvel().y;
  target.advance(TIME_STEP, GRAVITY, live, {
    revision: target.geometryRevision - 1,
    values: Float32Array.from([0, 0, 0, 0, 1e6, 0]),
    span: TIME_STEP,
  });
  expect(body.linvel().y).toBeCloseTo(before - 9.8 * TIME_STEP, 3);
  body.sleep();
  target.advance(TIME_STEP, GRAVITY, live, {
    revision: target.geometryRevision,
    values: Float32Array.from([0, 0, 0, 0, 1e6, 0]),
    span: TIME_STEP,
  });
  expect(body.isSleeping()).toBe(true);
});

it("leaves a body alone when the GPU asks nothing of it", () => {
  const target = make();
  throwBall(target);
  const body = ball(target);
  const before = body.linvel().y;
  target.advance(TIME_STEP, GRAVITY, live, {
    revision: target.geometryRevision,
    values: new Float32Array(6),
    span: TIME_STEP,
  });
  expect(body.linvel().y).toBeCloseTo(before - 9.8 * TIME_STEP, 3);
});

it("treats a reaction shorter than the body list as no push on the rest", () => {
  const target = make();
  throwBall(target);
  const body = ball(target);
  const before = body.linvel().y;
  target.advance(TIME_STEP, GRAVITY, live, {
    revision: target.geometryRevision,
    values: new Float32Array(0),
    span: TIME_STEP,
  });
  expect(body.linvel().y).toBeCloseTo(before - 9.8 * TIME_STEP, 3);
});
