import { MAX_DEBRIS, SPAWN_STRIDE, TIME_STEP } from "@/rigid/constants";
import { MAX_BODIES } from "@/rigid/fracture";

import {
  ENTRY_CAPACITY,
  IMPULSE_SCALE,
  ITERATIONS,
  MAX_CELLS,
  MAX_GPU_VERTICES,
  MAX_STEPS,
  MAX_SUBSTEPS,
  OUT_HEADER,
  OVERFLOW_WORD,
  SPEED_WORD,
  SUBSTEPS,
  UNIFORM_FLOATS,
  UNIFORM_STRIDE,
} from "./debris-layout";
import { type BodyGeometry, cellSize, packSubsteps } from "./debris-pack";
import { DEBRIS_WGSL, ENTRY_POINTS } from "./debris-shader";
import { BufferUsage, MAP_MODE_READ } from "./usage";

const RELAX = 0.8;
/** Velocity kept per substep by a circle in contact; a free circle keeps all of it, so it falls like a body. Chosen empirically, no fixed source. */
const CONTACT_DAMPING = 0.97;
const FREE_DAMPING = 1;
/** Fastest circle the solver lets live (m/s); chosen empirically, no fixed source. */
const SPEED_LIMIT = 5;
const WORKGROUP = 64;
const OUT_WORDS = OUT_HEADER + MAX_BODIES * 3;

export interface SolveInput {
  poses: Float32Array;
  previous: Float32Array;
  steps: number;
  gravity: { x: number; y: number };
  width: number;
  height: number;
  spawns: Float32Array;
  friction: number;
}

export interface SolveResult {
  reaction: Float32Array<ArrayBuffer>;
  maxSpeed: number;
}

export class DebrisSolver {
  readonly render: GPUBuffer;
  private readonly device: GPUDevice;
  private readonly uniform: GPUBuffer;
  private readonly particles: GPUBuffer;
  private readonly cells: GPUBuffer;
  private readonly lists: GPUBuffer;
  private readonly out: GPUBuffer;
  private readonly geo: GPUBuffer;
  private readonly spawnBuffer: GPUBuffer;
  private readonly staging: GPUBuffer;
  private readonly bind: GPUBindGroup;
  private readonly pipelines = new Map<string, GPUComputePipeline>();
  private readonly errors: string[] = [];
  private readonly onError = (event: GPUUncapturedErrorEvent): void => {
    this.errors.push(event.error.message);
  };
  private bodies = 0;
  private count = 0;
  private maxRadius = 0;

