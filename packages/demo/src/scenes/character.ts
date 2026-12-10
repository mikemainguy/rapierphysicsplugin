import { MeshBuilder, Color3, Vector3 } from '@babylonjs/core';
import { RapierCharacterController, CharacterSupportedState } from '@rapierphysicsplugin/client';
import { GRAVITY } from '../context.js';
import { standardMaterial } from '../util.js';
import { RAPIER_MODES } from './types.js';
import type { DemoScene } from './types.js';

const SPEED = 5;
const JUMP_SPEED = 5;

/** A capsule character (Rapier's character controller): WASD to walk, Space to jump; the camera follows. */
export const characterScene: DemoScene = {
  id: 'character',
  modes: RAPIER_MODES,
  toggle: { label: 'Character', color: '#009688' },
  onLocalReset: 'off',
  onServerReset: 'keep',
  create({ scene, camera, rapier, keysDown, protectedNames }) {
    const mat = standardMaterial('charMat', scene, new Color3(0.7, 0.85, 1));
    const mesh = MeshBuilder.CreateCapsule('character', { height: 1.6, radius: 0.3 }, scene);
    mesh.material = mat;
    mesh.position.set(0, 3, 0);
    protectedNames.add('character');

    const controller = new RapierCharacterController(new Vector3(0, 3, 0), { capsuleHeight: 1, capsuleRadius: 0.3 }, rapier as any);
    controller.enableAutostep(0.4, 0.2, true);
    controller.enableSnapToGround(0.3);
    controller.characterStrength = true;
    controller.characterMass = 70;

    return {
      update(dt) {
        const forward = camera.getTarget().subtract(camera.position);
        forward.y = 0;
        forward.normalize();
        const right = Vector3.Cross(Vector3.Up(), forward).normalize();

        const move = Vector3.Zero();
        if (keysDown.has('KeyW')) move.addInPlace(forward);
        if (keysDown.has('KeyS')) move.subtractInPlace(forward);
        if (keysDown.has('KeyA')) move.subtractInPlace(right);
        if (keysDown.has('KeyD')) move.addInPlace(right);
        if (move.lengthSquared() > 0) move.normalize();
        move.scaleInPlace(SPEED);

        const support = controller.checkSupport(dt, GRAVITY);
        const velocity = controller.getVelocity();
        if (keysDown.has('Space') && support.supportedState === CharacterSupportedState.SUPPORTED) velocity.y = JUMP_SPEED;
        velocity.x = move.x;
        velocity.z = move.z;
        controller.setVelocity(velocity);
        controller.integrate(dt, support, GRAVITY);

        const pos = controller.getPosition();
        mesh.position.copyFrom(pos);
        camera.target.copyFrom(pos);
      },
      dispose() {
        controller.dispose();
        mesh.dispose();
        mat.dispose();
        protectedNames.delete('character');
      },
    };
  },
};
