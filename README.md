# 🔌 tunnel

Self-hosted TCP tunnel — expose any local port through a public relay server,
even when both machines are behind DHCP / NAT. Think ngrok or Cloudflare Tunnels,
but yours.

```
[Your machine: DHCP]              [Relay: public VPS]
  localhost:3000   ←── WebSocket ──→  relay.example.com:3000  ←── Internet
  localhost:5800                                        :5800
  localhost:2233                                        :2233
  localhost:1433                                        :1433
```

## Architecture

| Component | Description |
|-----------|-------------|
| `relay-server` | Runs on a VPS with a public IP. Opens TCP ports, brokers traffic. |
| `tunnel-client` | Runs on your machine. Dials relay, forwards data to localhost. |
| `cli`           | `tun expose` / `tun status` commands. |
| `shared`        | Protocol types & binary frame helpers (workspace dep). |

**Protocol:** WebSocket (looks like HTTPS — passes through virtually all firewalls)  
**Multiplexing:** 4-byte channel ID prefix on binary frames — one WS connection carries all ports  
**Auth:** Shared token in HELLO handshake  
**Keepalive:** PING/PONG every 30s, session dropped on missed pong  
**Reconnect:** Exponential backoff (1s → 30s max) on the client side  

---

## Quick Start

### 1. Deploy the relay (on your VPS)

```bash
git clone <this-repo>
cd tunnel

# Set your auth token and domain
cp .env.example .env
nano .env          # set AUTH_TOKEN and DOMAIN

docker compose up -d
```

Open these ports in your VPS firewall:
- `4000/tcp` — control plane (WebSocket)
- Any ports you want to tunnel through (3000, 5800, 2233, 1433, etc.)

### 2. Install the CLI (on your local machine)

```bash
cd tunnel
npm install --workspaces
npm run build --workspace=shared
npm run build --workspace=cli

# Link globally
cd cli && npm link
```

### 3. Expose ports

```bash
# Single port
tun expose 3000 --relay ws://relay.example.com:4000 --token mysecret

# Multiple ports with labels
tun expose 3000 5800:vnc 2233:ssh 1433:mssql \
  --relay ws://relay.example.com:4000 \
  --token mysecret

# Using env vars (add to your shell profile)
export RELAY_URL=ws://relay.example.com:4000
export AUTH_TOKEN=mysecret
tun expose 3000 5800:vnc 2233:ssh 1433:mssql
```

Output:
```
  🎉 Tunnels are live!
  port-3000            ← relay.example.com:3000
  vnc                  ← relay.example.com:5800
  ssh                  ← relay.example.com:2233
  mssql                ← relay.example.com:1433

  Press Ctrl+C to stop
```

### 4. Check relay status

```bash
tun status --relay http://relay.example.com:4000
```

---

## Common Use Cases

| Service | Command |
|---------|---------|
| Web app | `tun expose 3000` |
| VNC | `tun expose 5800:vnc` |
| SSH | `tun expose 2233:ssh` (if sshd listens on 2233) |
| MSSQL | `tun expose 1433:mssql` |
| MySQL | `tun expose 3306:mysql` |
| Postgres | `tun expose 5432:postgres` |

**Connect via SSH through tunnel:**
```bash
ssh user@relay.example.com -p 2233
```

**Connect VNC through tunnel:**
```
vnc://relay.example.com:5800
```

---

## Configuration

### Relay server env vars

| Variable | Default | Description |
|----------|---------|-------------|
| `CONTROL_PORT` | `4000` | WebSocket control plane port |
| `AUTH_TOKEN` | `changeme` | Shared secret — **change this!** |
| `DOMAIN` | `localhost` | Public hostname shown in tunnel URLs |
| `MAX_TUNNELS` | `10` | Max tunnel ports per client |
| `DEBUG` | _(unset)_ | Set to any value for verbose logs |

### Client / CLI env vars

| Variable | Default | Description |
|----------|---------|-------------|
| `RELAY_URL` | `ws://localhost:4000` | Relay WebSocket URL |
| `AUTH_TOKEN` | `changeme` | Shared secret |
| `TUNNELS` | _(required)_ | `port[:label],...` — for programmatic client |
| `MAX_RETRIES` | `0` (infinite) | Max reconnect attempts |

---

## Development

```bash
# Start relay in dev mode (hot reload)
npm run dev:relay

# Start client in dev mode
RELAY_URL=ws://localhost:4000 AUTH_TOKEN=changeme \
TUNNELS=3000,5800:vnc npm run dev --workspace=tunnel-client

# Build everything
npm run build
```

---

## Security Notes

- **Change `AUTH_TOKEN`** before deploying. Use a long random string:
  ```bash
  openssl rand -hex 32
  ```
- Put the relay behind **Nginx + TLS** (`wss://`) in production so the token
  isn't transmitted in plaintext.
- The relay doesn't inspect tunnel data — it's raw TCP passthrough.
- Consider firewall rules to restrict which IPs can reach the control plane port.

---

## TLS / Production Setup (Nginx example)

```nginx
server {
    listen 443 ssl;
    server_name relay.example.com;

    ssl_certificate     /etc/letsencrypt/live/relay.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/relay.example.com/privkey.pem;

    location / {
        proxy_pass         http://localhost:4000;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host $host;
    }
}
```

Then use `wss://relay.example.com` as your relay URL.
