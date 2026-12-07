import { once } from 'node:events';
import { type AddressInfo, createServer as createTcpServer, Server as NetServer } from 'node:net';
import type { ServerType } from '@hono/node-server';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { SystemMetrics } from './metrics/collector.ts';
import { broadcast, parsePort, shutdownServer, startServer } from './server.ts';

interface Client {
  response: Response;
  abort: () => void;
}

const DEFAULT_PORT = 6701;
const SSE_PATH = '/sse';

const servers: ServerType[] = [];

const metrics = (usage: number): SystemMetrics => ({
  cpu: { usage_percent: usage },
  mem: { total: 16318412, available: 8765432 },
});

const sseEvent = (message: SystemMetrics) => `data: ${JSON.stringify(message)}\n\n`;

const countEvents = (text: string) => text.split('\n\n').length - 1;

async function listen(): Promise<ServerType> {
  const port = await getFreePort();
  const server = startServer(String(port));
  servers.push(server);
  if (!server.listening) {
    await once(server, 'listening');
  }
  return server;
}

const portOf = (server: ServerType) => (server.address() as AddressInfo).port;

const urlOf = (server: ServerType, path = SSE_PATH) => `http://127.0.0.1:${portOf(server)}${path}`;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createTcpServer();
    probe.once('error', reject);
    probe.listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function subscribe(server: ServerType, path = SSE_PATH): Promise<Client> {
  const controller = new AbortController();
  const response = await fetch(urlOf(server, path), { signal: controller.signal });
  return { response, abort: () => controller.abort() };
}

function readerOf(client: Client) {
  if (!client.response.body) {
    throw new Error('response has no body');
  }
  return client.response.body.getReader();
}

async function readEvents(
  reader: { read(): Promise<{ done: boolean; value?: Uint8Array }> },
  count: number,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  while (countEvents(text) < count) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text;
}

function mockExit(): Promise<string | number | null | undefined> {
  return new Promise((resolve) => {
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      resolve(code);
      return undefined as never;
    });
  });
}

async function stop(server: ServerType) {
  const exited = mockExit();
  shutdownServer(server);
  await exited;
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    if (server.listening) {
      await stop(server);
    }
  }
  vi.restoreAllMocks();
});

describe('broadcast', () => {
  test('does not reject when there are no connected clients', async () => {
    await expect(broadcast(metrics(1))).resolves.toBeUndefined();
  });

  test('sends the message strictly in SSE format: "data: <json>\\n\\n"', async () => {
    const server = await listen();
    const client = await subscribe(server);
    const message = metrics(42.5);

    await broadcast(message);

    expect(await readEvents(readerOf(client), 1)).toBe(sseEvent(message));
  });

  test('separates multiple messages with a blank line', async () => {
    const server = await listen();
    const client = await subscribe(server);
    const first = metrics(1);
    const second = metrics(2);

    await broadcast(first);
    await broadcast(second);

    expect(await readEvents(readerOf(client), 2)).toBe(sseEvent(first) + sseEvent(second));
  });

  test('broadcasts the same message to all connected clients', async () => {
    const server = await listen();
    const clients = [await subscribe(server), await subscribe(server), await subscribe(server)];
    const message = metrics(10);

    await broadcast(message);

    for (const client of clients) {
      expect(await readEvents(readerOf(client), 1)).toBe(sseEvent(message));
    }
  });

  test('a disconnected client does not stop broadcasting to the others', async () => {
    const server = await listen();
    const gone = await subscribe(server);
    const healthy = [await subscribe(server), await subscribe(server)];

    gone.abort();

    const first = metrics(1);
    const second = metrics(2);
    await broadcast(first);
    await broadcast(second);

    for (const client of healthy) {
      expect(await readEvents(readerOf(client), 2)).toBe(sseEvent(first) + sseEvent(second));
    }
  });

  test('does not reject when all clients have disconnected', async () => {
    const server = await listen();
    const clients = [await subscribe(server), await subscribe(server)];

    for (const client of clients) {
      client.abort();
    }

    await expect(broadcast(metrics(1))).resolves.toBeUndefined();
  });

  test('under a message flood, no messages are lost and they arrive in order', {
    timeout: 30_000,
  }, async () => {
    const server = await listen();
    const clients = [await subscribe(server), await subscribe(server)];
    const total = 1_000;

    for (let i = 0; i < total; i++) {
      await broadcast(metrics(i));
    }

    const expected = Array.from({ length: total }, (_, i) => sseEvent(metrics(i))).join('');
    for (const client of clients) {
      expect(await readEvents(readerOf(client), total)).toBe(expected);
    }
  });
});

describe('startServer', () => {
  test(`sends SSE headers and status 200 on GET ${SSE_PATH}`, async () => {
    const server = await listen();
    const { response } = await subscribe(server);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('connection')).toBe('keep-alive');
    expect(response.headers.get('content-length')).toBeNull();
  });

  test(`handles GET ${SSE_PATH} with query parameters as an SSE stream`, async () => {
    const server = await listen();
    const { response } = await subscribe(server, `${SSE_PATH}?token=1`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
  });

  test.each(['/', '/metrics'])('responds 404 to unknown path %s', async (path) => {
    const server = await listen();
    const response = await fetch(urlOf(server, path));

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await response.text()).toBe('Not found');
  });

  test('uses the passed port', async () => {
    const port = await getFreePort();
    const server = startServer(String(port));
    servers.push(server);
    await once(server, 'listening');

    expect(portOf(server)).toBe(port);
  });

  test.each([undefined, 'abc', '-1', '65536', '3.14', ''])(
    'falls back to the default port on port=%j',
    (value) => {
      const listen = vi.spyOn(NetServer.prototype, 'listen').mockImplementation(function (
        this: NetServer,
      ) {
        return this;
      });

      expect(() => startServer(value)).not.toThrow();
      expect(listen).toHaveBeenCalledOnce();
      expect(listen.mock.calls[0]?.[0]).toBe(DEFAULT_PORT);
    },
  );
});

describe('shutdownServer', () => {
  test('closes open SSE streams and exits with code 0', async () => {
    const server = await listen();
    const client = await subscribe(server);
    const exited = mockExit();

    shutdownServer(server);

    expect(await exited).toBe(0);
    expect(server.listening).toBe(false);
    const { done } = await readerOf(client).read();
    expect(done).toBe(true);
  });

  test('exits even when there are no clients', async () => {
    const server = await listen();
    const exited = mockExit();

    shutdownServer(server);

    expect(await exited).toBe(0);
  });
});

describe('parsePort', () => {
  test.each<[string | undefined, number]>([
    [undefined, DEFAULT_PORT],
    ['', DEFAULT_PORT],
    ['1024', DEFAULT_PORT],
    ['1025', 1025],
    ['8080', 8080],
    ['65535', 65535],
    ['abc', DEFAULT_PORT],
    ['-1', DEFAULT_PORT],
    ['65536', DEFAULT_PORT],
    ['3.14', DEFAULT_PORT],
  ])('parsePort(%j) returns %i', (value, expected) => {
    expect(parsePort(value)).toBe(expected);
  });
});
