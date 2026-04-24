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

import * as http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID } from 'crypto';
import { MsgType, HelloMsg, parseMsg, PROTOCOL_VERSION } from '@tunnel/shared';
import { TunnelSession } from './session';
import { log } from './logger';

// ─── Config ───────────────────────────────────────────────────────────────────

const CONTROL_PORT = parseInt(process.env.CONTROL_PORT ?? '4000');
const AUTH_TOKEN   = process.env.AUTH_TOKEN             ?? 'changeme';
const DOMAIN       = process.env.DOMAIN                 ?? 'localhost';
const MAX_TUNNELS  = parseInt(process.env.MAX_TUNNELS   ?? '10');

// ─── Sessions ─────────────────────────────────────────────────────────────────

const sessions = new Map<string, TunnelSession>();

// ─── Control-plane WebSocket server ──────────────────────────────────────────

const httpServer = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    service  : 'tunnel-relay',
    version  : PROTOCOL_VERSION,
    sessions : sessions.size,
    tunnels  : [...sessions.values()].flatMap(s => s.activeTunnels),
  }));
});

const wss = new WebSocketServer({ server: httpServer });

wss.on('connection', (ws: WebSocket, req) => {
  const clientIp = req.socket.remoteAddress ?? 'unknown';
  const sessionId = randomUUID().slice(0, 8);
  log.info(`[${sessionId}] new WS connection from ${clientIp}`);

  // Wait for HELLO within 10 s
  const helloTimeout = setTimeout(() => {
    log.warn(`[${sessionId}] no HELLO received, closing`);
    ws.close();
  }, 10_000);

  ws.once('message', async (data, isBinary) => {
    clearTimeout(helloTimeout);

    if (isBinary) {
      log.warn(`[${sessionId}] expected HELLO text frame, got binary`);
      ws.close(); return;
    }

    const msg = parseMsg(data.toString());
    if (!msg || msg.type !== MsgType.HELLO) {
      log.warn(`[${sessionId}] first message is not HELLO`);
      ws.close(); return;
    }

    const hello = msg as HelloMsg;

    const session = new TunnelSession(sessionId, ws, { domain: DOMAIN, maxTunnels: MAX_TUNNELS });
    const ok = await session.negotiate(hello.token, AUTH_TOKEN, hello.tunnels);

    if (!ok) {
      log.warn(`[${sessionId}] negotiation failed`);
      ws.close(); return;
    }

    sessions.set(sessionId, session);
    log.ok(`[${sessionId}] client authenticated (${session.activeTunnels.length} tunnel(s))`);

    ws.on('close', () => {
      sessions.delete(sessionId);
      log.info(`[${sessionId}] session removed`);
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
  log.ok(`Control plane listening on ws://0.0.0.0:${CONTROL_PORT}`);
  log.ok(`Status endpoint: http://0.0.0.0:${CONTROL_PORT}/`);
  log.info(`Domain: ${DOMAIN}`);
  log.info(`Auth token: ${AUTH_TOKEN === 'changeme' ? '⚠️  using default — set AUTH_TOKEN!' : '(set)'}`);
  log.info(`Max tunnels/client: ${MAX_TUNNELS}`);
  console.log('');
});

// ─── Graceful shutdown ────────────────────────────────────────────────────────

function shutdown() {
  log.warn('Shutting down relay...');
  sessions.forEach(s => s.destroy('relay shutdown'));
  httpServer.close(() => process.exit(0));
}
process.on('SIGINT',  shutdown);
process.on('SIGTERM', shutdown);
