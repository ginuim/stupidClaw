import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** 首次采样时补一小段间隔，否则 CPU / 磁盘速率算不出来 */
const FIRST_SAMPLE_GAP_MS = 120;
/** 同一时刻多个客户端同时打开浮层时，复用这份快照，避免重复 spawn iostat */
const SNAPSHOT_TTL_MS = 800;

export interface CpuSnapshot {
  /** 整机使用率，0–100；拿不到时序时为 null */
  usage: number | null;
  cores: number;
  model: string;
  load: [number, number, number];
}

export interface MemorySnapshot {
  total: number;
  used: number;
  available: number;
  usage: number | null;
}

export interface DiskIoSnapshot {
  /** 全部设备合计吞吐（字节/秒） */
  bytesPerSec: number;
  /** 全部设备合计 IOPS */
  opsPerSec: number;
  /** 能拆出读写时给读数，macOS 的 iostat 只有合计 */
  readBytesPerSec: number | null;
  writeBytesPerSec: number | null;
}

export interface DiskSnapshot {
  total: number;
  used: number;
  available: number;
  usage: number | null;
  /** 读不到磁盘计数器（例如 Windows）时为 null */
  io: DiskIoSnapshot | null;
}

export interface SystemSnapshot {
  at: string;
  platform: string;
  uptime: number;
  cpu: CpuSnapshot;
  memory: MemorySnapshot;
  disk: DiskSnapshot;
}

interface CpuTimes {
  idle: number;
  total: number;
}

interface DiskCounters {
  bytes: number;
  ops: number;
  readBytes: number | null;
  writeBytes: number | null;
  at: number;
}

const CPU_MODEL = os.cpus()[0]?.model?.trim() ?? "未知 CPU";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function percent(part: number, whole: number): number | null {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return null;
  return Math.round(clamp((part / whole) * 100, 0, 100) * 10) / 10;
}

function readCpuTimes(): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const { user, nice, sys, irq, idle: cpuIdle } = cpu.times;
    idle += cpuIdle;
    total += user + nice + sys + irq + cpuIdle;
  }
  return { idle, total };
}

/* ------------------------------ 解析器（导出便于单测） ------------------------------ */

/**
 * macOS `iostat -I -d -c 1` 输出的是开机以来的累计值：
 * 表头 1 行设备名、1 行列名，之后每行按 `KB/t xfrs MB` 三个一组重复。
 */
export function parseIostatTotals(stdout: string): DiskCounters | null {
  const lines = stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  let ops = 0;
  let megabytes = 0;
  let found = false;
  for (const line of lines) {
    const tokens = line.split(/\s+/);
    if (tokens.length < 3 || tokens.length % 3 !== 0) continue;
    if (!tokens.every((token) => /^\d+(?:\.\d+)?$/.test(token))) continue;
    for (let index = 0; index < tokens.length; index += 3) {
      const transfers = Number(tokens[index + 1]);
      const usedMb = Number(tokens[index + 2]);
      if (!Number.isFinite(transfers) || !Number.isFinite(usedMb)) continue;
      ops += transfers;
      megabytes += usedMb;
      found = true;
    }
  }
  if (!found) return null;
  return { bytes: megabytes * 1024 * 1024, ops, readBytes: null, writeBytes: null, at: Date.now() };
}

/** Linux /proc/diskstats：只统计整块物理盘，避免分区重复计数 */
export function parseProcDiskstats(text: string): DiskCounters | null {
  const wholeDisk = /^(?:sd[a-z]+|nvme\d+n\d+|vd[a-z]+|hd[a-z]+|xvd[a-z]+|mmcblk\d+)$/;
  let sectorsRead = 0;
  let sectorsWritten = 0;
  let ops = 0;
  let found = false;
  for (const line of text.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 14) continue;
    if (!wholeDisk.test(fields[2])) continue;
    const reads = Number(fields[3]);
    const readSectors = Number(fields[5]);
    const writes = Number(fields[7]);
    const writeSectors = Number(fields[9]);
    if (![reads, readSectors, writes, writeSectors].every(Number.isFinite)) continue;
    sectorsRead += readSectors;
    sectorsWritten += writeSectors;
    ops += reads + writes;
    found = true;
  }
  if (!found) return null;
  return {
    bytes: (sectorsRead + sectorsWritten) * 512,
    ops,
    readBytes: sectorsRead * 512,
    writeBytes: sectorsWritten * 512,
    at: Date.now()
  };
}

/** macOS vm_stat：free + inactive + speculative 视为可用内存 */
export function parseVmStat(text: string): number | null {
  const pageSize = /page size of (\d+) bytes/.exec(text);
  const size = pageSize ? Number(pageSize[1]) : 4096;
  let pages = 0;
  let found = false;
  for (const name of ["free", "inactive", "speculative"]) {
    const match = new RegExp(`^Pages ${name}:\\s+(\\d+)\\.`, "m").exec(text);
    if (!match) continue;
    pages += Number(match[1]);
    found = true;
  }
  return found ? pages * size : null;
}

/** Linux /proc/meminfo：优先 MemAvailable，没有就用 MemFree + Buffers + Cached */
export function parseProcMeminfo(text: string): number | null {
  const readKb = (key: string): number | null => {
    const match = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, "m").exec(text);
    return match ? Number(match[1]) * 1024 : null;
  };
  const available = readKb("MemAvailable");
  if (available != null) return available;
  const free = readKb("MemFree");
  if (free == null) return null;
  return free + (readKb("Buffers") ?? 0) + (readKb("Cached") ?? 0);
}

