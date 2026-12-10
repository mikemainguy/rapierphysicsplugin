import type RAPIER from '@dimforge/rapier3d-compat';
import type { BodyDescriptor, ConstraintDescriptor, Vec3 } from '@rapierphysicsplugin/shared';
import { Room } from './room.js';
import type { PhysicsWorldOptions } from './physics-world/index.js';
import { defaultLogger, type Logger } from './logger.js';

export class RoomManager {
  private rooms: Map<string, Room> = new Map();
  private rapier: typeof RAPIER;
  private logger: Logger;

  private worldOptions: PhysicsWorldOptions;

  constructor(rapier: typeof RAPIER, logger: Logger = defaultLogger, worldOptions: PhysicsWorldOptions = {}) {
    this.rapier = rapier;
    this.logger = logger;
    this.worldOptions = worldOptions;
  }

  createRoom(roomId: string, initialBodies: BodyDescriptor[] = [], gravity?: Vec3, initialConstraints?: ConstraintDescriptor[]): Room {
    if (this.rooms.has(roomId)) {
      throw new Error(`Room "${roomId}" already exists`);
    }

    const room = new Room(roomId, this.rapier, gravity, this.logger, this.worldOptions);
    this.logger.info({ roomId }, 'room created');
    if (initialBodies.length > 0 || (initialConstraints && initialConstraints.length > 0)) {
      room.loadInitialState(initialBodies, initialConstraints);
    }
    this.rooms.set(roomId, room);
    return room;
  }

  getRoom(roomId: string): Room | undefined {
    return this.rooms.get(roomId);
  }

  destroyRoom(roomId: string): void {
    const room = this.rooms.get(roomId);
    if (room) {
      room.destroy();
      this.rooms.delete(roomId);
    }
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  getAllRoomIds(): string[] {
    return Array.from(this.rooms.keys());
  }
}
