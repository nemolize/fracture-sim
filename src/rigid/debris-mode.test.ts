import { expect, it } from "vitest";

import { debrisMode } from "./debris-mode";

it("picks Rapier only when asked", () => {
  expect(debrisMode("?debris=rapier")).toBe("rapier");
  expect(debrisMode("")).toBe("gpu");
  expect(debrisMode("?debris=gpu")).toBe("gpu");
  expect(debrisMode("?debris=other")).toBe("gpu");
});
