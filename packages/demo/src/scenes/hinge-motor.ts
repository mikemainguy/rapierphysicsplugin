import {
  MeshBuilder, Color3, Vector3, PhysicsAggregate, PhysicsShapeType, HingeConstraint,
  PhysicsConstraintAxis, PhysicsConstraintMotorType,
} from '@babylonjs/core';
import { standardMaterial } from '../util.js';
import { ALL_MODES } from './types.js';
import type { DemoScene } from './types.js';

const MOTOR_SPEED = 3; // rad/s
const MOTOR_MAX_FORCE = 500;

/** An arm on a hinge, driven by a velocity motor, with a Motor on/off button. */
export const hingeMotorScene: DemoScene = {
  id: 'hinge-motor',
  modes: ALL_MODES,
  serverBodyId: 'hingePost',
  create({ scene, enginePlugin, protectedNames }) {
    const postMesh = MeshBuilder.CreateBox('hingePost', { width: 0.5, height: 4, depth: 0.5 }, scene);
    postMesh.material = standardMaterial('hingePostMat', scene, new Color3(0.3, 0.8, 0.3));
    postMesh.position.set(-5, 3, 0);
    const postAgg = new PhysicsAggregate(postMesh, PhysicsShapeType.BOX, { mass: 0, friction: 0.8, restitution: 0.3 }, scene);

    const armMesh = MeshBuilder.CreateBox('hingeArm', { width: 3, height: 0.4, depth: 0.4 }, scene);
    armMesh.material = standardMaterial('hingeArmMat', scene, new Color3(1, 0.6, 0.1));
    armMesh.position.set(-3.25, 6, 0);
    const armAgg = new PhysicsAggregate(armMesh, PhysicsShapeType.BOX, { mass: 2, friction: 0.5, restitution: 0.3 }, scene);

    const hinge = new HingeConstraint(
      new Vector3(0, 3, 0),
      new Vector3(-1.5, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 1, 0),
      scene,
    );
    postAgg.body.addConstraint(armAgg.body, hinge);
    protectedNames.add('hingePost').add('hingeArm');

    // Through IPhysicsEnginePluginV2, so it works in every mode.
    const axis = PhysicsConstraintAxis.ANGULAR_X;
    let motorOn = false;
    const setMotor = (on: boolean) => {
      if (on) {
        enginePlugin.setAxisMotorType(hinge, axis, PhysicsConstraintMotorType.VELOCITY);
        enginePlugin.setAxisMotorTarget(hinge, axis, MOTOR_SPEED);
        enginePlugin.setAxisMotorMaxForce(hinge, axis, MOTOR_MAX_FORCE);
      } else {
        enginePlugin.setAxisMotorType(hinge, axis, PhysicsConstraintMotorType.NONE);
      }
      motorOn = on;
    };
    enginePlugin.setAxisFriction(hinge, axis, 10);
    setMotor(true);

    return {
      controls: [{
        label: () => `Motor: ${motorOn ? 'ON' : 'OFF'}`,
        color: '#e91e63',
        onClick: () => setMotor(!motorOn),
      }],
      dispose() {
        hinge.dispose();
        postAgg.dispose();
        postMesh.dispose();
        armAgg.dispose();
        armMesh.dispose();
      },
    };
  },
};
