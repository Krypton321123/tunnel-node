"use strict";
/**
 * @tunnel/shared — Protocol definitions & frame helpers
 *
 * Control plane  : newline-delimited JSON over WebSocket (text frames)
 * Data plane     : binary WebSocket frames
 *                  [ 4 bytes: channelId uint32BE ][ N bytes: payload ]
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.PROTOCOL_VERSION = exports.FRAME_HEADER_BYTES = void 0;
exports.encodeFrame = encodeFrame;
exports.decodeFrame = decodeFrame;
exports.sendCtrl = sendCtrl;
exports.sendData = sendData;
exports.parseMsg = parseMsg;
exports.isValidPort = isValidPort;
// ─── Binary frame helpers ─────────────────────────────────────────────────────
exports.FRAME_HEADER_BYTES = 4; // uint32 BE channel id
exports.PROTOCOL_VERSION = '1';
function encodeFrame(channelId, data) {
    const frame = Buffer.allocUnsafe(exports.FRAME_HEADER_BYTES + data.length);
    frame.writeUInt32BE(channelId, 0);
    data.copy(frame, exports.FRAME_HEADER_BYTES);
    return frame;
}
function decodeFrame(buffer) {
    if (buffer.length < exports.FRAME_HEADER_BYTES)
        return null;
    const channelId = buffer.readUInt32BE(0);
    const data = buffer.slice(exports.FRAME_HEADER_BYTES);
    return { channelId, data };
}
function sendCtrl(ws, msg) {
    if (ws.readyState !== 1)
        return;
    ws.send(JSON.stringify(msg));
}
function sendData(ws, channelId, data) {
    if (ws.readyState !== 1)
        return;
    ws.send(encodeFrame(channelId, data));
}
// ─── Misc utils ───────────────────────────────────────────────────────────────
function parseMsg(raw) {
    try {
        return JSON.parse(raw);
    }
    catch {
        return null;
    }
}
function isValidPort(p) {
    return Number.isInteger(p) && p >= 1 && p <= 65535;
}
//# sourceMappingURL=index.js.map