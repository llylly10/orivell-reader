import { Euler, MathUtils, PerspectiveCamera, Quaternion, Vector3 } from "three";
import type { PositionedNode } from "./types";

export type CameraPose = {
  center: Vector3;
  distance: number;
  yaw: number;
  pitch: number;
};

export type ProjectedNode = {
  node: PositionedNode;
  depth: number;
  scale: number;
  x: number;
  y: number;
};

const worldPos = (node: PositionedNode) => new Vector3(node.x, -node.y, node.z);
const poseQuat = (p: CameraPose) => new Quaternion().setFromEuler(new Euler(p.pitch, p.yaw, 0, "YXZ"));
const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const ORBIT_RAD_PER_MS = MathUtils.degToRad(1.1) / 1000;

function randomOrbitAxis(pitch: number) {
  const tiltLimit = Math.min(MathUtils.degToRad(18), Math.max(0, (1.48 - Math.abs(pitch)) / 2));
  const axis = new Vector3().setFromSphericalCoords(1, Math.random() * tiltLimit, Math.random() * 2 * Math.PI);
  return Math.random() < 0.5 ? axis.negate() : axis;
}

/**
 * 3D Perspective Camera rig inspired by felidae-knowledge-graph's GraphCamera.
 * Handles smooth damped flight, cursor-ray zooming with foreground stop,
 * 3D orbit rotation, depth-plane node dragging, idle spatial drift, and
 * optical focal-plane tracking for WebGL2 depth-of-field blur.
 */
export class GraphCamera3D {
  readonly lens = new PerspectiveCamera(44, 1, 1, 100000);
  private pose: CameraPose = { center: new Vector3(), distance: 800, yaw: 0, pitch: 0 };
  private goal?: CameraPose;
  private orbitAxis?: Vector3;
  private orbiting = false;
  private readonly orbitOffset = new Vector3();
  private frame?: number;
  private lastTime = 0;
  private motionTime = 0;
  private focal = 1;
  private cx = 0;
  private cy = 0;
  private halfHeight = 1;
  private width = 1;
  private height = 1;
  private fitDistance = 800;
  private subjects: PositionedNode[] = [];
  private focusNode?: PositionedNode;

  focus = 800;
  speed = 0;

  constructor(
    private readonly onRefresh: () => void,
    private readonly onUserMotion?: () => void,
  ) {}

