import {
  Mesh, MeshBuilder, Color3, Vector3, Quaternion, PhysicsAggregate, PhysicsShapeType, DynamicTexture, StandardMaterial,
  BallAndSocketConstraint, HingeConstraint, SliderConstraint, PrismaticConstraint, DistanceConstraint,
  LockConstraint, SpringConstraint, Physics6DoFConstraint, PhysicsConstraintAxis as Axis,
  PhysicsConstraintAxisLimitMode as LimitMode, PhysicsConstraintMotorType as MotorType,
} from '@babylonjs/core';
import type { Scene, PhysicsConstraint, IPhysicsEnginePluginV2 } from '@babylonjs/core';
import { standardMaterial } from '../util.js';
import { ALL_MODES } from './types.js';
import type { DemoScene } from './types.js';

/** The gallery's floor: behind the main ground (which spans z -10..10). */
const Z = -15;
const SPACING = 3.6;
const FIRST_X = -14.4;
const MOTOR_FLIP_SECONDS = 2.5;

interface Built { mesh: Mesh; agg: PhysicsAggregate }

/**
 * One rig per Babylon constraint type, each labelled, with buttons that turn
 * the motors on and off, enable and disable every joint, let jointed bodies
 * collide with each other, and kick everything. Behaves the same under Havok.
 */
