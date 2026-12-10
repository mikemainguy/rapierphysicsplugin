/**
 * Collision and trigger events through Babylon's public API on a NullEngine
 * scene with real Rapier. Expected behaviour was measured on Babylon's Havok
 * plugin (@babylonjs/havok 1.3.11) running the same scenes:
 * - collision events only for pairs where a body enabled callbacks; triggers always;
 * - triggers reach onTriggerCollisionObservable only;
 * - body observables of both bodies fire, each seen from its own side;
 * - the moving body is `collider` against a static one;
 * - point on `collider` in world space, normal toward `collidedAgainst`,
 *   distance = dot(pointB - pointA, normal).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  NullEngine, Scene, Vector3, Quaternion, Matrix, MeshBuilder, TransformNode, PhysicsBody, PhysicsMotionType,
  PhysicsShapeBox, PhysicsShapeSphere, PhysicsEventType,
} from '@babylonjs/core';
import type { IBasePhysicsCollisionEvent, IPhysicsCollisionEvent, PhysicsShape } from '@babylonjs/core';
import type { CollisionEventData } from '@rapierphysicsplugin/shared';
import { RapierPlugin } from '../plugin.js';

let engine: NullEngine;
let scene: Scene;
let plugin: RapierPlugin;

beforeAll(async () => {
  await RAPIER.init();
  engine = new NullEngine();
  engine.getCaps().instancedArrays = true; // for thin instances
});

afterAll(() => engine.dispose());

// A fresh scene and world per test, so pairs and observers never leak between tests.
const fresh = () => {
  scene = new Scene(engine);
  plugin = new RapierPlugin(RAPIER, new Vector3(0, -9.81, 0));
  scene.enablePhysics(new Vector3(0, -9.81, 0), plugin as never);
};
afterEach(() => scene?.dispose());

const step = (n = 1) => {
  for (let i = 0; i < n; i++) (scene.getPhysicsEngine() as unknown as { _step(dt: number): void })._step(1 / 60);
};

function body(name: string, type: PhysicsMotionType, shape: PhysicsShape, position: Vector3, rotation?: Quaternion): PhysicsBody {
  const node = new TransformNode(name, scene);
  node.position.copyFrom(position);
  if (rotation) node.rotationQuaternion = rotation;
  const b = new PhysicsBody(node, type, false, scene);
  b.shape = shape;
  return b;
}

const slab = (position: Vector3, rotation?: Quaternion) =>
  body('ground', PhysicsMotionType.STATIC, new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(10, 1, 10), scene), position, rotation);
const ball = (position: Vector3, name = 'ball') =>
  body(name, PhysicsMotionType.DYNAMIC, new PhysicsShapeSphere(Vector3.Zero(), 0.5, scene), position);

/** Records every global event. */
function recordGlobal() {
  const collisions: IPhysicsCollisionEvent[] = [];
  const ended: IBasePhysicsCollisionEvent[] = [];
  const triggers: IBasePhysicsCollisionEvent[] = [];
  plugin.onCollisionObservable.add((e) => { collisions.push(e); });
  plugin.onCollisionEndedObservable.add((e) => { ended.push(e); });
  plugin.onTriggerCollisionObservable.add((e) => { triggers.push(e); });
  return { collisions, ended, triggers };
}

// Assertions compare names: a failing comparison of PhysicsBody objects tries to print the whole scene.
const pair = (e: IBasePhysicsCollisionEvent) => `${e.collider.transformNode.name}->${e.collidedAgainst.transformNode.name}`;
const names = (events: IBasePhysicsCollisionEvent[]) =>
  events.map((e) => `${e.type} ${pair(e)}`);