  constructor(device: GPUDevice) {
    this.device = device;
    const storage = BufferUsage.STORAGE | BufferUsage.COPY_DST;
    const make = (size: number, extra = 0): GPUBuffer =>
      device.createBuffer({ size, usage: storage | extra });
    this.uniform = device.createBuffer({
      size: UNIFORM_STRIDE * MAX_SUBSTEPS,
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
    });
    this.particles = make(7 * MAX_DEBRIS * 8);
    this.cells = make(2 * MAX_CELLS * 4);
    this.lists = make((MAX_DEBRIS + 4 + 2 * ENTRY_CAPACITY) * 4);
    this.out = make(OUT_WORDS * 4, BufferUsage.COPY_SRC);
    this.geo = make((3 * MAX_BODIES + MAX_GPU_VERTICES) * 16);
    this.spawnBuffer = make(MAX_DEBRIS * SPAWN_STRIDE * 4);
    this.render = make(MAX_DEBRIS * 12, BufferUsage.COPY_SRC);
    this.staging = device.createBuffer({
      size: OUT_WORDS * 4,
      usage: BufferUsage.MAP_READ | BufferUsage.COPY_DST,
    });
    device.addEventListener("uncapturederror", this.onError);
    const module = device.createShaderModule({ code: DEBRIS_WGSL });
    void module.getCompilationInfo().then((info) => {
      for (const message of info.messages)
        if (message.type === "error")
          this.errors.push(`${String(message.lineNum)}: ${message.message}`);
    });
    const entries: GPUBindGroupLayoutEntry[] = [
      {
        binding: 0,
        visibility: 4,
        buffer: { type: "uniform", hasDynamicOffset: true },
      },
      ...[1, 2, 3, 4, 7].map((binding) => ({
        binding,
        visibility: 4,
        buffer: { type: "storage" as const },
      })),
      ...[5, 6].map((binding) => ({
        binding,
        visibility: 4,
        buffer: { type: "read-only-storage" as const },
      })),
    ];
    const layout = device.createBindGroupLayout({ entries });
    const pipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [layout],
    });
    for (const entryPoint of ENTRY_POINTS)
      this.pipelines.set(
        entryPoint,
        device.createComputePipeline({
          layout: pipelineLayout,
          compute: { module, entryPoint },
        }),
      );
    this.bind = device.createBindGroup({
      layout,
      entries: [
        {
          binding: 0,
          resource: { buffer: this.uniform, size: UNIFORM_FLOATS * 4 },
        },
        { binding: 1, resource: { buffer: this.particles } },
        { binding: 2, resource: { buffer: this.cells } },
        { binding: 3, resource: { buffer: this.lists } },
        { binding: 4, resource: { buffer: this.out } },
        { binding: 5, resource: { buffer: this.geo } },
        { binding: 6, resource: { buffer: this.spawnBuffer } },
        { binding: 7, resource: { buffer: this.render } },
      ],
    });
  }

  get circles(): number {
    return this.count;
  }

  setBodies(geometry: BodyGeometry): void {
    this.bodies = geometry.meta.length / 2;
    const words = new ArrayBuffer(
      (3 * MAX_BODIES + geometry.vertices.length / 2) * 16,
    );
    const u = new Uint32Array(words);
    const f = new Float32Array(words);
    for (let b = 0; b < this.bodies; b++) {
      u[(2 * MAX_BODIES + b) * 4] = geometry.meta[b * 2] ?? 0;
      u[(2 * MAX_BODIES + b) * 4 + 1] = geometry.meta[b * 2 + 1] ?? 0;
    }
    for (let k = 0; k < geometry.vertices.length / 2; k++)
      f.set(
        [geometry.vertices[k * 2] ?? 0, geometry.vertices[k * 2 + 1] ?? 0],
        (3 * MAX_BODIES + k) * 4,
      );
    this.device.queue.writeBuffer(
      this.geo,
      2 * MAX_BODIES * 16,
      words,
      2 * MAX_BODIES * 16,
    );
  }

  async solve(input: SolveInput): Promise<SolveResult> {
    const { device } = this;
    const steps = Math.min(Math.max(input.steps, 1), MAX_STEPS);
    const substeps = steps * SUBSTEPS;
    const spawns = input.spawns.length / SPAWN_STRIDE;
    for (let s = 0; s < spawns; s++) {
      this.count = Math.max(
        this.count,
        (input.spawns[s * SPAWN_STRIDE] ?? 0) + 1,
      );
      this.maxRadius = Math.max(
        this.maxRadius,
        input.spawns[s * SPAWN_STRIDE + 5] ?? 0,
      );
    }
    if (this.count === 0)
      return { reaction: new Float32Array(this.bodies * 3), maxSpeed: 0 };
    const cell = cellSize(
      this.maxRadius,
      input.width,
      input.height,
      MAX_CELLS / 2,
    );
    const gridWidth = Math.ceil(input.width / cell);
    const gridHeight = Math.ceil(input.height / cell);
    device.queue.writeBuffer(
      this.uniform,
      0,
      packSubsteps({
        count: this.count,
        gridWidth,
        gridHeight,
        bodies: this.bodies,
        dt: TIME_STEP / SUBSTEPS,
        cell,
        friction: input.friction,
        relax: RELAX,
        gravity: input.gravity,
        width: input.width,
        height: input.height,
        damping: CONTACT_DAMPING,
        freeDamping: FREE_DAMPING,
        span: steps * TIME_STEP,
        speedLimit: SPEED_LIMIT,
        maxRadius: this.maxRadius,
        spawns,
        substeps,
      }),
    );
    const poseWords = new Float32Array(MAX_BODIES * 8);
    for (let b = 0; b < this.bodies; b++) {
      poseWords.set(input.poses.subarray(b * 4, b * 4 + 4), b * 8);
      poseWords.set(input.previous.subarray(b * 4, b * 4 + 4), b * 8 + 4);
    }
    device.queue.writeBuffer(this.geo, 0, poseWords, 0, this.bodies * 8);
    if (spawns > 0) device.queue.writeBuffer(this.spawnBuffer, 0, input.spawns);

    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(this.out);
    const pass = encoder.beginComputePass();
    const groups = (n: number): number => Math.ceil(n / WORKGROUP);
    // Set before every dispatch: setting it once per substep collapsed the settled pile on an Adreno 650.
    const dispatch = (name: string, work: number, offset: number): void => {
      pass.setBindGroup(0, this.bind, [offset]);
      const pipeline = this.pipelines.get(name);
      if (pipeline === undefined) throw new Error(`No pipeline ${name}`);
      pass.setPipeline(pipeline);
      pass.dispatchWorkgroups(groups(work));
    };
    dispatch("applySpawns", spawns, 0);
    dispatch("markStart", this.count, 0);
    for (let s = 0; s < substeps; s++) {
      const offset = s * UNIFORM_STRIDE;
      dispatch(
        "substep",
        Math.max(this.count, 2 * gridWidth * gridHeight),
        offset,
      );
      dispatch("bin", Math.max(this.count, this.bodies), offset);
      for (let it = 0; it < ITERATIONS; it++)
        dispatch(
          it % 2 === 0 ? "solveABMain" : "solveBAMain",
          this.count,
          offset,
        );
    }
    dispatch("finish", this.count, 0);
    pass.end();
    encoder.copyBufferToBuffer(this.out, 0, this.staging, 0, OUT_WORDS * 4);
    device.queue.submit([encoder.finish()]);
    await this.staging.mapAsync(MAP_MODE_READ);
    const raw = this.staging.getMappedRange().slice(0);
    this.staging.unmap();
    const failure = this.errors.shift();
    if (failure !== undefined) throw new Error(`GPU debris solver: ${failure}`);
    const header = new Uint32Array(raw, 0, OUT_HEADER);
    if ((header[OVERFLOW_WORD] ?? 0) > 0)
      throw new Error("GPU debris solver: too many body-to-cell entries");
    const maxSpeed = new Float32Array(raw, SPEED_WORD * 4, 1)[0] ?? 0;
    const sums = new Int32Array(raw, OUT_HEADER * 4, this.bodies * 3);
    const reaction = new Float32Array(this.bodies * 3);
    for (let k = 0; k < reaction.length; k++)
      reaction[k] = (sums[k] ?? 0) / IMPULSE_SCALE;
    return { reaction, maxSpeed };
  }

  async read(): Promise<Float32Array<ArrayBuffer>> {
    const size = this.count * 12;
    const copy = this.device.createBuffer({
      size: Math.max(size, 16),
      usage: BufferUsage.MAP_READ | BufferUsage.COPY_DST,
    });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.render, 0, copy, 0, Math.max(size, 16));
    this.device.queue.submit([encoder.finish()]);
    await copy.mapAsync(MAP_MODE_READ);
    const out = new Float32Array(copy.getMappedRange().slice(0, size));
    copy.unmap();
    copy.destroy();
    return out;
  }

  dispose(): void {
    this.device.removeEventListener("uncapturederror", this.onError);
    for (const buffer of [
      this.uniform,
      this.particles,
      this.cells,
      this.lists,
      this.out,
      this.geo,
      this.spawnBuffer,
      this.render,
      this.staging,
    ])
      buffer.destroy();
  }
}
