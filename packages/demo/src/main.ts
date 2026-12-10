import {
  Engine,
  Scene,
  ArcRotateCamera,
  HemisphericLight,
  Vector3,
  MeshBuilder,
  StandardMaterial,
  PBRMaterial,
  CubeTexture,
  Color3,
  PhysicsAggregate,
  PhysicsShapeType,
  PhysicsEventType,
  PhysicsConstraintAxis,
  PhysicsConstraintMotorType,
  Mesh,
  BallAndSocketConstraint,
  HingeConstraint,
  SpringConstraint,
  VertexBuffer,
  HavokPlugin,
  Quaternion,
  PhysicsShapeSphere,
  ShapeCastResult,
} from '@babylonjs/core';
import type { IPhysicsCollisionEvent, IPhysicsEnginePluginV2 } from '@babylonjs/core';
import { NetworkedRapierPlugin, RapierPlugin, RapierCharacterController, CharacterSupportedState, createPhysicsPlugin } from '@rapierphysicsplugin/client';
import { loadRapier, detectSIMDSupport, ComputeBackend } from '@rapierphysicsplugin/shared';
import type { ShapeDescriptor } from '@rapierphysicsplugin/shared';
import { SPAWN_LOCATIONS } from './spawn-locations.js';
import { createFluidScene } from './scenes/fluids.js';
import type { FluidScene } from './scenes/fluids.js';
// The inspector is not imported: @babylonjs/inspector 8.5x needs React and Fluent UI
// peer deps. scene.debugLayer.show() loads it from the Babylon CDN on first use.

type EngineMode = 'rapier-local' | 'rapier-networked' | 'havok';

const gravity = new Vector3(0, -9.81, 0);
const FLASH_COLOR = new Color3(1, 1, 0.2);
const FLASH_DURATION_MS = 150;
const PROTECTED_NAMES = new Set(['ground', 'static', 'constrained', 'hingePost', 'hingeArm', 'springAnchor', 'springBall']);

/** Briefly flash a mesh's color on collision (handles both Standard and PBR materials) */
function flashMeshOnCollision(mesh: Mesh): void {
  const mat = mesh.material;
  if (!mat) return;
  if (mat instanceof PBRMaterial) {
    const orig = mat.albedoColor.clone();
    mat.albedoColor = FLASH_COLOR;
    setTimeout(() => { try { mat.albedoColor = orig; } catch { /* disposed */ } }, FLASH_DURATION_MS);
  } else if (mat instanceof StandardMaterial) {
    const orig = mat.diffuseColor.clone();
    mat.diffuseColor = FLASH_COLOR;
    setTimeout(() => { try { mat.diffuseColor = orig; } catch { /* disposed */ } }, FLASH_DURATION_MS);
  }
}

/** Enable Babylon collision observables on a physics body with visual feedback */
function enableCollisionFlash(agg: PhysicsAggregate, mesh: Mesh): void {
  const body = agg.body;
  body.setCollisionCallbackEnabled(true);
  body.setCollisionEndedCallbackEnabled(true);
  body.getCollisionObservable().add((event: IPhysicsCollisionEvent) => {
    if (event.type === PhysicsEventType.COLLISION_STARTED) {
      flashMeshOnCollision(mesh);
    }
  });
}