describe('contact point, normal and distance', () => {
  it('are in world space on a rotated body (point on the ball, normal from ball to slope)', () => {
    fresh();
    const tilt = Quaternion.RotationAxis(new Vector3(0, 0, 1), Math.PI / 6);
    const ground = slab(new Vector3(3, 0, 0), tilt);
    const b = ball(new Vector3(3, 2, 0));
    b.setCollisionCallbackEnabled(true);
    const fromBall: IPhysicsCollisionEvent[] = [];
    const fromGround: IPhysicsCollisionEvent[] = [];
    b.getCollisionObservable().add((e) => { fromBall.push(e); });
    ground.getCollisionObservable().add((e) => { fromGround.push(e); });
    const { collisions } = recordGlobal();

    step(30);

    expect(collisions.length).toBeGreaterThan(0);
    expect(collisions[0].type).toBe(PhysicsEventType.COLLISION_STARTED);
    const slopeUp = new Vector3(-0.5, Math.sqrt(3) / 2, 0); // the slab's top-face normal
    const centre = b.transformNode.getAbsolutePosition();
    const last = collisions[collisions.length - 1];
    expect(pair(last)).toBe('ball->ground');
    // Normal points from the ball into the slope.
    expect(last.normal!.x).toBeCloseTo(-slopeUp.x, 3);
    expect(last.normal!.y).toBeCloseTo(-slopeUp.y, 3);
    // The point is on the ball's surface, below its centre along the normal...
    expect(Vector3.Distance(last.point!, centre)).toBeCloseTo(0.5, 2);
    // ...and on the slab's top face (its plane passes through (3,0,0) + 0.5 * slopeUp).
    const onPlane = Vector3.Dot(last.point!.subtract(new Vector3(3, 0, 0)), slopeUp);
    expect(onPlane).toBeCloseTo(0.5, 2);
    expect(Math.abs(last.distance)).toBeLessThan(0.02);

    // Each body's observable sees the contact from its own side.
    const a = fromBall[fromBall.length - 1];
    const g = fromGround[fromGround.length - 1];
    expect(pair(a)).toBe('ball->ground');
    expect(pair(g)).toBe('ground->ball');
    expect(g.normal!.x).toBeCloseTo(slopeUp.x, 3);
    expect(g.normal!.y).toBeCloseTo(slopeUp.y, 3);
    expect(Vector3.Dot(g.point!.subtract(new Vector3(3, 0, 0)), slopeUp)).toBeCloseTo(0.5, 2);
    expect(g.distance).toBeCloseTo(a.distance, 6);
  });

  it('distance is the separation along the normal for a body resting on another', () => {
    fresh();
    slab(new Vector3(0, -5, 0));
    const lower = ball(new Vector3(0, -3.9, 0), 'lower');
    ball(new Vector3(0, -2.5, 0), 'upper');
    lower.setCollisionCallbackEnabled(true);
    const { collisions } = recordGlobal();
    step(60);
    const onGround = collisions.filter((e) => e.collidedAgainst.transformNode.name === 'ground').pop()!;
    expect(onGround.point!.y).toBeCloseTo(-4.5, 2);
    expect(Math.abs(onGround.distance)).toBeLessThan(0.005); // resting, not floating
    expect(onGround.impulse).toBeGreaterThan(0);
  });
});

