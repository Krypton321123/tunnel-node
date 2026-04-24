"use strict";
/**
 * @tunnel/client
 *
 * Reads config from env / CLI args, connects to relay, keeps tunnels alive.
 *
 * Usage (env vars):
 *   RELAY_URL=ws://relay.example.com:4000 \
 *   AUTH_TOKEN=mysecret \
 *   TUNNELS=3000,5800:vnc,2233:ssh,1433:mssql \
 *   node dist/index.js
 *
 * TUNNELS format:  <port>[:<label>],...
 *   e.g.  3000,5800:vnc,2233:ssh,1433:mssql
 */
Object.defineProperty(exports, "__esModule", { value: true });
const client_1 = require("./client");
const logger_1 = require("./logger");
// ─── Config from env ──────────────────────────────────────────────────────────
const RELAY_URL = process.env.RELAY_URL ?? 'ws://localhost:4000';
const AUTH_TOKEN = process.env.AUTH_TOKEN ?? 'changeme';
const TUNNELS_RAW = process.env.TUNNELS ?? '';
const MAX_RETRIES = parseInt(process.env.MAX_RETRIES ?? '0'); // 0 = infinite
// ─── Parse TUNNELS env ────────────────────────────────────────────────────────
function parseTunnels(raw) {
    if (!raw.trim()) {
        logger_1.log.error('TUNNELS env var is required. Example: TUNNELS=3000,5800:vnc,2233:ssh');
        process.exit(1);
    }
    return raw.split(',').map(part => {
        part = part.trim();
        const [portStr, label] = part.split(':');
        const port = parseInt(portStr ?? '', 10);
        if (!port || port < 1 || port > 65535) {
            logger_1.log.error(`Invalid port in TUNNELS: "${part}"`);
            process.exit(1);
        }
        return { remotePort: port, label: label ?? `port-${port}` };
    });
}
// ─── Boot ─────────────────────────────────────────────────────────────────────
const tunnelRequests = parseTunnels(TUNNELS_RAW);
console.log('');
console.log('  ╔══════════════════════════════════════╗');
console.log('  ║        tunnel-client  v1.0           ║');
console.log('  ╚══════════════════════════════════════╝');
console.log('');
logger_1.log.info(`Relay:  ${RELAY_URL}`);
logger_1.log.info(`Tunnels requested:`);
tunnelRequests.forEach(t => logger_1.log.info(`  :${t.remotePort}  (${t.label})`));
console.log('');
const client = new client_1.TunnelClient({
    relayUrl: RELAY_URL,
    token: AUTH_TOKEN,
    tunnels: tunnelRequests,
    maxRetries: MAX_RETRIES,
});
client.onTunnelsReady = (tunnels) => {
    console.log('');
    logger_1.log.ok('🎉 Tunnels are live!');
    tunnels.forEach(t => logger_1.log.ok(`  ${t.label.padEnd(20)} → ${t.url}`));
    console.log('');
};
client.onDisconnected = () => {
    logger_1.log.warn('Disconnected from relay — will reconnect');
};
client.connect();
// ─── Graceful shutdown ────────────────────────────────────────────────────────
function shutdown() {
    logger_1.log.warn('Shutting down client...');
    client.destroy();
    process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
//# sourceMappingURL=index.js.map