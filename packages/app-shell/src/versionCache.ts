import type { Ecosystem, ParsedDependency } from "@npmax/types";

type DepLatestEntry = {
  version: string;
  fetchedAt: number;
};

type DepLatestCachePayload = {
  schemaVersion: 1;
  byDepKey: Record<string, DepLatestEntry>;
};

const KEY = "npmax.cache.depLatest.v1";
const TTL_MS = 60 * 60 * 1000; // 1 hour

export function buildDepKey(ecosystem: Ecosystem, dep: ParsedDependency): string {
  const req = dep.rawRequirement ?? dep.version ?? "";
  if (ecosystem === "swift") {
    return `${ecosystem}:${dep.name}:${dep.repositoryUrl ?? ""}:${req}`;
  }
  return `${ecosystem}:${dep.name}:${req}`;
}

function safeLoad(): DepLatestCachePayload | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DepLatestCachePayload>;
    if (!parsed || parsed.schemaVersion !== 1 || !parsed.byDepKey || typeof parsed.byDepKey !== "object") {
      return null;
    }
    return {
      schemaVersion: 1,
      byDepKey: parsed.byDepKey as Record<string, DepLatestEntry>,
    };
  } catch {
    return null;
  }
}

export function loadDepLatestCache() {
  return safeLoad();
}

/** Persist a batch in one write and drop expired entries so the cache cannot grow forever. */
export function saveDepLatestResults(results: Readonly<Record<string, string>>) {
  if (typeof window === "undefined" || Object.keys(results).length === 0) return;
  try {
    const now = Date.now();
    const byDepKey: Record<string, DepLatestEntry> = {};
    for (const [key, entry] of Object.entries(safeLoad()?.byDepKey ?? {})) {
      if (!isDepLatestStale(entry.fetchedAt, now)) byDepKey[key] = entry;
    }
    for (const [key, version] of Object.entries(results)) byDepKey[key] = { version, fetchedAt: now };
    const next: DepLatestCachePayload = { schemaVersion: 1, byDepKey };
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // ignore quota / private mode failures
  }
}

export function isDepLatestStale(fetchedAt: number, now = Date.now()) {
  return now - fetchedAt > TTL_MS;
}
