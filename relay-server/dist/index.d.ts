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
export {};
//# sourceMappingURL=index.d.ts.map