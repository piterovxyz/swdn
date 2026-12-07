import { parseArgs } from 'node:util';
import { runDaemon } from './src/daemon/run';

if (process.platform !== 'linux') {
  console.error('this app can only be run on linux (mac will be soon!)');
  process.exit(1);
}

const cliOptions = {
  daemon: { type: 'boolean' },
  port: { type: 'string' },
} as const;

const values = (() => {
  try {
    return parseArgs({ options: cliOptions }).values;
  } catch (e) {
    if (e instanceof TypeError) {
      console.log(e.message);
      process.exit(1);
    }
    throw e;
  }
})();

if (values.daemon) {
  await runDaemon(values.port);
} else {
  console.log('tui will be soon');
  process.exit(1);
}
