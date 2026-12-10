import { createServer, type Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type RAPIER from '@dimforge/rapier3d-compat';
import {
  MessageType,
  decodeClientMessage,
  encodeMessage,
  DEFAULT_PORT,
  OPCODE_MESH_BINARY,
  OPCODE_GEOMETRY_DEF,
  OPCODE_MESH_REF,
  OPCODE_MATERIAL_DEF,
  OPCODE_TEXTURE_DEF,
  OPCODE_PBR_MATERIAL_DEF,
} from '@rapierphysicsplugin/shared';
import type { ClientMessage, FluidSettings } from '@rapierphysicsplugin/shared';
import { RoomManager } from './room-manager.js';
import { ClientConnection } from './client-connection.js';
import { handleClockSyncRequest } from './clock-sync.js';
import { defaultLogger, type Logger } from './logger.js';

export interface PhysicsServerOptions {
  /** Where server logs go. Defaults to the console at warn level; pass a pino logger for production. */
  logger?: Logger;
  /**
   * Density of shapes, in kg/m³, for bodies created without a mass. Defaults
   * to 1000, as in Babylon's Havok plugin; set 1 for the pre-1.0.21 behaviour.
   * Use the same value as the clients' `defaultDensity`.
   */
  defaultDensity?: number;
  /**
   * Log one warning per room when two dynamic bodies whose masses differ by at
   * least this ratio first touch. Default 1000; false turns it off.
   */
  massRatioWarning?: number | false;
  /**
   * Log one warning per room when touching bodies use friction or restitution
   * combine modes that Rapier can't combine as Babylon does. Default true.
   */
  materialWarnings?: boolean;
  /** The fluid around everything in every room, e.g. { density: 1.225 } for air. Clients can change it per room. */
  fluidMedium?: FluidSettings;
}

let clientIdCounter = 0;
function generateClientId(): string {
  return `client_${++clientIdCounter}`;
}

export class PhysicsServer {
  private httpServer: HttpServer | null = null;
  private wss: WebSocketServer | null = null;
  private connections: Map<string, ClientConnection> = new Map();
  private roomManager: RoomManager;
  private rapier: typeof RAPIER;
  private logger: Logger;

  constructor(rapier: typeof RAPIER, options: PhysicsServerOptions = {}) {
    this.rapier = rapier;
    this.logger = options.logger ?? defaultLogger;
    this.roomManager = new RoomManager(rapier, this.logger, { defaultDensity: options.defaultDensity, massRatioWarning: options.massRatioWarning, materialWarnings: options.materialWarnings, fluidMedium: options.fluidMedium });
  }

  /**
   * Start listening. Pass 0 to let the OS pick a free port, then read `port`.
   * Rejects if the port cannot be bound (for example, it is already in use).
   */
  start(port: number = DEFAULT_PORT): Promise<void> {
    return new Promise((resolve, reject) => {
      const httpServer = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('Physics server OK');
      });
      this.httpServer = httpServer;

      const onListenError = (err: Error) => {
        this.logger.error({ port, err }, 'physics server failed to listen');
        this.httpServer = null;
        reject(err);
      };
      httpServer.once('error', onListenError);

      httpServer.listen(port, () => {
        httpServer.off('error', onListenError);
        this.wss = new WebSocketServer({ server: httpServer });
        this.wss.on('connection', (ws: WebSocket) => {
          this.handleConnection(ws);
        });
        this.logger.info({ port: this.port }, 'physics server listening');
        resolve();
      });
    });
  }

  /** The port the server is listening on, or null when not started. */
  get port(): number | null {
    const address = this.httpServer?.address();
    return address && typeof address === 'object' ? address.port : null;
  }

  private handleConnection(ws: WebSocket): void {
    const clientId = generateClientId();
    const conn = new ClientConnection(clientId, ws);
    this.connections.set(clientId, conn);

    this.logger.info({ clientId }, 'client connected');

    ws.on('message', (data: Buffer) => {
      try {
        const buf = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

        // Intercept mesh binary — relay without full decode
        if (buf[0] === OPCODE_MESH_BINARY) {
          if (conn.roomId) {
            const room = this.roomManager.getRoom(conn.roomId);
            if (room) {
              room.relayMeshBinary(conn.id, buf);
            }
          }
          return;
        }

        // Intercept geometry def — relay/store without full decode
        if (buf[0] === OPCODE_GEOMETRY_DEF) {
          if (conn.roomId) {
            const room = this.roomManager.getRoom(conn.roomId);
            if (room) {
              room.relayGeometryDef(conn.id, buf);
            }
          }
          return;
        }

        // Intercept mesh ref — relay/store without full decode
        if (buf[0] === OPCODE_MESH_REF) {
          if (conn.roomId) {
            const room = this.roomManager.getRoom(conn.roomId);
            if (room) {
              room.relayMeshRef(conn.id, buf);
            }
          }
          return;
        }

        // Intercept material def — relay/store without full decode
        if (buf[0] === OPCODE_MATERIAL_DEF) {
          if (conn.roomId) {
            const room = this.roomManager.getRoom(conn.roomId);
            if (room) {
              room.relayMaterialDef(conn.id, buf);
            }
          }
          return;
        }

        // Intercept PBR material def — reuses relayMaterialDef (same header layout, "pbr-" hash prefix avoids collisions)
        if (buf[0] === OPCODE_PBR_MATERIAL_DEF) {
          if (conn.roomId) {
            const room = this.roomManager.getRoom(conn.roomId);
            if (room) {
              room.relayMaterialDef(conn.id, buf);
            }
          }
          return;
        }

        // Intercept texture def — relay/store without full decode
        if (buf[0] === OPCODE_TEXTURE_DEF) {
          if (conn.roomId) {
            const room = this.roomManager.getRoom(conn.roomId);
            if (room) {
              room.relayTextureDef(conn.id, buf);
            }
          }
          return;
        }

        const message = decodeClientMessage(buf);
        this.handleMessage(conn, message);
      } catch (err) {
        this.logger.error({ clientId, err }, 'error processing message');
        conn.send(encodeMessage({
          type: MessageType.ERROR,
          message: 'Invalid message format',
        }));
      }
    });

    ws.on('close', () => {
      this.handleDisconnect(conn);
    });

    ws.on('error', (err) => {
      this.logger.error({ clientId, err }, 'websocket error');
    });
  }

  private handleMessage(conn: ClientConnection, message: ClientMessage): void {
    switch (message.type) {
      case MessageType.CLOCK_SYNC_REQUEST:
        handleClockSyncRequest(conn, message);
        break;

      case MessageType.CREATE_ROOM: {
        try {
          const room = this.roomManager.createRoom(
            message.roomId,
            message.initialBodies,
            message.gravity
          );
          conn.send(encodeMessage({
            type: MessageType.ROOM_CREATED,
            roomId: room.id,
          }));
        } catch (err) {
          conn.send(encodeMessage({
            type: MessageType.ERROR,
            message: (err as Error).message,
          }));
        }
        break;
      }

      case MessageType.JOIN_ROOM: {
        const room = this.roomManager.getRoom(message.roomId);
        if (!room) {
          conn.send(encodeMessage({
            type: MessageType.ERROR,
            message: `Room "${message.roomId}" not found`,
          }));
          return;
        }

        // Leave current room if in one
        if (conn.roomId) {
          const currentRoom = this.roomManager.getRoom(conn.roomId);
          currentRoom?.removeClient(conn);
        }

        room.addClient(conn);
        break;
      }

      case MessageType.LEAVE_ROOM: {
        if (conn.roomId) {
          const room = this.roomManager.getRoom(conn.roomId);
          room?.removeClient(conn);
        }
        break;
      }

      case MessageType.CLIENT_INPUT: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          room.bufferInput(conn.id, message.input);
        }
        break;
      }

      case MessageType.ADD_BODY: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          try {
            if (this.logger.isLevelEnabled('debug')) {
              this.logger.debug({ clientId: conn.id, ...describeShapeParams(message.body.id, message.body.shape) }, 'add body');
            }
            // If the client requested ownership, overwrite with the real sender ID
            // to prevent spoofing. If ownerId is not set, the body has no owner.
            if (message.body.ownerId) {
              message.body.ownerId = conn.id;
            }
            room.addBody(message.body);
          } catch (err) {
            this.logger.error({ clientId: conn.id, bodyId: message.body.id, err }, 'add body failed');
            conn.send(encodeMessage({
              type: MessageType.ERROR,
              message: (err as Error).message,
            }));
          }
        }
        break;
      }

      case MessageType.REMOVE_BODY: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          room.removeBody(message.bodyId);
        }
        break;
      }

      case MessageType.START_SIMULATION: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          room.startSimulation();
        }
        break;
      }

      case MessageType.BODY_EVENT: {
        if (!conn.roomId) return;
        // Rebroadcast body events to all clients in the room
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          // The room broadcast is handled by forwarding the message
          // For now, we just log it
          this.logger.debug({ clientId: conn.id, eventType: message.eventType, bodyId: message.bodyId }, 'body event');
        }
        break;
      }

      case MessageType.ADD_CONSTRAINT: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          try {
            room.addConstraint(message.constraint);
          } catch (err) {
            conn.send(encodeMessage({
              type: MessageType.ERROR,
              message: (err as Error).message,
            }));
          }
        }
        break;
      }

      case MessageType.REMOVE_CONSTRAINT: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          room.removeConstraint(message.constraintId);
        }
        break;
      }

      case MessageType.SET_FLUID: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          try {
            room.setFluid(message);
          } catch (err) {
            conn.send(encodeMessage({ type: MessageType.ERROR, message: (err as Error).message }));
          }
        }
        break;
      }

      case MessageType.UPDATE_CONSTRAINT: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          room.updateConstraint(message.constraintId, message.updates);
        }
        break;
      }

      case MessageType.SHAPE_CAST_REQUEST: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          room.handleShapeCastQuery(conn, message.request);
        }
        break;
      }

      case MessageType.SHAPE_PROXIMITY_REQUEST: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          room.handleShapeProximityQuery(conn, message.request);
        }
        break;
      }

      case MessageType.POINT_PROXIMITY_REQUEST: {
        if (!conn.roomId) return;
        const room = this.roomManager.getRoom(conn.roomId);
        if (room) {
          room.handlePointProximityQuery(conn, message.request);
        }
        break;
      }
    }
  }

  private handleDisconnect(conn: ClientConnection): void {
    this.logger.info({ clientId: conn.id }, 'client disconnected');

    if (conn.roomId) {
      const room = this.roomManager.getRoom(conn.roomId);
      room?.removeClient(conn);
    }

    this.connections.delete(conn.id);
  }

  stop(): void {
    // Destroy all rooms
    for (const roomId of this.roomManager.getAllRoomIds()) {
      this.roomManager.destroyRoom(roomId);
    }

    // Close all connections
    for (const [, conn] of this.connections) {
      conn.ws.close();
    }
    this.connections.clear();

    // Close servers
    this.wss?.close();
    this.wss = null;
    this.httpServer?.close();
    this.httpServer = null;
  }

  getRoomManager(): RoomManager {
    return this.roomManager;
  }
}

/**
 * Debug summary of a body's shape: its type and, for mesh-like shapes, the
 * runtime type of each array parameter (useful when typed arrays arrive as
 * plain objects after decoding).
 */
function describeShapeParams(bodyId: string, shape: { type: string; params: unknown }): Record<string, unknown> {
  const arrayTypes = (params: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [key, val] of Object.entries((params ?? {}) as Record<string, unknown>)) {
      if (val && typeof val === 'object') out[key] = Object.prototype.toString.call(val);
    }
    return out;
  };
  const summary: Record<string, unknown> = { bodyId, shapeType: shape.type };
  if (shape.type === 'convex_hull' || shape.type === 'mesh' || shape.type === 'heightfield') {
    summary.params = arrayTypes(shape.params);
  } else if (shape.type === 'container') {
    const children = (shape.params as { children?: Array<{ shape: { type: string; params: unknown } }> }).children ?? [];
    summary.children = children.map((c) => ({ shapeType: c.shape.type, params: arrayTypes(c.shape.params) }));
  }
  return summary;
}
