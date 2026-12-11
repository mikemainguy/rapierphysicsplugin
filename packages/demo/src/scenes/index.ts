import { groundScene } from './ground.js';
import { ballAndSocketScene } from './ball-and-socket.js';
import { hingeMotorScene } from './hinge-motor.js';
import { springScene } from './spring.js';
import { characterScene } from './character.js';
import { fluidsScene } from './fluids.js';
import { constraintGalleryScene } from './constraint-gallery.js';
import type { DemoScene } from './types.js';

/** Every demo scene, in the order their buttons appear. Add new scenes here. */
export const SCENES: readonly DemoScene[] = [
  groundScene,
  ballAndSocketScene,
  hingeMotorScene,
  springScene,
  characterScene,
  fluidsScene,
  constraintGalleryScene,
];
