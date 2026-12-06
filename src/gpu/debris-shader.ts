import { MAX_DEBRIS } from "@/rigid/constants";
import { MAX_BODIES } from "@/rigid/fracture";

import {
  CORRECTION_SPEED_CAP,
  ENTRY_CAPACITY,
  IMPULSE_SCALE,
  ITERATIONS,
  OUT_HEADER,
  OVERFLOW_WORD,
  SPEED_WORD,
} from "./debris-layout";

const SOLVE = /* wgsl */ `fn solve@D@(i: u32) {
  let props = pd[PROPS + i];
  let r = props.x;
  let m = props.y;
  let p = pd[@R@ + i];
  let prev = pd[PREV + i];
  var d = vec2f(0.0);
  var touched = 0.0;
  let nc = P.gw * P.gh;
  let c = clamp(vec2i(p / P.cell), vec2i(0), vec2i(i32(P.gw) - 1, i32(P.gh) - 1));
  for (var oy = -1; oy <= 1; oy++) {
    for (var ox = -1; ox <= 1; ox++) {
      let nx = c.x + ox;
      let ny = c.y + oy;
      if (nx < 0 || ny < 0 || nx >= i32(P.gw) || ny >= i32(P.gh)) { continue; }
      var j = atomicLoad(&cells[u32(ny) * P.gw + u32(nx)]);
      while (j != EMPTY) {
        if (j != i) {
          let other = pd[PROPS + j];
          let q = pd[@R@ + j];
          let dv = p - q;
          let dist2 = dot(dv, dv);
          let reach = r + other.x;
          if (dist2 < reach * reach && dist2 > 1e-14) {
            let dist = sqrt(dist2);
            let nrm = dv / dist;
            let pen = reach - dist;
            var corr = nrm * (pen * other.y / (m + other.y));
            let rel = (p - prev) - (q - pd[PREV + j]);
            let tang = rel - nrm * dot(rel, nrm);
            let tl = length(tang);
            if (tl > 1e-9) { corr -= tang / tl * min(tl * 0.5, P.mu * 0.5 * pen); }
            d += corr;
            touched = 1.0;
          }
        }
        j = atomicLoad(&lists[j]);
      }
    }
  }
  var np = p + d * P.relax;
  var e = atomicLoad(&cells[nc + u32(c.y) * P.gw + u32(c.x)]);
  while (e != EMPTY) {
    let b = atomicLoad(&lists[ENTRY_BODY + e]);
    let pose = geo[b * 2u];
    let before = geo[b * 2u + 1u];
    let cs = normalize(mix(before.zw, pose.zw, P.alpha));
    let bpos = mix(before.xy, pose.xy, P.alpha);
    let rot = mat2x2f(cs.x, cs.y, -cs.y, cs.x);
    let vb = (pose.xy - before.xy) / P.span;
    let omega = atan2(pose.w, pose.z) - atan2(before.w, before.z);
    let w = (omega - 6.2831853 * round(omega / 6.2831853)) / P.span;
    let q = (p - bpos) * rot;
    let bm = bodyMeta(b);
    var cp = vec2f(0.0);
    let hit = polygonContact(q, bm.x, bm.y, r, &cp);
    if (hit.w > 0.5) {
      let nw = rot * hit.xy;
      let arm = rot * cp;
      let vs = vb + w * vec2f(-arm.y, arm.x);
      let tw = vec2f(-nw.y, nw.x);
      let rel = (p - prev) - vs * P.dt;
      let depth = min(hit.z, 0.5 * r);
      let cap = P.mu * depth;
      let fr = clamp(dot(rel, tw), -cap, cap);
      let push = nw * depth - tw * fr;
      np += push;
      touched = 1.0;
      let impulse = -push * m / P.dt;
      atomicAdd(&out[OUT_HEADER + b * 3u], bitcast<u32>(i32(round(impulse.x * SCALE))));
      atomicAdd(&out[OUT_HEADER + b * 3u + 1u], bitcast<u32>(i32(round(impulse.y * SCALE))));
      atomicAdd(&out[OUT_HEADER + b * 3u + 2u], bitcast<u32>(i32(round((arm.x * impulse.y - arm.y * impulse.x) * SCALE))));
    }
    e = atomicLoad(&lists[ENTRY_NEXT + e]);
  }
  np = clamp(np, vec2f(r), vec2f(P.width - r, P.height - r));
  pd[@W@ + i] = np;
  @F@
}

@compute @workgroup_size(64)
fn solve@D@Main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= P.n) { return; }
  solve@D@(gid.x);
}
`;

const solveSource = (
  direction: string,
  read: string,
  write: string,
  flag: string,
): string =>
  SOLVE.replaceAll("@D@", direction)
    .replaceAll("@R@", read)
    .replaceAll("@W@", write)
    .replaceAll("@F@", flag);

