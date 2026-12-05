export const GRAVITY = 9.8;
export const WORLD_WIDTH = 10;
export const WORLD_HEIGHT = 5.2;
export const TIME_STEP = 1 / 60;
// Chosen empirically, no fixed source.
export const MAX_DEBRIS = 4000;
/** Floats per debris circle in the snapshot: x, y, diameter. */
export const DEBRIS_STRIDE = 3;
/** Gravity change (m/s²) that wakes sleeping bodies; chosen empirically, no fixed source. */
export const WAKE_GRAVITY_DELTA = 0.05;
/** Time constant (s) of the gravity average that the wake test reads; chosen empirically, no fixed source. */
export const WAKE_GRAVITY_SMOOTHING = 0.1;
export const SPAWN_STRIDE = 7;
export const SEED_RADIUS = 0.011;
/** Seeded circles' spacing over their diameter; chosen empirically, no fixed source. */
export const SEED_GAP = 1.02;
/** Height (m) above the seeded pile where the bodies wait; chosen empirically, no fixed source. */
export const SEED_PARK_GAP = 0.3;
/** A body staying within this move (m) and turn (rad) is resting on the GPU debris.
 * Wide as a circle radius, since a body on the pile jitters that much; chosen empirically, no fixed source. */
export const REST_MOVE = 0.012;
export const REST_TURN = 0.01;
/** Updates a body must rest before it is put to sleep; chosen empirically, no fixed source. */
export const REST_UPDATES = 60;
