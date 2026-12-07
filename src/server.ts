import { type ServerType, serve } from '@hono/node-server';
import { Hono } from 'hono';
import { type SSEStreamingApi, streamSSE } from 'hono/streaming';
import type { SystemMetrics } from './metrics/collector.ts';

const clients = new Set<SSEStreamingApi>();

const DEFAULT_PORT = 6701;

export function startServer(port?: string): ServerType {
  const app = new Hono();

  app.get('/sse', (ctx) =>
    streamSSE(ctx, async (stream) => {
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

  return serve({
    fetch: app.fetch,
    port: parsePort(port),
  });
}

export function shutdownServer(server: ServerType) {
  for (const cl of clients) {
    cl.close();
  }
  server.close(() => process.exit(0));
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
    return DEFAULT_PORT;
  }

  return port;
}
