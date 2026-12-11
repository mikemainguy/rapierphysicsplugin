import type {
  BodyDescriptor,
  BodyUpdates,
  BodyState,
  ClientInput,
  CollisionEventData,
  ConstraintDescriptor,
  ConstraintUpdates,
  RoomSnapshot,
  Vec3,
  ShapeCastRequest,
  ShapeCastResponse,
  ShapeProximityRequest,
  ShapeProximityResponse,
  PointProximityRequest,
  PointProximityResponse,
} from './types.js';
import type { FluidSettings, BodyFluidSettings } from './fluids.js';

export enum MessageType {
  CLOCK_SYNC_REQUEST = 'clock_sync_request',
  CLOCK_SYNC_RESPONSE = 'clock_sync_response',
  JOIN_ROOM = 'join_room',
  LEAVE_ROOM = 'leave_room',
  ROOM_JOINED = 'room_joined',
  ROOM_STATE = 'room_state',
  CLIENT_INPUT = 'client_input',
  BODY_EVENT = 'body_event',
  ADD_BODY = 'add_body',
  REMOVE_BODY = 'remove_body',
  UPDATE_BODY = 'update_body',
  CREATE_ROOM = 'create_room',
  ROOM_CREATED = 'room_created',
  START_SIMULATION = 'start_simulation',
  SIMULATION_STARTED = 'simulation_started',
  COLLISION_EVENTS = 'collision_events',
  ADD_CONSTRAINT = 'add_constraint',
  REMOVE_CONSTRAINT = 'remove_constraint',
  UPDATE_CONSTRAINT = 'update_constraint',
  SET_FLUID = 'set_fluid',
  MESH_BINARY = 'mesh_binary',
  SHAPE_CAST_REQUEST = 'shape_cast_request',
  SHAPE_CAST_RESPONSE = 'shape_cast_response',
  SHAPE_PROXIMITY_REQUEST = 'shape_proximity_request',
  SHAPE_PROXIMITY_RESPONSE = 'shape_proximity_response',
  POINT_PROXIMITY_REQUEST = 'point_proximity_request',
  POINT_PROXIMITY_RESPONSE = 'point_proximity_response',
  ERROR = 'error',
}

// --- Client → Server messages ---

export interface ClockSyncRequestMessage {
  type: MessageType.CLOCK_SYNC_REQUEST;
  clientTimestamp: number;
}

export interface JoinRoomMessage {
  type: MessageType.JOIN_ROOM;
  roomId: string;
}

export interface LeaveRoomMessage {
  type: MessageType.LEAVE_ROOM;
}

export interface ClientInputMessage {
  type: MessageType.CLIENT_INPUT;
  input: ClientInput;
}

export interface AddBodyMessage {
  type: MessageType.ADD_BODY;
  body: BodyDescriptor;
  bodyIndex?: number;
}

export interface RemoveBodyMessage {
  type: MessageType.REMOVE_BODY;
  bodyId: string;
}

/**
 * A change to a body after it was added: whether it is a trigger, and its
 * collision filter masks. The server applies it and passes it on to the other
 * clients. Servers before 1.0.24 ignore it.
 */
export interface UpdateBodyMessage {
  type: MessageType.UPDATE_BODY;
  bodyId: string;
  updates: BodyUpdates;
}

export interface CreateRoomMessage {
  type: MessageType.CREATE_ROOM;
  roomId: string;
  initialBodies: BodyDescriptor[];
  gravity?: Vec3;
}

export interface StartSimulationMessage {
  type: MessageType.START_SIMULATION;
}

export interface BodyEventMessage {
  type: MessageType.BODY_EVENT;
  bodyId: string;
  eventType: string;
  data: unknown;
}

export interface AddConstraintMessage {
  type: MessageType.ADD_CONSTRAINT;
  constraint: ConstraintDescriptor;
}

export interface RemoveConstraintMessage {
  type: MessageType.REMOVE_CONSTRAINT;
  constraintId: string;
}

export interface UpdateConstraintMessage {
  type: MessageType.UPDATE_CONSTRAINT;
  constraintId: string;
  updates: ConstraintUpdates;
}

/**
 * Fluid settings for the room: the medium around everything, a trigger body
 * holding a fluid (by body id), or one body's drag settings. null clears them.
 */
