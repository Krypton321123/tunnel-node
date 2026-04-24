#!/usr/bin/env node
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

import { Command } from 'commander';
import chalk from 'chalk';
import * as http from 'http';
import { WebSocket } from 'ws';
import {
  MsgType, TunnelRequest, TunnelInfo,
  sendCtrl, parseMsg, PROTOCOL_VERSION,
} from '@tunnel/shared';

const program = new Command();

program
  .name('tun')
  .description('Punch through NAT — expose local ports via a relay server')
  .version('1.0.0');

// ─── tun expose ──────────────────────────────────────────────────────────────

program
  .command('expose <ports...>')
  .description('Expose one or more local ports through the relay')
  .option('--relay <url>',  'Relay WebSocket URL',  process.env.RELAY_URL  ?? 'ws://localhost:4000')
  .option('--token <secret>', 'Auth token',          process.env.AUTH_TOKEN ?? 'changeme')
  .option('--retries <n>',  'Max reconnect attempts (0=infinite)', '0')
  .addHelpText('after', `
Examples:
  tun expose 3000
  tun expose 3000 5800:vnc 2233:ssh 1433:mssql
  tun expose 3000 --relay ws://relay.example.com:4000 --token mysecret
`)
  .action((ports: string[], opts) => {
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

function parsePorts(args: string[]): TunnelRequest[] {
  return args.map(arg => {
    const [portStr, label] = arg.split(':');
    const port = parseInt(portStr ?? '', 10);
    if (!port || port < 1 || port > 65535) {
      console.error(chalk.red(`Invalid port: "${arg}"`));
      process.exit(1);
    }
    return { remotePort: port, label: label ?? `port-${port}` };
  });
}

// ─── expose logic (inline client for CLI) ────────────────────────────────────

const BACKOFF_BASE   = 1_000;
const BACKOFF_MAX    = 30_000;
const BACKOFF_FACTOR = 1.6;

function exposeCommand(
  tunnels    : TunnelRequest[],
  relayUrl   : string,
  token      : string,
  maxRetries : number,
): void {
  let retries    = 0;
  let destroyed  = false;
  const channels = new Map<number, import('net').Socket>();

  const net = require('net') as typeof import('net');

  console.log('');
  console.log(chalk.bold('  tunnel — expose'));
  console.log(chalk.gray('  ─────────────────────────────────────'));
  console.log(`  Relay : ${chalk.cyan(relayUrl)}`);
  console.log(`  Ports : ${tunnels.map(t => chalk.yellow(`:${t.remotePort}`) + chalk.gray(` (${t.label})`)).join('  ')}`);
  console.log('');

  function connect() {
    if (destroyed) return;

    const ws = new WebSocket(relayUrl, { handshakeTimeout: 10_000 });

    ws.on('open', () => {
      retries = 0;
      console.log(chalk.green('✓') + ' Connected to relay — authenticating…');
      sendCtrl(ws, { type: MsgType.HELLO, token, tunnels, version: PROTOCOL_VERSION });
    });

    ws.on('message', (data: Buffer | string, isBinary: boolean) => {
      if (isBinary) {
        // data frame
        const buf = data as Buffer;
        if (buf.length < 4) return;
        const channelId = buf.readUInt32BE(0);
        const payload   = buf.slice(4);
        const sock      = channels.get(channelId);
        if (sock) sock.write(payload);
        return;
      }

      const msg = parseMsg(data.toString());
      if (!msg) return;

      switch (msg.type) {
        case MsgType.WELCOME: {
          console.log('');
          console.log(chalk.bold.green('  🎉 Tunnels are live!'));
          msg.tunnels.forEach((t: TunnelInfo) => {
            console.log(`  ${chalk.bold(t.label.padEnd(20))} ${chalk.gray('←')} ${chalk.cyan(t.url)}`);
          });
          console.log('');
          console.log(chalk.gray('  Press Ctrl+C to stop'));
          console.log('');
          break;
        }

        case MsgType.CONNECT: {
          const { channelId, remotePort } = msg;
          const sock = net.createConnection({ host: '127.0.0.1', port: remotePort });
          sock.on('connect', () => channels.set(channelId, sock));
          sock.on('data', (chunk: Buffer) => {
            if (ws.readyState === WebSocket.OPEN) {
              const frame = Buffer.allocUnsafe(4 + chunk.length);
              frame.writeUInt32BE(channelId, 0);
              chunk.copy(frame, 4);
              ws.send(frame);
            }
          });
          sock.on('close', () => {
            if (channels.has(channelId)) {
              channels.delete(channelId);
              if (ws.readyState === WebSocket.OPEN)
                sendCtrl(ws, { type: MsgType.CHAN_CLOSE, channelId });
            }
          });
          sock.on('error', (err: Error) => {
            console.error(chalk.red(`  local :${remotePort} error: ${err.message}`));
            channels.delete(channelId);
            if (ws.readyState === WebSocket.OPEN)
              sendCtrl(ws, { type: MsgType.CHAN_CLOSE, channelId });
            sock.destroy();
          });
          break;
        }

        case MsgType.ERROR:
          console.error(chalk.red(`  Relay error: ${msg.message}`));
          ws.close();
          break;

        case MsgType.PING:
          sendCtrl(ws, { type: MsgType.PONG });
          break;
      }
    });

    ws.on('close', (code: number) => {
      channels.forEach(s => s.destroy());
      channels.clear();
      if (destroyed) return;

      if (maxRetries > 0 && retries >= maxRetries) {
        console.error(chalk.red(`Max retries reached — exiting`));
        process.exit(1);
      }
      const delay = Math.min(BACKOFF_BASE * Math.pow(BACKOFF_FACTOR, retries), BACKOFF_MAX);
      retries++;
      console.log(chalk.yellow(`  Disconnected [${code}] — reconnecting in ${Math.round(delay / 1000)}s…`));
      setTimeout(connect, delay);
    });

    ws.on('error', (err: Error) => {
      console.error(chalk.red(`  WS error: ${err.message}`));
    });
  }

  connect();

  process.on('SIGINT', () => {
    destroyed = true;
    channels.forEach(s => s.destroy());
    console.log('\n' + chalk.gray('  Tunnels closed. Bye!'));
    process.exit(0);
  });
}

// ─── status logic ─────────────────────────────────────────────────────────────

function statusCommand(relayUrl: string): void {
  const url = relayUrl.replace('ws://', 'http://').replace('wss://', 'https://');

  http.get(url, (res) => {
    let body = '';
    res.on('data', (c: Buffer) => (body += c.toString()));
    res.on('end', () => {
      try {
        const data = JSON.parse(body);
        console.log('');
        console.log(chalk.bold('  Relay Status'));
        console.log(chalk.gray('  ─────────────────────────────────────'));
        console.log(`  Service  : ${chalk.cyan(data.service)}`);
        console.log(`  Version  : ${data.version}`);
        console.log(`  Sessions : ${chalk.yellow(data.sessions)}`);
        console.log('');
        if (data.tunnels?.length) {
          console.log(chalk.bold('  Active tunnels:'));
          data.tunnels.forEach((t: TunnelInfo) => {
            console.log(`    ${t.label.padEnd(20)} ${chalk.cyan(t.url)}`);
          });
        } else {
          console.log(chalk.gray('  No active tunnels'));
        }
        console.log('');
      } catch {
        console.error(chalk.red('Failed to parse relay response'));
      }
    });
  }).on('error', (err: Error) => {
    console.error(chalk.red(`Cannot reach relay at ${url}: ${err.message}`));
    process.exit(1);
  });
}
