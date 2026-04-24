#!/usr/bin/env node
"use strict";
/**
 * tun — tunnel CLI
 *
 * Commands:
 *   tun expose <port>[:<label>] [<port>...]   Open tunnels to relay
 *   tun status                                 Show relay status
 *
 * Options:
 *   --relay  <url>    Relay WS URL      (env: RELAY_URL,   default: ws://localhost:4000)
 *   --token  <secret> Auth token        (env: AUTH_TOKEN,  default: changeme)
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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const commander_1 = require("commander");
const chalk_1 = __importDefault(require("chalk"));
const http = __importStar(require("http"));
const ws_1 = require("ws");
const shared_1 = require("@tunnel/shared");
const program = new commander_1.Command();
program
    .name('tun')
    .description('Punch through NAT — expose local ports via a relay server')
    .version('1.0.0');
// ─── tun expose ──────────────────────────────────────────────────────────────
program
    .command('expose <ports...>')
    .description('Expose one or more local ports through the relay')
    .option('--relay <url>', 'Relay WebSocket URL', process.env.RELAY_URL ?? 'ws://localhost:4000')
    .option('--token <secret>', 'Auth token', process.env.AUTH_TOKEN ?? 'changeme')
    .option('--retries <n>', 'Max reconnect attempts (0=infinite)', '0')
    .addHelpText('after', `
Examples:
  tun expose 3000
  tun expose 3000 5800:vnc 2233:ssh 1433:mssql
  tun expose 3000 --relay ws://relay.example.com:4000 --token mysecret
`)
    .action((ports, opts) => {
    const tunnels = parsePorts(ports);
    exposeCommand(tunnels, opts.relay, opts.token, parseInt(opts.retries));
});
// ─── tun status ──────────────────────────────────────────────────────────────
program
    .command('status')
    .description('Show active tunnels on the relay')
    .option('--relay <url>', 'Relay HTTP URL', process.env.RELAY_URL?.replace('ws://', 'http://') ?? 'http://localhost:4000')
    .action((opts) => {
    statusCommand(opts.relay);
});
program.parse();
// ─── Helpers ──────────────────────────────────────────────────────────────────
function parsePorts(args) {
    return args.map(arg => {
        const [portStr, label] = arg.split(':');
        const port = parseInt(portStr ?? '', 10);
        if (!port || port < 1 || port > 65535) {
            console.error(chalk_1.default.red(`Invalid port: "${arg}"`));
            process.exit(1);
        }
        return { remotePort: port, label: label ?? `port-${port}` };
    });
}
// ─── expose logic (inline client for CLI) ────────────────────────────────────
const BACKOFF_BASE = 1000;
const BACKOFF_MAX = 30000;
const BACKOFF_FACTOR = 1.6;
function exposeCommand(tunnels, relayUrl, token, maxRetries) {
    let retries = 0;
    let destroyed = false;
    const channels = new Map();
    const net = require('net');
    console.log('');
    console.log(chalk_1.default.bold('  tunnel — expose'));
    console.log(chalk_1.default.gray('  ─────────────────────────────────────'));
    console.log(`  Relay : ${chalk_1.default.cyan(relayUrl)}`);
    console.log(`  Ports : ${tunnels.map(t => chalk_1.default.yellow(`:${t.remotePort}`) + chalk_1.default.gray(` (${t.label})`)).join('  ')}`);
    console.log('');
    function connect() {
        if (destroyed)
            return;
        const ws = new ws_1.WebSocket(relayUrl, { handshakeTimeout: 10000 });
        ws.on('open', () => {
            retries = 0;
            console.log(chalk_1.default.green('✓') + ' Connected to relay — authenticating…');
            (0, shared_1.sendCtrl)(ws, { type: "hello" /* MsgType.HELLO */, token, tunnels, version: shared_1.PROTOCOL_VERSION });
        });
        ws.on('message', (data, isBinary) => {
            if (isBinary) {
                // data frame
                const buf = data;
                if (buf.length < 4)
                    return;
                const channelId = buf.readUInt32BE(0);
                const payload = buf.slice(4);
                const sock = channels.get(channelId);
                if (sock)
                    sock.write(payload);
                return;
            }
            const msg = (0, shared_1.parseMsg)(data.toString());
            if (!msg)
                return;
            switch (msg.type) {
                case "welcome" /* MsgType.WELCOME */: {
                    console.log('');
                    console.log(chalk_1.default.bold.green('  🎉 Tunnels are live!'));
                    msg.tunnels.forEach((t) => {
                        console.log(`  ${chalk_1.default.bold(t.label.padEnd(20))} ${chalk_1.default.gray('←')} ${chalk_1.default.cyan(t.url)}`);
                    });
                    console.log('');
                    console.log(chalk_1.default.gray('  Press Ctrl+C to stop'));
                    console.log('');
                    break;
                }
                case "connect" /* MsgType.CONNECT */: {
                    const { channelId, remotePort } = msg;
                    const sock = net.createConnection({ host: '127.0.0.1', port: remotePort });
                    sock.on('connect', () => channels.set(channelId, sock));
                    sock.on('data', (chunk) => {
                        if (ws.readyState === ws_1.WebSocket.OPEN) {
                            const frame = Buffer.allocUnsafe(4 + chunk.length);
                            frame.writeUInt32BE(channelId, 0);
                            chunk.copy(frame, 4);
                            ws.send(frame);
                        }
                    });
                    sock.on('close', () => {
                        if (channels.has(channelId)) {
                            channels.delete(channelId);
                            if (ws.readyState === ws_1.WebSocket.OPEN)
                                (0, shared_1.sendCtrl)(ws, { type: "chan_close" /* MsgType.CHAN_CLOSE */, channelId });
                        }
                    });
                    sock.on('error', (err) => {
                        console.error(chalk_1.default.red(`  local :${remotePort} error: ${err.message}`));
                        channels.delete(channelId);
                        if (ws.readyState === ws_1.WebSocket.OPEN)
                            (0, shared_1.sendCtrl)(ws, { type: "chan_close" /* MsgType.CHAN_CLOSE */, channelId });
                        sock.destroy();
                    });
                    break;
                }
                case "error" /* MsgType.ERROR */:
                    console.error(chalk_1.default.red(`  Relay error: ${msg.message}`));
                    ws.close();
                    break;
                case "ping" /* MsgType.PING */:
                    (0, shared_1.sendCtrl)(ws, { type: "pong" /* MsgType.PONG */ });
                    break;
            }
        });
        ws.on('close', (code) => {
            channels.forEach(s => s.destroy());
            channels.clear();
            if (destroyed)
                return;
            if (maxRetries > 0 && retries >= maxRetries) {
                console.error(chalk_1.default.red(`Max retries reached — exiting`));
                process.exit(1);
            }
            const delay = Math.min(BACKOFF_BASE * Math.pow(BACKOFF_FACTOR, retries), BACKOFF_MAX);
            retries++;
            console.log(chalk_1.default.yellow(`  Disconnected [${code}] — reconnecting in ${Math.round(delay / 1000)}s…`));
            setTimeout(connect, delay);
        });
        ws.on('error', (err) => {
            console.error(chalk_1.default.red(`  WS error: ${err.message}`));
        });
    }
    connect();
    process.on('SIGINT', () => {
        destroyed = true;
        channels.forEach(s => s.destroy());
        console.log('\n' + chalk_1.default.gray('  Tunnels closed. Bye!'));
        process.exit(0);
    });
}
// ─── status logic ─────────────────────────────────────────────────────────────
function statusCommand(relayUrl) {
    const url = relayUrl.replace('ws://', 'http://').replace('wss://', 'https://');
    http.get(url, (res) => {
        let body = '';
        res.on('data', (c) => (body += c.toString()));
        res.on('end', () => {
            try {
                const data = JSON.parse(body);
                console.log('');
                console.log(chalk_1.default.bold('  Relay Status'));
                console.log(chalk_1.default.gray('  ─────────────────────────────────────'));
                console.log(`  Service  : ${chalk_1.default.cyan(data.service)}`);
                console.log(`  Version  : ${data.version}`);
                console.log(`  Sessions : ${chalk_1.default.yellow(data.sessions)}`);
                console.log('');
                if (data.tunnels?.length) {
                    console.log(chalk_1.default.bold('  Active tunnels:'));
                    data.tunnels.forEach((t) => {
                        console.log(`    ${t.label.padEnd(20)} ${chalk_1.default.cyan(t.url)}`);
                    });
                }
                else {
                    console.log(chalk_1.default.gray('  No active tunnels'));
                }
                console.log('');
            }
            catch {
                console.error(chalk_1.default.red('Failed to parse relay response'));
            }
        });
    }).on('error', (err) => {
        console.error(chalk_1.default.red(`Cannot reach relay at ${url}: ${err.message}`));
        process.exit(1);
    });
}
//# sourceMappingURL=index.js.map