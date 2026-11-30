import { expect, it } from "vitest";

import { measureSeed } from "./measure";

it("reads a positive whole circle count only", () => {
  expect(measureSeed("?measure=4000")).toBe(4000);
  expect(measureSeed("")).toBeUndefined();
  expect(measureSeed("?measure=0")).toBeUndefined();
  expect(measureSeed("?measure=2.5")).toBeUndefined();
  expect(measureSeed("?measure=many")).toBeUndefined();
});
