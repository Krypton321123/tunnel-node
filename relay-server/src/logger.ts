import chalk from 'chalk';

const ts = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

export const log = {
  info  : (msg: string) => console.log (`${chalk.gray(ts())}  ${chalk.cyan('INFO')}   ${msg}`),
  ok    : (msg: string) => console.log (`${chalk.gray(ts())}  ${chalk.green('OK')}     ${msg}`),
  warn  : (msg: string) => console.warn(`${chalk.gray(ts())}  ${chalk.yellow('WARN')}   ${msg}`),
  error : (msg: string) => console.error(`${chalk.gray(ts())}  ${chalk.red('ERROR')}  ${msg}`),
  debug : (msg: string) => {
    if (process.env.DEBUG) console.log(`${chalk.gray(ts())}  ${chalk.magenta('DEBUG')}  ${msg}`);
  },
};
