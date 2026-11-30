import { expect, test } from "@playwright/test";

import type { MeasureHook } from "../src/rigid/measure";
import type { WorkerResponse } from "../src/rigid/types";
import { openSettings } from "./settings";

declare global {
  interface Window {
    simMeasure?: MeasureHook;
    debrisTime?: number;
  }
}

const SETTLE_SIM_SECONDS = 3;
const CIRCLES = 300;
// With no circles the world must keep real time even on software WebGPU; chosen empirically, no fixed source.
const NO_DEBRIS_SIM_SECONDS = 3;
const SLIDE_SIM_SECONDS = 6;
// Mean shift of the pile once it lies against a wall; chosen empirically, no fixed source.
const SLIDE_MIN_SHIFT_METRES = 0.4;
const NO_DEBRIS_WAIT_MS = 15_000;
// Software WebGPU is slow; chosen empirically, no fixed source.
const WAIT_MS = 120_000;

test("GPU debris settle on the floor, stay finite and inside the box, and the solver reports no error", async ({
  page,
}) => {
  test.setTimeout(WAIT_MS * 2);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/?measure=${String(CIRCLES)}&debris=gpu`);
  await page.waitForFunction(
    (until) => (window.simMeasure?.latest?.stats.time ?? 0) >= until,
    SETTLE_SIM_SECONDS,
    { timeout: WAIT_MS, polling: 250 },
  );
  const circles = await page.evaluate(async () =>
    Array.from((await window.simMeasure?.circles()) ?? []),
  );
  const count = circles.length / 3;
  expect(count).toBe(CIRCLES);
  const ys: number[] = [];
  for (let i = 0; i < circles.length; i += 3) {
    expect(Number.isFinite(circles[i])).toBe(true);
    expect(Number.isFinite(circles[i + 1])).toBe(true);
    ys.push(circles[i + 1] ?? NaN);
  }
  expect(Math.min(...ys)).toBeGreaterThan(0);
  expect(Math.max(...ys)).toBeLessThan(0.5);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("sideways gravity slides the GPU circles to a wall", async ({ page }) => {
  test.setTimeout(WAIT_MS * 2);
  await page.addInitScript(() => {
    window.setInterval(() => {
      window.dispatchEvent(
        new DeviceMotionEvent("devicemotion", {
          accelerationIncludingGravity: { x: -9.8, y: 0, z: 0 },
          acceleration: { x: 0, y: 0, z: 0 },
        }),
      );
    }, 40);
  });
  await page.goto(`/?measure=${String(CIRCLES)}&debris=gpu`);
  await openSettings(page);
  await expect(page.getByLabel("Device tilt")).toBeChecked({
    timeout: WAIT_MS,
  });
  await page.waitForFunction(
    (until) => (window.simMeasure?.latest?.stats.time ?? 0) >= until,
    SLIDE_SIM_SECONDS,
    { timeout: WAIT_MS, polling: 250 },
  );
  const circles = await page.evaluate(async () =>
    Array.from((await window.simMeasure?.circles()) ?? []),
  );
  let sum = 0;
  for (let i = 0; i < circles.length; i += 3) sum += circles[i] ?? 0;
  const mean = sum / (circles.length / 3);
  expect(Math.abs(mean - 1)).toBeGreaterThan(SLIDE_MIN_SHIFT_METRES);
});

test("without debris the scene runs at real time, as the solver does no GPU work", async ({
  page,
}) => {
  test.setTimeout(WAIT_MS * 2);
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener(
          "message",
          (event: MessageEvent<WorkerResponse>) => {
            if (event.data.type !== "error")
              window.debrisTime = event.data.snapshot.stats.time;
          },
        );
      }
    };
  });
  await page.goto("/?debris=gpu");
  await expect
    .poll(() => page.evaluate(() => window.debrisTime ?? 0), {
      timeout: NO_DEBRIS_WAIT_MS,
    })
    .toBeGreaterThan(NO_DEBRIS_SIM_SECONDS);
  await expect(page.getByRole("alert")).toHaveCount(0);
});
