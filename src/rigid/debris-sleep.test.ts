import { expect, it } from "vitest";

import { CALM_SPEED, CALM_UPDATES, DebrisSleep } from "./debris-sleep";

const quiet = { bodiesAwake: false, wakeRevision: 0, spawned: false };

const settle = (sleep: DebrisSleep): void => {
  for (let i = 0; i < CALM_UPDATES; i++) {
    expect(sleep.shouldSolve(quiet)).toBe(true);
    sleep.observe(CALM_SPEED / 2);
  }
};

it("stops after enough calm updates and stays stopped", () => {
  const sleep = new DebrisSleep();
  settle(sleep);
  expect(sleep.shouldSolve(quiet)).toBe(false);
  expect(sleep.shouldSolve(quiet)).toBe(false);
});

it("restarts the count when a circle moves", () => {
  const sleep = new DebrisSleep();
  for (let i = 0; i < CALM_UPDATES - 1; i++) {
    sleep.shouldSolve(quiet);
    sleep.observe(0);
  }
  sleep.shouldSolve(quiet);
  sleep.observe(CALM_SPEED);
  expect(sleep.shouldSolve(quiet)).toBe(true);
});

it.each([
  ["a body is awake", { ...quiet, bodiesAwake: true }],
  ["circles spawned", { ...quiet, spawned: true }],
  ["a wake was requested", { ...quiet, wakeRevision: 1 }],
])("wakes when %s", (_name, input) => {
  const sleep = new DebrisSleep();
  settle(sleep);
  expect(sleep.shouldSolve(quiet)).toBe(false);
  expect(sleep.shouldSolve(input)).toBe(true);
});
