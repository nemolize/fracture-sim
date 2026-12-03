const REACTION_CAP = 1;

export interface BodyMotion {
  mass: number;
  inertia: number;
  velocity: { x: number; y: number };
  angularVelocity: number;
  centreOffset: { x: number; y: number };
}

export interface Impulse {
  x: number;
  y: number;
  torque: number;
}

export const boundedImpulse = (
  raw: Impulse,
  body: BodyMotion,
  seconds: number,
  gravity: number,
): Impulse => {
  let { x, y } = raw;
  let torque = raw.torque - (body.centreOffset.x * y - body.centreOffset.y * x);
  const magnitude = Math.hypot(x, y);
  if (magnitude > 0) {
    const approach = Math.max(
      0,
      -((body.velocity.x * x + body.velocity.y * y) / magnitude),
    );
    const allowed = REACTION_CAP * body.mass * (approach + gravity * seconds);
    if (magnitude > allowed) {
      x *= allowed / magnitude;
      y *= allowed / magnitude;
    }
  }
  const spin = Math.sign(torque) * body.angularVelocity;
  const allowedTorque = REACTION_CAP * body.inertia * Math.max(0, -spin);
  if (Math.abs(torque) > allowedTorque)
    torque = Math.sign(torque) * allowedTorque;
  return { x, y, torque };
};