export type SetFluidMessage =
  | { type: MessageType.SET_FLUID; target: 'medium'; settings: FluidSettings | null }
  | { type: MessageType.SET_FLUID; target: 'region'; bodyId: string; settings: FluidSettings | null }
  | { type: MessageType.SET_FLUID; target: 'drag'; bodyId: string; settings: BodyFluidSettings | null };

export interface MeshBinaryMessage {
  type: MessageType.MESH_BINARY;
  bodyId: string;
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  colors?: Float32Array;
  indices: Uint32Array;
  diffuseColor?: { r: number; g: number; b: number };
  specularColor?: { r: number; g: number; b: number };
}

// --- Shape query messages (Client → Server) ---

export interface ShapeCastRequestMessage {
  type: MessageType.SHAPE_CAST_REQUEST;
  request: ShapeCastRequest;
}

export interface ShapeProximityRequestMessage {
  type: MessageType.SHAPE_PROXIMITY_REQUEST;
  request: ShapeProximityRequest;
}

export interface PointProximityRequestMessage {
  type: MessageType.POINT_PROXIMITY_REQUEST;
  request: PointProximityRequest;
}

// --- Shape query messages (Server → Client) ---

export interface ShapeCastResponseMessage {
  type: MessageType.SHAPE_CAST_RESPONSE;
  response: ShapeCastResponse;
}

export interface ShapeProximityResponseMessage {
  type: MessageType.SHAPE_PROXIMITY_RESPONSE;
  response: ShapeProximityResponse;
}

export interface PointProximityResponseMessage {
  type: MessageType.POINT_PROXIMITY_RESPONSE;
  response: PointProximityResponse;
}

// --- Server → Client messages ---

export interface ClockSyncResponseMessage {
  type: MessageType.CLOCK_SYNC_RESPONSE;
  clientTimestamp: number;
  serverTimestamp: number;
}

export interface RoomJoinedMessage {
  type: MessageType.ROOM_JOINED;
  roomId: string;
  snapshot: RoomSnapshot;
  clientId: string;
  simulationRunning: boolean;
  bodyIdMap?: Record<string, number>;
  constraints?: ConstraintDescriptor[];
  bodies?: BodyDescriptor[];
}

export interface RoomStateMessage {
  type: MessageType.ROOM_STATE;
  tick: number;
  timestamp: number;
  bodies: BodyState[];
  isDelta?: boolean;
}

export interface RoomCreatedMessage {
  type: MessageType.ROOM_CREATED;
  roomId: string;
}

export interface SimulationStartedMessage {
  type: MessageType.SIMULATION_STARTED;
  snapshot: RoomSnapshot;
  bodyIdMap?: Record<string, number>;
  constraints?: ConstraintDescriptor[];
  bodies?: BodyDescriptor[];
}

export interface CollisionEventsMessage {
  type: MessageType.COLLISION_EVENTS;
  tick: number;
  events: CollisionEventData[];
}

export interface ErrorMessage {
  type: MessageType.ERROR;
  message: string;
}

export type ClientMessage =
  | ClockSyncRequestMessage
  | JoinRoomMessage
  | LeaveRoomMessage
  | ClientInputMessage
  | AddBodyMessage
  | RemoveBodyMessage
  | UpdateBodyMessage
  | CreateRoomMessage
  | StartSimulationMessage
  | BodyEventMessage
  | AddConstraintMessage
  | RemoveConstraintMessage
  | UpdateConstraintMessage
  | SetFluidMessage
  | MeshBinaryMessage
  | ShapeCastRequestMessage
  | ShapeProximityRequestMessage
  | PointProximityRequestMessage;

export type ServerMessage =
  | ClockSyncResponseMessage
  | RoomJoinedMessage
  | RoomStateMessage
  | RoomCreatedMessage
  | SimulationStartedMessage
  | CollisionEventsMessage
  | ErrorMessage
  | AddBodyMessage
  | RemoveBodyMessage
  | UpdateBodyMessage
  | BodyEventMessage
  | AddConstraintMessage
  | RemoveConstraintMessage
  | UpdateConstraintMessage
  | MeshBinaryMessage
  | ShapeCastResponseMessage
  | ShapeProximityResponseMessage
  | PointProximityResponseMessage;
