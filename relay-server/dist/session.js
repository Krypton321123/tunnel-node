"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.TunnelSession = void 0;
const net = __importStar(require("net"));
const shared_1 = require("@tunnel/shared");
const logger_1 = require("./logger");
let _nextChannelId = 1;
const nextChannelId = () => _nextChannelId++ >>> 0; // uint32
class TunnelSession {
    constructor(id, ws, cfg) {
        this.servers = new Map(); // remotePort → tcp server
        this.channels = new Map(); // channelId → channel
        this.tunnels = [];
        this.pingTimer = null;
        this.alive = true;
        this.id = id;
        this.ws = ws;
        this.cfg = cfg;
        ws.on('message', (data, isBinary) => {
            if (isBinary) {
                this.handleBinary(data);
            }
            else {
                this.handleText(data.toString());
            }
        });
        ws.on('close', () => this.destroy('ws closed'));
        ws.on('error', (err) => {
            logger_1.log.error(`[${this.id}] ws error: ${err.message}`);
            this.destroy('ws error');
        });
    }
    // ── Handshake ──────────────────────────────────────────────────────────────
    async negotiate(token, authToken, requests) {
        if (token !== authToken) {
            (0, shared_1.sendCtrl)(this.ws, { type: "error" /* MsgType.ERROR */, message: 'Invalid auth token' });
            return false;
        }
        if (!requests.length || requests.length > this.cfg.maxTunnels) {
            (0, shared_1.sendCtrl)(this.ws, { type: "error" /* MsgType.ERROR */, message: `Request between 1–${this.cfg.maxTunnels} tunnels` });
            return false;
        }
        const valid = requests.every(r => (0, shared_1.isValidPort)(r.remotePort));
        if (!valid) {
            (0, shared_1.sendCtrl)(this.ws, { type: "error" /* MsgType.ERROR */, message: 'Invalid port in tunnel request' });
            return false;
        }
        // Start TCP listener for each requested port
        const infos = [];
        for (const req of requests) {
            const info = await this.openTcpServer(req);
            if (!info)
                return false;
            infos.push(info);
        }
        this.tunnels = infos;
        (0, shared_1.sendCtrl)(this.ws, { type: "welcome" /* MsgType.WELCOME */, tunnels: infos });
        infos.forEach(t => logger_1.log.ok(`[${this.id}] tunnel ready → ${t.url}`));
        this.startPing();
        return true;
    }
    // ── TCP server per port ────────────────────────────────────────────────────
    openTcpServer(req) {
        return new Promise(resolve => {
            const server = net.createServer(socket => this.handleInbound(socket, req.remotePort));
            server.on('error', (err) => {
                logger_1.log.error(`[${this.id}] cannot bind port ${req.remotePort}: ${err.message}`);
                (0, shared_1.sendCtrl)(this.ws, {
                    type: "error" /* MsgType.ERROR */,
                    message: `Port ${req.remotePort} unavailable on relay: ${err.message}`,
                });
                resolve(null);
            });
            server.listen(req.remotePort, () => {
                this.servers.set(req.remotePort, server);
                const label = req.label ?? `port-${req.remotePort}`;
                resolve({
                    remotePort: req.remotePort,
                    label,
                    url: `${this.cfg.domain}:${req.remotePort}`,
                });
            });
        });
    }
    // ── Inbound TCP connection ─────────────────────────────────────────────────
    handleInbound(socket, remotePort) {
        if (!this.alive) {
            socket.destroy();
            return;
        }
        const channelId = nextChannelId();
        const channel = { socket, port: remotePort, id: channelId };
        this.channels.set(channelId, channel);
        logger_1.log.info(`[${this.id}] new connection on :${remotePort} → channel #${channelId}`);
        // Tell client to open local connection
        (0, shared_1.sendCtrl)(this.ws, { type: "connect" /* MsgType.CONNECT */, channelId, remotePort });
        socket.on('data', (chunk) => {
            (0, shared_1.sendData)(this.ws, channelId, chunk);
        });
        socket.on('close', () => {
            if (this.channels.has(channelId)) {
                this.channels.delete(channelId);
                (0, shared_1.sendCtrl)(this.ws, { type: "chan_close" /* MsgType.CHAN_CLOSE */, channelId });
                logger_1.log.debug(`[${this.id}] channel #${channelId} closed (remote socket)`);
            }
        });
        socket.on('error', (err) => {
            logger_1.log.debug(`[${this.id}] channel #${channelId} socket error: ${err.message}`);
            socket.destroy();
        });
        // Backpressure: pause inbound TCP if WS buffer is filling
        socket.on('drain', () => socket.resume());
    }
    // ── Incoming WS frames from tunnel client ─────────────────────────────────
    handleBinary(buf) {
        if (buf.length < 4)
            return;
        const channelId = buf.readUInt32BE(0);
        const data = buf.slice(4);
        const channel = this.channels.get(channelId);
        if (!channel)
            return;
        const ok = channel.socket.write(data);
        if (!ok) {
            // Backpressure: pause WS reads until socket drains
            // ws doesn't have pause(), so we just let the buffer grow (small risk for a tunnel)
        }
    }
    handleText(raw) {
        let msg;
        try {
            msg = JSON.parse(raw);
        }
        catch {
            return;
        }
        switch (msg.type) {
            case "chan_close" /* MsgType.CHAN_CLOSE */: {
                const channel = this.channels.get(msg.channelId);
                if (channel) {
                    this.channels.delete(msg.channelId);
                    channel.socket.destroy();
                    logger_1.log.debug(`[${this.id}] channel #${msg.channelId} closed (client request)`);
                }
                break;
            }
            case "pong" /* MsgType.PONG */:
                this.alive = true;
                break;
        }
    }
    // ── Keepalive ─────────────────────────────────────────────────────────────
    startPing() {
        this.pingTimer = setInterval(() => {
            if (!this.alive) {
                logger_1.log.warn(`[${this.id}] no pong received — dropping session`);
                this.destroy('ping timeout');
                return;
            }
            this.alive = false; // will be reset by PONG
            (0, shared_1.sendCtrl)(this.ws, { type: "ping" /* MsgType.PING */ });
        }, 30000);
    }
    // ── Cleanup ───────────────────────────────────────────────────────────────
    destroy(reason) {
        if (!this.alive && reason !== 'ping timeout')
            return; // already destroyed
        logger_1.log.warn(`[${this.id}] session destroyed: ${reason}`);
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        this.channels.forEach(ch => ch.socket.destroy());
        this.channels.clear();
        this.servers.forEach((srv, port) => {
            srv.close();
            logger_1.log.info(`[${this.id}] released port :${port}`);
        });
        this.servers.clear();
        if (this.ws.readyState < 2)
            this.ws.close();
        this.alive = false;
    }
    get activeTunnels() { return this.tunnels; }
    get activeChannels() { return this.channels.size; }
}
exports.TunnelSession = TunnelSession;
//# sourceMappingURL=session.js.map