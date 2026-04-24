/**
 * @tunnel/shared — Protocol definitions & frame helpers
 *
 * Control plane  : newline-delimited JSON over WebSocket (text frames)
 * Data plane     : binary WebSocket frames
 *                  [ 4 bytes: channelId uint32BE ][ N bytes: payload ]
 */

// ─── Message Types ────────────────────────────────────────────────────────────

export const enum MsgType {
  // Client → Relay
  HELLO      = 'hello',      // authenticate + declare desired tunnels
  DATA       = 'data',       // (binary frame — never appears as JSON)
  CHAN_CLOSE = 'chan_close',  // tell relay the local TCP socket closed

  // Relay → Client
  WELCOME    = 'welcome',    // tunnel list confirmed
  CONNECT    = 'connect',    // new inbound connection arrived for a tunnel
  ERROR      = 'error',      // fatal error; relay will close
  PING       = 'ping',
  PONG       = 'pong',
}

// ─── Control-plane message shapes ────────────────────────────────────────────

export interface TunnelRequest {
  /** Remote TCP port the relay should open (e.g. 3000, 5800, 2233, 1433) */
  remotePort: number;
  /** Optional label for logging / dashboard */
  label?: string;
}

export interface TunnelInfo {
  remotePort : number;
  label      : string;
  /** Full connection string clients can use, e.g. tcp://relay.example.com:3000 */
  url        : string;
}

// Client → Relay
export interface HelloMsg {
  type    : MsgType.HELLO;
  token   : string;
  tunnels : TunnelRequest[];
  /** Client version for future compat checks */
  version : string;
}

export interface ChanCloseMsg {
  type      : MsgType.CHAN_CLOSE;
  channelId : number;
}

export interface PongMsg {
  type : MsgType.PONG;
}

// Relay → Client
export interface WelcomeMsg {
  type    : MsgType.WELCOME;
  tunnels : TunnelInfo[];
}

export interface ConnectMsg {
  type        : MsgType.CONNECT;
  channelId   : number;
  /** Which of the client's registered ports this connection is for */
  remotePort  : number;
}

export interface ErrorMsg {
  type    : MsgType.ERROR;
  message : string;
}

export interface PingMsg {
  type : MsgType.PING;
}

export type RelayToClient  = WelcomeMsg | ConnectMsg | ErrorMsg | PingMsg;
export type ClientToRelay  = HelloMsg | ChanCloseMsg | PongMsg;
export type AnyControlMsg  = RelayToClient | ClientToRelay;

// ─── Binary frame helpers ─────────────────────────────────────────────────────

export const FRAME_HEADER_BYTES = 4; // uint32 BE channel id
export const PROTOCOL_VERSION   = '1';

export function encodeFrame(channelId: number, data: Buffer): Buffer {
  const frame = Buffer.allocUnsafe(FRAME_HEADER_BYTES + data.length);
  frame.writeUInt32BE(channelId, 0);
  data.copy(frame, FRAME_HEADER_BYTES);
  return frame;
}

export function decodeFrame(buffer: Buffer): { channelId: number; data: Buffer } | null {
  if (buffer.length < FRAME_HEADER_BYTES) return null;
  const channelId = buffer.readUInt32BE(0);
  const data      = buffer.slice(FRAME_HEADER_BYTES);
  return { channelId, data };
}

// ─── WebSocket send helpers ───────────────────────────────────────────────────

type ReadyState = 0 | 1 | 2 | 3; // CONNECTING | OPEN | CLOSING | CLOSED

export interface WsSendable {
  readyState : ReadyState;
  send(data: string | Buffer, cb?: (err?: Error) => void): void;
}

export function sendCtrl(ws: WsSendable, msg: AnyControlMsg): void {
  if (ws.readyState !== 1) return;
  ws.send(JSON.stringify(msg));
}

export function sendData(ws: WsSendable, channelId: number, data: Buffer): void {
  if (ws.readyState !== 1) return;
  ws.send(encodeFrame(channelId, data));
}

// ─── Misc utils ───────────────────────────────────────────────────────────────

export function parseMsg(raw: string): AnyControlMsg | null {
  try {
    return JSON.parse(raw) as AnyControlMsg;
  } catch {
    return null;
  }
}

export function isValidPort(p: number): boolean {
  return Number.isInteger(p) && p >= 1 && p <= 65535;
}