  resize(width: number, height: number, topInset = 72) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.cx = this.width / 2;
    this.cy = (this.height + topInset) / 2;
    this.halfHeight = Math.max(1, this.height - this.cy);
    this.lens.aspect = this.width / this.height;
    this.lens.setViewOffset(this.width, this.height, 0, -topInset / 2, this.width, this.height);
    this.lens.updateProjectionMatrix();
    this.focal = (this.height * this.lens.projectionMatrix.elements[5]) / 2;
    this.update(0);
  }

  setSubjects(nodes: PositionedNode[]) {
    this.subjects = nodes;
    this.schedule();
  }

  fit(nodes: PositionedNode[], animate = true) {
    if (!nodes.length) return;
    const pose = this.fittedView(nodes);
    this.fitDistance = pose.distance;
    this.move(pose, animate);
  }

  fittedView(nodes: PositionedNode[]): CameraPose {
    const xs = nodes.map((n) => n.x);
    const ys = nodes.map((n) => n.y);
    const zs = nodes.map((n) => n.z);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    const center = new Vector3(cx, -cy, cz);

    let distance = this.focal / 1.5;
    for (const n of nodes) {
      const padX = Math.max(48, Math.min(110, n.t.length * 5));
      const padY = 48;
      const req =
        n.z -
        center.z +
        this.focal *
          Math.max(
            (Math.abs(n.x - center.x) + padX) / Math.max(1, this.cx * 0.84),
            (Math.abs(n.y + center.y) + padY) / Math.max(1, this.halfHeight * 0.84),
          );
      if (req > distance) distance = req;
    }
    return { center, distance: Math.max(240, distance), yaw: 0, pitch: 0 };
  }

  get currentView(): CameraPose {
    return { ...this.pose, center: this.pose.center.clone() };
  }

  get zoom() {
    return this.fitDistance / Math.max(1, this.pose.distance);
  }

  setShot(pose: CameraPose) {
    this.cancel();
    this.pose = { ...pose, center: pose.center.clone() };
    this.focus = pose.distance;
    this.updateLens();
    this.onRefresh();
  }

  project(node: PositionedNode): ProjectedNode {
    const m = this.lens.matrixWorldInverse.elements;
    const p = this.lens.projectionMatrix.elements;
    const wx = node.x;
    const wy = -node.y;
    const wz = node.z;
    const vx = m[0]! * wx + m[4]! * wy + m[8]! * wz + m[12]!;
    const vy = m[1]! * wx + m[5]! * wy + m[9]! * wz + m[13]!;
    const vz = m[2]! * wx + m[6]! * wy + m[10]! * wz + m[14]!;
    const depth = -vz;
    const safeDepth = depth > this.lens.near ? depth : this.lens.near;
    const scale = this.focal / safeDepth;
    const pw = p[3]! * vx + p[7]! * vy + p[11]! * vz + p[15]!;
    const invW = pw !== 0 ? 1 / pw : 1;
    const ndcX = (p[0]! * vx + p[4]! * vy + p[8]! * vz + p[12]!) * invW;
    const ndcY = (p[1]! * vx + p[5]! * vy + p[9]! * vz + p[13]!) * invW;
    return {
      node,
      depth,
      scale,
      x: this.cx * (1 + ndcX),
      y: (this.height * (1 - ndcY)) / 2,
    };
  }

  /** Zero-allocation projection writing into a caller-supplied tuple [x, y, depth, scale]. */
  projectFast(wx: number, wy: number, wz: number, out: Float64Array, offset = 0) {
    const m = this.lens.matrixWorldInverse.elements;
    const p = this.lens.projectionMatrix.elements;
    const vx = m[0]! * wx + m[4]! * wy + m[8]! * wz + m[12]!;
    const vy = m[1]! * wx + m[5]! * wy + m[9]! * wz + m[13]!;
    const vz = m[2]! * wx + m[6]! * wy + m[10]! * wz + m[14]!;
    const depth = -vz;
    const safeDepth = depth > this.lens.near ? depth : this.lens.near;
    const scale = this.focal / safeDepth;
    const pw = p[3]! * vx + p[7]! * vy + p[11]! * vz + p[15]!;
    const invW = pw !== 0 ? 1 / pw : 1;
    const ndcX = (p[0]! * vx + p[4]! * vy + p[8]! * vz + p[12]!) * invW;
    const ndcY = (p[1]! * vx + p[5]! * vy + p[9]! * vz + p[13]!) * invW;
    out[offset] = this.cx * (1 + ndcX);
    out[offset + 1] = (this.height * (1 - ndcY)) / 2;
    out[offset + 2] = depth;
    out[offset + 3] = scale;
  }

  private screenOffset(dx: number, dy: number, distance: number, pose: CameraPose) {
    return new Vector3(dx, -dy, 0).multiplyScalar(distance / Math.max(1, this.focal)).applyQuaternion(poseQuat(pose));
  }

  zoomBy(factor: number, x = this.cx, y = this.cy, anchor?: PositionedNode, nodes: PositionedNode[] = []) {
    if (factor === 1 || factor <= 0 || !Number.isFinite(factor)) return;
    const base = this.goal ?? this.pose;
    const center = base.center.clone();
    let distance = base.distance;
    const forward = new Vector3(0, 0, -1).applyQuaternion(poseQuat(base));
    const minimum = Math.max(85, this.focal / 6);

    if (anchor && factor > 1) {
      const shift = worldPos(anchor).sub(center).dot(forward);
      if (distance + shift > minimum) {
        distance += shift;
        center.addScaledVector(forward, shift);
      }
    }

    let next = MathUtils.clamp(distance / factor, minimum, Math.max(3600, this.fitDistance * 4.2));

    // Prevent skipping straight through foreground nodes along the cursor ray
    if (next < distance && nodes.length <= 600) {
      const eye = center.clone().addScaledVector(forward, -distance);
      const ray = this.screenOffset(x - this.cx, y - this.cy, 1, base).add(forward);
      const length = ray.length() || 1;
      ray.normalize();
      for (const node of nodes) {
        const relative = worldPos(node).sub(eye);
        const along = relative.dot(ray);
        if (along <= 0) continue;
        const r = node.radius + 20;
        const chord = r * r - (relative.lengthSq() - along * along);
        if (chord > 0) {
          next = Math.max(next, distance - Math.max(0, along - Math.sqrt(chord)) / length);
        }
      }
    }

    center.add(this.screenOffset(x - this.cx, y - this.cy, distance - next, base));
    this.move({ ...base, center, distance: next });
  }

  pan(dx: number, dy: number, animate = false) {
    const base = this.goal ?? this.pose;
    const center = base.center.clone().sub(this.screenOffset(dx, dy, base.distance, base));
    this.move({ ...base, center }, animate);
  }

  rotate(dx: number, dy: number) {
    const base = this.goal ?? this.pose;
    this.move({
      ...base,
      yaw: base.yaw - dx * 0.0052,
      pitch: MathUtils.clamp(base.pitch - dy * 0.0052, -1.46, 1.46),
    });
  }

  drag(node: PositionedNode, dx: number, dy: number) {
    this.onUserMotion?.();
    const depth = Math.max(40, this.project(node).depth);
    const delta = this.screenOffset(dx, dy, depth, this.pose);
    node.x += delta.x;
    node.y -= delta.y;
    node.z += delta.z;
    this.onRefresh();
    this.schedule();
  }

  focusOn(node?: PositionedNode) {
    this.focusNode = node;
    this.schedule();
  }

  captureView() {
    const saved = { ...this.pose, center: this.pose.center.clone() };
    const savedFocus = this.focusNode;
    const savedFit = this.fitDistance;
    this.cancel();
    return (animate = true) => {
      this.fitDistance = savedFit;
      this.focusOn(savedFocus);
      this.move({ ...saved, center: saved.center.clone() }, animate);
    };
  }

  locate(node: PositionedNode, context: PositionedNode[] = []) {
    this.focusOn(node);
    const center = worldPos(node);
    let distance = Math.max(280, this.focal / 1.9, node.radius * 15);
    const inverse = poseQuat(this.pose).invert();
    for (const neighbor of context.slice(0, 48)) {
      const offset = worldPos(neighbor).sub(center).applyQuaternion(inverse);
      distance = Math.max(
        distance,
        offset.z +
          this.focal *
            Math.max(
              (Math.abs(offset.x) + 52) / Math.max(1, this.cx * 0.82),
              (Math.abs(offset.y) + 52) / Math.max(1, this.halfHeight * 0.82),
            ),
      );
    }
    this.move({ ...this.pose, center, distance: Math.min(distance, Math.max(1800, this.fitDistance * 1.4)) });
  }

  startIdleOrbit() {
    if (!this.subjects.length || prefersReducedMotion()) return;
    this.orbitAxis ??= randomOrbitAxis(this.pose.pitch);
    this.orbiting = true;
    this.schedule();
  }

  pauseIdleOrbit() {
    this.orbiting = false;
  }

  stopIdleOrbit() {
    this.orbiting = false;
    this.orbitAxis = undefined;
  }

  interruptMove() {
    if (this.goal) this.cancel();
  }

  cancel() {
    this.pauseIdleOrbit();
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.goal = undefined;
    this.speed = 0;
  }

  private move(target: CameraPose, animate = true) {
    const p = this.pose;
    if (
      p.center.equals(target.center) &&
      Math.abs(p.distance - target.distance) < 0.001 &&
      Math.abs(p.yaw - target.yaw) < 0.0001 &&
      Math.abs(p.pitch - target.pitch) < 0.0001
    ) {
      this.interruptMove();
      return;
    }
    this.onUserMotion?.();
    if (!animate || prefersReducedMotion()) {
      this.cancel();
      this.pose = { ...target, center: target.center.clone() };
      this.update(0);
      return;
    }
    if (!this.goal) this.motionTime = 0;
    this.goal = { ...target, center: target.center.clone() };
    this.schedule();
  }

  private schedule() {
    if (this.frame !== undefined) return;
    this.lastTime = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (time: number) => {
    this.frame = undefined;
    const dt = MathUtils.clamp(time - this.lastTime, 1, 64);
    const goal = this.goal;
    const p = this.pose;
    this.speed *= Math.exp(-dt / 75);

    if (goal) {
      this.motionTime += dt;
      const ramp = Math.min(1, this.motionTime / 48);
      const blend = prefersReducedMotion() ? 1 : 1 - Math.exp((-dt * ramp) / 85);
      const remaining =
        p.center.distanceTo(goal.center) +
        Math.abs(goal.distance - p.distance) +
        p.distance * (Math.abs(goal.yaw - p.yaw) + Math.abs(goal.pitch - p.pitch));
      this.speed = Math.min(1, (remaining / Math.max(1, p.distance)) * 2);
      if (remaining < 0.03 || blend === 1) {
        this.pose = goal;
        this.goal = undefined;
      } else {
        p.center.lerp(goal.center, blend);
        p.distance = MathUtils.lerp(p.distance, goal.distance, blend);
        p.pitch = MathUtils.lerp(p.pitch, goal.pitch, blend);
        p.yaw = MathUtils.lerp(p.yaw, goal.yaw, blend);
      }
    } else if (this.orbiting && this.orbitAxis) {
      const offset = this.orbitOffset.setFromSphericalCoords(1, Math.PI / 2 + p.pitch, p.yaw);
      offset.applyAxisAngle(this.orbitAxis, ORBIT_RAD_PER_MS * dt);
      p.yaw = Math.atan2(offset.x, offset.z);
      p.pitch = Math.atan2(-offset.y, Math.hypot(offset.x, offset.z));
    }

    this.update(dt);
    this.lastTime = time;
  };

  private readonly focusScratch = new Float64Array(4);

  private focusTarget(): number {
    const scratch = this.focusScratch;
    const visibleDepth = (node: PositionedNode) => {
      this.projectFast(node.x, -node.y, node.z, scratch, 0);
      const x = scratch[0]!;
      const y = scratch[1]!;
      const depth = scratch[2]!;
      return depth > 15 && x >= 0 && x <= this.width && y >= 0 && y <= this.height ? depth : undefined;
    };
    const selectedDepth = this.focusNode && visibleDepth(this.focusNode);
    if (selectedDepth !== undefined) return selectedDepth;

    const depths: number[] = [];
    const stride = this.subjects.length > 240 ? Math.ceil(this.subjects.length / 180) : 1;
    for (let i = 0; i < this.subjects.length; i += stride) {
      const d = visibleDepth(this.subjects[i]!);
      if (d !== undefined) depths.push(d);
    }
    if (!depths.length) return this.pose.distance;
    depths.sort((a, b) => a - b);
    const pct = (f: number) => {
      const idx = (depths.length - 1) * f;
      return MathUtils.lerp(depths[Math.floor(idx)]!, depths[Math.ceil(idx)]!, idx % 1);
    };
    return MathUtils.clamp(this.fitDistance, pct(0.2), pct(0.8));
  }

  private updateLens() {
    const p = this.pose;
    this.lens.quaternion.copy(poseQuat(p));
    this.lens.position.set(0, 0, p.distance).applyQuaternion(this.lens.quaternion).add(p.center);
    this.lens.updateMatrixWorld();
  }

  private update(dt = 0) {
    this.updateLens();
    const target = this.focusTarget();
    const smooth = !prefersReducedMotion() && Math.abs(target - this.focus) > 0.15;
    this.focus = smooth ? MathUtils.lerp(this.focus, target, 1 - Math.exp(-dt / 80)) : target;
    this.onRefresh();
    if (this.goal || this.orbiting || smooth) this.schedule();
  }
}
