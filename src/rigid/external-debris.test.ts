import { expect, it } from "vitest";

import { MAX_DEBRIS, SPAWN_STRIDE } from "./constants";
import type { DebrisSpec } from "./debris";
import { ExternalDebris } from "./external-debris";

const spec = (x: number, mass = 1): DebrisSpec => ({
  position: { x, y: 2 },
  velocity: { x: 3, y: 4 },
  angularVelocity: 0,
  radius: 0.05,
  mass,
  friction: 0.4,
  restitution: 0,
});

it("queues each spawn with its slot and counts size and mass", () => {
  const debris = new ExternalDebris();
  debris.spawn(spec(1, 2));
  debris.spawn(spec(5, 3));
  expect(debris.size).toBe(2);
  expect(debris.mass).toBe(5);
  const { spawned, friction } = debris.drain();
  expect(Array.from(spawned)).toEqual([
    0,
    1,
    2,
    3,
    4,
    Math.fround(0.05),
    2,
    1,
    5,
    2,
    3,
    4,
    Math.fround(0.05),
    3,
  ]);
  expect(friction).toBe(0.4);
  expect(debris.drain().spawned).toHaveLength(0);
});

it("evicts the oldest slot at capacity and keeps the newest circle per slot", () => {
  const debris = new ExternalDebris();
  for (let i = 0; i < MAX_DEBRIS + 2; i++) debris.spawn(spec(i, 1 + i));
  expect(debris.size).toBe(MAX_DEBRIS);
  const { spawned } = debris.drain();
  expect(spawned).toHaveLength(MAX_DEBRIS * SPAWN_STRIDE);
  expect(spawned[0]).toBe(0);
  expect(spawned[1]).toBe(MAX_DEBRIS);
  expect(spawned[SPAWN_STRIDE]).toBe(1);
  expect(spawned[SPAWN_STRIDE + 1]).toBe(MAX_DEBRIS + 1);
});

it("counts wake requests, takes a new friction and leaves positions to the GPU", () => {
  const debris = new ExternalDebris();
  expect(debris.wakeRevision).toBe(0);
  debris.wake();
  debris.setSurface(0.9);
  debris.contain();
  expect(debris.wakeRevision).toBe(2);
  expect(debris.drain().friction).toBe(0.9);
  expect(debris.snapshot()).toHaveLength(0);
});
