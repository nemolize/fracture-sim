import { expect, it } from "vitest";

import { BufferUsage, MAP_MODE_READ } from "./usage";
it("uses the WebGPU buffer flags", () => {
  expect(MAP_MODE_READ).toBe(1);
  expect(BufferUsage).toEqual({
    MAP_READ: 1,
    COPY_SRC: 4,
    COPY_DST: 8,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
  });
});
