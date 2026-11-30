import { useEffect, useRef } from "react";

import { FrameMeter } from "@/frameMeter";
import {
  canvasSize,
  floorMargin,
  pointerToWorld,
  visibleWorldHeight,
} from "@/gpu/camera";
import { DebrisSolver } from "@/gpu/debris-solver";
import { gpuContext } from "@/gpu/device";
import { TIME_STEP } from "@/rigid/constants";
import { DebrisCoupling } from "@/rigid/debris-coupling";
import { debrisMode } from "@/rigid/debris-mode";
import { PointerGesture } from "@/rigid/gesture";
import { type MeasureHook, measureSeed } from "@/rigid/measure";
import { RigidRenderer } from "@/rigid/renderer";
import type {
  Reaction,
  Snapshot,
  WorkerRequest,
  WorkerResponse,
  WorldStats,
} from "@/rigid/types";
import { ScaleBar } from "@/ScaleBar";
import type { Settings } from "@/settings";
import { arealDensity, liveMaterials } from "@/sim/material";
import type { MotionTracker } from "@/sim/motion";

interface Props {
  device: GPUDevice;
  settings: Settings;
  tracker: MotionTracker;
  paused: boolean;
  resetToken: number;
  onStats: (stats: WorldStats) => void;
  onFrameRate: (fps: number) => void;
  onContextUnavailable: (message: string) => void;
  onPhysicsError: (message: string) => void;
  children?: React.ReactNode;
}

