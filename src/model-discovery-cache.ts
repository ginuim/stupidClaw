const REFRESH_INTERVAL = 24 * 60 * 60 * 1000;
const RETRY_INTERVAL = 60 * 60 * 1000;

interface Entry<T> {
  connection: string;
  value?: T;
  next: number;
  pending?: Promise<void>;
}

/** Single-flight refresh with independent, stale-on-error snapshots for each provider. */
export class ModelDiscoveryCache<T> {
  private readonly entries = new Map<string, Entry<T>>();

  read(id: string, connection: string) {
    const entry = this.entries.get(id);
    return entry?.connection === connection ? entry.value : undefined;
  }

  refresh(id: string, connection: string, load: () => Promise<T>, interval = REFRESH_INTERVAL) {
    let entry = this.entries.get(id);
    if (!entry || entry.connection !== connection) {
      entry = { connection, next: 0 };
      this.entries.set(id, entry);
    }
    if (entry.pending || Date.now() < entry.next) return entry.pending;
    const current = entry;
    current.pending = Promise.resolve().then(load).then((value) => {
      current.value = value;
      current.next = Date.now() + interval;
    }, () => {
      current.next = Date.now() + Math.min(interval, RETRY_INTERVAL);
    }).finally(() => { current.pending = undefined; });
    return current.pending;
  }
}

export async function readModelList(url: string, options: RequestInit = {}) {
  const response = await fetch(url, { ...options, redirect: "error", signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(4_000)]) : AbortSignal.timeout(4_000) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Model discovery HTTP ${response.status}`);
  }
  return response.json() as Promise<Record<string, unknown>>;
}
