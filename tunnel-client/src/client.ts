import * as net from 'net';
import { WebSocket } from 'ws';
import {
  MsgType, TunnelRequest, TunnelInfo,
  ConnectMsg, AnyControlMsg,
  sendCtrl, sendData, parseMsg,
  PROTOCOL_VERSION,
} from '@tunnel/shared';
import { log } from './logger';

export interface ClientConfig {
  relayUrl   : string;   // e.g. ws://relay.example.com:4000
  token      : string;
  tunnels    : TunnelRequest[];
  /** Max reconnect attempts (0 = infinite) */
  maxRetries : number;
}

const BACKOFF_BASE    = 1_000;
const BACKOFF_MAX     = 30_000;
const BACKOFF_FACTOR  = 1.6;

export class TunnelClient {
  private cfg        : ClientConfig;
  private ws         : WebSocket | null = null;
  private channels   = new Map<number, net.Socket>();
  private retries    = 0;
  private destroyed  = false;
  private reconnectTimer: NodeJS.Timeout | null = null;

  /** Called once after WELCOME with the confirmed tunnel list */
  onTunnelsReady?: (tunnels: TunnelInfo[]) => void;
  onDisconnected?: () => void;

  constructor(cfg: ClientConfig) {
    this.cfg = cfg;
  }

  // ── Connect ───────────────────────────────────────────────────────────────

  connect(): void {
    if (this.destroyed) return;

    log.info(`Connecting to relay ${this.cfg.relayUrl} …`);

    const ws = new WebSocket(this.cfg.relayUrl, {
      handshakeTimeout: 10_000,
    });
    this.ws = ws;

    ws.on('open', () => {
      log.ok('WebSocket connected — sending HELLO');
      this.retries = 0;
      sendCtrl(ws, {
        type    : MsgType.HELLO,
        token   : this.cfg.token,
        tunnels : this.cfg.tunnels,
        version : PROTOCOL_VERSION,
      });
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.handleBinary(data as Buffer);
      } else {
        this.handleText(data.toString());
      }
    });

    ws.on('close', (code, reason) => {
      log.warn(`WS closed [${code}] ${reason.toString() || '(no reason)'}`);
      this.closeAllChannels();
      this.onDisconnected?.();
      this.scheduleReconnect();
    });

    ws.on('error', (err) => {
      log.error(`WS error: ${err.message}`);
      // 'close' fires after 'error', reconnect handled there
    });
  }

  // ── Incoming control frames ───────────────────────────────────────────────

  private handleText(raw: string): void {
    const msg = parseMsg(raw);
    if (!msg) return;

    switch (msg.type) {

      case MsgType.WELCOME: {
        log.ok('Relay accepted tunnels:');
        msg.tunnels.forEach(t =>
          log.ok(`  ${t.label.padEnd(20)} ← ${t.url}`)
        );
        this.onTunnelsReady?.(msg.tunnels);
        break;
      }

      case MsgType.CONNECT: {
        this.openLocalConnection(msg as ConnectMsg);
        break;
      }

      case MsgType.ERROR: {
        log.error(`Relay error: ${msg.message}`);
        this.ws?.close();
        break;
      }

      case MsgType.PING: {
        sendCtrl(this.ws!, { type: MsgType.PONG });
        break;
      }
    }
  }

  // ── Incoming data frames ──────────────────────────────────────────────────

  private handleBinary(buf: Buffer): void {
    if (buf.length < 4) return;
    const channelId = buf.readUInt32BE(0);
    const data      = buf.slice(4);
    const socket    = this.channels.get(channelId);

    if (!socket) {
      log.debug(`data for unknown channel #${channelId} — ignoring`);
      return;
    }
    socket.write(data);
  }

  // ── Open local TCP connection for an inbound channel ─────────────────────

  private openLocalConnection(msg: ConnectMsg): void {
    const { channelId, remotePort } = msg;

    log.info(`New channel #${channelId} for port ${remotePort} → localhost:${remotePort}`);

    const socket = net.createConnection({ host: '127.0.0.1', port: remotePort });

    socket.on('connect', () => {
      log.debug(`channel #${channelId} local socket connected`);
      this.channels.set(channelId, socket);
    });

    socket.on('data', (chunk: Buffer) => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        sendData(this.ws, channelId, chunk);
      }
    });

    socket.on('close', () => {
      if (this.channels.has(channelId)) {
        this.channels.delete(channelId);
        sendCtrl(this.ws!, { type: MsgType.CHAN_CLOSE, channelId });
        log.debug(`channel #${channelId} local socket closed`);
      }
    });

    socket.on('error', (err: NodeJS.ErrnoException) => {
      log.error(`channel #${channelId} local error: ${err.message}`);
      this.channels.delete(channelId);
      sendCtrl(this.ws!, { type: MsgType.CHAN_CLOSE, channelId });
      socket.destroy();
    });

    // Connection timeout
    socket.setTimeout(10_000);
    socket.on('timeout', () => {
      log.warn(`channel #${channelId} local connect timeout`);
      socket.destroy();
    });
  }

  // ── Cleanup helpers ───────────────────────────────────────────────────────

  private closeAllChannels(): void {
    this.channels.forEach(s => s.destroy());
    this.channels.clear();
  }

  // ── Reconnect with exponential backoff ───────────────────────────────────

  private scheduleReconnect(): void {
    if (this.destroyed) return;
    if (this.cfg.maxRetries > 0 && this.retries >= this.cfg.maxRetries) {
      log.error(`Max retries (${this.cfg.maxRetries}) reached — giving up`);
      return;
    }

    const delay = Math.min(
      BACKOFF_BASE * Math.pow(BACKOFF_FACTOR, this.retries),
      BACKOFF_MAX
    );
    this.retries++;
    log.info(`Reconnecting in ${Math.round(delay / 1000)}s (attempt ${this.retries})…`);

    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  // ── Destroy ───────────────────────────────────────────────────────────────

  destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.closeAllChannels();
    this.ws?.close();
  }
}
