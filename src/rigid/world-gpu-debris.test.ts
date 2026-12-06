/* eslint-disable @typescript-eslint/dot-notation -- Inspect real engine fixtures without exposing mutation APIs to the app. */
import { afterEach, beforeAll, expect, it } from "vitest";

import { DEFAULT_FLOOR_MATERIAL } from "@/sim/floor-material";
import { DEFAULT_MATERIAL, liveMaterials } from "@/sim/material";

import {
  DEBRIS_STRIDE,
  REST_UPDATES,
  SEED_RADIUS,
  SPAWN_STRIDE,
  TIME_STEP,
} from "./constants";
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

const handlesOf = (target: RigidWorld): Float64Array<ArrayBuffer> =>
  Float64Array.from(
    target["shapes"]
      .filter((shape) => !shape.fixed)
      .map((shape) => shape.body.handle),
  );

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
  const body = ball(target);
  target.advance(TIME_STEP, GRAVITY, live, {
    handles: handlesOf(target),
    values: Float32Array.from([0, 0, 0, 0, 1e6, 0]),
    span: TIME_STEP,
  });
  expect(body.linvel().y).toBeLessThan(1);
  expect(body.linvel().y).toBeGreaterThan(-9.8 * TIME_STEP);
});

it("skips a body that is gone and one that sleeps", () => {
  const target = make();
  throwBall(target);
  const body = ball(target);
  const before = body.linvel().y;
  target.advance(TIME_STEP, GRAVITY, live, {
    handles: Float64Array.from([-1, -2]),
    values: Float32Array.from([0, 0, 0, 0, 1e6, 0]),
    span: TIME_STEP,
  });
  expect(body.linvel().y).toBeCloseTo(before - 9.8 * TIME_STEP, 3);
  body.sleep();
  target.advance(TIME_STEP, GRAVITY, live, {
    handles: handlesOf(target),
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
    handles: handlesOf(target),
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
    handles: handlesOf(target),
    values: new Float32Array(0),
    span: TIME_STEP,
  });
  expect(body.linvel().y).toBeCloseTo(before - 9.8 * TIME_STEP, 3);
});

it.each([true, false])(
  "seeds a lattice and parks the bodies asleep above it (GPU %s)",
  (gpu) => {
    const target = make(gpu);
    target.seedDebris(1000);
    const snapshot = target.snapshot();
    expect(snapshot.stats.particles).toBe(1000);
    const first = gpu
      ? snapshot.gpu?.spawned.subarray(1, 3)
      : snapshot.particles.subarray(0, 2);
    expect(first?.[1]).toBeCloseTo(SEED_RADIUS, 5);
    const body = target["shapes"].find((shape) => !shape.fixed)?.body;
    expect(body?.isSleeping()).toBe(true);
    expect(body?.translation().x).toBeCloseTo(DEFAULT_ENVIRONMENT.width / 2, 6);
    expect(body?.translation().y).toBeGreaterThan(0.3);
  },
);

it("shifts the odd lattice rows and keeps every circle inside the box", () => {
  const target = make(false);
  target.seedDebris(1000);
  const { particles } = target.snapshot();
  let widest = 0;
  for (let i = 0; i < particles.length; i += DEBRIS_STRIDE)
    widest = Math.max(widest, particles[i] ?? 0);
  expect(widest).toBeLessThanOrEqual(DEFAULT_ENVIRONMENT.width - SEED_RADIUS);
});

it("puts a body to sleep once it has lain within the rest distance long enough", () => {
  const target = make();
  throwBall(target);
  const body = ball(target);
  let x = 5;
  let angle = 0;
  const hold = (move = 0, turn = 0): void => {
    x += move;
    angle += turn;
    body.setTranslation({ x, y: 3 }, false);
    body.setRotation(angle, false);
    body.setLinvel({ x: 0, y: 0 }, false);
    target.advance(0, { x: 0, y: 0 }, live, {
      handles: handlesOf(target),
      values: new Float32Array(6),
      span: TIME_STEP,
    });
  };
  for (let i = 0; i < REST_UPDATES; i++) hold();
  expect(body.isSleeping()).toBe(false);
  hold(0.05);
  for (let i = 0; i < REST_UPDATES - 1; i++) hold();
  expect(body.isSleeping()).toBe(false);
  hold(0, 0.5);
  const shake = (i: number): void => {
    hold(i % 2 === 0 ? 0.002 : -0.002);
  };
  for (let i = 1; i < REST_UPDATES; i++) shake(i);
  expect(body.isSleeping()).toBe(false);
  shake(REST_UPDATES);
  expect(body.isSleeping()).toBe(true);
});

