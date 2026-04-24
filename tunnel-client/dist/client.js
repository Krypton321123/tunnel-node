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
exports.TunnelClient = void 0;
const net = __importStar(require("net"));
const ws_1 = require("ws");
const shared_1 = require("@tunnel/shared");
const logger_1 = require("./logger");
const BACKOFF_BASE = 1000;
const BACKOFF_MAX = 30000;
const BACKOFF_FACTOR = 1.6;
class TunnelClient {
    constructor(cfg) {
        this.ws = null;
        this.channels = new Map();
        this.retries = 0;
        this.destroyed = false;
        this.reconnectTimer = null;
        this.cfg = cfg;
    }
    // ── Connect ───────────────────────────────────────────────────────────────
    connect() {
        if (this.destroyed)
            return;
        logger_1.log.info(`Connecting to relay ${this.cfg.relayUrl} …`);
        const ws = new ws_1.WebSocket(this.cfg.relayUrl, {
            handshakeTimeout: 10000,
        });
        this.ws = ws;
        ws.on('open', () => {
            logger_1.log.ok('WebSocket connected — sending HELLO');
            this.retries = 0;
            (0, shared_1.sendCtrl)(ws, {
                type: "hello" /* MsgType.HELLO */,
                token: this.cfg.token,
                tunnels: this.cfg.tunnels,
                version: shared_1.PROTOCOL_VERSION,
            });
        });
        ws.on('message', (data, isBinary) => {
            if (isBinary) {
                this.handleBinary(data);
            }
            else {
                this.handleText(data.toString());
            }
        });
        ws.on('close', (code, reason) => {
            logger_1.log.warn(`WS closed [${code}] ${reason.toString() || '(no reason)'}`);
            this.closeAllChannels();
            this.onDisconnected?.();
            this.scheduleReconnect();
        });
        ws.on('error', (err) => {
            logger_1.log.error(`WS error: ${err.message}`);
            // 'close' fires after 'error', reconnect handled there
        });
    }
    // ── Incoming control frames ───────────────────────────────────────────────
    handleText(raw) {
        const msg = (0, shared_1.parseMsg)(raw);
        if (!msg)
            return;
        switch (msg.type) {
            case "welcome" /* MsgType.WELCOME */: {
                logger_1.log.ok('Relay accepted tunnels:');
                msg.tunnels.forEach(t => logger_1.log.ok(`  ${t.label.padEnd(20)} ← ${t.url}`));
                this.onTunnelsReady?.(msg.tunnels);
                break;
            }
            case "connect" /* MsgType.CONNECT */: {
                this.openLocalConnection(msg);
                break;
            }
            case "error" /* MsgType.ERROR */: {
                logger_1.log.error(`Relay error: ${msg.message}`);
                this.ws?.close();
                break;
            }
            case "ping" /* MsgType.PING */: {
                (0, shared_1.sendCtrl)(this.ws, { type: "pong" /* MsgType.PONG */ });
                break;
            }
        }
    }
    // ── Incoming data frames ──────────────────────────────────────────────────
    handleBinary(buf) {
        if (buf.length < 4)
            return;
        const channelId = buf.readUInt32BE(0);
        const data = buf.slice(4);
        const socket = this.channels.get(channelId);
        if (!socket) {
            logger_1.log.debug(`data for unknown channel #${channelId} — ignoring`);
            return;
        }
        socket.write(data);
    }
    // ── Open local TCP connection for an inbound channel ─────────────────────
    openLocalConnection(msg) {
        const { channelId, remotePort } = msg;
        logger_1.log.info(`New channel #${channelId} for port ${remotePort} → localhost:${remotePort}`);
        const socket = net.createConnection({ host: '127.0.0.1', port: remotePort });
        socket.on('connect', () => {
            logger_1.log.debug(`channel #${channelId} local socket connected`);
            this.channels.set(channelId, socket);
        });
        socket.on('data', (chunk) => {
            if (this.ws?.readyState === ws_1.WebSocket.OPEN) {
                (0, shared_1.sendData)(this.ws, channelId, chunk);
            }
        });
        socket.on('close', () => {
            if (this.channels.has(channelId)) {
                this.channels.delete(channelId);
                (0, shared_1.sendCtrl)(this.ws, { type: "chan_close" /* MsgType.CHAN_CLOSE */, channelId });
                logger_1.log.debug(`channel #${channelId} local socket closed`);
            }
        });
        socket.on('error', (err) => {
            logger_1.log.error(`channel #${channelId} local error: ${err.message}`);
            this.channels.delete(channelId);
            (0, shared_1.sendCtrl)(this.ws, { type: "chan_close" /* MsgType.CHAN_CLOSE */, channelId });
            socket.destroy();
        });
        // Connection timeout
        socket.setTimeout(10000);
        socket.on('timeout', () => {
            logger_1.log.warn(`channel #${channelId} local connect timeout`);
            socket.destroy();
        });
    }
    // ── Cleanup helpers ───────────────────────────────────────────────────────
    closeAllChannels() {
        this.channels.forEach(s => s.destroy());
        this.channels.clear();
    }
    // ── Reconnect with exponential backoff ───────────────────────────────────
    scheduleReconnect() {
        if (this.destroyed)
            return;
        if (this.cfg.maxRetries > 0 && this.retries >= this.cfg.maxRetries) {
            logger_1.log.error(`Max retries (${this.cfg.maxRetries}) reached — giving up`);
            return;
        }
        const delay = Math.min(BACKOFF_BASE * Math.pow(BACKOFF_FACTOR, this.retries), BACKOFF_MAX);
        this.retries++;
        logger_1.log.info(`Reconnecting in ${Math.round(delay / 1000)}s (attempt ${this.retries})…`);
        this.reconnectTimer = setTimeout(() => this.connect(), delay);
    }
    // ── Destroy ───────────────────────────────────────────────────────────────
    destroy() {
        this.destroyed = true;
        if (this.reconnectTimer)
            clearTimeout(this.reconnectTimer);
        this.closeAllChannels();
        this.ws?.close();
    }
}
exports.TunnelClient = TunnelClient;
//# sourceMappingURL=client.js.map