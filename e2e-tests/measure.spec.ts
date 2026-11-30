import { appendFileSync, mkdirSync } from "node:fs";

import { expect, type Page, test } from "@playwright/test";

import type { MeasureHook } from "../src/rigid/measure";
import { openSettings, useGlass } from "./settings";

declare global {
  interface Window {
    simPoses: number[][];
    simMeasure?: MeasureHook;
    simScene: { kind: string; start: number };
    simTrace: number[][];
  }
}

/**
 * Measurements for the GPU debris solver, run by hand on real hardware:
 *   E2E_WEBGPU=hardware MEASURE_MODE=gpu MEASURE_SCENE=rotate pnpm exec playwright test e2e-tests/measure.spec.ts
 * One JSON line per run goes to measure-results/measure.jsonl; without MEASURE_MODE it skips.
 */
const env = process.env;
const mode = env["MEASURE_MODE"] ?? "";
const scene = env["MEASURE_SCENE"] ?? "rest";
const count = Number(env["MEASURE_COUNT"] ?? 4000);
const seconds = Number(env["MEASURE_SECONDS"] ?? 30);
const runs = Number(env["MEASURE_RUNS"] ?? 3);
const SETTLE_SECONDS = 10;
const RELEASE_SECONDS = 6;
const LIFT_METRES = 0.3;
const FRAGMENT_DROP_METRES = 1.2;
const FRAGMENT_SECONDS = 12;
const FRAGMENT_WINDOW = 3;
const FRAGMENT_BLASTS = 4;
const HOUR_MS = 3_600_000;
// Outside test-results, which Playwright empties at the start of every run.
const outFile = "measure-results/measure.jsonl";

const percentile = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? NaN
  );
};

interface Pile {
  top: number;
  overlaps: number;
}

const pileStats = (circles: Float32Array): Pile => {
  const n = circles.length / 3;
  let top = 0;
  let cell = 0;
  for (let i = 0; i < n; i++) {
    top = Math.max(
      top,
      (circles[i * 3 + 1] ?? 0) + (circles[i * 3 + 2] ?? 0) / 2,
    );
    cell = Math.max(cell, circles[i * 3 + 2] ?? 0);
  }
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number): string => `${String(x)},${String(y)}`;
  for (let i = 0; i < n; i++) {
    const k = key(
      Math.floor((circles[i * 3] ?? 0) / cell),
      Math.floor((circles[i * 3 + 1] ?? 0) / cell),
    );
    grid.set(k, [...(grid.get(k) ?? []), i]);
  }
  let overlaps = 0;
  for (let i = 0; i < n; i++) {
    const cx = Math.floor((circles[i * 3] ?? 0) / cell);
    const cy = Math.floor((circles[i * 3 + 1] ?? 0) / cell);
    for (let ox = -1; ox <= 1; ox++)
      for (let oy = -1; oy <= 1; oy++)
        for (const j of grid.get(key(cx + ox, cy + oy)) ?? []) {
          if (j <= i) continue;
          const reach =
            ((circles[i * 3 + 2] ?? 0) + (circles[j * 3 + 2] ?? 0)) / 2;
          const distance = Math.hypot(
            (circles[i * 3] ?? 0) - (circles[j * 3] ?? 0),
            (circles[i * 3 + 1] ?? 0) - (circles[j * 3 + 1] ?? 0),
          );
          if (distance < 0.8 * reach) overlaps++;
        }
  }
  return { top, overlaps };
};

const report = (row: Record<string, unknown>): void => {
  mkdirSync("measure-results", { recursive: true });
  const line = JSON.stringify({ mode, scene, count, ...row });
  appendFileSync(outFile, `${line}\n`);
  process.stdout.write(`${line}\n`);
};

