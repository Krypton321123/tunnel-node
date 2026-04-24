"use strict";
/**
 * @tunnel/relay-server
 *
 * Single process that:
 *  1. Accepts WebSocket connections from tunnel clients (control plane)
 *  2. For each authenticated client, opens TCP servers on requested ports
 *  3. Multiplexes inbound TCP data ↔ WS binary frames per session
 *
 * Environment variables:
 *   CONTROL_PORT   WS control plane port          (default: 4000)
 *   AUTH_TOKEN     Shared secret                  (default: changeme)
 *   DOMAIN         Public hostname of this relay   (default: localhost)
 *   MAX_TUNNELS    Max ports per client            (default: 10)
 *   DEBUG          Set to any value for verbose logs
 */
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
const http = __importStar(require("http"));
const ws_1 = require("ws");
const crypto_1 = require("crypto");
const shared_1 = require("@tunnel/shared");
const session_1 = require("./session");
const logger_1 = require("./logger");
// ─── Config ───────────────────────────────────────────────────────────────────
const CONTROL_PORT = parseInt(process.env.CONTROL_PORT ?? '4000');
const AUTH_TOKEN = process.env.AUTH_TOKEN ?? 'changeme';
const DOMAIN = process.env.DOMAIN ?? 'localhost';
const MAX_TUNNELS = parseInt(process.env.MAX_TUNNELS ?? '10');
// ─── Sessions ─────────────────────────────────────────────────────────────────
const sessions = new Map();
// ─── Control-plane WebSocket server ──────────────────────────────────────────
const httpServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        service: 'tunnel-relay',
        version: shared_1.PROTOCOL_VERSION,
        sessions: sessions.size,
        tunnels: [...sessions.values()].flatMap(s => s.activeTunnels),
    }));
});
const wss = new ws_1.WebSocketServer({ server: httpServer });
wss.on('connection', (ws, req) => {
    const clientIp = req.socket.remoteAddress ?? 'unknown';
    const sessionId = (0, crypto_1.randomUUID)().slice(0, 8);
    logger_1.log.info(`[${sessionId}] new WS connection from ${clientIp}`);
    // Wait for HELLO within 10 s
    const helloTimeout = setTimeout(() => {
        logger_1.log.warn(`[${sessionId}] no HELLO received, closing`);
        ws.close();
    }, 10000);
    ws.once('message', async (data, isBinary) => {
        clearTimeout(helloTimeout);
        if (isBinary) {
            logger_1.log.warn(`[${sessionId}] expected HELLO text frame, got binary`);
            ws.close();
            return;
        }
        const msg = (0, shared_1.parseMsg)(data.toString());
        if (!msg || msg.type !== "hello" /* MsgType.HELLO */) {
            logger_1.log.warn(`[${sessionId}] first message is not HELLO`);
            ws.close();
            return;
        }
        const hello = msg;
        const session = new session_1.TunnelSession(sessionId, ws, { domain: DOMAIN, maxTunnels: MAX_TUNNELS });
        const ok = await session.negotiate(hello.token, AUTH_TOKEN, hello.tunnels);
        if (!ok) {
            logger_1.log.warn(`[${sessionId}] negotiation failed`);
            ws.close();
            return;
        }
        sessions.set(sessionId, session);
        logger_1.log.ok(`[${sessionId}] client authenticated (${session.activeTunnels.length} tunnel(s))`);
        ws.on('close', () => {
            sessions.delete(sessionId);
            logger_1.log.info(`[${sessionId}] session removed`);
        });
    });
});
// ─── Start ────────────────────────────────────────────────────────────────────
httpServer.listen(CONTROL_PORT, () => {
    console.log('');
    console.log('  ╔══════════════════════════════════════╗');
    console.log('  ║         tunnel-relay  v1.0           ║');
    console.log('  ╚══════════════════════════════════════╝');
    console.log('');
    logger_1.log.ok(`Control plane listening on ws://0.0.0.0:${CONTROL_PORT}`);
    logger_1.log.ok(`Status endpoint: http://0.0.0.0:${CONTROL_PORT}/`);
    logger_1.log.info(`Domain: ${DOMAIN}`);
    logger_1.log.info(`Auth token: ${AUTH_TOKEN === 'changeme' ? '⚠️  using default — set AUTH_TOKEN!' : '(set)'}`);
    logger_1.log.info(`Max tunnels/client: ${MAX_TUNNELS}`);
    console.log('');
});
// ─── Graceful shutdown ────────────────────────────────────────────────────────
function shutdown() {
    logger_1.log.warn('Shutting down relay...');
    sessions.forEach(s => s.destroy('relay shutdown'));
    httpServer.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
//# sourceMappingURL=index.js.map