export const constraintGalleryScene: DemoScene = {
  id: 'constraint-gallery',
  modes: ALL_MODES,
  toggle: { label: 'Constraints', color: '#3f51b5', title: 'A rig for every constraint type' },
  serverBodyId: 'cg_floor',
  create({ scene, enginePlugin, protectedNames }) {
    const parts: Built[] = [];
    const constraints: PhysicsConstraint[] = [];
    const labels: Mesh[] = [];
    const kickable: { agg: PhysicsAggregate; impulse: Vector3 }[] = [];

    const box = (name: string, size: Vector3, at: Vector3, mass: number, color: Color3, rotation?: Quaternion): Built => {
      const mesh = MeshBuilder.CreateBox(`cg_${name}`, { width: size.x, height: size.y, depth: size.z }, scene);
      mesh.material = standardMaterial(`cg_${name}Mat`, scene, color);
      mesh.position.copyFrom(at);
      if (rotation) mesh.rotationQuaternion = rotation;
      const agg = new PhysicsAggregate(mesh, PhysicsShapeType.BOX, { mass, friction: 0.5, restitution: 0.2 }, scene);
      protectedNames.add(mesh.name);
      const built = { mesh, agg };
      parts.push(built);
      return built;
    };
    const ball = (name: string, diameter: number, at: Vector3, mass: number, color: Color3): Built => {
      const mesh = MeshBuilder.CreateSphere(`cg_${name}`, { diameter }, scene);
      mesh.material = standardMaterial(`cg_${name}Mat`, scene, color);
      mesh.position.copyFrom(at);
      const agg = new PhysicsAggregate(mesh, PhysicsShapeType.SPHERE, { mass, friction: 0.5, restitution: 0.2 }, scene);
      protectedNames.add(mesh.name);
      const built = { mesh, agg };
      parts.push(built);
      return built;
    };
    const join = <C extends PhysicsConstraint>(a: Built, b: Built, c: C): C => {
      a.agg.body.addConstraint(b.agg.body, c);
      constraints.push(c);
      return c;
    };
    const label = (text: string, at: Vector3) => {
      const plane = makeLabel(scene, text, at);
      if (plane) labels.push(plane);
    };

    const STATIC = new Color3(0.45, 0.47, 0.5);
    const rig = (i: number) => new Vector3(FIRST_X + i * SPACING, 0, Z);

    box('floor', new Vector3(SPACING * 9 + 1, 1, 6), new Vector3(FIRST_X + SPACING * 4, -0.5, Z), 0, new Color3(0.25, 0.27, 0.3));

    // 1. Ball and socket: a conical pendulum.
    {
      const o = rig(0);
      const anchor = box('ballAnchor', new Vector3(0.3, 0.3, 0.3), o.add(new Vector3(0, 5, 0)), 0, STATIC);
      const bob = box('ballBob', new Vector3(0.6, 0.6, 0.6), o.add(new Vector3(1.5, 5, 0)), 1, new Color3(0.9, 0.3, 0.3));
      join(anchor, bob, new BallAndSocketConstraint(Vector3.Zero(), new Vector3(-1.5, 0, 0), Vector3.Up(), Vector3.Up(), scene));
      bob.agg.body.setLinearVelocity(new Vector3(0, 0, 3));
      kickable.push({ agg: bob.agg, impulse: new Vector3(0, 0, 3) });
      label('Ball and socket', o.add(new Vector3(0, 6, 0)));
    }

    // 2. Hinge with ±60° limits: a door that a motor swings into its stops.
    const door = (() => {
      const o = rig(1);
      const post = box('hingePost', new Vector3(0.3, 3, 0.3), o.add(new Vector3(0, 1.5, 0)), 0, STATIC);
      const leaf = box('hingeDoor', new Vector3(1.6, 2.4, 0.12), o.add(new Vector3(0.95, 1.5, 0)), 2, new Color3(0.85, 0.6, 0.3));
      const c = join(post, leaf, new HingeConstraint(new Vector3(0.15, 0, 0), new Vector3(-0.8, 0, 0), Vector3.Up(), Vector3.Up(), scene));
      enginePlugin.setAxisMode(c, Axis.ANGULAR_X, LimitMode.LIMITED);
      enginePlugin.setAxisMinLimit(c, Axis.ANGULAR_X, -Math.PI / 3);
      enginePlugin.setAxisMaxLimit(c, Axis.ANGULAR_X, Math.PI / 3);
      enginePlugin.setAxisFriction(c, Axis.ANGULAR_X, 2);
      kickable.push({ agg: leaf.agg, impulse: new Vector3(0, 0, 4) });
      label('Hinge, ±60°', o.add(new Vector3(0, 3.6, 0)));
      return c;
    })();

    // 3. Slider: slides along its rail and turns about it.
    const slider = (() => {
      const o = rig(2);
      const rail = box('sliderRail', new Vector3(3, 0.12, 0.12), o.add(new Vector3(0, 3, 0)), 0, STATIC);
      const collar = box('sliderCollar', new Vector3(0.5, 0.7, 0.7), o.add(new Vector3(0, 3, 0)), 1, new Color3(0.3, 0.7, 0.9));
      const c = join(rail, collar, new SliderConstraint(Vector3.Zero(), Vector3.Zero(), Vector3.Right(), Vector3.Right(), scene));
      enginePlugin.setAxisMode(c, Axis.LINEAR_X, LimitMode.LIMITED);
      enginePlugin.setAxisMinLimit(c, Axis.LINEAR_X, -1.2);
      enginePlugin.setAxisMaxLimit(c, Axis.LINEAR_X, 1.2);
      kickable.push({ agg: collar.agg, impulse: new Vector3(2, 0, 2) });
      label('Slider', o.add(new Vector3(0, 4.2, 0)));
      return c;
    })();

    // 4. Prismatic: a lift that a position motor moves between two floors.
    const lift = (() => {
      const o = rig(3);
      const base = box('liftBase', new Vector3(1.2, 0.3, 1.2), o.add(new Vector3(0, 0.15, 0)), 0, STATIC);
      const deck = box('liftDeck', new Vector3(1, 0.2, 1), o.add(new Vector3(0, 1.15, 0)), 1, new Color3(0.4, 0.8, 0.4));
      const c = join(base, deck, new PrismaticConstraint(Vector3.Zero(), Vector3.Zero(), Vector3.Up(), Vector3.Up(), scene));
      enginePlugin.setAxisMode(c, Axis.LINEAR_X, LimitMode.LIMITED);
      enginePlugin.setAxisMinLimit(c, Axis.LINEAR_X, 0.5);
      enginePlugin.setAxisMaxLimit(c, Axis.LINEAR_X, 3.5);
      kickable.push({ agg: deck.agg, impulse: new Vector3(0, 4, 0) });
      label('Prismatic lift', o.add(new Vector3(0, 4.4, 0)));
      return c;
    })();

    // 5. Distance: a pendulum on a 2 m rod, released level.
    {
      const o = rig(4);
      const anchor = box('rodAnchor', new Vector3(0.3, 0.3, 0.3), o.add(new Vector3(0, 4.5, 0)), 0, STATIC);
      const bob = ball('rodBob', 0.5, o.add(new Vector3(2, 4.5, 0)), 1, new Color3(0.95, 0.75, 0.2));
      join(anchor, bob, new DistanceConstraint(2, scene));
      kickable.push({ agg: bob.agg, impulse: new Vector3(0, 0, 2) });
      label('Distance (2 m rod)', o.add(new Vector3(0, 5.6, 0)));
    }

    // 6. Lock: a sign welded to its post; turn joints off and it drops.
    {
      const o = rig(5);
      const post = box('lockPost', new Vector3(0.3, 3.5, 0.3), o.add(new Vector3(0, 1.75, 0)), 0, STATIC);
      const sign = box('lockSign', new Vector3(1.6, 0.8, 0.1), o.add(new Vector3(0.95, 3, 0)), 1, new Color3(0.7, 0.4, 0.9));
      join(post, sign, new LockConstraint(new Vector3(0.15, 1.25, 0), new Vector3(-0.8, 0, 0), Vector3.Up(), Vector3.Up(), scene));
      kickable.push({ agg: sign.agg, impulse: new Vector3(0, 3, 0) });
      label('Lock', o.add(new Vector3(0, 4.3, 0)));
    }

    // 7. Spring: free between 1 and 2 m, a spring beyond.
    {
      const o = rig(6);
      const anchor = box('springAnchor', new Vector3(0.4, 0.4, 0.4), o.add(new Vector3(0, 5, 0)), 0, STATIC);
      const weight = box('springWeight', new Vector3(0.6, 0.6, 0.6), o.add(new Vector3(0, 4, 0)), 1, new Color3(0.9, 0.5, 0.6));
      join(anchor, weight, new SpringConstraint(Vector3.Zero(), Vector3.Zero(), Vector3.Up(), Vector3.Up(), 1, 2, 30, 0.3, scene));
      kickable.push({ agg: weight.agg, impulse: new Vector3(0, 6, 0) });
      label('Spring, 1–2 m', o.add(new Vector3(0, 6, 0)));
    }

    // 8. Six-DOF: a puck at a fixed height that slides inside a 2 m square and spins freely.
    {
      const o = rig(7);
      const base = box('puckBase', new Vector3(2.4, 0.2, 2.4), o.add(new Vector3(0, 0.1, 0)), 0, STATIC);
      const puck = box('puck', new Vector3(0.7, 0.25, 0.7), o.add(new Vector3(0, 0.5, 0)), 1, new Color3(0.2, 0.6, 0.6));
      join(base, puck, new Physics6DoFConstraint(
        { pivotA: new Vector3(0, 0.4, 0), pivotB: Vector3.Zero(), axisA: Vector3.Right(), axisB: Vector3.Right(), perpAxisA: Vector3.Up(), perpAxisB: Vector3.Up() },
        [
          { axis: Axis.LINEAR_X, minLimit: -0.85, maxLimit: 0.85 },
          { axis: Axis.LINEAR_Y, minLimit: 0, maxLimit: 0 },
          { axis: Axis.LINEAR_Z, minLimit: -0.85, maxLimit: 0.85 },
          { axis: Axis.ANGULAR_X, minLimit: 0, maxLimit: 0 },
          { axis: Axis.ANGULAR_Z, minLimit: 0, maxLimit: 0 },
          // ANGULAR_Y (turning about the vertical) is not listed, so it is free.
        ],
        scene,
      ));
      puck.agg.body.setAngularVelocity(new Vector3(0, 4, 0));
      kickable.push({ agg: puck.agg, impulse: new Vector3(2.5, 0, 1.5) });
      label('6-DOF puck', o.add(new Vector3(0, 2, 0)));
    }

    // 9. A plank bridge of ball-and-socket joints, hanging with some slack.
    //    Neighbouring planks overlap a little, so turning joint contacts on
    //    makes the bridge stiff and jumpy.
    {
      const o = rig(8);
      const PLANKS = 6;
      const W = 0.5;
      const HALF_SPAN = 1.3; // the chain is 3 m long, so it sags
      const sag = Math.acos(HALF_SPAN / (W * PLANKS / 2));
      const deckY = 2.9;
      const left = box('bridgeLeft', new Vector3(0.3, 3, 1.2), o.add(new Vector3(-HALF_SPAN - 0.15, 1.5, 0)), 0, STATIC);
      const right = box('bridgeRight', new Vector3(0.3, 3, 1.2), o.add(new Vector3(HALF_SPAN + 0.15, 1.5, 0)), 0, STATIC);
      let prev = left;
      let prevPivot = new Vector3(0.15, deckY - 1.5, 0);
      let joint = o.add(new Vector3(-HALF_SPAN, deckY, 0)); // where the last plank ended
      for (let i = 0; i < PLANKS; i++) {
        const angle = i < PLANKS / 2 ? -sag : sag; // down to the middle, then up
        const dir = new Vector3(Math.cos(angle), Math.sin(angle), 0);
        const plank = box(
          `bridgePlank${i}`, new Vector3(W + 0.06, 0.08, 1), joint.add(dir.scale(W / 2)), 0.5, new Color3(0.6, 0.45, 0.3),
          Quaternion.RotationAxis(Vector3.Forward(), angle),
        );
        join(prev, plank, new BallAndSocketConstraint(prevPivot, new Vector3(-W / 2, 0, 0), Vector3.Up(), Vector3.Up(), scene));
        prev = plank;
        prevPivot = new Vector3(W / 2, 0, 0);
        joint = joint.add(dir.scale(W));
        if (i === 2) kickable.push({ agg: plank.agg, impulse: new Vector3(0, 2, 0) });
      }
      join(prev, right, new BallAndSocketConstraint(prevPivot, new Vector3(-0.15, deckY - 1.5, 0), Vector3.Up(), Vector3.Up(), scene));
      label('Ball-joint bridge', o.add(new Vector3(0, 4, 0)));
    }

    // Motors: the door swings into its stops, the slider runs end to end and
    // turns, the lift goes between two floors. Each reverses every few seconds.
    let motorsOn = false;
    let direction = 1;
    let sinceFlip = 0;
    const driveMotors = () => {
      const p: IPhysicsEnginePluginV2 = enginePlugin;
      if (!motorsOn) {
        for (const [c, axis] of [[door, Axis.ANGULAR_X], [slider, Axis.LINEAR_X], [slider, Axis.ANGULAR_X], [lift, Axis.LINEAR_X]] as const) {
          p.setAxisMotorType(c, axis, MotorType.NONE);
        }
        return;
      }
      p.setAxisMotorType(door, Axis.ANGULAR_X, MotorType.VELOCITY);
      p.setAxisMotorTarget(door, Axis.ANGULAR_X, 1.5 * direction);
      p.setAxisMotorMaxForce(door, Axis.ANGULAR_X, 30);

      p.setAxisMotorType(slider, Axis.LINEAR_X, MotorType.VELOCITY);
      p.setAxisMotorTarget(slider, Axis.LINEAR_X, direction);
      p.setAxisMotorMaxForce(slider, Axis.LINEAR_X, 50);
      p.setAxisMotorType(slider, Axis.ANGULAR_X, MotorType.VELOCITY);
      p.setAxisMotorTarget(slider, Axis.ANGULAR_X, 3);
      p.setAxisMotorMaxForce(slider, Axis.ANGULAR_X, 5);

      p.setAxisMotorType(lift, Axis.LINEAR_X, MotorType.POSITION);
      p.setAxisMotorTarget(lift, Axis.LINEAR_X, direction > 0 ? 3 : 1);
      p.setAxisMotorMaxForce(lift, Axis.LINEAR_X, 100);
    };
    const setMotors = (on: boolean) => {
      motorsOn = on;
      direction = 1;
      sinceFlip = 0;
      driveMotors();
    };
    setMotors(true);

    let jointsOn = true;
    let contactsOn = false;

    return {
      controls: [
        { label: () => `Motors: ${motorsOn ? 'ON' : 'OFF'}`, color: '#e91e63', title: 'Door, slider and lift motors', onClick: () => setMotors(!motorsOn) },
        {
          label: () => `Joints: ${jointsOn ? 'ON' : 'OFF'}`, color: '#795548', title: 'Enable or disable every joint in the gallery',
          onClick: () => {
            jointsOn = !jointsOn;
            for (const c of constraints) enginePlugin.setEnabled(c, jointsOn);
          },
        },
        {
          label: () => `Joint contacts: ${contactsOn ? 'ON' : 'OFF'}`, color: '#607d8b', title: 'Let jointed bodies collide with each other (off by default, as in Havok)',
          onClick: () => {
            contactsOn = !contactsOn;
            for (const c of constraints) enginePlugin.setCollisionsEnabled(c, contactsOn);
          },
        },
        {
          label: () => 'Kick', color: '#ff9800', title: 'Push every moving part',
          onClick: () => {
            for (const { agg, impulse } of kickable) agg.body.applyImpulse(impulse, agg.transformNode.getAbsolutePosition());
          },
        },
      ],
      update(dt) {
        if (!motorsOn) return;
        sinceFlip += dt;
        if (sinceFlip < MOTOR_FLIP_SECONDS) return;
        sinceFlip = 0;
        direction = -direction;
        driveMotors();
      },
      dispose() {
        for (const c of constraints) c.dispose();
        for (const { agg, mesh } of parts) {
          agg.dispose();
          mesh.dispose();
          protectedNames.delete(mesh.name);
        }
        for (const l of labels) {
          l.material?.dispose(true, true);
          l.dispose();
        }
      },
    };
  },
};

/** A text sign facing the default camera. Returns null where there is no canvas to draw on (tests). */
function makeLabel(scene: Scene, text: string, at: Vector3): Mesh | null {
  try {
    const texture = new DynamicTexture(`cg_label_${text}`, { width: 512, height: 96 }, scene, true);
    texture.hasAlpha = true;
    texture.drawText(text, null, 64, 'bold 44px sans-serif', 'white', 'transparent', true);
    const mat = new StandardMaterial(`cg_labelMat_${text}`, scene);
    mat.diffuseTexture = texture;
    mat.emissiveColor = Color3.White();
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    const plane = MeshBuilder.CreatePlane(`cg_label_${text}`, { width: 2.8, height: 0.525 }, scene);
    plane.material = mat;
    plane.position.copyFrom(at);
    plane.isPickable = false;
    plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
    return plane;
  } catch {
    return null;
  }
}