const startMotion = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    window.simScene = { kind: "rest", start: 0 };
    window.setInterval(() => {
      const { kind, start } = window.simScene;
      const t = (performance.now() - start) / 1000;
      const angle =
        kind === "tilt"
          ? ((15 * Math.PI) / 180) * Math.sin((2 * Math.PI * t) / 4)
          : kind === "rotate"
            ? (2 * Math.PI * t) / 10
            : 0;
      window.dispatchEvent(
        new DeviceMotionEvent("devicemotion", {
          accelerationIncludingGravity: {
            x: -9.8 * Math.sin(angle),
            y: 9.8 * Math.cos(angle),
            z: 0,
          },
          acceleration: { x: 0, y: 0, z: 0 },
        }),
      );
    }, 16);
  });
};

const open = async (page: Page): Promise<void> => {
  await page.setViewportSize({ width: 900, height: 1500 });
  await startMotion(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/?measure=${String(count)}&debris=${mode}`);
  await openSettings(page);
  await expect(page.getByLabel("Device tilt")).toBeEnabled({ timeout: 60_000 });
  await expect(page.getByLabel("Device tilt")).toBeChecked();
  await page.waitForFunction(
    (target) => (window.simMeasure?.latest?.stats.time ?? 0) >= target,
    SETTLE_SECONDS,
    { timeout: HOUR_MS, polling: 500 },
  );
  expect(errors).toEqual([]);
};

const simTime = (page: Page): Promise<number> =>
  page.evaluate(() => window.simMeasure?.latest?.stats.time ?? 0);

const advanceBy = async (page: Page, span: number): Promise<void> => {
  const target = (await simTime(page)) + span;
  await page.waitForFunction(
    (until) => (window.simMeasure?.latest?.stats.time ?? 0) >= until,
    target,
    { timeout: HOUR_MS, polling: 200 },
  );
};

const circlesOf = async (page: Page): Promise<Float32Array> =>
  Float32Array.from(
    await page.evaluate(async () =>
      Array.from((await window.simMeasure?.circles()) ?? []),
    ),
  );

test.describe("speed", () => {
  test.skip(
    mode === "" || !["rest", "tilt", "rotate"].includes(scene),
    "measurement run only",
  );
  test.setTimeout(HOUR_MS);
  for (let run = 0; run < runs; run++)
    test(`${scene} run ${String(run)}`, async ({ page }) => {
      await open(page);
      const pile = pileStats(await circlesOf(page));
      await page.evaluate((kind) => {
        window.simScene = { kind, start: performance.now() };
        if (window.simMeasure !== undefined)
          window.simMeasure.samples.length = 0;
      }, scene);
      const startedAt = await page.evaluate(() => performance.now());
      await advanceBy(page, seconds);
      const samples = await page.evaluate(
        () => window.simMeasure?.samples ?? [],
      );
      const elapsed = ((samples.at(-1)?.at ?? startedAt) - startedAt) / 1000;
      const perStep = samples
        .filter((s) => s.steps > 0)
        .map((s) => s.loopMs / s.steps);
      const workerStep = samples
        .filter((s) => s.steps > 0)
        .map((s) => s.workerMs);
      expect(samples.length).toBeGreaterThan(0);
      const steps = samples.reduce((sum, s) => sum + s.steps, 0);
      report({
        run,
        seedPile: pile,
        stepP95Ms: percentile(perStep, 0.95),
        stepMeanMs:
          perStep.reduce((a, b) => a + b, 0) / Math.max(1, perStep.length),
        workerStepP95Ms: percentile(workerStep, 0.95),
        snapshotsPerSecond: samples.length / elapsed,
        simSpeed: steps / 60 / elapsed,
        intervalP95Ms: percentile(
          samples.slice(1).map((s, i) => s.at - (samples[i]?.at ?? 0)),
          0.95,
        ),
        twoStepUpdates: samples.filter((s) => s.steps > 1).length,
        loopMaxMs: Math.max(...samples.map((s) => s.loopMs)),
        speedMedian: percentile(
          samples.map((s) => s.speed),
          0.5,
        ),
        skipped: samples.at(-1)?.skipped ?? 0,
        updates: samples.length,
        elapsed,
      });
    });
});

test.describe("pile", () => {
  test.skip(mode === "" || scene !== "pile", "measurement run only");
  test.setTimeout(HOUR_MS);
  for (let run = 0; run < runs; run++)
    test(`pile run ${String(run)}`, async ({ page }) => {
      await open(page);
      await advanceBy(page, seconds);
      const final = pileStats(await circlesOf(page));
      expect(final.top).toBeGreaterThan(0);
      report({ run, ...final });
    });
});

test.describe("drop", () => {
  test.skip(mode === "" || !scene.startsWith("drop"), "measurement run only");
  test.setTimeout(HOUR_MS);
  const [, width = "1", height = "0.1"] = scene.split(":");
  for (let run = 0; run < runs; run++)
    test(`drop ${scene} run ${String(run)}`, async ({ page }) => {
      await page.setViewportSize({ width: 900, height: 1500 });
      await startMotion(page);
      await page.goto(`/?measure=${String(count)}&debris=${mode}`);
      await openSettings(page);
      for (const [name, value] of [
        ["Object width (m)", Number(width)],
        ["Object height (m)", Number(height)],
      ] as const)
        await page
          .getByRole("slider", { name, exact: true })
          .evaluate((input, next) => {
            Object.getOwnPropertyDescriptor(
              HTMLInputElement.prototype,
              "value",
            )?.set?.call(input, String(next));
            input.dispatchEvent(new Event("input", { bubbles: true }));
          }, value);
      await page.waitForFunction(
        (target) => (window.simMeasure?.latest?.stats.time ?? 0) >= target,
        SETTLE_SECONDS,
        { timeout: HOUR_MS, polling: 500 },
      );
      const before = pileStats(await circlesOf(page));
      await page.evaluate(() => {
        const trace: number[][] = [];
        window.simTrace = trace;
        window.setInterval(() => {
          const latest = window.simMeasure?.latest;
          const body = latest?.poses;
          if (body === undefined || latest === undefined) return;
          trace.push([
            latest.stats.time,
            body[17] ?? 0,
            Math.atan2(body[19] ?? 0, body[18] ?? 1),
          ]);
        }, 16);
      });
      const start = await page.evaluate(() => {
        const poses = window.simMeasure?.latest?.poses;
        return { x: poses?.[16] ?? 0, y: poses?.[17] ?? 0 };
      });
      const target = {
        x: start.x,
        y: before.top + LIFT_METRES + Number(height) / 2,
      };
      await page.evaluate(
        ({ from, to }) => {
          window.simMeasure?.action({ type: "grab", point: from });
          window.simMeasure?.action({ type: "move", point: to });
        },
        { from: start, to: target },
      );
      await page.waitForFunction(
        (y) => Math.abs((window.simMeasure?.latest?.poses[17] ?? 0) - y) < 0.03,
        target.y,
        { timeout: 120_000, polling: 100 },
      );
      await page.evaluate(() => {
        window.simMeasure?.action({
          type: "release",
          velocity: { x: 0, y: 0 },
        });
      });
      await advanceBy(page, RELEASE_SECONDS);
      const trace = await page.evaluate(() => window.simTrace);
      const lowest = trace.reduce((best, row) =>
        (row[1] ?? 0) < (best[1] ?? 0) ? row : best,
      );
      const after = trace.filter((row) => (row[0] ?? 0) > (lowest[0] ?? 0));
      const rebound = Math.max(
        0,
        ...after.map((row) => (row[1] ?? 0) - (lowest[1] ?? 0)),
      );
      expect(trace.length).toBeGreaterThan(0);
      const final = trace.at(-1) ?? [];
      report({
        run,
        body: scene,
        pileTop: before.top,
        pileOverlaps: before.overlaps,
        released: start.y,
        lowestY: lowest[1],
        reboundM: rebound,
        finalY: final[1],
        finalTilt: final[2],
      });
    });
});

test.describe("fragments", () => {
  test.skip(mode === "" || scene !== "frag", "measurement run only");
  test.setTimeout(HOUR_MS);
  for (let run = 0; run < runs; run++)
    test(`fragments run ${String(run)}`, async ({ page }) => {
      await page.setViewportSize({ width: 900, height: 1500 });
      await startMotion(page);
      await page.goto(`/?measure=${String(count)}&debris=${mode}`);
      await useGlass(page);
      await openSettings(page);
      for (const [name, value] of [
        ["Object width (m)", 1],
        ["Object height (m)", 0.5],
      ] as const)
        await page
          .getByRole("slider", { name, exact: true })
          .evaluate((input, next) => {
            Object.getOwnPropertyDescriptor(
              HTMLInputElement.prototype,
              "value",
            )?.set?.call(input, String(next));
            input.dispatchEvent(new Event("input", { bubbles: true }));
          }, value);
      await page.waitForFunction(
        (target) => (window.simMeasure?.latest?.stats.time ?? 0) >= target,
        SETTLE_SECONDS,
        { timeout: HOUR_MS, polling: 500 },
      );
      const before = pileStats(await circlesOf(page));
      await page.evaluate(() => {
        window.simPoses = [];
        window.setInterval(() => {
          const latest = window.simMeasure?.latest;
          if (latest === undefined) return;
          window.simPoses.push([latest.stats.time, ...latest.poses]);
        }, 16);
      });
      const start = await page.evaluate(() => {
        const poses = window.simMeasure?.latest?.poses;
        return { x: poses?.[16] ?? 0, y: poses?.[17] ?? 0 };
      });
      const target = { x: start.x, y: before.top + FRAGMENT_DROP_METRES };
      await page.evaluate(
        ({ from, to }) => {
          window.simMeasure?.action({ type: "grab", point: from });
          window.simMeasure?.action({ type: "move", point: to });
        },
        { from: start, to: target },
      );
      await page.waitForFunction(
        (y) => Math.abs((window.simMeasure?.latest?.poses[17] ?? 0) - y) < 0.05,
        target.y,
        { timeout: 120_000, polling: 100 },
      );
      await page.evaluate(() => {
        window.simMeasure?.action({
          type: "release",
          velocity: { x: 0, y: 0 },
        });
      });
      for (let blast = 0; blast < FRAGMENT_BLASTS; blast++) {
        await page.evaluate(() => {
          const poses = window.simMeasure?.latest?.poses;
          window.simMeasure?.action({
            type: "blast",
            point: { x: poses?.[16] ?? 0, y: poses?.[17] ?? 0 },
          });
        });
        await advanceBy(page, 0.1);
      }
      await advanceBy(page, FRAGMENT_SECONDS);
      const rows = await page.evaluate(() => window.simPoses);
      const stats = await page.evaluate(() => window.simMeasure?.latest?.stats);
      const last = rows.at(-1) ?? [];
      const width = last.length;
      const end = last[0] ?? 0;
      const window3 = rows.filter(
        (row) => row.length === width && (row[0] ?? 0) > end - FRAGMENT_WINDOW,
      );
      const bodies = (width - 1) / 4;
      let rebound = 0;
      let sunk = 0;
      let lowestFinal = Infinity;
      let highestFinal = -Infinity;
      for (let b = 4; b < bodies; b++) {
        const ys = window3.map((row) => row[1 + b * 4 + 1] ?? 0);
        let lowest = Infinity;
        for (const y of ys) {
          lowest = Math.min(lowest, y);
          rebound = Math.max(rebound, y - lowest);
        }
        const final = ys.at(-1) ?? 0;
        if (final < before.top / 2) sunk++;
        lowestFinal = Math.min(lowestFinal, final);
        highestFinal = Math.max(highestFinal, final);
      }
      expect(window3.length).toBeGreaterThan(0);
      report({
        run,
        pileTop: before.top,
        fragments: bodies - 4,
        sleeping: stats?.sleeping,
        reboundM: rebound,
        sunkBelowHalfPile: sunk,
        lowestFinalY: lowestFinal,
        highestFinalY: highestFinal,
        dropFrom: target.y,
      });
    });
});
