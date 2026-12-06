import RAPIER from "@dimforge/rapier2d-compat";

import { packBodies } from "@/gpu/debris-pack";
import { DEFAULT_FLOOR_MATERIAL } from "@/sim/floor-material";
import {
  arealDensity,
  BOUNDARY_SURFACE,
  DEFAULT_MATERIAL,
  type LiveMaterials,
  liveMaterials,
  type Surface,
  validateMaterial,
  validateSurface,
  type WorldMaterials,
} from "@/sim/material";

import { type BodyShape, centreExtent, createBodyShape } from "./body";
import {
  REST_MOVE,
  REST_TURN,
  REST_UPDATES,
  SEED_GAP,
  SEED_PARK_GAP,
  SEED_RADIUS,
  TIME_STEP,
  WAKE_GRAVITY_DELTA,
  WAKE_GRAVITY_SMOOTHING,
} from "./constants";
import { DebrisRegistry, type DebrisSink } from "./debris";
import {
  DEFAULT_ENVIRONMENT,
  type EnvironmentSettings,
  validateEnvironment,
  worldScale,
} from "./environment";
import { ExternalDebris } from "./external-debris";
import { ImpactFracture, MAX_BODIES } from "./fracture";
import { RigidTools } from "./interactions";
import { objectPolygon, type ObjectShape } from "./object-shape";
import {
  DEFAULT_OBJECT_SIZE,
  fitObjectSize,
  type ObjectSize,
  validateObjectSize,
} from "./object-size";
import { GLASS_COLOR } from "./palette";
import { boundedImpulse } from "./reaction";
import { limitVelocity, type ToolAction } from "./tools";
import type { GpuFrame, Reaction, Snapshot } from "./types";

const WALL_HALF_HEIGHT = 100;
const sameSurface = (a: Surface, b: Surface): boolean =>
  a.friction === b.friction && a.restitution === b.restitution;

const WALL_THICKNESS = 0.4;

let initialization: Promise<void> | undefined;
export const initializePhysics = (): Promise<void> =>
  (initialization ??= RAPIER.init());

export class RigidWorld {
  private readonly world: RAPIER.World;
  private readonly shapes: BodyShape[] = [];
  private readonly tools: RigidTools;
  private readonly debris: DebrisSink;
  private readonly external: ExternalDebris | undefined;
  private reportedRevision = -1;
  private readonly pinned = new Map<
    number,
    { x: number; y: number; angle: number }
  >();
  private readonly resting = new Map<
    number,
    { x: number; y: number; angle: number; frames: number }
  >();
  private readonly fracture: ImpactFracture;
  private readonly areaScale: number;
  geometryRevision = 0;
  private live: LiveMaterials;
  private readonly floor: RAPIER.RigidBody;
  private readonly arealDensity: number;
  private wakeGravity: { x: number; y: number };
  private averageGravity: { x: number; y: number };
  private readonly environment: EnvironmentSettings;
  private readonly ceiling: RAPIER.RigidBody;
  private readonly baseHeight: number;
  private elapsed = 0;
  private remainder = 0;
  private stepMs = 0;