export const FractureCanvas = ({
  device,
  settings,
  tracker,
  paused,
  resetToken,
  onStats,
  onFrameRate,
  onContextUnavailable,
  onPhysicsError,
  children,
}: Props) => {
  const cancelGesture = useRef<() => void>(() => undefined);
  useEffect(() => {
    cancelGesture.current();
  }, [settings.tool, paused]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef({
    settings,
    paused,
    onStats,
    onFrameRate,
    onContextUnavailable,
    onPhysicsError,
  });
  useEffect(() => {
    latest.current = {
      settings,
      paused,
      onStats,
      onFrameRate,
      onContextUnavailable,
      onPhysicsError,
    };
  });
  const { objectShape } = settings;
  const { width, height } = settings.environment;
  const areal = arealDensity(settings.material);
  const { width: objectWidth, height: objectHeight } = settings.objectSize;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const context = gpuContext(canvas);
    if (context === null) {
      latest.current.onContextUnavailable(
        "the canvas could not create a WebGPU context",
      );
      return;
    }
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: "opaque" });
    const worker = new Worker(new URL("./rigid/worker.ts", import.meta.url), {
      type: "module",
    });
    const send = (request: WorkerRequest): void => {
      worker.postMessage(request);
    };
    let renderer: RigidRenderer | undefined;
    let snapshot: Snapshot | undefined;
    let stopped = false;
    let pending = false;
    let previous: number | null = null;
    let animation = 0;
    let drawn: Snapshot | undefined;
    let solver: DebrisSolver | undefined;
    let coupling: DebrisCoupling | undefined;
    let reaction: Reaction | undefined;
    let chain: Promise<void> = Promise.resolve();
    let requestLate: (now: number) => void = () => undefined;
    const seed = measureSeed(location.search);
    let sentAt = 0;
    let publishedTime = 0;
    const hook: MeasureHook | undefined =
      seed === undefined
        ? undefined
        : {
            samples: [],
            latest: undefined,
            action: (action) => {
              send({ type: "action", action });
            },
            circles: () =>
              solver === undefined
                ? Promise.resolve(snapshot?.particles ?? new Float32Array(0))
                : solver.read(),
          };
    Reflect.set(window, "simMeasure", hook);
    const publish = (
      received: Snapshot,
      type: WorkerResponse["type"],
    ): void => {
      snapshot = received;
      latest.current.onStats(received.stats);
      if (hook === undefined) return;
      hook.latest = received;
      if (type !== "frame") return;
      const now = performance.now();
      hook.samples.push({
        at: now,
        steps: Math.round((received.stats.time - publishedTime) / TIME_STEP),
        workerMs: received.stats.stepMs,
        loopMs: now - sentAt,
        speed: coupling?.lastSpeed ?? 0,
        skipped: coupling?.skipped ?? 0,
      });
      publishedTime = received.stats.time;
    };
    const meter = new FrameMeter((fps) => {
      latest.current.onFrameRate(fps);
    });
    const visibleHeight = (): number =>
      visibleWorldHeight(canvas.clientWidth, canvas.clientHeight, width);
    let sentHeight = visibleHeight();

    const fail = (message: string): void => {
      stopped = true;
      cancelAnimationFrame(animation);
      latest.current.onPhysicsError(message);
    };
    worker.onerror = (event) => {
      fail(event.message);
    };
    worker.onmessageerror = () => {
      fail("Could not read the physics worker response");
    };
    worker.onmessage = (event: MessageEvent<WorkerResponse>): void => {
      if (stopped) return;
      const response = event.data;
      if (response.type === "error") {
        fail(response.message);
        return;
      }
      const { vertices } = response;
      const received = response.snapshot;
      const installRenderer = (): void => {
        if (vertices === undefined) return;
        renderer?.dispose();
        renderer = new RigidRenderer(device, format, vertices, received.poses, {
          width,
        });
      };
      if (received.gpu === undefined) {
        installRenderer();
        if (response.type !== "edited") pending = false;
        publish(received, response.type);
        return;
      }
      solver ??= new DebrisSolver(device);
      coupling ??= new DebrisCoupling(solver);
      const active = coupling;
      chain = chain
        .then(async () => {
          const next = await active.update(received);
          if (response.type === "frame") reaction = next;
          if (stopped) return;
          installRenderer();
          publish(received, response.type);
          if (response.type !== "edited") pending = false;
          const now = performance.now();
          if (
            response.type === "frame" &&
            previous !== null &&
            now - previous >= TIME_STEP * 1000
          )
            requestLate(now);
        })
        .catch((error: unknown) => {
          if (!stopped)
            fail(error instanceof Error ? error.message : String(error));
        });
    };
    const gesture = new PointerGesture((action) => {
      send({ type: "action", action });
    });
    cancelGesture.current = () => {
      gesture.cancel();
    };
    const sample = (event: PointerEvent) => ({
      id: event.pointerId,
      point: pointerToWorld(
        canvas.getBoundingClientRect(),
        event.clientX,
        event.clientY,
        { width },
      ),
      time: event.timeStamp,
    });
    const down = (event: PointerEvent): void => {
      if (
        renderer === undefined ||
        stopped ||
        latest.current.paused ||
        event.button !== 0 ||
        !event.isPrimary
      )
        return;
      if (gesture.down(latest.current.settings.tool, sample(event)))
        canvas.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent): void => {
      gesture.move(sample(event));
    };
    const up = (event: PointerEvent): void => {
      gesture.up(sample(event));
    };
    const cancel = (event: PointerEvent): void => {
      gesture.cancel(event.pointerId);
    };
    const blur = (): void => {
      gesture.cancel();
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", cancel);
    canvas.addEventListener("lostpointercapture", cancel);
    window.addEventListener("blur", blur);

    const resize = (): void => {
      const size = canvasSize(
        canvas.clientWidth,
        canvas.clientHeight,
        window.devicePixelRatio,
        device.limits.maxTextureDimension2D,
      );
      if (canvas.width !== size.width) canvas.width = size.width;
      if (canvas.height !== size.height) canvas.height = size.height;
    };
    resize();
    let resizeFrame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(resize);
    });
    observer.observe(canvas);

    const resetClock = (): void => {
      previous = null;
      meter.restart();
      gesture.cancel();
    };
    document.addEventListener("visibilitychange", resetClock);

    const requestAdvance = (now: number): void => {
      if (stopped || renderer === undefined || pending) return;
      const seconds =
        previous === null || document.hidden
          ? 0
          : Math.min((now - previous) / 1000, 0.1);
      const input = latest.current;
      const visible = visibleHeight();
      if (Math.abs(visible - sentHeight) > 1e-3) {
        sentHeight = visible;
        send({ type: "resize", visibleHeight: visible });
      }
      send({
        type: "advance",
        seconds: input.paused ? 0 : seconds,
        gravity: tracker.gravity(
          { ...input.settings, gravity: input.settings.environment.gravity },
          now,
        ),
        materials: liveMaterials({
          floor: input.settings.floorMaterial,
          object: input.settings.material,
        }),
        ...(reaction === undefined ? {} : { reaction }),
      });
      reaction = undefined;
      sentAt = performance.now();
      previous = now;
      pending = true;
    };
    requestLate = requestAdvance;

    const frame = (now: number): void => {
      if (stopped) return;
      requestAdvance(now);
      if (renderer !== undefined && snapshot !== undefined) {
        renderer.draw(
          context.getCurrentTexture().createView(),
          snapshot.poses,
          solver === undefined
            ? snapshot.particles
            : { buffer: solver.render, count: solver.circles },
          canvas,
        );
      }
      meter.tick(now, snapshot !== drawn);
      drawn = snapshot;
      animation = requestAnimationFrame(frame);
    };
    send({
      type: "init",
      debris: debrisMode(location.search),
      ...(seed === undefined ? {} : { seed }),
      objectSize: { width: objectWidth, height: objectHeight },
      objectShape,
      visibleHeight: sentHeight,
      environment: { ...latest.current.settings.environment, width, height },
      materials: {
        floor: latest.current.settings.floorMaterial,
        object: latest.current.settings.material,
      },
    });
    animation = requestAnimationFrame(frame);
    return () => {
      stopped = true;
      cancelAnimationFrame(animation);
      cancelGesture.current = () => undefined;
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", cancel);
      canvas.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("blur", blur);
      worker.terminate();
      observer.disconnect();
      cancelAnimationFrame(resizeFrame);
      renderer?.dispose();
      const retiring = solver;
      void chain.then(() => {
        retiring?.dispose();
      });
      context.unconfigure();
      document.removeEventListener("visibilitychange", resetClock);
    };
  }, [
    device,
    tracker,
    resetToken,
    width,
    height,
    areal,
    objectWidth,
    objectHeight,
    objectShape,
  ]);

  return (
    <div className="relative flex-1">
      <div
        aria-hidden
        className="w-full"
        style={{
          aspectRatio: `${String(width)} / ${String(height + floorMargin(width))}`,
        }}
      />
      <canvas
        ref={canvasRef}
        aria-label="Fracture simulation"
        className="absolute inset-0 block h-full w-full touch-none rounded-lg bg-gray-100 shadow"
      />
      {children}
      <ScaleBar environment={settings.environment} />
    </div>
  );
};
