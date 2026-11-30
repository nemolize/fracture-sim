import { MAX_DEBRIS, SPAWN_STRIDE } from "./constants";
import type { DebrisSink, DebrisSpec } from "./debris";

export interface DebrisBatch {
  spawned: Float32Array<ArrayBuffer>;
  friction: number;
}

export class ExternalDebris implements DebrisSink {
  private readonly masses: number[] = [];
  private oldest = 0;
  private queue = new Map<number, number[]>();
  private friction = 0;
  wakeRevision = 0;

  get size(): number {
    return this.masses.length;
  }

  get mass(): number {
    let total = 0;
    for (const mass of this.masses) total += mass;
    return total;
  }

  spawn(spec: DebrisSpec): void {
    let slot = this.masses.length;
    if (slot < MAX_DEBRIS) this.masses.push(spec.mass);
    else {
      slot = this.oldest;
      this.masses[slot] = spec.mass;
      this.oldest = (this.oldest + 1) % MAX_DEBRIS;
    }
    this.friction = spec.friction;
    this.queue.set(slot, [
      slot,
      spec.position.x,
      spec.position.y,
      spec.velocity.x,
      spec.velocity.y,
      spec.radius,
      spec.mass,
    ]);
  }

  setSurface(friction: number): void {
    this.friction = friction;
    this.wake();
  }

  wake(): void {
    this.wakeRevision++;
  }

  contain(): void {
    // The solver clamps every circle itself.
  }

  snapshot(): Float32Array<ArrayBuffer> {
    return new Float32Array(0);
  }

  drain(): DebrisBatch {
    const spawned = new Float32Array(this.queue.size * SPAWN_STRIDE);
    let i = 0;
    for (const entry of this.queue.values())
      spawned.set(entry, i++ * SPAWN_STRIDE);
    this.queue = new Map();
    return { spawned, friction: this.friction };
  }
}
