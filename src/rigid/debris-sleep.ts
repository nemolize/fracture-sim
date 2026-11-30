/** Consecutive calm updates before the solver stops; chosen empirically, no fixed source. */
export const CALM_UPDATES = 30;
/** Circle speed (m/s) under which an update counts as calm; chosen empirically, no fixed source. */
export const CALM_SPEED = 0.05;

export interface SleepInput {
  bodiesAwake: boolean;
  wakeRevision: number;
  spawned: boolean;
}

export class DebrisSleep {
  private calm = 0;
  private revision = -1;

  shouldSolve(input: SleepInput): boolean {
    if (
      input.bodiesAwake ||
      input.spawned ||
      input.wakeRevision !== this.revision
    )
      this.calm = 0;
    this.revision = input.wakeRevision;
    return this.calm < CALM_UPDATES;
  }

  observe(maxSpeed: number): void {
    this.calm = maxSpeed < CALM_SPEED ? this.calm + 1 : 0;
  }
}
