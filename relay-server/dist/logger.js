"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.log = void 0;
const chalk_1 = __importDefault(require("chalk"));
const ts = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
exports.log = {
    info: (msg) => console.log(`${chalk_1.default.gray(ts())}  ${chalk_1.default.cyan('INFO')}   ${msg}`),
    ok: (msg) => console.log(`${chalk_1.default.gray(ts())}  ${chalk_1.default.green('OK')}     ${msg}`),
    warn: (msg) => console.warn(`${chalk_1.default.gray(ts())}  ${chalk_1.default.yellow('WARN')}   ${msg}`),
    error: (msg) => console.error(`${chalk_1.default.gray(ts())}  ${chalk_1.default.red('ERROR')}  ${msg}`),
    debug: (msg) => {
        if (process.env.DEBUG)
            console.log(`${chalk_1.default.gray(ts())}  ${chalk_1.default.magenta('DEBUG')}  ${msg}`);
    },
};
//# sourceMappingURL=logger.js.map