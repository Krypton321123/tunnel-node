/**
 * @tunnel/shared — Protocol definitions & frame helpers
 *
 * Control plane  : newline-delimited JSON over WebSocket (text frames)
 * Data plane     : binary WebSocket frames
 *                  [ 4 bytes: channelId uint32BE ][ N bytes: payload ]
 */
export declare const enum MsgType {
    HELLO = "hello",// authenticate + declare desired tunnels
    DATA = "data",// (binary frame — never appears as JSON)
    CHAN_CLOSE = "chan_close",// tell relay the local TCP socket closed
    WELCOME = "welcome",// tunnel list confirmed
    CONNECT = "connect",// new inbound connection arrived for a tunnel
    ERROR = "error",// fatal error; relay will close
    PING = "ping",
    PONG = "pong"
}
export interface TunnelRequest {
    /** Remote TCP port the relay should open (e.g. 3000, 5800, 2233, 1433) */
    remotePort: number;
    /** Optional label for logging / dashboard */
    label?: string;
}
export interface TunnelInfo {
    remotePort: number;
    label: string;
    /** Full connection string clients can use, e.g. tcp://relay.example.com:3000 */
    url: string;
}
export interface HelloMsg {
    type: MsgType.HELLO;
    token: string;
    tunnels: TunnelRequest[];
    /** Client version for future compat checks */
    version: string;
}
export interface ChanCloseMsg {
    type: MsgType.CHAN_CLOSE;
    channelId: number;
}
export interface PongMsg {
    type: MsgType.PONG;
}
export interface WelcomeMsg {
    type: MsgType.WELCOME;
    tunnels: TunnelInfo[];
}
export interface ConnectMsg {
    type: MsgType.CONNECT;
    channelId: number;
    /** Which of the client's registered ports this connection is for */
    remotePort: number;
}
export interface ErrorMsg {
    type: MsgType.ERROR;
    message: string;
}
export interface PingMsg {
    type: MsgType.PING;
}
export type RelayToClient = WelcomeMsg | ConnectMsg | ErrorMsg | PingMsg;
export type ClientToRelay = HelloMsg | ChanCloseMsg | PongMsg;
export type AnyControlMsg = RelayToClient | ClientToRelay;
export declare const FRAME_HEADER_BYTES = 4;
export declare const PROTOCOL_VERSION = "1";
export declare function encodeFrame(channelId: number, data: Buffer): Buffer;
export declare function decodeFrame(buffer: Buffer): {
    channelId: number;
    data: Buffer;
} | null;
type ReadyState = 0 | 1 | 2 | 3;
export interface WsSendable {
    readyState: ReadyState;
    send(data: string | Buffer, cb?: (err?: Error) => void): void;
}
export declare function sendCtrl(ws: WsSendable, msg: AnyControlMsg): void;
export declare function sendData(ws: WsSendable, channelId: number, data: Buffer): void;
export declare function parseMsg(raw: string): AnyControlMsg | null;
export declare function isValidPort(p: number): boolean;
export {};
//# sourceMappingURL=index.d.ts.map