export const ENTRY_POINTS = [
  "applySpawns",
  "markStart",
  "substep",
  "bin",
  "solveABMain",
  "solveBAMain",
  "finish",
] as const;

if (ITERATIONS % 2 !== 0)
  throw new Error(
    "Iterations must be even: the result ends in the first buffer",
  );

export const DEBRIS_WGSL = /* wgsl */ `
struct Params {
  n: u32, gw: u32, gh: u32, nBodies: u32,
  dt: f32, cell: f32, mu: f32, relax: f32,
  gx: f32, gy: f32, width: f32, height: f32,
  damping: f32, alpha: f32, span: f32, vmax: f32,
  rmax: f32, nSpawns: u32, first: u32, freeDamp: f32,
};

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> pd: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> cells: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> lists: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> out: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read> geo: array<vec4f>;
@group(0) @binding(6) var<storage, read> spawns: array<f32>;
@group(0) @binding(7) var<storage, read_write> render: array<f32>;

const MAXN = ${String(MAX_DEBRIS)}u;
const MAXB = ${String(MAX_BODIES)}u;
const EMPTY = 0xffffffffu;
const POS_A = 0u;
const POS_B = ${String(MAX_DEBRIS)}u;
const PREV = ${String(2 * MAX_DEBRIS)}u;
const CORRECTION_SPEED_CAP = ${String(CORRECTION_SPEED_CAP)}f;
const VEL = ${String(3 * MAX_DEBRIS)}u;
const PROPS = ${String(4 * MAX_DEBRIS)}u;
const START = ${String(5 * MAX_DEBRIS)}u;
const CONTACT = ${String(6 * MAX_DEBRIS)}u;
const COUNTER = ${String(MAX_DEBRIS)}u;
const ENTRY_BODY = ${String(MAX_DEBRIS + 4)}u;
const ENTRY_NEXT = ${String(MAX_DEBRIS + 4 + ENTRY_CAPACITY)}u;
const ENTRY_CAPACITY = ${String(ENTRY_CAPACITY)}u;
const OUT_HEADER = ${String(OUT_HEADER)}u;
const SPEED_WORD = ${String(SPEED_WORD)}u;
const OVERFLOW_WORD = ${String(OVERFLOW_WORD)}u;
const SCALE = ${String(IMPULSE_SCALE)}.0;

fn bodyMeta(b: u32) -> vec2u {
  let m = geo[2u * MAXB + b];
  return vec2u(bitcast<u32>(m.x), bitcast<u32>(m.y));
}
fn bodyVertex(k: u32) -> vec2f { return geo[3u * MAXB + k].xy; }

fn cellIndex(p: vec2f) -> u32 {
  let c = clamp(vec2i(p / P.cell), vec2i(0), vec2i(i32(P.gw) - 1, i32(P.gh) - 1));
  return u32(c.y) * P.gw + u32(c.x);
}

@compute @workgroup_size(64)
fn applySpawns(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= P.nSpawns) { return; }
  let o = gid.x * 7u;
  let slot = u32(spawns[o]);
  if (slot >= MAXN) { return; }
  let pos = vec2f(spawns[o + 1u], spawns[o + 2u]);
  pd[POS_A + slot] = pos;
  pd[POS_B + slot] = pos;
  pd[PREV + slot] = pos;
  pd[VEL + slot] = vec2f(spawns[o + 3u], spawns[o + 4u]);
  pd[PROPS + slot] = vec2f(spawns[o + 5u], spawns[o + 6u]);
  pd[CONTACT + slot] = vec2f(0.0);
}

fn applyVelocity(i: u32) {
  let damp = mix(P.freeDamp, P.damping, pd[CONTACT + i].x);
  let predicted = pd[VEL + i];
  var correction = (pd[POS_A + i] - pd[PREV + i]) / P.dt - predicted;
  let correctionSpeed = length(correction);
  if (correctionSpeed > CORRECTION_SPEED_CAP) { correction = correction * (CORRECTION_SPEED_CAP / correctionSpeed); }
  var v = (predicted + correction) * damp;
  // A circle resting on the floor, a wall or the ceiling takes its correction as position only: it does not rebound.
  let r = pd[PROPS + i].x;
  let p = pd[POS_A + i];
  let edge = 1e-4;
  if (p.y <= r + edge && v.y > 0.0) { v.y = 0.0; }
  if (p.y >= P.height - r - edge && v.y < 0.0) { v.y = 0.0; }
  if (p.x <= r + edge && v.x > 0.0) { v.x = 0.0; }
  if (p.x >= P.width - r - edge && v.x < 0.0) { v.x = 0.0; }
  let speed = length(v);
  if (speed > P.vmax) { v = v * (P.vmax / speed); }
  pd[VEL + i] = v;
}

@compute @workgroup_size(64)
fn substep(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i < P.n) {
    if (P.first == 0u) { applyVelocity(i); }
    let r = pd[PROPS + i].x;
    let v = pd[VEL + i] + vec2f(P.gx, P.gy) * P.dt;
    let p = pd[POS_A + i];
    pd[PREV + i] = p;
    pd[POS_A + i] = clamp(p + v * P.dt, vec2f(r), vec2f(P.width - r, P.height - r));
    pd[VEL + i] = v;
  }
  if (i < 2u * P.gw * P.gh) { atomicStore(&cells[i], EMPTY); }
  if (i == 0u) { atomicStore(&lists[COUNTER], 0u); }
}

fn binBody(b: u32) {
  let pose = geo[b * 2u];
  let before = geo[b * 2u + 1u];
  let cs = normalize(mix(before.zw, pose.zw, P.alpha));
  let bpos = mix(before.xy, pose.xy, P.alpha);
  let bm = bodyMeta(b);
  var lo = vec2f(1e9);
  var hi = vec2f(-1e9);
  for (var k = 0u; k < bm.y; k++) {
    let v = bodyVertex(bm.x + k);
    let w = bpos + vec2f(cs.x * v.x - cs.y * v.y, cs.y * v.x + cs.x * v.y);
    lo = min(lo, w);
    hi = max(hi, w);
  }
  let limit = vec2i(i32(P.gw) - 1, i32(P.gh) - 1);
  let c0 = clamp(vec2i((lo - P.rmax) / P.cell), vec2i(0), limit);
  let c1 = clamp(vec2i((hi + P.rmax) / P.cell), vec2i(0), limit);
  let nc = P.gw * P.gh;
  for (var y = c0.y; y <= c1.y; y++) {
    for (var x = c0.x; x <= c1.x; x++) {
      let e = atomicAdd(&lists[COUNTER], 1u);
      if (e >= ENTRY_CAPACITY) {
        atomicAdd(&out[OVERFLOW_WORD], 1u);
        continue;
      }
      atomicStore(&lists[ENTRY_BODY + e], b);
      let previous = atomicExchange(&cells[nc + u32(y) * P.gw + u32(x)], e);
      atomicStore(&lists[ENTRY_NEXT + e], previous);
    }
  }
}

@compute @workgroup_size(64)
fn bin(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i < P.n) {
    let previous = atomicExchange(&cells[cellIndex(pd[POS_A + i])], i);
    atomicStore(&lists[i], previous);
  }
  if (i < P.nBodies) { binBody(i); }
}

fn polygonContact(q: vec2f, start: u32, count: u32, r: f32, point: ptr<function, vec2f>) -> vec4f {
  var maxS = -1e9;
  var bestN = vec2f(0.0);
  var dmin = 1e9;
  var closest = vec2f(0.0);
  for (var k = 0u; k < count; k++) {
    let a = bodyVertex(start + k);
    let b = bodyVertex(start + (k + 1u) % count);
    let e = b - a;
    let nrm = normalize(vec2f(e.y, -e.x));
    let s = dot(nrm, q - a);
    if (s > maxS) { maxS = s; bestN = nrm; }
    let t = clamp(dot(q - a, e) / dot(e, e), 0.0, 1.0);
    let c = a + e * t;
    let dd = length(q - c);
    if (dd < dmin) { dmin = dd; closest = c; }
  }
  if (maxS > r) { return vec4f(0.0); }
  if (maxS < 0.0) {
    *point = q - bestN * maxS;
    return vec4f(bestN, r - maxS, 1.0);
  }
  if (dmin >= r) { return vec4f(0.0); }
  *point = closest;
  return vec4f((q - closest) / max(dmin, 1e-9), r - dmin, 1.0);
}

${solveSource("AB", "POS_A", "POS_B", "pd[CONTACT + i] = vec2f(touched, 0.0);")}
${solveSource("BA", "POS_B", "POS_A", "pd[CONTACT + i] = vec2f(max(pd[CONTACT + i].x, touched), 0.0);")}

@compute @workgroup_size(64)
fn markStart(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= P.n) { return; }
  pd[START + gid.x] = pd[POS_A + gid.x];
}

// Speed is the net move over the update: per-substep speed is mostly solver jitter.
@compute @workgroup_size(64)
fn finish(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= P.n) { return; }
  applyVelocity(i);
  let p = pd[POS_A + i];
  atomicMax(&out[SPEED_WORD], bitcast<u32>(length(p - pd[START + i]) / P.span));
  render[i * 3u] = p.x;
  render[i * 3u + 1u] = p.y;
  render[i * 3u + 2u] = 2.0 * pd[PROPS + i].x;
}
`;