/** Highlight a mesh magenta for 500ms (used for shape cast hits) */
function highlightMesh(mesh: Mesh): void {
  const mat = mesh?.material;
  if (mat instanceof PBRMaterial) {
    const orig = mat.albedoColor.clone();
    mat.albedoColor = new Color3(1, 0, 1);
    setTimeout(() => { try { mat.albedoColor = orig; } catch { /* disposed */ } }, 500);
  } else if (mat instanceof StandardMaterial) {
    const orig = mat.diffuseColor.clone();
    mat.diffuseColor = new Color3(1, 0, 1);
    setTimeout(() => { try { mat.diffuseColor = orig; } catch { /* disposed */ } }, 500);
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function waitForEngineSelection(): Promise<EngineMode> {
  return new Promise((resolve) => {
    const launchButton = document.getElementById('launchButton')!;
    launchButton.addEventListener('click', () => {
      const selected = (document.querySelector('input[name="engine"]:checked') as HTMLInputElement).value as EngineMode;
      document.getElementById('engineSelector')!.style.display = 'none';
      resolve(selected);
    });
  });
}

async function initScene(mode: EngineMode) {
  const isNetworked = mode === 'rapier-networked';
  const isHavok = mode === 'havok';

  // BabylonJS engine & scene
  const canvas = document.getElementById('renderCanvas') as HTMLCanvasElement;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  const engine = new Engine(canvas, true);
  const scene = new Scene(engine);

  // Camera
  const camera = new ArcRotateCamera('camera', -Math.PI / 4, Math.PI / 3, 20, Vector3.Zero(), scene);
  camera.attachControl(canvas, true);
  camera.lowerRadiusLimit = 5;
  camera.upperRadiusLimit = 40;

  // Light
  const light = new HemisphericLight('light', new Vector3(0, 1, 0), scene);
  light.intensity = 0.9;

  // Environment texture for PBR reflections
  scene.environmentTexture = CubeTexture.CreateFromPrefilteredData(
    'https://assets.babylonjs.com/environments/environmentSpecular.env',
    scene,
  );

  const debugEl = document.getElementById('debug')!;

  // --- Plugin initialization (branched by mode) ---
  let enginePlugin!: IPhysicsEnginePluginV2;
  let networkedPlugin: NetworkedRapierPlugin | null = null;
  let rapierPlugin: RapierPlugin | null = null;
  let knownIds = new Set<string>();

  if (mode === 'rapier-local') {
    debugEl.textContent = 'Loading Rapier...';
    const params = new URLSearchParams(window.location.search);
    const backendParam = params.get('backend') as ComputeBackend | null;
    const backend = backendParam ?? (detectSIMDSupport() ? ComputeBackend.WASM_SIMD : ComputeBackend.WASM_COMPAT);
    const RAPIER = await loadRapier({ backend });
    rapierPlugin = new RapierPlugin(RAPIER, gravity);
    enginePlugin = rapierPlugin;
    scene.enablePhysics(gravity, enginePlugin);
    debugEl.textContent = 'Ready (Rapier local).';
  } else if (mode === 'rapier-networked') {
    const params = new URLSearchParams(window.location.search);
    const backendParam = params.get('backend') as ComputeBackend | null;
    const backend = backendParam ?? (detectSIMDSupport() ? ComputeBackend.WASM_SIMD : ComputeBackend.WASM_COMPAT);
    const RAPIER = await loadRapier({ backend });

    try {
      debugEl.textContent = 'Connecting...';
      const result = await NetworkedRapierPlugin.createAsync(
        RAPIER, gravity,
        { serverUrl: 'ws://localhost:8080', roomId: 'demo', renderDelayMs: 300, clockSyncIntervalMs: 2000 },
        scene,
      );
      networkedPlugin = result.plugin;
      knownIds = new Set(result.snapshot.bodies.map(b => b.id));
      enginePlugin = networkedPlugin;
      debugEl.textContent = 'Connected.';
    } catch {
      debugEl.textContent = 'Failed to connect to server';
      engine.runRenderLoop(() => scene.render());
      window.addEventListener('resize', () => engine.resize());
      return;
    }
  } else {
    // Havok
    try {
      debugEl.textContent = 'Loading Havok...';
      const { default: HavokPhysics } = await import('@babylonjs/havok');
      const havokInstance = await HavokPhysics({
        locateFile: () => '/HavokPhysics.wasm',
      });
      const havokPlugin = new HavokPlugin(true, havokInstance);
      enginePlugin = havokPlugin;
      scene.enablePhysics(gravity, enginePlugin);
      debugEl.textContent = 'Ready (Havok local).';
    } catch (e) {
      debugEl.textContent = `Failed to load Havok: ${e}`;
      engine.runRenderLoop(() => scene.render());
      window.addEventListener('resize', () => engine.resize());
      return;
    }
  }

  // Hide character and fluid buttons for Havok mode (Rapier-only features)
  const charButton = document.getElementById('charButton') as HTMLButtonElement;
  const fluidButton = document.getElementById('fluidButton') as HTMLButtonElement;
  const flowButton = document.getElementById('flowButton') as HTMLButtonElement;
  if (isHavok) {
    charButton.style.display = 'none';
    fluidButton.style.display = 'none';
  }

  // --- Scene creation helpers ---

  function createGround() {
    const subdivisions = 32;
    const groundSize = 20;
    const ground = MeshBuilder.CreateGround('ground', {
      width: groundSize,
      height: groundSize,
      subdivisions,
      updatable: true,
    }, scene);

    const positions = ground.getVerticesData(VertexBuffer.PositionKind);
    if (positions) {
      const edgeHeight = 2.0;
      const edgeFalloff = 0.15;
      const halfSize = groundSize / 2;

      for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i];
        const z = positions[i + 2];

        let y = 0;
        y += 0.3 * Math.sin(x * 0.8) * Math.cos(z * 0.6);
        y += 0.2 * Math.sin(x * 1.5 + 1.0) * Math.sin(z * 1.2 + 0.5);
        y += 0.15 * Math.cos(x * 0.4 + z * 0.7);

        const dx = Math.abs(x) / halfSize;
        const dz = Math.abs(z) / halfSize;
        const edgeX = Math.max(0, (dx - (1 - edgeFalloff)) / edgeFalloff);
        const edgeZ = Math.max(0, (dz - (1 - edgeFalloff)) / edgeFalloff);
        const edgeFactor = Math.max(edgeX, edgeZ);
        y += edgeHeight * edgeFactor * edgeFactor;

        positions[i + 1] = y;
      }

      ground.updateVerticesData(VertexBuffer.PositionKind, positions);
      ground.createNormals(true);
    }

    const mat = new StandardMaterial('groundMat', scene);
    mat.diffuseColor = new Color3(0.35, 0.5, 0.3);
    mat.specularColor = new Color3(0.2, 0.2, 0.2);
    ground.material = mat;

    new PhysicsAggregate(ground, PhysicsShapeType.HEIGHTFIELD, {
      mass: 0,
      friction: 0.8,
      restitution: 0.3,
      groundMesh: ground,
    } as any, scene);
  }

  let constraintCleanup: (() => void) | null = null;

  function createConstraints() {
    if (constraintCleanup) {
      constraintCleanup();
      constraintCleanup = null;
    }

    const anchorMesh = MeshBuilder.CreateBox('static', { width: 1, height: 1, depth: 1 }, scene);
    const anchorMat = new StandardMaterial('staticMat', scene);
    anchorMat.diffuseColor = new Color3(0.4, 0.4, 1);
    anchorMat.specularColor = new Color3(0.3, 0.3, 1);
    anchorMesh.material = anchorMat;
    anchorMesh.position.set(0, 5, 0);
    const anchorAgg = new PhysicsAggregate(anchorMesh, PhysicsShapeType.BOX, { mass: 0, friction: 0.8, restitution: 0.3 }, scene);

    const swingMesh = MeshBuilder.CreateBox('constrained', { width: 1, height: 1, depth: 1 }, scene);
    const swingMat = new StandardMaterial('constrainedMat', scene);
    swingMat.diffuseColor = new Color3(1, 0.4, 0.4);
    swingMat.specularColor = new Color3(0.3, 0.3, 1);
    swingMesh.material = swingMat;
    swingMesh.position.set(3, 5, 0);
    const swingAgg = new PhysicsAggregate(swingMesh, PhysicsShapeType.BOX, { mass: 1, friction: 0.5, restitution: 0.3 }, scene);

    const constraint = new BallAndSocketConstraint(
      new Vector3(0, 0, 0),
      new Vector3(-3, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 1, 0),
      scene,
    );
    anchorAgg.body.addConstraint(swingAgg.body, constraint);

    constraintCleanup = () => {
      constraint.dispose();
      anchorAgg.dispose();
      anchorMesh.dispose();
      swingAgg.dispose();
      swingMesh.dispose();
    };
  }

  // --- Hinge Motor Demo ---
  let hingeCleanup: (() => void) | null = null;
  let hingeMotorRunning = false;

  function createHingeMotorDemo() {
    if (hingeCleanup) {
      hingeCleanup();
      hingeCleanup = null;
    }

    const postMesh = MeshBuilder.CreateBox('hingePost', { width: 0.5, height: 4, depth: 0.5 }, scene);
    const postMat = new StandardMaterial('hingePostMat', scene);
    postMat.diffuseColor = new Color3(0.3, 0.8, 0.3);
    postMesh.material = postMat;
    postMesh.position.set(-5, 3, 0);
    const postAgg = new PhysicsAggregate(postMesh, PhysicsShapeType.BOX, { mass: 0, friction: 0.8, restitution: 0.3 }, scene);

    const armMesh = MeshBuilder.CreateBox('hingeArm', { width: 3, height: 0.4, depth: 0.4 }, scene);
    const armMat = new StandardMaterial('hingeArmMat', scene);
    armMat.diffuseColor = new Color3(1, 0.6, 0.1);
    armMesh.material = armMat;
    armMesh.position.set(-3.25, 6, 0);
    const armAgg = new PhysicsAggregate(armMesh, PhysicsShapeType.BOX, { mass: 2, friction: 0.5, restitution: 0.3 }, scene);

    const hingeConstraint = new HingeConstraint(
      new Vector3(0, 3, 0),
      new Vector3(-1.5, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 1, 0),
      scene,
    );
    postAgg.body.addConstraint(armAgg.body, hingeConstraint);

    // Configure motor — uses IPhysicsEnginePluginV2 methods (works for all modes)
    enginePlugin.setAxisMotorType(hingeConstraint, PhysicsConstraintAxis.ANGULAR_X, PhysicsConstraintMotorType.VELOCITY);
    enginePlugin.setAxisMotorTarget(hingeConstraint, PhysicsConstraintAxis.ANGULAR_X, 3);
    enginePlugin.setAxisFriction(hingeConstraint, PhysicsConstraintAxis.ANGULAR_X, 10);
    enginePlugin.setAxisMotorMaxForce(hingeConstraint, PhysicsConstraintAxis.ANGULAR_X, 500);
    hingeMotorRunning = true;

    hingeCleanup = () => {
      hingeConstraint.dispose();
      postAgg.dispose();
      postMesh.dispose();
      armAgg.dispose();
      armMesh.dispose();
      hingeMotorRunning = false;
    };

    return hingeConstraint;
  }

  // --- Spring Demo ---
  let springCleanup: (() => void) | null = null;

  function createSpringDemo() {
    if (springCleanup) {
      springCleanup();
      springCleanup = null;
    }

    const anchorMesh = MeshBuilder.CreateSphere('springAnchor', { diameter: 1 }, scene);
    const anchorMat = new PBRMaterial('springAnchorMat', scene);
    anchorMat.albedoColor = new Color3(0.8, 0.85, 0.9);
    anchorMat.metallic = 1;
    anchorMat.roughness = 0.05;
    anchorMat.microSurface = 0.95;
    anchorMesh.material = anchorMat;
    anchorMesh.position.set(5, 5, 0);
    const anchorAgg = new PhysicsAggregate(anchorMesh, PhysicsShapeType.SPHERE, { mass: 0, friction: 0.5, restitution: 0.3 }, scene);

    const dynMesh = MeshBuilder.CreateSphere('springBall', { diameter: 1 }, scene);
    const dynMat = new PBRMaterial('springBallMat', scene);
    dynMat.albedoColor = new Color3(1, 0.85, 0.2);
    dynMat.metallic = 0.9;
    dynMat.roughness = 0.35;
    dynMat.microSurface = 0.85;
    dynMesh.material = dynMat;
    dynMesh.position.set(5, 5, 3);
    const dynAgg = new PhysicsAggregate(dynMesh, PhysicsShapeType.SPHERE, { mass: 1, friction: 0.5, restitution: 0.3 }, scene);

    const springConstraint = new SpringConstraint(
      new Vector3(0, 0, 0),
      new Vector3(0, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 1, 0),
      1,
      5,
      5,
      2,
      scene,
    );
    anchorAgg.body.addConstraint(dynAgg.body, springConstraint);

    springCleanup = () => {
      springConstraint.dispose();
      anchorAgg.dispose();
      anchorMesh.dispose();
      dynAgg.dispose();
      dynMesh.dispose();
    };
  }

  // --- Create scene bodies (skip if server already has them in networked mode) ---
  if (!knownIds.has('ground')) createGround();
  if (!knownIds.has('static')) createConstraints();

  let activeHingeConstraint: HingeConstraint | null = null;
  if (!knownIds.has('hingePost')) {
    activeHingeConstraint = createHingeMotorDemo();
  }
  if (!knownIds.has('springAnchor')) createSpringDemo();

  // --- Keyboard input tracking ---
  const keysDown = new Set<string>();
  window.addEventListener('keydown', (e) => {
    keysDown.add(e.code);
    if (e.key === 'i' || e.key === 'I') {
      if (scene.debugLayer.isVisible()) {
        scene.debugLayer.hide();
      } else {
        scene.debugLayer.show({ embedMode: true });
      }
    }
  });
  window.addEventListener('keyup', (e) => keysDown.delete(e.code));

  // --- Character Controller (Rapier modes only) ---
  let characterController: RapierCharacterController | null = null;
  let characterMesh: Mesh | null = null;
  let characterMat: StandardMaterial | null = null;

  function createCharacter() {
    characterMat = new StandardMaterial('charMat', scene);
    characterMat.diffuseColor = new Color3(0.7, 0.85, 1);
    characterMat.specularColor = new Color3(0.3, 0.3, 0.3);

    characterMesh = MeshBuilder.CreateCapsule('character', { height: 1.6, radius: 0.3 }, scene);
    characterMesh.material = characterMat;
    characterMesh.position.set(0, 3, 0);

    PROTECTED_NAMES.add('character');

    const pluginRef = (networkedPlugin ?? rapierPlugin)!;
    characterController = new RapierCharacterController(
      new Vector3(0, 3, 0),
      { capsuleHeight: 1, capsuleRadius: 0.3 },
      pluginRef as any,
    );
    characterController.enableAutostep(0.4, 0.2, true);
    characterController.enableSnapToGround(0.3);
    characterController.characterStrength = true;
    characterController.characterMass = 70;
  }

  function disposeCharacter() {
    if (characterController) {
      characterController.dispose();
      characterController = null;
    }
    if (characterMesh) {
      characterMesh.dispose();
      characterMesh = null;
    }
    if (characterMat) {
      characterMat.dispose();
      characterMat = null;
    }
    PROTECTED_NAMES.delete('character');
  }

  function updateCharacter(dt: number) {
    if (!characterController || !characterMesh) return;

    const camForward = camera.getTarget().subtract(camera.position);
    camForward.y = 0;
    camForward.normalize();
    const camRight = Vector3.Cross(Vector3.Up(), camForward).normalize();

    const speed = 5;
    const moveDir = Vector3.Zero();
    if (keysDown.has('KeyW')) moveDir.addInPlace(camForward);
    if (keysDown.has('KeyS')) moveDir.subtractInPlace(camForward);
    if (keysDown.has('KeyA')) moveDir.subtractInPlace(camRight);
    if (keysDown.has('KeyD')) moveDir.addInPlace(camRight);
    if (moveDir.lengthSquared() > 0) moveDir.normalize();
    const desiredVelocity = moveDir.scale(speed);

    const supportInfo = characterController.checkSupport(dt, gravity);

    const currentVel = characterController.getVelocity();
    if (keysDown.has('Space') && supportInfo.supportedState === CharacterSupportedState.SUPPORTED) {
      currentVel.y = 5;
    }

    currentVel.x = desiredVelocity.x;
    currentVel.z = desiredVelocity.z;
    characterController.setVelocity(currentVel);

    characterController.integrate(dt, supportInfo, gravity);

    const pos = characterController.getPosition();
    characterMesh.position.copyFrom(pos);
    camera.target.copyFrom(pos);
  }

  charButton.addEventListener('click', () => {
    if (characterController) {
      disposeCharacter();
      charButton.textContent = 'Character: OFF';
    } else {
      createCharacter();
      charButton.textContent = 'Character: ON';
    }
  });

  // --- Air & water scene (Rapier only) ---
  let fluidScene: FluidScene | null = null;
  let flowOn = false;
  const fluidPlugin = (networkedPlugin ?? rapierPlugin);

  function setFluids(on: boolean) {
    if (fluidScene) {
      fluidScene.dispose();
      fluidScene = null;
    }
    if (on && fluidPlugin) {
      fluidScene = createFluidScene(scene, fluidPlugin);
      fluidScene.setFlow(flowOn);
    }
    fluidButton.textContent = `Air & water: ${on ? 'ON' : 'OFF'}`;
    flowButton.style.display = on ? '' : 'none';
  }

  fluidButton.addEventListener('click', () => setFluids(!fluidScene));
  flowButton.addEventListener('click', () => {
    flowOn = !flowOn;
    fluidScene?.setFlow(flowOn);
    flowButton.textContent = `Wind: ${flowOn ? 'ON' : 'OFF'}`;
  });

  // --- Reset for local modes ---
  function resetLocalScene() {
    // Rebuilt below if it was on, so its drop test runs again.
    const fluidsWereOn = fluidScene !== null;
    setFluids(false);
    if (constraintCleanup) { constraintCleanup(); constraintCleanup = null; }
    if (hingeCleanup) { hingeCleanup(); hingeCleanup = null; }
    if (springCleanup) { springCleanup(); springCleanup = null; }
    if (characterController) {
      disposeCharacter();
      charButton.textContent = 'Character: OFF';
    }
    // Dispose all remaining physics bodies (ground + spawned bodies)
    for (const mesh of [...scene.meshes]) {
      if (mesh.physicsBody) {
        mesh.physicsBody.dispose();
        mesh.dispose();
      }
    }
    // Re-create scene
    createGround();
    createConstraints();
    activeHingeConstraint = createHingeMotorDemo();
    createSpringDemo();
    if (fluidsWereOn) setFluids(true);
    collisionStartedCount = 0;
    collisionContinuedCount = 0;
  }

  // --- Start/Reset button ---
  const simButton = document.getElementById('simButton') as HTMLButtonElement;

  const activeRapierPlugin = (networkedPlugin ?? rapierPlugin);
  if (activeRapierPlugin && !isHavok) {
    simButton.textContent = activeRapierPlugin.simulationRunning ? 'Reset' : 'Start';
    simButton.addEventListener('click', () => {
      if (isNetworked) {
        activeRapierPlugin.startSimulation();
      } else {
        resetLocalScene();
      }
    });
    activeRapierPlugin.onSimulationReset(() => {
      // The server's reset removed the scene's bodies; drop what's left.
      if (fluidScene) {
        try { fluidScene.dispose(); } catch { /* bodies already removed */ }
        fluidScene = null;
        setFluids(false);
      }
      createGround();
      createConstraints();
      activeHingeConstraint = createHingeMotorDemo();
      createSpringDemo();
      simButton.textContent = 'Reset';
    });
  } else {
    simButton.textContent = 'Reset';
    simButton.addEventListener('click', () => {
      resetLocalScene();
    });
  }

  // --- Spawn button ---
  let spawnIndex = 0;
  const spawnButton = document.getElementById('spawnButton') as HTMLButtonElement;
  const spawnBoxesInput = document.getElementById('spawnBoxes') as HTMLInputElement;
  const spawnSpheresInput = document.getElementById('spawnSpheres') as HTMLInputElement;
  const spawnCapsulesInput = document.getElementById('spawnCapsules') as HTMLInputElement;
  const spawnCylindersInput = document.getElementById('spawnCylinders') as HTMLInputElement;
  const spawnConesInput = document.getElementById('spawnCones') as HTMLInputElement;

  spawnButton.addEventListener('click', () => {
    const ts = Date.now();
    const numBoxes = Math.max(0, parseInt(spawnBoxesInput.value) || 0);
    const numSpheres = Math.max(0, parseInt(spawnSpheresInput.value) || 0);
    const numCapsules = Math.max(0, parseInt(spawnCapsulesInput.value) || 0);
    const numCylinders = Math.max(0, parseInt(spawnCylindersInput.value) || 0);
    const numCones = Math.max(0, parseInt(spawnConesInput.value) || 0);

    const nextPos = () => {
      const [x, y, z] = SPAWN_LOCATIONS[spawnIndex % SPAWN_LOCATIONS.length];
      spawnIndex++;
      return new Vector3(x, y, z);
    };

    for (let i = 0; i < numBoxes; i++) {
      const id = `box-${ts}-${i}`;
      const mesh = MeshBuilder.CreateBox(id, { width: 1, height: 1, depth: 1 }, scene);
      const mat = new StandardMaterial(`${id}Mat`, scene);
      mat.diffuseColor = new Color3(Math.random(), Math.random(), 0.2);
      mat.specularColor = new Color3(0.3, 0.3, 0.3);
      mesh.material = mat;
      mesh.position = nextPos();
      const agg = new PhysicsAggregate(mesh, PhysicsShapeType.BOX, { mass: 1, friction: 0.5, restitution: 0.3 }, scene);
      enableCollisionFlash(agg, mesh);
    }

    for (let i = 0; i < numSpheres; i++) {
      const id = `sphere-${ts}-${i}`;
      const mesh = MeshBuilder.CreateSphere(id, { diameter: 1 }, scene);
      const mat = new PBRMaterial(`${id}Mat`, scene);
      mat.albedoColor = new Color3(0.2, 0.7, 0.9);
      mat.metallic = 0.3 + Math.random() * 0.7;
      mat.roughness = 0.05 + Math.random() * 0.55;
      mat.microSurface = 0.9;
      mesh.material = mat;
      mesh.position = nextPos();
      const agg = new PhysicsAggregate(mesh, PhysicsShapeType.SPHERE, { mass: 1, friction: 0.5, restitution: 0.3 }, scene);
      enableCollisionFlash(agg, mesh);
    }

    for (let i = 0; i < numCapsules; i++) {
      const id = `capsule-${ts}-${i}`;
      const mesh = MeshBuilder.CreateCapsule(id, { height: 1.6, radius: 0.3 }, scene);
      const mat = new StandardMaterial(`${id}Mat`, scene);
      mat.diffuseColor = new Color3(0.2, 0.9, 0.3);
      mat.specularColor = new Color3(0.3, 0.3, 0.3);
      mesh.material = mat;
      mesh.position = nextPos();
      const agg = new PhysicsAggregate(mesh, PhysicsShapeType.CAPSULE, {
        mass: 1, friction: 0.5, restitution: 0.3,
        pointA: new Vector3(0, -0.5, 0),
        pointB: new Vector3(0, 0.5, 0),
        radius: 0.3,
      }, scene);
      enableCollisionFlash(agg, mesh);
    }

    for (let i = 0; i < numCylinders; i++) {
      const id = `cylinder-${ts}-${i}`;
      const mesh = MeshBuilder.CreateCylinder(id, { height: 1.2, diameter: 0.8 }, scene);
      const mat = new StandardMaterial(`${id}Mat`, scene);
      mat.diffuseColor = new Color3(0.9, 0.6, 0.1);
      mat.specularColor = new Color3(0.3, 0.3, 0.3);
      mesh.material = mat;
      mesh.position = nextPos();
      const agg = new PhysicsAggregate(mesh, PhysicsShapeType.CYLINDER, {
        mass: 1, friction: 0.5, restitution: 0.3,
        pointA: new Vector3(0, -0.6, 0),
        pointB: new Vector3(0, 0.6, 0),
        radius: 0.4,
      }, scene);
      enableCollisionFlash(agg, mesh);
    }

    if (numCones > 0) {
      const coneId = `cones-${ts}`;
      const coneSrc = MeshBuilder.CreateCylinder(coneId, { height: 1.2, diameterTop: 0, diameterBottom: 0.8, tessellation: 16 }, scene);
      const coneMat = new StandardMaterial(`${coneId}Mat`, scene);
      coneMat.diffuseColor = new Color3(0.8, 0.2, 0.8);
      coneMat.specularColor = new Color3(0.3, 0.3, 0.3);
      coneSrc.material = coneMat;
      coneSrc.position = nextPos();
      const srcAgg = new PhysicsAggregate(coneSrc, PhysicsShapeType.CONVEX_HULL, { mass: 1, friction: 0.5, restitution: 0.3 }, scene);
      enableCollisionFlash(srcAgg, coneSrc);

      for (let i = 1; i < numCones; i++) {
        const inst = coneSrc.createInstance(`${coneId}-${i}`);
        inst.position = nextPos();
        const agg = new PhysicsAggregate(inst, PhysicsShapeType.CONVEX_HULL, { mass: 1, friction: 0.5, restitution: 0.3 }, scene);
        enableCollisionFlash(agg, inst as unknown as Mesh);
      }
    }
  });

  // --- Click to apply impulse (left-click) or remove body (right-click) ---
  scene.onPointerDown = (evt, pickResult) => {
    if (!pickResult?.hit || !pickResult.pickedMesh) return;
    const mesh = pickResult.pickedMesh as Mesh;
    if (!mesh.physicsBody) return;

    if (evt.button === 0) {
      const point = pickResult.pickedPoint ?? mesh.position;
      mesh.physicsBody.applyImpulse(new Vector3(0, 4, 0), point);
    } else if (evt.button === 2) {
      if (PROTECTED_NAMES.has(mesh.name)) return;
      mesh.physicsBody.dispose();
    }
  };

  // --- Global collision observable ---
  let collisionStartedCount = 0;
  let collisionContinuedCount = 0;
  enginePlugin.onCollisionObservable.add((event: IPhysicsCollisionEvent) => {
    if (event.type === PhysicsEventType.COLLISION_STARTED) collisionStartedCount++;
    else if (event.type === PhysicsEventType.COLLISION_CONTINUED) collisionContinuedCount++;
  });

  // --- Shape Cast button ---
  const queryButton = document.getElementById('queryButton') as HTMLButtonElement;
  let lastQueryResult = 'none';

  queryButton.addEventListener('click', async () => {
    queryButton.disabled = true;
    try {
      const activePlugin = (networkedPlugin ?? rapierPlugin);
      if (activePlugin) {
        // Unified async shape cast — works for both local and networked
        const shape: ShapeDescriptor = { type: 'sphere', params: { radius: 0.5 } };
        const result = await activePlugin.shapeCastAsync(
          shape,
          { x: 0, y: 15, z: 0 },
          { x: 0, y: -5, z: 0 },
          { x: 0, y: 0, z: 0, w: 1 },
        );
        if (result.hit) {
          lastQueryResult = `hit ${result.hitBodyId ?? '?'} f=${result.fraction?.toFixed(3)}`;
          if (result.hitBody) {
            highlightMesh(result.hitBody.transformNode as Mesh);
          }
        } else {
          lastQueryResult = 'no hit';
        }
      } else {
        // Havok fallback — synchronous shape cast
        const castShape = new PhysicsShapeSphere(new Vector3(0, 0, 0), 0.5, scene);
        const inputResult = new ShapeCastResult();
        const hitResult = new ShapeCastResult();
        (enginePlugin as any).shapeCast(
          {
            shape: castShape,
            rotation: Quaternion.Identity(),
            startPosition: new Vector3(0, 15, 0),
            endPosition: new Vector3(0, -5, 0),
          },
          inputResult,
          hitResult,
        );
        if (hitResult.hasHit) {
          const hitMesh = hitResult.body?.transformNode as Mesh;
          lastQueryResult = `hit ${hitMesh?.name ?? '?'} f=${hitResult.hitFraction.toFixed(3)}`;
          if (hitMesh) highlightMesh(hitMesh);
        } else {
          lastQueryResult = 'no hit';
        }
        castShape.dispose();
      }
    } catch (e) {
      lastQueryResult = `error: ${e}`;
    } finally {
      queryButton.disabled = false;
    }
  });

  // --- Spin All button ---
  const spinButton = document.getElementById('spinButton') as HTMLButtonElement;

  spinButton.addEventListener('click', () => {
    const torque = new Vector3(0, 10, 0);
    if (isNetworked) {
      for (const [body, id] of networkedPlugin!.bodyToId) {
        if (PROTECTED_NAMES.has(id)) continue;
        networkedPlugin!.applyTorque(body, torque);
      }
    } else {
      for (const mesh of scene.meshes) {
        const body = mesh.physicsBody;
        if (!body || PROTECTED_NAMES.has(mesh.name)) continue;
        enginePlugin.applyTorque(body, torque);
      }
    }
  });

  // --- Motor toggle button ---
  const motorButton = document.getElementById('motorButton') as HTMLButtonElement;

  motorButton.addEventListener('click', () => {
    if (!activeHingeConstraint) return;
    if (hingeMotorRunning) {
      enginePlugin.setAxisMotorType(activeHingeConstraint, PhysicsConstraintAxis.ANGULAR_X, PhysicsConstraintMotorType.NONE);
      hingeMotorRunning = false;
      motorButton.textContent = 'Motor: OFF';
    } else {
      enginePlugin.setAxisMotorType(activeHingeConstraint, PhysicsConstraintAxis.ANGULAR_X, PhysicsConstraintMotorType.VELOCITY);
      enginePlugin.setAxisMotorTarget(activeHingeConstraint, PhysicsConstraintAxis.ANGULAR_X, 3);
      enginePlugin.setAxisMotorMaxForce(activeHingeConstraint, PhysicsConstraintAxis.ANGULAR_X, 500);
      hingeMotorRunning = true;
      motorButton.textContent = 'Motor: ON';
    }
  });

  // --- Render loop & debug overlay ---
  if (isNetworked) {
    let lastTick = 0;
    let lastDeltaCount = 0;
    networkedPlugin!.onStateUpdate((state) => {
      lastTick = state.tick;
      lastDeltaCount = state.bodies.length;
    });

    const reconciler = networkedPlugin!.getReconciler();
    const interpolator = reconciler.getInterpolator();
    const clockSync = networkedPlugin!.getClockSync();

    engine.runRenderLoop(() => {
      const dt = engine.getDeltaTime() / 1000;
      updateCharacter(dt);
      scene.render();

      const stats = interpolator.getStats();
      const rtt = clockSync.getRTT();
      const offset = clockSync.getClockOffset();
      const fps = engine.getFps();

      let sampleInfo = '';
      if (stats.sampleBodyId) {
        // Render time minus the freshest snapshot of any body. Healthy is about
        // -(renderDelay - broadcast interval). Positive means extrapolating; once
        // every body is at rest the server stops sending, so report idle.
        const gap = stats.sampleRenderTime - stats.sampleBufferNewest;
        const IDLE_GAP_MS = 1000;
        sampleInfo =
          `  sample: ${stats.sampleBodyId} buf[${stats.sampleBufferLen}] t=${stats.sampleT.toFixed(3)}\n` +
          (gap > IDLE_GAP_MS
            ? `  renderGap: idle (no updates for ${(gap / 1000).toFixed(1)} s)`
            : `  renderGap: ${gap.toFixed(0)} ms`);
      }

      debugEl.textContent =
        `FPS: ${fps.toFixed(0)}\n` +
        `Tick: ${lastTick}\n` +
        `RTT: ${rtt.toFixed(1)} ms\n` +
        `Clock offset: ${offset.toFixed(1)} ms\n` +
        `Bodies: ${networkedPlugin!.totalBodyCount} (delta: ${lastDeltaCount})\n` +
        `Interp: ${stats.interpolatedCount} extrap: ${stats.extrapolatedCount} stale: ${stats.staleCount} empty: ${stats.emptyCount}\n` +
        `RenderDelay: ${stats.renderDelay.toFixed(0)} ms\n` +
        `${sampleInfo}\n` +
        `WS sent: ${formatBytes(networkedPlugin!.bytesSent)}\n` +
        `WS recv: ${formatBytes(networkedPlugin!.bytesReceived)}\n` +
        `Collisions: ${collisionStartedCount} started, ${collisionContinuedCount} continued\n` +
        `Query: ${lastQueryResult}\n` +
        `Client: ${networkedPlugin!.getClientId() ?? 'local'}`;
    });
  } else {
    engine.runRenderLoop(() => {
      const dt = engine.getDeltaTime() / 1000;
      updateCharacter(dt);
      scene.render();

      const fps = engine.getFps();
      let bodyCount = 0;
      for (const mesh of scene.meshes) { if (mesh.physicsBody) bodyCount++; }
      debugEl.textContent =
        `FPS: ${fps.toFixed(0)}\n` +
        `Engine: ${isHavok ? 'Havok' : 'Rapier'} (local)\n` +
        `Bodies: ${bodyCount}\n` +
        `Collisions: ${collisionStartedCount} started, ${collisionContinuedCount} continued\n` +
        `Query: ${lastQueryResult}`;
    });
  }

  window.addEventListener('resize', () => engine.resize());
}

waitForEngineSelection().then(initScene);
