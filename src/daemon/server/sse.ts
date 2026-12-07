import type { Server } from 'bun';
import { Hono } from 'hono';
import { type SSEStreamingApi, streamSSE } from 'hono/streaming';
import type { SystemMetrics } from '../../shared/metrics';

const clients = new Set<SSEStreamingApi>();

const DEFAULT_PORT = 6701;

export function startServer(port: number): Server<unknown> {
  const app = new Hono();

  app.get('/sse', (ctx) =>
    streamSSE(ctx, async (stream) => {
      await stream.writeln(': connected\n');
      clients.add(stream);

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          clients.delete(stream);
          resolve();
        });
      });
    }),
  );

  app.notFound((ctx) => {
    ctx.status(404);
    return ctx.text('Not found');
  });

  return Bun.serve({
    fetch: app.fetch,
    port: port,
  });
}

export async function shutdownServer(server: Server<unknown>) {
  const timer = setTimeout(() => {
    console.error('shutdown timeout');
    process.exit(1);
  }, 5000);
  timer.unref();

  for (const cl of clients) {
    await cl.close();
  }

  await server.stop();
  clearTimeout(timer);
  process.exit(0);
}

export async function broadcast(message: SystemMetrics) {
  for (const res of clients) {
    await res.writeSSE({
      data: JSON.stringify(message),
    });
  }
}

export function parsePort(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value.trim())) {
    return DEFAULT_PORT;
  }

  const port = Number(value);
  if (port <= 1024 || port > 65535) {
    console.log(`invalid port. fallback to default: ${DEFAULT_PORT}`);
    return DEFAULT_PORT;
  }

  return port;
}
