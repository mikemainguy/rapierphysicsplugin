import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { PhysicsWorld } from '../physics-world/index.js';
import { InputBuffer } from '../input-buffer.js';
import type { BodyDescriptor, ClientInput } from '@rapierphysicsplugin/shared';
import { FIXED_TIMESTEP } from '@rapierphysicsplugin/shared';

/**
 * Diagnostic test: Simulate the full server-side pipeline with InputBuffer
 * to measure timing gaps and their effect on collision impulses.
 *
 * This test simulates:
 * 1. Client sending setPosition actions through InputBuffer at various rates
 * 2. Server consuming them tick-by-tick
 * 3. Measuring how many ticks get 0, 1, or 2+ position updates
 * 4. Comparing the resulting box velocity to a "perfect" baseline
 */
describe('Character Position Timing Pipeline', () => {
  let world: PhysicsWorld;

  const CAPSULE_HALF_HEIGHT = 0.5;
  const CAPSULE_RADIUS = 0.3;
  const SPEED = 5;
  const STEP_DISPLACEMENT = SPEED * FIXED_TIMESTEP;

  beforeAll(async () => {
    await RAPIER.init();
  });

  beforeEach(() => {
    world = new PhysicsWorld(RAPIER);
  });

  afterEach(() => {
    world.destroy();
  });

  function makeGround(): BodyDescriptor {
    return {
      id: 'ground',
      shape: { type: 'box', params: { halfExtents: { x: 50, y: 0.5, z: 50 } } },
      motionType: 'static',
      position: { x: 0, y: -0.5, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    };
  }

  it('should measure timing gaps with InputBuffer-mediated position updates', () => {
    const startX = -(CAPSULE_RADIUS + 0.5 + 0.1);
    const totalTicks = 30;

    world.addBody(makeGround());
    world.addBody({
      id: 'capsule',
      shape: { type: 'capsule', params: { halfHeight: CAPSULE_HALF_HEIGHT, radius: CAPSULE_RADIUS } },
      motionType: 'kinematic',
      position: { x: startX, y: 1, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    });
    world.addBody({
      id: 'box',
      shape: { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } },
      motionType: 'dynamic',
      position: { x: 0, y: 0.5, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      mass: 1.0,
    });

    const inputBuffer = new InputBuffer();

    // Simulate client sending inputs with jitter:
    // - Most ticks get 1 input
    // - Some ticks get 0 (network delay)
    // - Some ticks get 2 (burst after delay)
    let capsuleX = startX;
    const inputSchedule: number[] = []; // which tick each input lands on

    for (let i = 0; i < totalTicks; i++) {
      capsuleX += STEP_DISPLACEMENT;

      // Simulate jitter: 20% chance of skipping this tick, bunching with next
      const jitter = Math.random();
      let targetTick = i;
      if (jitter < 0.2 && i < totalTicks - 1) {
        targetTick = i + 1; // delayed to next tick
      }
      inputSchedule.push(targetTick);

      const input: ClientInput = {
        tick: i,
        sequenceNum: i,
        actions: [{
          type: 'setPosition',
          bodyId: 'capsule',
          data: { position: { x: capsuleX, y: 1, z: 0 } },
        }],
      };
      inputBuffer.addInput(input, targetTick);
    }

    // Process ticks
    const boxVelocities: number[] = [];
    const tickInputCounts: number[] = [];

    for (let tick = 0; tick < totalTicks; tick++) {
      const inputs = inputBuffer.getInputsForTick(tick);
      let setPositionCount = 0;

      for (const input of inputs) {
        for (const action of input.actions) {
          if (action.type === 'setPosition') {
            setPositionCount++;
            world.setBodyPosition(action.bodyId, action.data.position!);
          }
        }
      }

      tickInputCounts.push(setPositionCount);
      world.step();

      const boxState = world.getBodyState('box');
      if (boxState) {
        boxVelocities.push(boxState.linVel.x);
      }
    }

    const zeroTicks = tickInputCounts.filter(c => c === 0).length;
    const oneTicks = tickInputCounts.filter(c => c === 1).length;
    const multiTicks = tickInputCounts.filter(c => c >= 2).length;
    const maxVel = Math.max(...boxVelocities);

    console.log('=== InputBuffer Timing Pipeline ===');
    console.log(`  Total ticks: ${totalTicks}`);
    console.log(`  Ticks with 0 position updates: ${zeroTicks}`);
    console.log(`  Ticks with 1 position update:  ${oneTicks}`);
    console.log(`  Ticks with 2+ position updates: ${multiTicks}`);
    console.log(`  Max box velocity: ${maxVel.toFixed(4)}`);
    console.log(`  Input counts per tick: ${tickInputCounts.join(', ')}`);
  });

  it('should compare perfect vs jittered position updates on box velocity', () => {
    const startX = -(CAPSULE_RADIUS + 0.5 + 0.1);
    const totalTicks = 30;

    // --- Perfect: 1 update per tick ---
    world.addBody(makeGround());
    world.addBody({
      id: 'capsule',
      shape: { type: 'capsule', params: { halfHeight: CAPSULE_HALF_HEIGHT, radius: CAPSULE_RADIUS } },
      motionType: 'kinematic',
      position: { x: startX, y: 1, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    });
    world.addBody({
      id: 'box',
      shape: { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } },
      motionType: 'dynamic',
      position: { x: 0, y: 0.5, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      mass: 1.0,
    });

    let capsuleX = startX;
    const perfectVels: number[] = [];

    for (let i = 0; i < totalTicks; i++) {
      capsuleX += STEP_DISPLACEMENT;
      world.setBodyPosition('capsule', { x: capsuleX, y: 1, z: 0 });
      world.step();
      const s = world.getBodyState('box');
      if (s) perfectVels.push(s.linVel.x);
    }

    world.destroy();

    // --- Jittered: alternating 0 and 2 updates (worst case) ---
    world = new PhysicsWorld(RAPIER);
    world.addBody(makeGround());
    world.addBody({
      id: 'capsule',
      shape: { type: 'capsule', params: { halfHeight: CAPSULE_HALF_HEIGHT, radius: CAPSULE_RADIUS } },
      motionType: 'kinematic',
      position: { x: startX, y: 1, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    });
    world.addBody({
      id: 'box',
      shape: { type: 'box', params: { halfExtents: { x: 0.5, y: 0.5, z: 0.5 } } },
      motionType: 'dynamic',
      position: { x: 0, y: 0.5, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
      mass: 1.0,
    });

    capsuleX = startX;
    const jitteredVels: number[] = [];

    for (let i = 0; i < totalTicks; i++) {
      if (i % 2 === 0) {
        // Even frames: deliver 2 updates (this frame + next frame's worth)
        capsuleX += STEP_DISPLACEMENT;
        world.setBodyPosition('capsule', { x: capsuleX, y: 1, z: 0 });
        capsuleX += STEP_DISPLACEMENT;
        world.setBodyPosition('capsule', { x: capsuleX, y: 1, z: 0 });
      }
      // Odd frames: no update (kinematic body stays at last position → zero velocity)

      world.step();
      const s = world.getBodyState('box');
      if (s) jitteredVels.push(s.linVel.x);
    }

    const perfectMax = Math.max(...perfectVels);
    const jitteredMax = Math.max(...jitteredVels);
    const ratio = perfectMax / (jitteredMax || 0.0001);

    console.log('=== Perfect vs Worst-Case Jitter ===');
    console.log(`  Perfect max box vel:  ${perfectMax.toFixed(4)}`);
    console.log(`  Jittered max box vel: ${jitteredMax.toFixed(4)}`);
    console.log(`  Ratio (perfect/jittered): ${ratio.toFixed(2)}x`);
    console.log(`  Perfect vels:  ${perfectVels.map(v => v.toFixed(4)).join(', ')}`);
    console.log(`  Jittered vels: ${jitteredVels.map(v => v.toFixed(4)).join(', ')}`);

    // Both should produce some velocity
    expect(perfectMax).toBeGreaterThan(0);

    if (ratio > 1.5) {
      console.log('  >>> Timing gaps significantly weaken impulse — confirms H1.');
    }
  });
});
