import * as fs from 'node:fs/promises';
import type { CpuMetrics, CpuTicks } from './cpu.ts';
import { cpuUsagePercent, parseCpuTick } from './cpu.ts';
import type { MemMetrics } from './mem.ts';
import { parseMemMetrics } from './mem.ts';

export interface SystemMetrics {
  cpu: CpuMetrics;
  mem: MemMetrics;
}

export interface CollectorPaths {
  stat: string;
  memInfo: string;
}

const DEFAULT_PATHS: CollectorPaths = {
  stat: '/proc/stat',
  memInfo: '/proc/meminfo',
};

export class Collector {
  private buf = new Uint8Array(8192);
  private prevTick: CpuTicks = { total: 0, idle: 0 };
  private readonly paths: CollectorPaths;

  constructor(paths: CollectorPaths = DEFAULT_PATHS) {
    this.paths = paths;
  }

  public async collect(): Promise<SystemMetrics> {
    const cpuInfo = await getInfo(this.buf, this.paths.stat);
    const cpuTick = parseCpuTick(cpuInfo);
    const cpuUsage = cpuUsagePercent(this.prevTick, cpuTick);

    const memInfo = await getInfo(this.buf, this.paths.memInfo);
    const memMetrics = parseMemMetrics(memInfo);

    this.prevTick = cpuTick;

    return { cpu: { usage_percent: cpuUsage }, mem: memMetrics };
  }
}

export async function getInfo(buf: Uint8Array, path: string): Promise<Uint8Array> {
  let totalBytes = 0;
  const fd = await fs.open(path, 'r');

  try {
    while (totalBytes < buf.length) {
      const { bytesRead } = await fd.read(buf, totalBytes, buf.length - totalBytes, null);

      if (bytesRead === 0) {
        break;
      }

      totalBytes += bytesRead;
    }
  } finally {
    await fd?.close();
  }

  return buf.subarray(0, totalBytes);
}
