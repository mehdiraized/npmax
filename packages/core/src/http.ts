const TIMEOUT_MS = 15_000;

// crates.io rejects clients without a descriptive User-Agent. Browsers send their own.
const SERVER_HEADERS: Record<string, string> =
  typeof window === "undefined" ? { "User-Agent": "dependency-update-checker/1.0" } : {};

/** fetch with a deadline, so one hung registry cannot leave a lookup pending forever. */
export async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  // AbortSignal.timeout() is missing from the oldest WebKit we support (macOS 11).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      headers: { ...SERVER_HEADERS, ...(init?.headers as Record<string, string> | undefined) },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}