it("puts a body that the rest check slept back where it slept if it is moved while asleep, and lets go once it wakes", () => {
  const target = make();
  throwBall(target);
  const body = ball(target);
  const advance = (seconds: number): void => {
    target.advance(seconds, GRAVITY, live, {
      handles: handlesOf(target),
      values: new Float32Array(6),
      span: TIME_STEP,
    });
  };
  for (let i = 0; i <= REST_UPDATES; i++) {
    body.setTranslation({ x: 5, y: 3 }, false);
    body.setLinvel({ x: 0, y: 0 }, false);
    advance(0);
  }
  expect(body.isSleeping()).toBe(true);
  advance(TIME_STEP);
  expect(body.translation().y).toBe(3);
  body.setTranslation({ x: 5, y: 2 }, false);
  advance(TIME_STEP);
  expect(body.isSleeping()).toBe(true);
  expect(body.translation().y).toBe(3);
  body.wakeUp();
  body.setTranslation({ x: 5, y: 2 }, false);
  advance(TIME_STEP);
  expect(body.isSleeping()).toBe(false);
  expect(body.translation().y).toBeLessThan(2.5);
});

it("sleeps a body that jitters by a few millimetres, as one resting on the pile does", () => {
  const target = make();
  throwBall(target);
  const body = ball(target);
  const hold = (i: number): void => {
    body.setTranslation({ x: 5 + (i % 2 === 0 ? 0 : 0.008), y: 3 }, false);
    body.setLinvel({ x: 0, y: 0 }, false);
    target.advance(0, { x: 0, y: 0 }, live, {
      handles: handlesOf(target),
      values: new Float32Array(6),
      span: TIME_STEP,
    });
  };
  for (let i = 0; i < REST_UPDATES; i++) hold(i);
  expect(body.isSleeping()).toBe(false);
  hold(REST_UPDATES);
  expect(body.isSleeping()).toBe(true);
});

it("keeps a grabbed body awake however long it lies still, and sleeps it once released", () => {
  const target = make();
  throwBall(target);
  const body = ball(target);
  const hold = (): void => {
    body.setTranslation({ x: 5, y: 3 }, false);
    body.setLinvel({ x: 0, y: 0 }, false);
    target.advance(0, { x: 0, y: 0 }, live, {
      handles: handlesOf(target),
      values: new Float32Array(6),
      span: TIME_STEP,
    });
  };
  target.apply({ type: "grab", point: { x: 5, y: 3 } });
  for (let i = 0; i <= REST_UPDATES + 5; i++) hold();
  expect(body.isSleeping()).toBe(false);
  target.apply({ type: "release", velocity: { x: 0, y: 0 } });
  hold();
  expect(body.isSleeping()).toBe(true);
});

it("sleeps a body that rests across the angle where Rapier wraps its rotation", () => {
  const target = make();
  throwBall(target);
  const body = ball(target);
  const hold = (angle: number): void => {
    body.setTranslation({ x: 5, y: 3 }, false);
    body.setRotation(angle, false);
    body.setLinvel({ x: 0, y: 0 }, false);
    body.setAngvel(0, false);
    target.advance(0, { x: 0, y: 0 }, live, {
      handles: handlesOf(target),
      values: new Float32Array(6),
      span: TIME_STEP,
    });
  };
  for (let i = 0; i <= REST_UPDATES; i++)
    hold(Math.PI + (i % 2 === 0 ? 0.002 : -0.002));
  expect(body.isSleeping()).toBe(true);
});
