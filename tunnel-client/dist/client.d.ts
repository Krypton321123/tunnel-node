import { TunnelRequest, TunnelInfo } from '@tunnel/shared';
export interface ClientConfig {
    relayUrl: string;
    token: string;
    tunnels: TunnelRequest[];
    /** Max reconnect attempts (0 = infinite) */
    maxRetries: number;
}
export declare class TunnelClient {
    private cfg;
    private ws;
    private channels;
    private retries;
    private destroyed;
    private reconnectTimer;
    /** Called once after WELCOME with the confirmed tunnel list */
    onTunnelsReady?: (tunnels: TunnelInfo[]) => void;
    onDisconnected?: () => void;
    constructor(cfg: ClientConfig);
    connect(): void;
    private handleText;
    private handleBinary;
    private openLocalConnection;
    private closeAllChannels;
    private scheduleReconnect;
    destroy(): void;
}
//# sourceMappingURL=client.d.ts.map