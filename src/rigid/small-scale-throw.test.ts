/* eslint-disable @typescript-eslint/dot-notation -- Inspect real engine fixtures without exposing mutation APIs to the app. */
import { afterEach, beforeAll, expect, it } from "vitest";

import { TIME_STEP } from "./constants";
import {
  DEFAULT_ENVIRONMENT,
  DEFAULT_WORLD_SCALE,
  withWorldScale,
  WORLD_SCALE_RANGE,
} from "./environment";
import { GlassWorld } from "./glass-world";
import { DEFAULT_OBJECT_SIZE, fitObjectSize } from "./object-size";
import { limitVelocity } from "./tools";
import { initializePhysics, RigidWorld } from "./world";

const MIN_FRACTURING_SCALE = 0.05;

beforeAll(initializePhysics);
let world: GlassWorld | RigidWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

const plateReplacedByThrow = (scale: number): boolean => {
  const environment = withWorldScale(DEFAULT_ENVIRONMENT, scale);
  const size = fitObjectSize(DEFAULT_OBJECT_SIZE, environment);
  world = new GlassWorld(environment, size);
  const plate = world["shapes"].find((shape) => !shape.fixed);
  const radius = Math.min(0.12, environment.width / 20);
  const dragToCentre = environment.width / 2 - radius;
  world.apply({
    type: "throw",
    point: { x: radius, y: size.height / 2 },
    velocity: limitVelocity({ x: dragToCentre * 4, y: 0 }),
  });
  for (let i = 0; i < 120; i++)
    world.advance(TIME_STEP, { x: 0, y: -environment.gravity });
  return plate !== undefined && !world["shapes"].includes(plate);
};

it.each([
  MIN_FRACTURING_SCALE,
  0.1,
  DEFAULT_WORLD_SCALE,
  0.5,
  1,
  WORLD_SCALE_RANGE.max,
])(
  "replaces the glass plate when a drag from the left wall to its centre throws a ball at it at world scale ×%s",
  (scale) => {
    expect(plateReplacedByThrow(scale)).toBe(true);
  },
);

it("leaves the glass plate intact at the smallest world scale for the same drag", () => {
  expect(plateReplacedByThrow(WORLD_SCALE_RANGE.min)).toBe(false);
});

const throwAtDefaultPlate = (speed: number): boolean => {
  const size = fitObjectSize(DEFAULT_OBJECT_SIZE, DEFAULT_ENVIRONMENT);
  world = new RigidWorld(DEFAULT_ENVIRONMENT, size);
  const plate = world["shapes"].find((shape) => !shape.fixed);
  world.apply({
    type: "throw",
    point: { x: 0.1, y: size.height / 2 },
    velocity: limitVelocity({ x: speed, y: 0 }),
  });
  for (let i = 0; i < 120; i++)
    world.advance(TIME_STEP, { x: 0, y: -DEFAULT_ENVIRONMENT.gravity });
  return plate !== undefined && !world["shapes"].includes(plate);
};

it("leaves the default acrylic plate intact under the standard drag but breaks it under a top-speed throw", () => {
  expect(throwAtDefaultPlate((DEFAULT_ENVIRONMENT.width / 2 - 0.12) * 4)).toBe(
    false,
  );
  expect(throwAtDefaultPlate(Number.MAX_VALUE)).toBe(true);
});
