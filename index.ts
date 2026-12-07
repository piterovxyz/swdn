import { setInterval as every } from 'node:timers/promises';
import { Collector } from './src/metrics/collector.ts';
import { broadcast, shutdownServer, startServer } from './src/server.ts';

if (process.platform !== 'linux') {
  console.error('this daemon can only be run on linux');
  process.exit(1);
}

try {
  const server = startServer(process.env.PORT);
  console.log(`Server started on port ${process.env.PORT}`);

  process.on('SIGINT', () => shutdownServer(server));
  process.on('SIGTERM', () => shutdownServer(server));
} catch (error) {
  console.error('error starting server: ', error);
  process.exit(1);
}

const collector = new Collector();

for await (const _ of every(500)) {
  try {
    broadcast(await collector.collect());
  } catch (error) {
    console.error('error collecting metrics: ', error);
  }
}
