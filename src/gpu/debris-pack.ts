import {
  MAX_GPU_BODIES,
  MAX_GPU_VERTICES,
  UNIFORM_FLOATS,
  UNIFORM_STRIDE,
} from "./debris-layout";

type Polygon = readonly (readonly [number, number])[];

export interface BodyGeometry {
  meta: Uint32Array<ArrayBuffer>;
  vertices: Float32Array<ArrayBuffer>;
}

const area2 = (polygon: Polygon): number => {
  let sum = 0;
  polygon.forEach(([x, y], i) => {
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion -- the index wraps inside the polygon.
    const [nx, ny] = polygon[(i + 1) % polygon.length]!;
    sum += x * ny - nx * y;
  });
  return sum;
};

export const packBodies = (polygons: readonly Polygon[]): BodyGeometry => {
  if (polygons.length > MAX_GPU_BODIES)
    throw new Error("Too many bodies for the GPU debris solver");
  const meta = new Uint32Array(polygons.length * 2);
  const flat: number[] = [];
  polygons.forEach((polygon, b) => {
    const ordered = area2(polygon) < 0 ? [...polygon].reverse() : polygon;
    meta[b * 2] = flat.length / 2;
    meta[b * 2 + 1] = ordered.length;
    for (const [x, y] of ordered) flat.push(x, y);
  });
  if (flat.length / 2 > MAX_GPU_VERTICES)
    throw new Error("Too many body vertices for the GPU debris solver");
  return { meta, vertices: new Float32Array(flat) };
};

export const gatherPoses = (
  poses: Float32Array,
  indices: readonly number[],
): Float32Array<ArrayBuffer> => {
  const out = new Float32Array(indices.length * 4);
  indices.forEach((pose, k) => {
    out.set(poses.subarray(pose * 4, pose * 4 + 4), k * 4);
  });
  return out;
};

export interface SubstepParams {
  count: number;
  gridWidth: number;
  gridHeight: number;
  bodies: number;
  dt: number;
  cell: number;
  friction: number;
  relax: number;
  gravity: { x: number; y: number };
  width: number;
  height: number;
  damping: number;
  freeDamping: number;
  span: number;
  speedLimit: number;
  maxRadius: number;
  spawns: number;
  substeps: number;
}

export const packSubsteps = (params: SubstepParams): ArrayBuffer => {
  const buffer = new ArrayBuffer(UNIFORM_STRIDE * params.substeps);
  for (let s = 0; s < params.substeps; s++) {
    const ints = new Uint32Array(buffer, s * UNIFORM_STRIDE, UNIFORM_FLOATS);
    const floats = new Float32Array(buffer, s * UNIFORM_STRIDE, UNIFORM_FLOATS);
    ints.set([
      params.count,
      params.gridWidth,
      params.gridHeight,
      params.bodies,
    ]);
    floats.set(
      [
        params.dt,
        params.cell,
        params.friction,
        params.relax,
        params.gravity.x,
        params.gravity.y,
        params.width,
        params.height,
        params.damping,
        (s + 1) / params.substeps,
        params.span,
        params.speedLimit,
        params.maxRadius,
      ],
      4,
    );
    ints[17] = params.spawns;
    ints[18] = s === 0 ? 1 : 0;
    floats[19] = params.freeDamping;
  }
  return buffer;
};

export const cellSize = (
  maxRadius: number,
  width: number,
  height: number,
  maxCells: number,
): number => Math.max(2 * maxRadius, Math.sqrt((width * height) / maxCells));
