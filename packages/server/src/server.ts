import { createServer, type Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type RAPIER from '@dimforge/rapier3d-compat';
import {
  MessageType,
  decodeClientMessage,
  encodeMessage,
  DEFAULT_PORT,
} from '@rapierphysicsplugin/shared';
import type { ClientMessage, FluidSettings } from '@rapierphysicsplugin/shared';
import { RoomManager } from './room-manager.js';
import type { Room } from './room.js';
import { isAssetOpcode } from './asset-store.js';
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

        // Meshes, materials and textures are relayed and stored without decoding.
        if (isAssetOpcode(buf[0])) {
          if (conn.roomId) this.roomManager.getRoom(conn.roomId)?.relayAsset(conn.id, buf);
          return;
        }

        const message = decodeClientMessage(buf);
        this.handleMessage(conn, message);
      } catch (err) {
        this.logger.error({ clientId, err }, 'error processing message');
        sendError(conn, 'Invalid message format');
      }
    });

    ws.on('close', () => {
      this.handleDisconnect(conn);
    });

    ws.on('error', (err) => {
      this.logger.error({ clientId, err }, 'websocket error');
    });
  }

  /** The room a connection is in, if any. */
  private roomOf(conn: ClientConnection): Room | undefined {
    return conn.roomId ? this.roomManager.getRoom(conn.roomId) : undefined;
  }

  /** Runs a client's request. If it throws, the client is sent the reason and the connection carries on. */
  private attempt(conn: ClientConnection, action: () => void, onError?: (err: unknown) => void): void {
    try {
      action();
    } catch (err) {
      onError?.(err);
      sendError(conn, (err as Error).message);
    }
  }

  private handleMessage(conn: ClientConnection, message: ClientMessage): void {
    // Messages that don't need the sender to be in a room.
    switch (message.type) {
      case MessageType.CLOCK_SYNC_REQUEST:
        handleClockSyncRequest(conn, message);
        return;

      case MessageType.CREATE_ROOM:
        this.attempt(conn, () => {
          const created = this.roomManager.createRoom(message.roomId, message.initialBodies, message.gravity);
          conn.send(encodeMessage({ type: MessageType.ROOM_CREATED, roomId: created.id }));
        });
        return;

      case MessageType.JOIN_ROOM: {
        const target = this.roomManager.getRoom(message.roomId);
        if (!target) {
          sendError(conn, `Room "${message.roomId}" not found`);
          return;
        }
        this.roomOf(conn)?.removeClient(conn); // leave the current room first
        target.addClient(conn);
        return;
      }
    }

    // Everything else is for the sender's room, and is ignored without one.
    const room = this.roomOf(conn);
    if (!room) return;

    switch (message.type) {
      case MessageType.LEAVE_ROOM:
        room.removeClient(conn);
        break;

      case MessageType.CLIENT_INPUT:
        room.bufferInput(conn.id, message.input);
        break;

      case MessageType.ADD_BODY:
        this.attempt(conn, () => {
          if (this.logger.isLevelEnabled('debug')) {
            this.logger.debug({ clientId: conn.id, ...describeShapeParams(message.body.id, message.body.shape) }, 'add body');
          }
          // If the client requested ownership, overwrite with the real sender ID
          // to prevent spoofing. If ownerId is not set, the body has no owner.
          if (message.body.ownerId) {
            message.body.ownerId = conn.id;
          }
          room.addBody(message.body);
        }, (err) => this.logger.error({ clientId: conn.id, bodyId: message.body.id, err }, 'add body failed'));
        break;

      case MessageType.REMOVE_BODY:
        room.removeBody(message.bodyId);
        break;

      case MessageType.UPDATE_BODY:
        this.attempt(conn, () => room.updateBody(message.bodyId, message.updates, conn.id));
        break;

      case MessageType.START_SIMULATION:
        room.startSimulation();
        break;

      case MessageType.BODY_EVENT:
        // Not rebroadcast yet: only logged.
        this.logger.debug({ clientId: conn.id, eventType: message.eventType, bodyId: message.bodyId }, 'body event');
        break;

      case MessageType.ADD_CONSTRAINT:
        this.attempt(conn, () => room.addConstraint(message.constraint));
        break;

      case MessageType.REMOVE_CONSTRAINT:
        room.removeConstraint(message.constraintId);
        break;

      case MessageType.SET_FLUID:
        this.attempt(conn, () => room.setFluid(message));
        break;

      case MessageType.UPDATE_CONSTRAINT:
        room.updateConstraint(message.constraintId, message.updates);
        break;

      case MessageType.SHAPE_CAST_REQUEST:
        room.handleShapeCastQuery(conn, message.request);
        break;

      case MessageType.SHAPE_PROXIMITY_REQUEST:
        room.handleShapeProximityQuery(conn, message.request);
        break;

      case MessageType.POINT_PROXIMITY_REQUEST:
        room.handlePointProximityQuery(conn, message.request);
        break;
    }
  }

  private handleDisconnect(conn: ClientConnection): void {
    this.logger.info({ clientId: conn.id }, 'client disconnected');

    this.roomOf(conn)?.removeClient(conn);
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

function sendError(conn: ClientConnection, message: string): void {
  conn.send(encodeMessage({ type: MessageType.ERROR, message }));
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
