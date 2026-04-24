import { WebSocket } from 'ws';
import { TunnelRequest, TunnelInfo } from '@tunnel/shared';
export interface SessionConfig {
    domain: string;
    maxTunnels: number;
}
export declare class TunnelSession {
    readonly id: string;
    private ws;
    private cfg;
    private servers;
    private channels;
    private tunnels;
    private pingTimer;
    private alive;
    constructor(id: string, ws: WebSocket, cfg: SessionConfig);
    negotiate(token: string, authToken: string, requests: TunnelRequest[]): Promise<boolean>;
    private openTcpServer;
    private handleInbound;
    private handleBinary;
    private handleText;
    private startPing;
    destroy(reason: string): void;
    get activeTunnels(): TunnelInfo[];
    get activeChannels(): number;
}
//# sourceMappingURL=session.d.ts.map