  constructor(
    environment: EnvironmentSettings = DEFAULT_ENVIRONMENT,
    objectSize: ObjectSize = fitObjectSize(DEFAULT_OBJECT_SIZE, environment),
    objectShape: ObjectShape = "rectangle",
    materials: WorldMaterials = {
      floor: DEFAULT_FLOOR_MATERIAL,
      object: DEFAULT_MATERIAL,
    },
    gpuDebris = false,
  ) {
    validateEnvironment(environment);
    validateMaterial(materials.object);
    validateSurface(materials.floor);
    validateObjectSize(objectSize, environment);
    const initialPolygon = objectPolygon(objectShape, objectSize);
    this.environment = { ...environment };
    const lengthScale = Math.min(1, worldScale(environment));
    this.areaScale = lengthScale ** 2;
    this.arealDensity = arealDensity(materials.object);
    this.live = liveMaterials(materials);
    this.wakeGravity = { x: 0, y: -environment.gravity };
    this.averageGravity = { ...this.wakeGravity };
    this.world = new RAPIER.World({ ...this.wakeGravity });
    this.external = gpuDebris ? new ExternalDebris() : undefined;
    this.debris = this.external ?? new DebrisRegistry(this.world);
    this.fracture = new ImpactFracture(
      materials.object.minFragmentArea * this.areaScale,
      this.debris,
    );
    this.fracture.setStrength(this.live.fractureEnergy, this.live.strength);
    this.tools = new RigidTools(
      this.world,
      () => this.shapes.filter((shape) => !shape.fixed),
      this.environment,
    );
    const { width, height } = environment;
    this.world.timestep = TIME_STEP;
    this.world.lengthUnit = lengthScale;
    this.floor = this.box(
      width / 2,
      -0.2,
      width / 2 + 0.4,
      0.2,
      this.live.floor,
      true,
    );
    this.box(-0.2, 0, 0.2, WALL_HALF_HEIGHT, BOUNDARY_SURFACE, true);
    this.box(width + 0.2, 0, 0.2, WALL_HALF_HEIGHT, BOUNDARY_SURFACE, true);
    this.ceiling = this.box(
      width / 2,
      height + 0.2,
      width / 2 + 0.4,
      0.2,
      BOUNDARY_SURFACE,
      true,
    );
    this.baseHeight = height;
    const plate = this.addBody(
      initialPolygon,
      width / 2,
      centreExtent(initialPolygon).bottom,
      this.live.object,
      false,
    );
    // New floor contacts wake bodies, so initialize them before sleeping.
    this.world.step();
    plate.sleep();
  }

  seedDebris(count: number): void {
    const dx = 2 * SEED_RADIUS * SEED_GAP;
    const dy = Math.sqrt(3) * SEED_RADIUS * SEED_GAP;
    const { width } = this.environment;
    const perRow = Math.floor((width - 2 * SEED_RADIUS) / dx);
    const mass = this.arealDensity * Math.PI * SEED_RADIUS ** 2;
    let top = 0;
    for (let i = 0; i < count; i++) {
      const row = Math.floor(i / perRow);
      const x = SEED_RADIUS + (i % perRow) * dx + (row % 2 === 1 ? dx / 2 : 0);
      const y = SEED_RADIUS + row * dy;
      top = Math.max(top, y + SEED_RADIUS);
      this.debris.spawn({
        position: { x: Math.min(x, width - SEED_RADIUS), y },
        velocity: { x: 0, y: 0 },
        angularVelocity: 0,
        radius: SEED_RADIUS,
        mass,
        friction: this.live.object.friction,
        restitution: this.live.object.restitution,
      });
    }
    for (const { body, polygon, fixed } of this.shapes) {
      if (fixed) continue;
      const extent = centreExtent(polygon);
      body.setTranslation(
        { x: width / 2, y: top + SEED_PARK_GAP + extent.bottom },
        true,
      );
      body.sleep();
    }
  }

  setVisibleHeight(visible: number): void {
    if (!Number.isFinite(visible) || visible < 0)
      throw new Error("Invalid visible height");
    const height = Math.max(this.baseHeight, visible);
    if (height === this.environment.height) return;
    this.environment.height = height;
    this.ceiling.setTranslation(
      { x: this.environment.width / 2, y: height + 0.2 },
      true,
    );
    this.wakeBodies();
  }

  private wakeBodies(): void {
    for (const { body, fixed } of this.shapes) if (!fixed) body.wakeUp();
    this.debris.wake();
  }

  private box(
    x: number,
    y: number,
    hx: number,
    hy: number,
    surface: Surface,
    fixed: boolean,
  ): RAPIER.RigidBody {
    return this.addBody(
      [
        [-hx, -hy],
        [hx, -hy],
        [hx, hy],
        [-hx, hy],
      ],
      x,
      y,
      surface,
      fixed,
    );
  }

