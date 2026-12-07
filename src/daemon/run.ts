import { setInterval as every } from 'node:timers/promises';
import { Collector } from './metrics/collector';
import { broadcast, parsePort, shutdownServer, startServer } from './server/sse';

export async function runDaemon(serverPort?: string) {
  const collector = new Collector();

  try {
    const port = parsePort(serverPort);
    const server = startServer(port);
    console.log(`Server started on port ${port}`);

    process.on('SIGINT', () => shutdownServer(server));
    process.on('SIGTERM', () => shutdownServer(server));
  } catch (error) {
    console.error('error starting server: ', error);
    process.exit(1);
  }

  for await (const _ of every(500)) {
    try {
      await broadcast(await collector.collect());
    } catch (error) {
      console.error('error collecting metrics: ', error);
    }
  }
}