/* ------------------------------ 采样 ------------------------------ */

async function readDiskCounters(): Promise<DiskCounters | null> {
  try {
    if (process.platform === "darwin") {
      const { stdout } = await execFileAsync("iostat", ["-I", "-d", "-c", "1"], { timeout: 3000 });
      return parseIostatTotals(stdout);
    }
    if (process.platform === "linux") {
      return parseProcDiskstats(await fs.readFile("/proc/diskstats", "utf8"));
    }
  } catch {
    return null;
  }
  return null;
}

async function readAvailableMemory(total: number): Promise<number> {
  try {
    if (process.platform === "linux") {
      const available = parseProcMeminfo(await fs.readFile("/proc/meminfo", "utf8"));
      if (available != null) return available;
    } else if (process.platform === "darwin") {
      const { stdout } = await execFileAsync("vm_stat", [], { timeout: 3000 });
      const available = parseVmStat(stdout);
      if (available != null) return available;
    }
  } catch {
    /* 退回 os.freemem() */
  }
  return os.freemem();
}

async function readDiskCapacity(): Promise<{ total: number; used: number; available: number } | null> {
  const target = process.platform === "win32" ? path.parse(process.cwd()).root : "/";
  try {
    const stats = await fs.statfs(target);
    const blockSize = Number(stats.bsize);
    const total = Number(stats.blocks) * blockSize;
    const free = Number(stats.bfree) * blockSize;
    const available = Number(stats.bavail) * blockSize;
    if (!Number.isFinite(total) || total <= 0) return null;
    return { total, used: Math.max(0, total - free), available: Math.max(0, Math.min(available, total)) };
  } catch {
    return null;
  }
}

function ioFromCounters(previous: DiskCounters, current: DiskCounters): DiskIoSnapshot | null {
  const seconds = (current.at - previous.at) / 1000;
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const bytes = Math.max(0, current.bytes - previous.bytes);
  const ops = Math.max(0, current.ops - previous.ops);
  const read = current.readBytes != null && previous.readBytes != null
    ? Math.max(0, current.readBytes - previous.readBytes)
    : null;
  const write = current.writeBytes != null && previous.writeBytes != null
    ? Math.max(0, current.writeBytes - previous.writeBytes)
    : null;
  return {
    bytesPerSec: Math.round(bytes / seconds),
    opsPerSec: Math.round(ops / seconds),
    readBytesPerSec: read == null ? null : Math.round(read / seconds),
    writeBytesPerSec: write == null ? null : Math.round(write / seconds)
  };
}

export function createSystemStats() {
  let lastCpu: CpuTimes | null = null;
  let lastDisk: DiskCounters | null = null;
  let cached: { at: number; value: SystemSnapshot } | null = null;
  let inflight: Promise<SystemSnapshot> | null = null;

  async function sampleCpu(): Promise<CpuSnapshot> {
    if (!lastCpu) {
      lastCpu = readCpuTimes();
      await delay(FIRST_SAMPLE_GAP_MS);
    }
    const now = readCpuTimes();
    const previous = lastCpu;
    lastCpu = now;
    const totalDelta = now.total - previous.total;
    const idleDelta = now.idle - previous.idle;
    const usage = totalDelta > 0 ? percent(totalDelta - idleDelta, totalDelta) : null;
    return {
      usage,
      cores: os.cpus().length,
      model: CPU_MODEL,
      load: os.loadavg() as [number, number, number]
    };
  }

  async function sampleDiskIo(): Promise<DiskIoSnapshot | null> {
    const current = await readDiskCounters();
    if (!current) {
      lastDisk = null;
      return null;
    }
    const previous = lastDisk;
    lastDisk = current;
    if (!previous) {
      await delay(FIRST_SAMPLE_GAP_MS);
      const fresh = await readDiskCounters();
      if (!fresh) return null;
      lastDisk = fresh;
      return ioFromCounters(current, fresh);
    }
    return ioFromCounters(previous, current);
  }

  async function collect(): Promise<SystemSnapshot> {
    const total = os.totalmem();
    const available = clamp(await readAvailableMemory(total), 0, total);
    const cpu = await sampleCpu();
    const diskIo = await sampleDiskIo();
    const capacity = await readDiskCapacity();
    return {
      at: new Date().toISOString(),
      platform: process.platform,
      uptime: Math.round(os.uptime()),
      cpu,
      memory: {
        total,
        used: Math.max(0, total - available),
        available,
        usage: percent(total - available, total)
      },
      disk: {
        total: capacity?.total ?? 0,
        used: capacity?.used ?? 0,
        available: capacity?.available ?? 0,
        usage: capacity ? percent(capacity.used, capacity.total) : null,
        io: diskIo
      }
    };
  }

  async function snapshot(): Promise<SystemSnapshot> {
    const now = Date.now();
    if (cached && now - cached.at < SNAPSHOT_TTL_MS) return cached.value;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const value = await collect();
        cached = { at: Date.now(), value };
        return value;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  return { snapshot };
}

export type SystemStats = ReturnType<typeof createSystemStats>;
