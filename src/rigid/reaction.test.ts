import { expect, it } from "vitest";

import { type BodyMotion, boundedImpulse } from "./reaction";

const body = (over: Partial<BodyMotion> = {}): BodyMotion => ({
  mass: 2,
  inertia: 0.5,
  velocity: { x: 0, y: 0 },
  angularVelocity: 0,
  centreOffset: { x: 0, y: 0 },
  ...over,
});

it("passes an impulse a falling body can absorb", () => {
  const out = boundedImpulse(
    { x: 0, y: 10, torque: 0 },
    body({ velocity: { x: 0, y: -5 } }),
    1 / 60,
    9.8,
  );
  expect(out).toEqual({ x: 0, y: 10, torque: 0 });
});

it("scales an impulse to what stops the approach plus one frame of gravity", () => {
  const out = boundedImpulse(
    { x: 0, y: 100, torque: 0 },
    body({ velocity: { x: 0, y: -1 } }),
    0.1,
    10,
  );
  expect(out.y).toBeCloseTo(2 * (1 + 1), 12);
  expect(out.x).toBe(0);
});

it("lets a body at rest take only the gravity term, and a body moving away the same", () => {
  expect(
    boundedImpulse({ x: 3, y: 4, torque: 0 }, body(), 0.1, 10).y,
  ).toBeCloseTo((2 * 1 * 4) / 5, 12);
  const away = boundedImpulse(
    { x: 0, y: 100, torque: 0 },
    body({ velocity: { x: 0, y: 3 } }),
    0.1,
    10,
  );
  expect(away.y).toBeCloseTo(2, 12);
});

it("moves the torque to the centre of mass and bounds it by the spin it can stop", () => {
  const shifted = boundedImpulse(
    { x: 2, y: 1, torque: 5 },
    body({
      centreOffset: { x: 1, y: 2 },
      angularVelocity: -4,
      velocity: { x: -9, y: -9 },
    }),
    1,
    10,
  );
  expect(shifted.torque).toBe(2);
  expect(shifted.x).toBe(2);
  expect(shifted.y).toBe(1);
  const spinning = boundedImpulse(
    { x: 0, y: 0, torque: -1 },
    body({ angularVelocity: -4 }),
    1,
    10,
  );
  expect(spinning.torque).toBe(-0);
  const still = boundedImpulse({ x: 0, y: 0, torque: 1 }, body(), 1, 10);
  expect(still.torque).toBe(0);
});