describe('which pairs are reported', () => {
  it('reports no collisions when no body enabled callbacks, but still reports triggers', () => {
    fresh();
    slab(new Vector3(0, 0, 0));
    ball(new Vector3(0, 1.2, 0));
    const zoneShape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(4, 1, 4), scene);
    zoneShape.isTrigger = true;
    body('zone', PhysicsMotionType.STATIC, zoneShape, new Vector3(20, 0, 0));
    ball(new Vector3(20, 2, 0), 'faller');
    const { collisions, ended, triggers } = recordGlobal();
    step(40);
    expect(names(collisions)).toEqual([]);
    expect(names(ended)).toEqual([]);
    expect(names(triggers)).toContain('TRIGGER_ENTERED faller->zone');
  });

  it('a callback on the static body reports the pair, seen from the moving body', () => {
    fresh();
    const ground = slab(new Vector3(0, 0, 0));
    const b = ball(new Vector3(0, 1.2, 0));
    ground.setCollisionCallbackEnabled(true);
    const ballEvents: IPhysicsCollisionEvent[] = [];
    b.getCollisionObservable().add((e) => { ballEvents.push(e); }); // ball's own callback is off
    const { collisions, ended } = recordGlobal();
    step(30);
    b.setLinearVelocity(new Vector3(0, 8, 0));
    step(10);
    expect(names(collisions)[0]).toBe('COLLISION_STARTED ball->ground');
    expect(collisions.slice(1).every((e) => e.type === PhysicsEventType.COLLISION_CONTINUED)).toBe(true);
    expect(collisions[0].normal!.y).toBeCloseTo(-1, 3);
    expect(names(ended)).toEqual(['COLLISION_FINISHED ball->ground']);
    expect(ballEvents.length).toBe(collisions.length); // Havok also notifies the other body's observable
  });

  it('the moving body is reported first whichever body was created first', () => {
    fresh();
    const b = ball(new Vector3(0, 1.2, 0));
    const ground = slab(new Vector3(0, 0, 0));
    b.setCollisionCallbackEnabled(true);
    const { collisions } = recordGlobal();
    step(20);
    expect(pair(collisions[0])).toBe('ball->ground');
  });

  it('with only the ended callback enabled, reports COLLISION_FINISHED alone', () => {
    fresh();
    slab(new Vector3(0, 0, 0));
    const b = ball(new Vector3(0, 1.2, 0));
    b.setCollisionEndedCallbackEnabled(true);
    const endedOnBall: IBasePhysicsCollisionEvent[] = [];
    b.getCollisionEndedObservable().add((e) => { endedOnBall.push(e); });
    const { collisions, ended } = recordGlobal();
    step(30);
    b.setLinearVelocity(new Vector3(0, 8, 0));
    step(10);
    expect(names(collisions)).toEqual([]);
    expect(names(ended)).toEqual(['COLLISION_FINISHED ball->ground']);
    expect(names(endedOnBall)).toEqual(['COLLISION_FINISHED ball->ground']);
  });

  it('disabling the callback stops the events', () => {
    fresh();
    slab(new Vector3(0, 0, 0));
    const b = ball(new Vector3(0, 1.2, 0));
    b.setCollisionCallbackEnabled(true);
    const { collisions } = recordGlobal();
    step(30);
    const before = collisions.length;
    expect(before).toBeGreaterThan(0);
    b.setCollisionCallbackEnabled(false);
    step(10);
    expect(collisions.length).toBe(before);
  });

  it('shapes that filter each other out report nothing', () => {
    fresh();
    const ground = slab(new Vector3(0, 0, 0));
    const b = ball(new Vector3(0, 1.2, 0));
    ground.shape!.filterMembershipMask = 0b01;
    b.shape!.filterCollideMask = 0b10;
    b.setCollisionCallbackEnabled(true);
    const { collisions } = recordGlobal();
    step(40);
    expect(names(collisions)).toEqual([]);
    expect(b.transformNode.position.y).toBeLessThan(0); // fell through
  });
});

describe('triggers', () => {
  it('reach only the trigger observable, entered then exited, moving body first', () => {
    fresh();
    const zoneShape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(4, 1, 4), scene);
    zoneShape.isTrigger = true;
    const zone = body('zone', PhysicsMotionType.STATIC, zoneShape, new Vector3(0, 0, 0));
    const b = ball(new Vector3(0, 2, 0));
    b.setCollisionCallbackEnabled(true);
    zone.setCollisionCallbackEnabled(true);
    const onBodies: IPhysicsCollisionEvent[] = [];
    b.getCollisionObservable().add((e) => { onBodies.push(e); });
    zone.getCollisionObservable().add((e) => { onBodies.push(e); });
    const { collisions, triggers } = recordGlobal();
    step(60);
    expect(names(triggers)).toEqual(['TRIGGER_ENTERED ball->zone', 'TRIGGER_EXITED ball->zone']);
    expect(names(collisions)).toEqual([]);
    expect(names(onBodies)).toEqual([]);
  });
});

