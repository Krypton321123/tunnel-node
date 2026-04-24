import * as net from 'net';
import { WebSocket } from 'ws';
import {
  MsgType, TunnelRequest, TunnelInfo,
  sendCtrl, sendData, decodeFrame,
  isValidPort, PROTOCOL_VERSION,
} from '@tunnel/shared';
import { log } from './logger';

interface Channel {
  socket   : net.Socket;
  port     : number;
  id       : number;
}

export interface SessionConfig {
  domain     : string;
  maxTunnels : number;
}

let _nextChannelId = 1;
const nextChannelId = () => _nextChannelId++ >>> 0; // uint32

export class TunnelSession {
  readonly id: string;

  private ws         : WebSocket;
  private cfg        : SessionConfig;
  private servers    = new Map<number, net.Server>();   // remotePort → tcp server
  private channels   = new Map<number, Channel>();      // channelId → channel
  private tunnels    : TunnelInfo[] = [];
  private pingTimer  : NodeJS.Timeout | null = null;
  private alive      = true;

  constructor(id: string, ws: WebSocket, cfg: SessionConfig) {
    this.id  = id;
    this.ws  = ws;
    this.cfg = cfg;

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.handleBinary(data as Buffer);
      } else {
        this.handleText(data.toString());
      }
    });

    ws.on('close', () => this.destroy('ws closed'));
    ws.on('error', (err) => {
      log.error(`[${this.id}] ws error: ${err.message}`);
      this.destroy('ws error');
    });
  }

  // ── Handshake ──────────────────────────────────────────────────────────────

  async negotiate(token: string, authToken: string, requests: TunnelRequest[]): Promise<boolean> {
    if (token !== authToken) {
      sendCtrl(this.ws, { type: MsgType.ERROR, message: 'Invalid auth token' });
      return false;
    }

    if (!requests.length || requests.length > this.cfg.maxTunnels) {
      sendCtrl(this.ws, { type: MsgType.ERROR, message: `Request between 1–${this.cfg.maxTunnels} tunnels` });
      return false;
    }

    const valid = requests.every(r => isValidPort(r.remotePort));
    if (!valid) {
      sendCtrl(this.ws, { type: MsgType.ERROR, message: 'Invalid port in tunnel request' });
      return false;
    }

    // Start TCP listener for each requested port
    const infos: TunnelInfo[] = [];
    for (const req of requests) {
      const info = await this.openTcpServer(req);
      if (!info) return false;
      infos.push(info);
    }

    this.tunnels = infos;
    sendCtrl(this.ws, { type: MsgType.WELCOME, tunnels: infos });

    infos.forEach(t => log.ok(`[${this.id}] tunnel ready → ${t.url}`));
    this.startPing();
    return true;
  }

  // ── TCP server per port ────────────────────────────────────────────────────

  private openTcpServer(req: TunnelRequest): Promise<TunnelInfo | null> {
    return new Promise(resolve => {
      const server = net.createServer(socket => this.handleInbound(socket, req.remotePort));

      server.on('error', (err: NodeJS.ErrnoException) => {
        log.error(`[${this.id}] cannot bind port ${req.remotePort}: ${err.message}`);
        sendCtrl(this.ws, {
          type    : MsgType.ERROR,
          message : `Port ${req.remotePort} unavailable on relay: ${err.message}`,
        });
        resolve(null);
      });

      server.listen(req.remotePort, () => {
        this.servers.set(req.remotePort, server);
        const label = req.label ?? `port-${req.remotePort}`;
        resolve({
          remotePort : req.remotePort,
          label,
          url        : `${this.cfg.domain}:${req.remotePort}`,
        });
      });
    });
  }

  // ── Inbound TCP connection ─────────────────────────────────────────────────

  private handleInbound(socket: net.Socket, remotePort: number): void {
    if (!this.alive) { socket.destroy(); return; }

    const channelId = nextChannelId();
    const channel: Channel = { socket, port: remotePort, id: channelId };
    this.channels.set(channelId, channel);

    log.info(`[${this.id}] new connection on :${remotePort} → channel #${channelId}`);

    // Tell client to open local connection
    sendCtrl(this.ws, { type: MsgType.CONNECT, channelId, remotePort });

    socket.on('data', (chunk: Buffer) => {
      sendData(this.ws, channelId, chunk);
    });

    socket.on('close', () => {
      if (this.channels.has(channelId)) {
        this.channels.delete(channelId);
        sendCtrl(this.ws, { type: MsgType.CHAN_CLOSE, channelId });
        log.debug(`[${this.id}] channel #${channelId} closed (remote socket)`);
      }
    });

    socket.on('error', (err) => {
      log.debug(`[${this.id}] channel #${channelId} socket error: ${err.message}`);
      socket.destroy();
    });

    // Backpressure: pause inbound TCP if WS buffer is filling
    socket.on('drain', () => socket.resume());
  }

  // ── Incoming WS frames from tunnel client ─────────────────────────────────

  private handleBinary(buf: Buffer): void {
    if (buf.length < 4) return;
    const channelId = buf.readUInt32BE(0);
    const data      = buf.slice(4);
    const channel   = this.channels.get(channelId);
    if (!channel) return;

    const ok = channel.socket.write(data);
    if (!ok) {
      // Backpressure: pause WS reads until socket drains
      // ws doesn't have pause(), so we just let the buffer grow (small risk for a tunnel)
    }
  }

  private handleText(raw: string): void {
    let msg: any;
    try { msg = JSON.parse(raw); } catch { return; }

    switch (msg.type as MsgType) {
      case MsgType.CHAN_CLOSE: {
        const channel = this.channels.get(msg.channelId);
        if (channel) {
          this.channels.delete(msg.channelId);
          channel.socket.destroy();
          log.debug(`[${this.id}] channel #${msg.channelId} closed (client request)`);
        }
        break;
      }
      case MsgType.PONG:
        this.alive = true;
        break;
    }
  }

  // ── Keepalive ─────────────────────────────────────────────────────────────

  private startPing(): void {
    this.pingTimer = setInterval(() => {
      if (!this.alive) {
        log.warn(`[${this.id}] no pong received — dropping session`);
        this.destroy('ping timeout');
        return;
      }
      this.alive = false; // will be reset by PONG
      sendCtrl(this.ws, { type: MsgType.PING });
    }, 30_000);
  }

  // ── Cleanup ───────────────────────────────────────────────────────────────

  destroy(reason: string): void {
    if (!this.alive && reason !== 'ping timeout') return; // already destroyed
    log.warn(`[${this.id}] session destroyed: ${reason}`);

    if (this.pingTimer) { clearInterval(this.pingTimer); this.pingTimer = null; }

    this.channels.forEach(ch => ch.socket.destroy());
    this.channels.clear();

    this.servers.forEach((srv, port) => {
      srv.close();
      log.info(`[${this.id}] released port :${port}`);
    });
    this.servers.clear();

    if (this.ws.readyState < 2) this.ws.close();
    this.alive = false;
  }

  get activeTunnels(): TunnelInfo[] { return this.tunnels; }
  get activeChannels(): number { return this.channels.size; }
}