  private addBody(
    polygon: BodyShape["polygon"],
    x: number,
    y: number,
    surface: Surface,
    fixed: boolean,
  ): RAPIER.RigidBody {
    try {
      const shape = createBodyShape(
        this.world,
        polygon,
        { x, y },
        this.arealDensity,
        surface,
        fixed,
      );
      this.shapes.push(shape);
      return shape.body;
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  apply(action: ToolAction): boolean {
    switch (action.type) {
      case "grab":
        this.tools.start(action.point);
        break;
      case "move":
        this.tools.move(action.point);
        break;
      case "release":
        this.tools.release(action.velocity);
        break;
      case "blast":
        this.tools.blast(action.point);
        break;
      case "throw": {
        if (this.shapes.filter((s) => !s.fixed).length >= MAX_BODIES)
          return false;
        const radius = Math.min(0.12, this.environment.width / 20);
        const mass = this.arealDensity * Math.PI * radius ** 2;
        const velocity = limitVelocity(action.velocity);
        const body = this.world.createRigidBody(
          RAPIER.RigidBodyDesc.dynamic()
            .setTranslation(
              Math.max(
                radius,
                Math.min(this.environment.width - radius, action.point.x),
              ),
              Math.max(
                radius,
                Math.min(this.environment.height - radius, action.point.y),
              ),
            )
            .setLinvel(velocity.x, velocity.y)
            .setCcdEnabled(true),
        );
        this.world.createCollider(
          RAPIER.ColliderDesc.ball(radius)
            .setMass(mass)
            .setFriction(this.live.object.friction)
            .setRestitution(this.live.object.restitution)
            .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS),
          body,
        );
        const point = (i: number): readonly [number, number] => [
          radius * Math.cos((i * Math.PI) / 4),
          radius * Math.sin((i * Math.PI) / 4),
        ];
        const polygon: BodyShape["polygon"] = [
          point(0),
          point(1),
          point(2),
          ...Array.from({ length: 5 }, (_, i) => point(i + 3)),
        ];
        this.shapes.push({
          body,
          polygon,
          domain: [],
          mass,
          fixed: false,
          ball: true,
        });
        this.geometryRevision++;
        return true;
      }
    }
    return false;
  }

  vertices(): Float32Array<ArrayBuffer> {
    const vertices: number[] = [];
    this.shapes.forEach(({ polygon, fixed, ball }, index) => {
      const color = fixed
        ? [0.82, 0.84, 0.86]
        : ball
          ? [0.95, 0.47, 0.16]
          : GLASS_COLOR;
      const first = polygon[0];
      let previous = polygon[1];
      if (first === undefined || previous === undefined)
        throw new Error("Invalid render polygon");
      for (const point of polygon.slice(2)) {
        for (const [x, y] of [first, previous, point])
          vertices.push(x, y, index, ...color);
        previous = point;
      }
    });
    return new Float32Array(vertices);
  }

  private applyMaterials(materials: LiveMaterials): void {
    validateSurface(materials.floor);
    validateSurface(materials.object);
    if (!sameSurface(materials.floor, this.live.floor)) {
      this.floor.collider(0).setFriction(materials.floor.friction);
      this.floor.collider(0).setRestitution(materials.floor.restitution);
      this.wakeBodies();
    }
    if (!sameSurface(materials.object, this.live.object)) {
      for (const { body, fixed } of this.shapes) {
        if (fixed) continue;
        body.collider(0).setFriction(materials.object.friction);
        body.collider(0).setRestitution(materials.object.restitution);
      }
      this.debris.setSurface(
        materials.object.friction,
        materials.object.restitution,
      );
      this.wakeBodies();
    }
    this.live = materials;
    this.fracture.setCrackEnergy(materials.crackEnergy);
    this.fracture.setStrength(materials.fractureEnergy, materials.strength);
    this.fracture.setMinFragmentArea(
      materials.minFragmentArea * this.areaScale,
    );
  }

  advance(
    seconds: number,
    gravity: { x: number; y: number },
    materials: LiveMaterials = this.live,
    reaction?: Reaction,
  ): Snapshot {
    this.applyMaterials(materials);
    if (reaction !== undefined) this.applyReaction(reaction, gravity);
    this.world.gravity = gravity;
    // A raw sample as the reference would bounce between noise extremes, so average first.
    const blend =
      1 -
      Math.exp(-Math.min(Math.max(seconds, 0), 0.1) / WAKE_GRAVITY_SMOOTHING);
    this.averageGravity.x += (gravity.x - this.averageGravity.x) * blend;
    this.averageGravity.y += (gravity.y - this.averageGravity.y) * blend;
    if (
      Math.hypot(
        this.wakeGravity.x - this.averageGravity.x,
        this.wakeGravity.y - this.averageGravity.y,
      ) > WAKE_GRAVITY_DELTA
    ) {
      this.wakeGravity = { ...this.averageGravity };
      this.wakeBodies();
    }
    this.remainder += Math.min(Math.max(seconds, 0), 0.1);
    const start = performance.now();
    let steps = 0;
    while (this.remainder + 1e-10 >= TIME_STEP) {
      this.tools.update();
      if (
        this.fracture.step(this.world, this.shapes, (body) => {
          this.tools.detach(body);
        })
      )
        this.geometryRevision++;
      this.returnSunkBodies();
      this.holdSleepingBodies();
      this.debris.contain(this.environment.width, this.environment.height);
      this.elapsed += TIME_STEP;
      this.remainder -= TIME_STEP;
      steps++;
    }
    if (steps > 0) this.stepMs = (performance.now() - start) / steps;
    return this.snapshot();
  }

  private dynamicShapes(): BodyShape[] {
    return this.shapes.filter((shape) => !shape.fixed);
  }

  private applyReaction(
    reaction: Reaction,
    gravity: { x: number; y: number },
  ): void {
    const strength = Math.hypot(gravity.x, gravity.y);
    const bodies = new Map(
      this.dynamicShapes().map(({ body }) => [body.handle, body]),
    );
    reaction.handles.forEach((handle, k) => {
      const body = bodies.get(handle);
      if (body === undefined || body.isSleeping()) return;
      const at = body.translation();
      const angle = body.rotation();
      const anchor = this.resting.get(body.handle);
      const still =
        anchor !== undefined &&
        Math.hypot(at.x - anchor.x, at.y - anchor.y) < REST_MOVE &&
        Math.abs(
          Math.atan2(
            Math.sin(angle - anchor.angle),
            Math.cos(angle - anchor.angle),
          ),
        ) < REST_TURN;
      const frames = still ? anchor.frames + 1 : 0;
      this.resting.set(
        body.handle,
        still ? { ...anchor, frames } : { x: at.x, y: at.y, angle, frames },
      );
      if (frames >= REST_UPDATES && !this.tools.holds(body)) {
        this.resting.delete(body.handle);
        body.sleep();
        this.pinned.set(body.handle, { x: at.x, y: at.y, angle });
        return;
      }
      const origin = body.translation();
      const centre = body.worldCom();
      const impulse = boundedImpulse(
        {
          x: reaction.values[k * 3] ?? 0,
          y: reaction.values[k * 3 + 1] ?? 0,
          torque: reaction.values[k * 3 + 2] ?? 0,
        },
        {
          mass: body.mass(),
          inertia: body.effectiveAngularInertia(),
          velocity: body.linvel(),
          angularVelocity: body.angvel(),
          centreOffset: { x: centre.x - origin.x, y: centre.y - origin.y },
        },
        reaction.span,
        strength,
      );
      if (impulse.x === 0 && impulse.y === 0 && impulse.torque === 0) return;
      body.applyImpulse({ x: impulse.x, y: impulse.y }, false);
      body.applyTorqueImpulse(impulse.torque, false);
    });
  }

  private gpuFrame(): GpuFrame | undefined {
    if (this.external === undefined) return undefined;
    const { spawned, friction } = this.external.drain();
    const frame: GpuFrame = {
      spawned,
      friction,
      gravity: { x: this.world.gravity.x, y: this.world.gravity.y },
      wakeRevision: this.external.wakeRevision,
      width: this.environment.width,
      height: this.environment.height,
    };
    if (this.reportedRevision !== this.geometryRevision) {
      this.reportedRevision = this.geometryRevision;
      const poseIndex: number[] = [];
      const handles: number[] = [];
      const polygons: BodyShape["polygon"][] = [];
      this.shapes.forEach((shape, index) => {
        if (shape.fixed) return;
        poseIndex.push(index);
        handles.push(shape.body.handle);
        polygons.push(shape.polygon);
      });
      frame.geometry = {
        ...packBodies(polygons),
        poseIndex: Uint32Array.from(poseIndex),
        handles: Float64Array.from(handles),
      };
    }
    return frame;
  }

  /** A body the rest check slept kept falling through the floor (to -400 m), so it is held where it slept. */
  private holdSleepingBodies(): void {
    for (const { body } of this.shapes) {
      const pin = this.pinned.get(body.handle);
      if (pin === undefined) continue;
      if (!body.isSleeping()) {
        this.pinned.delete(body.handle);
        continue;
      }
      const at = body.translation();
      if (at.x === pin.x && at.y === pin.y) continue;
      body.setTranslation({ x: pin.x, y: pin.y }, false);
      body.setRotation(pin.angle, false);
      body.setLinvel({ x: 0, y: 0 }, false);
      body.setAngvel(0, false);
    }
  }

  private returnSunkBodies(): void {
    const { width, height } = this.environment;
    for (const { body, polygon, fixed, ball } of this.shapes) {
      if (fixed || body.isSleeping()) continue;
      const { x, y } = body.translation();
      const inside = x > 0 && x < width && y > 0 && y < height;
      const inWall =
        x > -WALL_THICKNESS &&
        x < width + WALL_THICKNESS &&
        y > -WALL_THICKNESS &&
        y < height + WALL_THICKNESS;
      if (inside || !inWall) continue;
      const extent = centreExtent(polygon, ball ? 0 : body.rotation());
      body.setTranslation(
        {
          x: Math.min(Math.max(x, extent.left), width - extent.right),
          y: Math.min(Math.max(y, extent.bottom), height - extent.top),
        },
        true,
      );
      body.setLinvel({ x: 0, y: 0 }, true);
    }
  }

  snapshot(): Snapshot {
    const poses = new Float32Array(this.shapes.length * 4);
    let sleeping = 0;
    let bodies = 0;
    this.shapes.forEach(({ body, fixed }, i) => {
      const { x, y } = body.translation();
      const angle = body.rotation();
      if (!Number.isFinite(x + y + angle))
        throw new Error("Non-finite rigid-body state");
      poses.set([x, y, Math.cos(angle), Math.sin(angle)], i * 4);
      if (!fixed) {
        bodies++;
        if (body.isSleeping()) sleeping++;
      }
    });
    const gpu = this.gpuFrame();
    return {
      poses,
      ...(gpu === undefined ? {} : { gpu }),
      particles: this.debris.snapshot(),
      stats: {
        bodies,
        sleeping,
        particles: this.debris.size,
        stepMs: this.stepMs,
        time: this.elapsed,
        mass:
          this.shapes.reduce((sum, s) => sum + s.mass, 0) + this.debris.mass,
      },
    };
  }

  dispose(): void {
    this.fracture.dispose();
    this.world.free();
  }
}