describe('lifecycle', () => {
  it('a body disposed while touching reports nothing more, not even COLLISION_FINISHED', () => {
    fresh();
    slab(new Vector3(0, 0, 0));
    const b = ball(new Vector3(0, 1.2, 0));
    b.setCollisionCallbackEnabled(true);
    b.setCollisionEndedCallbackEnabled(true);
    const { collisions, ended } = recordGlobal();
    step(20);
    const before = collisions.length;
    b.dispose();
    step(5);
    expect(collisions.length).toBe(before);
    expect(names(ended)).toEqual([]);
    expect(plugin.activeCollisionPairs.size).toBe(0);
  });
});

describe('thin instances', () => {
  it('report the instance index of the colliding instance', () => {
    fresh();
    const ground = slab(new Vector3(0, 0, 0));
    const m = MeshBuilder.CreateSphere('balls', { diameter: 1 }, scene);
    m.thinInstanceAdd([Matrix.Translation(-3, 5, 0), Matrix.Translation(3, 1.2, 0)]);
    const balls = new PhysicsBody(m, PhysicsMotionType.DYNAMIC, false, scene);
    balls.shape = new PhysicsShapeSphere(Vector3.Zero(), 0.5, scene);
    ground.setCollisionCallbackEnabled(true);
    const { collisions } = recordGlobal();
    step(25); // only instance 1 (the lower one) has landed
    expect(collisions.length).toBeGreaterThan(0);
    expect(pair(collisions[0])).toBe('balls->ground');
    expect(collisions.every((e) => e.colliderIndex === 1)).toBe(true);
    expect(collisions[0].point!.x).toBeCloseTo(3, 2);
  });
});

describe('events from the server (networked mode)', () => {
  function withBodies() {
    fresh();
    const a = ball(new Vector3(0, 1, 0));
    const g = slab(new Vector3(0, 0, 0));
    plugin.bodyIdToPhysicsBody.set('a', a);
    plugin.bodyIdToPhysicsBody.set('g', g);
    return { a, g };
  }
  const started: CollisionEventData = {
    bodyIdA: 'a', bodyIdB: 'g', type: 'COLLISION_STARTED',
    point: { x: 0, y: 0.49, z: 0 }, normal: { x: 0, y: -1, z: 0 }, impulse: 2, distance: -0.01,
  };

  it('follow the same reporting rules and give each body its own side', () => {
    const { a, g } = withBodies();
    const { collisions } = recordGlobal();
    plugin.injectCollisionEvents([started]);
    expect(names(collisions)).toEqual([]); // no callbacks enabled

    a.setCollisionCallbackEnabled(true);
    const onGround: IPhysicsCollisionEvent[] = [];
    g.getCollisionObservable().add((e) => { onGround.push(e); });
    plugin.injectCollisionEvents([started]);
    expect(pair(collisions[0])).toBe('ball->ground');
    expect(collisions[0].distance).toBe(-0.01);
    expect(pair(onGround[0])).toBe('ground->ball');
    expect(onGround[0].normal!.y).toBe(1);
    expect(onGround[0].point!.y).toBeCloseTo(0.5, 6); // 0.49 + (-1) * (-0.01)
  });

  it('send triggers to the trigger observable only', () => {
    const { a } = withBodies();
    a.setCollisionCallbackEnabled(true);
    const onBall: IPhysicsCollisionEvent[] = [];
    a.getCollisionObservable().add((e) => { onBall.push(e); });
    const { triggers } = recordGlobal();
    plugin.injectCollisionEvents([{ ...started, type: 'TRIGGER_ENTERED', point: null, normal: null }]);
    expect(names(triggers)).toEqual(['TRIGGER_ENTERED ball->ground']);
    expect(names(onBall)).toEqual([]);
  });
});
