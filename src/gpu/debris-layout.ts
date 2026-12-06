import { MAX_BODIES } from "@/rigid/fracture";

export const MAX_GPU_BODIES = MAX_BODIES;
/** Body vertices in total; chosen empirically, no fixed source. */
export const MAX_GPU_VERTICES = 65_536;
export const UNIFORM_FLOATS = 20;
export const UNIFORM_STRIDE = 256;
export const MAX_STEPS = 6;
export const SUBSTEPS = 12;
export const ITERATIONS = 2;
export const MAX_SUBSTEPS = MAX_STEPS * SUBSTEPS;
/** Most speed (m/s) a position correction may add to a circle in one substep; chosen empirically, no fixed source. */
export const CORRECTION_SPEED_CAP = 0.25;
export const IMPULSE_SCALE = 1e5;
export const OUT_HEADER = 4;
export const SPEED_WORD = 0;
export const OVERFLOW_WORD = 1;
/** Body-to-cell entries per substep; chosen empirically, no fixed source. */
export const ENTRY_CAPACITY = 1 << 20;
export const MAX_CELLS = 1 << 20;
