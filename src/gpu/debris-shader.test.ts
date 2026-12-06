import { expect, it } from "vitest";

import { CORRECTION_SPEED_CAP } from "./debris-layout";
import { DEBRIS_WGSL } from "./debris-shader";

const applyVelocity = (): string => {
  const start = DEBRIS_WGSL.indexOf("fn applyVelocity");
  const end = DEBRIS_WGSL.indexOf("@compute", start);
  return DEBRIS_WGSL.slice(start, end);
};

it("declares the correction speed cap from the layout constant", () => {
  expect(DEBRIS_WGSL).toContain(
    `const CORRECTION_SPEED_CAP = ${String(CORRECTION_SPEED_CAP)}f;`,
  );
});

it("keeps the velocity a position correction adds within the cap, off the predicted velocity", () => {
  const body = applyVelocity();
  expect(body).toContain("let predicted = pd[VEL + i];");
  expect(body).toContain(
    "if (correctionSpeed > CORRECTION_SPEED_CAP) { correction = correction * (CORRECTION_SPEED_CAP / correctionSpeed); }",
  );
  expect(body).toContain("var v = (predicted + correction) * damp;");
});
