import { floorMargin, visibleWorldHeight } from "@/gpu/camera";
import { BufferUsage } from "@/gpu/usage";

import { DEBRIS_STRIDE, MAX_DEBRIS } from "./constants";
import { DEFAULT_ENVIRONMENT, type EnvironmentSettings } from "./environment";
import { GLASS_COLOR } from "./palette";

const clip = (bounds: Pick<EnvironmentSettings, "width">): string => `vec4f(
    p.x / ${bounds.width.toFixed(6)} * 2.0 - 1.0,
    (p.y + ${String(floorMargin(bounds.width))}) / (view.y + ${String(floorMargin(bounds.width))}) * 2.0 - 1.0,
    0.0, 1.0)`;

const shader = (bounds: Pick<EnvironmentSettings, "width">) => `
struct Vertex { @builtin(position) position: vec4f, @location(0) color: vec3f };
@group(0) @binding(0) var<storage, read> poses: array<vec4f>;
@group(0) @binding(1) var<uniform> view: vec4f;
@vertex fn vertex(@location(0) point: vec2f, @location(1) body: f32, @location(2) color: vec3f) -> Vertex {
  let pose = poses[u32(body)];
  let p = pose.xy + vec2f(pose.z * point.x - pose.w * point.y, pose.w * point.x + pose.z * point.y);
  return Vertex(${clip(bounds)}, color);
}
@fragment fn fragment(input: Vertex) -> @location(0) vec4f { return vec4f(input.color, 1.0); }
`;

const particleShader = (bounds: Pick<EnvironmentSettings, "width">) => `
struct Vertex { @builtin(position) position: vec4f, @location(0) local: vec2f };
@group(0) @binding(0) var<storage, read> particles: array<f32>;
@group(0) @binding(1) var<uniform> view: vec4f;
@vertex fn vertex(@builtin(vertex_index) corner: u32, @builtin(instance_index) instance: u32) -> Vertex {
  let centre = vec2f(particles[instance * ${String(DEBRIS_STRIDE)}u], particles[instance * ${String(DEBRIS_STRIDE)}u + 1u]);
  let diameter = particles[instance * ${String(DEBRIS_STRIDE)}u + 2u];
  var offsets = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1));
  let p = centre + offsets[corner] * diameter * 0.5;
  return Vertex(${clip(bounds)}, offsets[corner]);
}
@fragment fn fragment(input: Vertex) -> @location(0) vec4f {
  if (dot(input.local, input.local) > 1.0) { discard; }
  return vec4f(${GLASS_COLOR.join(", ")}, 1.0);
}
`;

export interface GpuParticles {
  buffer: GPUBuffer;
  count: number;
}

export class RigidRenderer {
  private readonly device: GPUDevice;
  private readonly vertices: GPUBuffer;
  private readonly poses: GPUBuffer;
  private readonly view: GPUBuffer;
  private readonly group: GPUBindGroup;
  private readonly pipeline: GPURenderPipeline;
  private readonly particles: GPUBuffer;
  private readonly particleGroup: GPUBindGroup;
  private externalGroup: { buffer: GPUBuffer; group: GPUBindGroup } | undefined;
  private readonly particlePipeline: GPURenderPipeline;
  private readonly count: number;
  private readonly bounds: Pick<EnvironmentSettings, "width">;

  constructor(
    device: GPUDevice,
    format: GPUTextureFormat,
    vertices: Float32Array<ArrayBuffer>,
    poses: Float32Array<ArrayBuffer>,
    bounds: Pick<EnvironmentSettings, "width"> = DEFAULT_ENVIRONMENT,
  ) {
    this.device = device;
    this.count = vertices.length / 6;
    this.bounds = bounds;
    this.vertices = device.createBuffer({
      size: vertices.byteLength,
      usage: BufferUsage.VERTEX | BufferUsage.COPY_DST,
    });
    this.view = device.createBuffer({
      size: 16,
      usage: BufferUsage.UNIFORM | BufferUsage.COPY_DST,
    });
    this.poses = device.createBuffer({
      size: poses.byteLength,
      usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.vertices, 0, vertices);
    device.queue.writeBuffer(this.poses, 0, poses);
    const module = device.createShaderModule({ code: shader(bounds) });
    this.pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: {
        module,
        entryPoint: "vertex",
        buffers: [
          {
            arrayStride: 24,
            attributes: [
              { shaderLocation: 0, offset: 0, format: "float32x2" },
              { shaderLocation: 1, offset: 8, format: "float32" },
              { shaderLocation: 2, offset: 12, format: "float32x3" },
            ],
          },
        ],
      },
      fragment: { module, entryPoint: "fragment", targets: [{ format }] },
      primitive: { topology: "triangle-list" },
    });
    this.group = device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.poses } },
        { binding: 1, resource: { buffer: this.view } },
      ],
    });
    this.particles = device.createBuffer({
      size: MAX_DEBRIS * DEBRIS_STRIDE * 4,
      usage: BufferUsage.STORAGE | BufferUsage.COPY_DST,
    });
    const particleModule = device.createShaderModule({
      code: particleShader(bounds),
    });
    this.particlePipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: particleModule, entryPoint: "vertex" },
      fragment: {
        module: particleModule,
        entryPoint: "fragment",
        targets: [{ format }],
      },
      primitive: { topology: "triangle-list" },
    });
    this.particleGroup = device.createBindGroup({
      layout: this.particlePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.particles } },
        { binding: 1, resource: { buffer: this.view } },
      ],
    });
  }

  draw(
    target: GPUTextureView,
    poses: Float32Array<ArrayBuffer>,
    particles: Float32Array<ArrayBuffer> | GpuParticles,
    canvas: { width: number; height: number },
  ): void {
    this.device.queue.writeBuffer(this.poses, 0, poses);
    const external = particles instanceof Float32Array ? undefined : particles;
    if (particles instanceof Float32Array)
      this.device.queue.writeBuffer(this.particles, 0, particles);
    this.device.queue.writeBuffer(
      this.view,
      0,
      new Float32Array([
        0,
        visibleWorldHeight(canvas.width, canvas.height, this.bounds.width),
        0,
        0,
      ]),
    );
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: target,
          loadOp: "clear",
          storeOp: "store",
          clearValue: { r: 243 / 255, g: 244 / 255, b: 246 / 255, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group);
    pass.setVertexBuffer(0, this.vertices);
    pass.draw(this.count);
    pass.setPipeline(this.particlePipeline);
    pass.setBindGroup(
      0,
      external === undefined
        ? this.particleGroup
        : this.groupFor(external.buffer),
    );
    pass.draw(
      6,
      particles instanceof Float32Array
        ? particles.length / DEBRIS_STRIDE
        : particles.count,
    );
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }

  private groupFor(buffer: GPUBuffer): GPUBindGroup {
    if (this.externalGroup?.buffer !== buffer)
      this.externalGroup = {
        buffer,
        group: this.device.createBindGroup({
          layout: this.particlePipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer } },
            { binding: 1, resource: { buffer: this.view } },
          ],
        }),
      };
    return this.externalGroup.group;
  }

  dispose(): void {
    this.vertices.destroy();
    this.poses.destroy();
    this.particles.destroy();
    this.view.destroy();
  }
}
