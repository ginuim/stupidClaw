import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSystemStats,
  parseIostatTotals,
  parseProcDiskstats,
  parseProcMeminfo,
  parseVmStat
} from "./system-stats.js";

test("iostat 累计值：按 KB/t xfrs MB 三列一组求和", () => {
  const stdout = [
    "              disk0               disk4 ",
    "    KB/t xfrs   MB     KB/t xfrs   MB ",
    "   17.14 130563344 2185267.64    71.94 17283 1214.11 "
  ].join("\n");
  const counters = parseIostatTotals(stdout);
  assert.ok(counters);
  assert.equal(counters.ops, 130563344 + 17283);
  assert.equal(counters.bytes, (2185267.64 + 1214.11) * 1024 * 1024);
  assert.equal(counters.readBytes, null);
  assert.equal(parseIostatTotals("没有数字"), null);
});

test("/proc/diskstats：只累计整块盘，忽略分区与虚拟设备", () => {
  const text = [
    "   8       0 sda 1000 0 2000 100 3000 0 4000 200 0 300 400",
    "   8       1 sda1 900 0 1800 90 0 0 0 0 0 0 0",
    " 259       0 nvme0n1 500 0 600 10 700 0 800 20 0 30 40",
    "   7       0 loop0 11 0 22 0 33 0 44 0 0 0 0"
  ].join("\n");
  const counters = parseProcDiskstats(text);
  assert.ok(counters);
  assert.equal(counters.ops, 1000 + 3000 + 500 + 700);
  assert.equal(counters.readBytes, (2000 + 600) * 512);
  assert.equal(counters.writeBytes, (4000 + 800) * 512);
  assert.equal(counters.bytes, (2000 + 600 + 4000 + 800) * 512);
  assert.equal(parseProcDiskstats("garbage"), null);
});

test("vm_stat：free + inactive + speculative 按页大小折算", () => {
  const text = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                               2000.",
    "Pages active:                             9000.",
    "Pages inactive:                           3000.",
    "Pages speculative:                         500.",
    "Pages wired down:                         1000."
  ].join("\n");
  assert.equal(parseVmStat(text), (2000 + 3000 + 500) * 16384);
  assert.equal(parseVmStat("empty"), null);
});

test("/proc/meminfo：优先 MemAvailable，缺失时回退 free+buffers+cached", () => {
  const withAvailable = ["MemTotal:       16384000 kB", "MemFree:         1000000 kB", "MemAvailable:    8000000 kB"].join("\n");
  assert.equal(parseProcMeminfo(withAvailable), 8000000 * 1024);
  const withoutAvailable = [
    "MemTotal:       16384000 kB",
    "MemFree:         1000000 kB",
    "Buffers:          200000 kB",
    "Cached:          3000000 kB"
  ].join("\n");
  assert.equal(parseProcMeminfo(withoutAvailable), (1000000 + 200000 + 3000000) * 1024);
  assert.equal(parseProcMeminfo("MemTotal: 1 kB"), null);
});

test("快照：CPU、内存、硬盘字段可读，两次采样能算出磁盘速率", async () => {
  const stats = createSystemStats();
  const first = await stats.snapshot();
  assert.ok(first.cpu.cores > 0);
  assert.ok(first.memory.total > 0);
  assert.ok(first.memory.used >= 0);
  assert.ok(first.memory.used <= first.memory.total);
  assert.ok(first.memory.usage != null && first.memory.usage >= 0 && first.memory.usage <= 100);
  assert.ok(first.cpu.usage == null || (first.cpu.usage >= 0 && first.cpu.usage <= 100));
  assert.equal(first.cpu.load.length, 3);
  assert.ok(first.disk.total > 0);
  assert.ok(first.disk.usage != null);
  if (process.platform === "darwin" || process.platform === "linux") {
    assert.ok(first.disk.io, "应能读到磁盘计数器");
    assert.ok(first.disk.io.bytesPerSec >= 0);
    assert.ok(first.disk.io.opsPerSec >= 0);
  }
  const second = await stats.snapshot();
  assert.ok(second.memory.total > 0);
});
