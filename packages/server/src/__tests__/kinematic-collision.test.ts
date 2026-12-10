import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { PhysicsWorld } from '../physics-world/index.js';
import type { BodyDescriptor } from '@rapierphysicsplugin/shared';
import { FIXED_TIMESTEP } from '@rapierphysicsplugin/shared';
import type { Logger } from '../logger.js';

/**
 * Diagnostic test: Compare kinematic-push impulses vs character-controller impulses.
 *
 * Test A: Kinematic body pushes a dynamic box via setNextKinematicTranslation
 *         (this is what the server does in networked mode).
 * Test B: Character controller with setApplyImpulsesToDynamicBodies(true)
 *         moves the same distance per step (this is what local mode does).
 *
 * If they produce different results, the issue is architectural (H4).
 * If they produce the same results, the issue is timing (H1/H2).
 */
describe('Kinematic Collision: Server vs Local Mode Comparison', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });

  const CAPSULE_HALF_HEIGHT = 0.5;
  const CAPSULE_RADIUS = 0.3;
  const SPEED = 5; // units/second
  const STEP_DISPLACEMENT = SPEED * FIXED_TIMESTEP; // distance per frame
  const NUM_FRAMES = 10;

  function makeDynamicBox(id: string, position: { x: number; y: number; z: number }): BodyDescriptor {
    return {
      id,
      shape: { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } },
      motionType: 'dynamic',
      position,
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      mass: 1.0,
    };
  }

  function makeKinematicCapsule(id: string, position: { x: number; y: number; z: number }): BodyDescriptor {
    return {
      id,
      shape: { type: 'capsule', params: { halfHeight: CAPSULE_HALF_HEIGHT, radius: CAPSULE_RADIUS } },
      motionType: 'kinematic',
      position,
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    };
  }

  function makeGround(): BodyDescriptor {
    return {
      id: 'ground',
      shape: { type: 'box', params: { halfExtents: { x: 50, y: 0.5, z: 50 } } },
      motionType: 'static',
      position: { x: 0, y: -0.5, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    };
  }

  describe('Test A: Kinematic body pushing dynamic box (server-side approach)', () => {
    let world: PhysicsWorld;

    beforeEach(() => {
      world = new PhysicsWorld(RAPIER);
    });

    afterEach(() => {
      world.destroy();
    });

    it('should generate impulse when kinematic capsule moves into dynamic box', () => {
      // Place capsule at x=-2, box at x=0. Capsule moves in +x direction.
      // The capsule outer edge is at x = -2 + CAPSULE_RADIUS = -1.7
      // The box near edge is at x = 0 - 0.5 = -0.5
      // Gap = -0.5 - (-1.7) = 1.2 units
      // At SPEED=5 u/s, contact in ~1.2/5 = 0.24s = ~14 frames
      world.addBody(makeGround());
      world.addBody(makeKinematicCapsule('capsule', { x: -2, y: 1, z: 0 }));
      world.addBody(makeDynamicBox('box', { x: 0, y: 0.5, z: 0 }));

      let capsuleX = -2;
      const boxVelocities: number[] = [];

      for (let i = 0; i < 30; i++) {
        capsuleX += STEP_DISPLACEMENT;
        world.setBodyPosition('capsule', { x: capsuleX, y: 1, z: 0 });
        world.step();

        const boxState = world.getBodyState('box');
        if (boxState) {
          boxVelocities.push(boxState.linVel.x);
        }
      }

      // The box should have gained some positive x velocity from being pushed
      const maxBoxVel = Math.max(...boxVelocities);
      console.log('[Test A] Kinematic push results:');
      console.log(`  Max box x-velocity: ${maxBoxVel.toFixed(4)}`);
      console.log(`  Final box x-velocity: ${boxVelocities[boxVelocities.length - 1]?.toFixed(4)}`);
      console.log(`  Box velocities per frame: ${boxVelocities.map(v => v.toFixed(3)).join(', ')}`);

      expect(maxBoxVel).toBeGreaterThan(0);
    });

    it('should measure impulse with consistent per-frame motion', () => {
      // Start closer — capsule and box nearly touching
      const startX = -(CAPSULE_RADIUS + 0.5 + 0.1); // small 0.1 gap
      world.addBody(makeGround());
      world.addBody(makeKinematicCapsule('capsule', { x: startX, y: 1, z: 0 }));
      world.addBody(makeDynamicBox('box', { x: 0, y: 0.5, z: 0 }));

      let capsuleX = startX;
      const boxVelocities: number[] = [];
      const collisionEvents: string[] = [];

      for (let i = 0; i < NUM_FRAMES; i++) {
        capsuleX += STEP_DISPLACEMENT;
        world.setBodyPosition('capsule', { x: capsuleX, y: 1, z: 0 });
        const events = world.step();

        const boxState = world.getBodyState('box');
        if (boxState) {
          boxVelocities.push(boxState.linVel.x);
        }

        for (const e of events) {
          if (e.bodyIdA === 'capsule' || e.bodyIdB === 'capsule') {
            collisionEvents.push(`frame=${i} type=${e.type} impulse=${e.impulse.toFixed(4)}`);
          }
        }
      }

      console.log('[Test A - Close Start] Kinematic push results:');
      console.log(`  Box velocities: ${boxVelocities.map(v => v.toFixed(4)).join(', ')}`);
      console.log(`  Collision events: ${collisionEvents.join(' | ')}`);
    });
  });

  describe('Test B: Character controller pushing dynamic box (local-mode approach)', () => {
    let world: RAPIER.World;

    beforeEach(() => {
      world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
      world.timestep = FIXED_TIMESTEP;
    });

    afterEach(() => {
      world.free();
    });

    it('should generate impulse when character controller moves into dynamic box', () => {
      // Ground
      const groundBody = world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0),
      );
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(50, 0.5, 50),
        groundBody,
      );

      // Kinematic capsule (character body)
      const startX = -(CAPSULE_RADIUS + 0.5 + 0.1);
      const charBody = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(startX, 1, 0),
      );
      const charCollider = world.createCollider(
        RAPIER.ColliderDesc.capsule(CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS),
        charBody,
      );

      // Dynamic box
      const boxBody = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0.5, 0),
      );
      const boxColliderDesc = RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5);
      boxColliderDesc.setMass(1.0);
      world.createCollider(boxColliderDesc, boxBody);

      // Character controller
      const controller = world.createCharacterController(0.02);
      controller.setUp(new RAPIER.Vector3(0, 1, 0));
      controller.setApplyImpulsesToDynamicBodies(true);

      let capsuleX = startX;
      const boxVelocities: number[] = [];

      for (let i = 0; i < NUM_FRAMES; i++) {
        // Compute movement
        const displacement = new RAPIER.Vector3(STEP_DISPLACEMENT, 0, 0);
        controller.computeColliderMovement(charCollider, displacement);
        const movement = controller.computedMovement();

        capsuleX += movement.x;
        charBody.setNextKinematicTranslation(new RAPIER.Vector3(capsuleX, 1, 0));

        world.step();

        const lv = boxBody.linvel();
        boxVelocities.push(lv.x);
      }

      console.log('[Test B] Character controller results:');
      console.log(`  Box velocities: ${boxVelocities.map(v => v.toFixed(4)).join(', ')}`);

      const maxBoxVel = Math.max(...boxVelocities);
      console.log(`  Max box x-velocity: ${maxBoxVel.toFixed(4)}`);
    });
  });

  describe('Test C: Side-by-side comparison', () => {
    it('should compare kinematic-push vs character-controller impulse strength', () => {
      // --- Kinematic push (server mode) ---
      const serverWorld = new PhysicsWorld(RAPIER);
      const startX = -(CAPSULE_RADIUS + 0.5 + 0.1);

      serverWorld.addBody(makeGround());
      serverWorld.addBody(makeKinematicCapsule('capsule', { x: startX, y: 1, z: 0 }));
      serverWorld.addBody(makeDynamicBox('box', { x: 0, y: 0.5, z: 0 }));

      let serverCapsuleX = startX;
      const serverBoxVels: number[] = [];

      for (let i = 0; i < NUM_FRAMES; i++) {
        serverCapsuleX += STEP_DISPLACEMENT;
        serverWorld.setBodyPosition('capsule', { x: serverCapsuleX, y: 1, z: 0 });
        serverWorld.step();
        const s = serverWorld.getBodyState('box');
        if (s) serverBoxVels.push(s.linVel.x);
      }

      // --- Character controller (local mode) ---
      const localWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
      localWorld.timestep = FIXED_TIMESTEP;

      const groundBody = localWorld.createRigidBody(
        RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0),
      );
      localWorld.createCollider(RAPIER.ColliderDesc.cuboid(50, 0.5, 50), groundBody);

      const charBody = localWorld.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(startX, 1, 0),
      );
      const charCollider = localWorld.createCollider(
        RAPIER.ColliderDesc.capsule(CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS),
        charBody,
      );

      const boxBody = localWorld.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0.5, 0),
      );
      const boxColDesc = RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5);
      boxColDesc.setMass(1.0);
      localWorld.createCollider(boxColDesc, boxBody);

      const controller = localWorld.createCharacterController(0.02);
      controller.setUp(new RAPIER.Vector3(0, 1, 0));
      controller.setApplyImpulsesToDynamicBodies(true);

      let localCapsuleX = startX;
      const localBoxVels: number[] = [];

      for (let i = 0; i < NUM_FRAMES; i++) {
        controller.computeColliderMovement(
          charCollider,
          new RAPIER.Vector3(STEP_DISPLACEMENT, 0, 0),
        );
        const m = controller.computedMovement();
        localCapsuleX += m.x;
        charBody.setNextKinematicTranslation(new RAPIER.Vector3(localCapsuleX, 1, 0));
        localWorld.step();
        const lv = boxBody.linvel();
        localBoxVels.push(lv.x);
      }

      // --- Results ---
      const serverMax = Math.max(...serverBoxVels);
      const localMax = Math.max(...localBoxVels);
      const ratio = serverMax > 0 ? localMax / serverMax : Infinity;

      console.log('=== Side-by-side comparison ===');
      console.log(`  Server (kinematic push) max box vel: ${serverMax.toFixed(4)}`);
      console.log(`  Local (char controller) max box vel: ${localMax.toFixed(4)}`);
      console.log(`  Ratio (local/server): ${ratio.toFixed(2)}x`);
      console.log(`  Server vels: ${serverBoxVels.map(v => v.toFixed(4)).join(', ')}`);
      console.log(`  Local vels:  ${localBoxVels.map(v => v.toFixed(4)).join(', ')}`);

      if (ratio > 2) {
        console.log('  >>> CONCLUSION: Character controller produces significantly stronger impulses.');
        console.log('  >>> This confirms H4: architectural difference between kinematic push and character controller.');
      } else if (ratio > 1.2) {
        console.log('  >>> CONCLUSION: Moderate difference — may be a combination of timing + architectural factors.');
      } else {
        console.log('  >>> CONCLUSION: Similar impulse strength — the issue is likely timing (H1/H2), not architectural.');
      }

      serverWorld.destroy();
      localWorld.free();

      // Both should produce some impulse (test sanity check)
      expect(serverMax).toBeGreaterThan(0);
    });
  });

  describe('Test E: Server-side character controller produces smooth impulses', () => {
    let world: PhysicsWorld;

    beforeEach(() => {
      world = new PhysicsWorld(RAPIER);
    });

    afterEach(() => {
      world.destroy();
    });

    it('should produce smooth impulses similar to local character controller (Test B)', () => {
      const startX = -(CAPSULE_RADIUS + 0.5 + 0.1);

      world.addBody(makeGround());
      world.addBody({
        ...makeKinematicCapsule('capsule', { x: startX, y: 1, z: 0 }),
        characterController: {
          keepDistance: 0.02,
          characterMass: 1,
        },
      });
      world.addBody(makeDynamicBox('box', { x: 0, y: 0.5, z: 0 }));

      let capsuleX = startX;
      const boxVelocities: number[] = [];

      for (let i = 0; i < NUM_FRAMES; i++) {
        capsuleX += STEP_DISPLACEMENT;
        world.setBodyPosition('capsule', { x: capsuleX, y: 1, z: 0 });
        world.step();

        const boxState = world.getBodyState('box');
        if (boxState) {
          boxVelocities.push(boxState.linVel.x);
        }
      }

      const maxBoxVel = Math.max(...boxVelocities);
      console.log('[Test E] Server-side character controller results:');
      console.log(`  Box velocities: ${boxVelocities.map(v => v.toFixed(4)).join(', ')}`);
      console.log(`  Max box x-velocity: ${maxBoxVel.toFixed(4)}`);

      // Should produce positive impulse (box gets pushed)
      expect(maxBoxVel).toBeGreaterThan(0);

      // Should produce smoother impulses than raw kinematic push (Test A).
      // Test A typically produces max vel ~5.09, Test B (local CC) ~2.99.
      // Server-side CC should be closer to Test B's range.
      expect(maxBoxVel).toBeLessThan(4.0);
    });
  });

  describe('Test D: Effect of skipped frames on kinematic impulse', () => {
    let world: PhysicsWorld;

    beforeEach(() => {
      world = new PhysicsWorld(RAPIER);
    });

    afterEach(() => {
      world.destroy();
    });

    it('should compare continuous vs intermittent position updates', () => {
      const startX = -(CAPSULE_RADIUS + 0.5 + 0.1);

      // --- Continuous updates (every frame) ---
      world.addBody(makeGround());
      world.addBody(makeKinematicCapsule('capsule', { x: startX, y: 1, z: 0 }));
      world.addBody(makeDynamicBox('box', { x: 0, y: 0.5, z: 0 }));

      let capsuleX = startX;
      const continuousVels: number[] = [];

      for (let i = 0; i < 20; i++) {
        capsuleX += STEP_DISPLACEMENT;
        world.setBodyPosition('capsule', { x: capsuleX, y: 1, z: 0 });
        world.step();
        const s = world.getBodyState('box');
        if (s) continuousVels.push(s.linVel.x);
      }

      world.destroy();

      // --- Intermittent updates (every other frame, simulating H1) ---
      world = new PhysicsWorld(RAPIER);
      world.addBody(makeGround());
      world.addBody(makeKinematicCapsule('capsule2', { x: startX, y: 1, z: 0 }));
      world.addBody(makeDynamicBox('box2', { x: 0, y: 0.5, z: 0 }));

      capsuleX = startX;
      const intermittentVels: number[] = [];

      for (let i = 0; i < 20; i++) {
        // Only update position every other frame (simulates network jitter / missed ticks)
        if (i % 2 === 0) {
          capsuleX += STEP_DISPLACEMENT * 2; // double displacement to cover same ground
          world.setBodyPosition('capsule2', { x: capsuleX, y: 1, z: 0 });
        }
        // No setBodyPosition on odd frames — kinematic body stays put → zero inferred velocity
        world.step();
        const s = world.getBodyState('box2');
        if (s) intermittentVels.push(s.linVel.x);
      }

      const contMax = Math.max(...continuousVels);
      const intermMax = Math.max(...intermittentVels);

      console.log('=== Continuous vs Intermittent position updates ===');
      console.log(`  Continuous max box vel: ${contMax.toFixed(4)}`);
      console.log(`  Intermittent max box vel: ${intermMax.toFixed(4)}`);
      console.log(`  Ratio (continuous/intermittent): ${(contMax / (intermMax || 0.0001)).toFixed(2)}x`);
      console.log(`  Continuous vels:   ${continuousVels.map(v => v.toFixed(4)).join(', ')}`);
      console.log(`  Intermittent vels: ${intermittentVels.map(v => v.toFixed(4)).join(', ')}`);

      if (contMax > intermMax * 1.5) {
        console.log('  >>> CONCLUSION: Skipped frames significantly reduce impulse strength.');
        console.log('  >>> This confirms H1: zero-velocity frames weaken the average collision force.');
      }
    });
  });
  describe('Test F: Server-side character controller snaps when far behind', () => {
    let world: PhysicsWorld;

    beforeEach(() => {
      world = new PhysicsWorld(RAPIER);
    });

    afterEach(() => {
      world.destroy();
    });

    const startX = -(CAPSULE_RADIUS + 0.5 + 0.1);

    function setup(snapDistance?: number) {
      world.addBody(makeGround());
      world.addBody({
        ...makeKinematicCapsule('capsule', { x: startX, y: 1, z: 0 }),
        characterController: { keepDistance: 0.02, characterMass: 1, ...(snapDistance !== undefined ? { snapDistance } : {}) },
      });
    }

    it('teleports to the reported position when the gap exceeds the default 0.5 m', () => {
      setup();
      world.setBodyPosition('capsule', { x: startX + 2, y: 1, z: 0 });
      world.step();
      expect(world.getBodyState('capsule')!.position.x).toBeCloseTo(startX + 2, 4);
    });

    it('moves by the per-step delta when the gap is within snapDistance', () => {
      setup();
      world.setBodyPosition('capsule', { x: startX + 0.2, y: 1, z: 0 });
      world.step();
      expect(world.getBodyState('capsule')!.position.x).toBeCloseTo(startX + 0.2, 2);
    });

    it('honours a custom snapDistance', () => {
      // With a 5 m threshold a 3.9 m jump is not a snap: the controller sweeps
      // the capsule and the box in the way stops it short of the target.
      setup(5);
      world.addBody(makeDynamicBox('box', { x: 0, y: 0.5, z: 0 }));
      world.setBodyPosition('capsule', { x: 3, y: 1, z: 0 });
      world.step();
      expect(world.getBodyState('capsule')!.position.x).toBeLessThan(0);
    });

    it('does not shove a dynamic box when snapping past it', () => {
      setup();
      world.addBody(makeDynamicBox('box', { x: 0, y: 0.5, z: 0 }));
      // Jump well past the box in one report.
      world.setBodyPosition('capsule', { x: 3, y: 1, z: 0 });
      world.step();
      expect(Math.abs(world.getBodyState('box')!.linVel.x)).toBeLessThan(0.5);
    });
  });

  describe('Test G: Character controller sees bodies added in the same tick', () => {
    const startX = -(CAPSULE_RADIUS + 0.5 + 0.1); // -0.9: box face at -0.5, contact at -0.8

    function debugMessages() {
      const msgs: string[] = [];
      const rec = (obj: unknown, msg?: string) => { msgs.push(typeof obj === 'string' ? obj : msg ?? ''); };
      const logger: Logger = {
        trace: () => {}, debug: rec, info: () => {}, warn: () => {}, error: () => {},
        isLevelEnabled: (l: string) => l === 'debug',
      };
      return { logger, msgs };
    }

    function setupWithSteppedCharacter(logger?: Logger) {
      const world = new PhysicsWorld(RAPIER, undefined, logger);
      world.addBody(makeGround());
      world.addBody({
        ...makeKinematicCapsule('capsule', { x: startX, y: 1, z: 0 }),
        characterController: { keepDistance: 0.02, characterMass: 1 },
      });
      world.step(); // the character and ground are now in the broad phase
      return world;
    }

    it('stops at a box added this tick instead of passing into it', () => {
      const world = setupWithSteppedCharacter();
      world.addBody(makeDynamicBox('box', { x: 0, y: 0.5, z: 0 }));
      // 0.4 m move: under the 0.5 m snap distance, and far enough to overlap the box.
      world.setBodyPosition('capsule', { x: startX + 0.4, y: 1, z: 0 });
      world.step();

      const capsuleX = world.getBodyState('capsule')!.position.x;
      expect(capsuleX).toBeLessThan(-0.75); // stopped at the box face (contact at -0.8)
      expect(Math.abs(world.getBodyState('box')!.linVel.x)).toBeLessThan(0.5); // not shoved
      world.destroy();
    });

    it('does not stop for a sensor added this tick', () => {
      const world = setupWithSteppedCharacter();
      world.addBody({ ...makeDynamicBox('trigger', { x: 0, y: 0.5, z: 0 }), motionType: 'static', isTrigger: true });
      world.setBodyPosition('capsule', { x: startX + 0.4, y: 1, z: 0 });
      world.step();
      expect(world.getBodyState('capsule')!.position.x).toBeCloseTo(startX + 0.4, 2);
      world.destroy();
    });

    it('does not stop for a new body that is not in the way', () => {
      const world = setupWithSteppedCharacter();
      world.addBody(makeDynamicBox('far', { x: 0, y: 0.5, z: 5 }));
      world.setBodyPosition('capsule', { x: startX + 0.4, y: 1, z: 0 });
      world.step();
      expect(world.getBodyState('capsule')!.position.x).toBeCloseTo(startX + 0.4, 2);
      world.destroy();
    });

    it('only runs the extra check on the tick after a body is added', () => {
      const { logger, msgs } = debugMessages();
      const world = setupWithSteppedCharacter(logger);
      world.addBody(makeDynamicBox('box', { x: 0, y: 0.5, z: 0 }));
      world.setBodyPosition('capsule', { x: startX + 0.4, y: 1, z: 0 });
      world.step();
      const clampsAfterAdd = msgs.filter((m) => m === 'character movement clamped by new collider').length;
      expect(clampsAfterAdd).toBe(1);

      // Next ticks: the box is in the broad phase, the controller handles it, no extra check.
      let x = world.getBodyState('capsule')!.position.x;
      for (let i = 0; i < 5; i++) {
        x += STEP_DISPLACEMENT;
        world.setBodyPosition('capsule', { x, y: 1, z: 0 });
        world.step();
      }
      expect(msgs.filter((m) => m === 'character movement clamped by new collider').length).toBe(1);
      world.destroy();
    });
  });
});
