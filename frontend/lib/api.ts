// Thin typed client for the TWINCARE FastAPI backend.

export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/$/, "");

export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// Free-tier hosts put the API to sleep when idle; the first request can take up to a minute while it
// wakes. Reads are retried through that window. Writes are retried only when the request never
// reached the server (network error), so an action is never applied twice.
const WAKE_STATUSES = new Set([502, 503, 504]);
const RETRY_DELAYS_MS = [1500, 3000, 5000, 8000, 10000, 12000, 15000];

const wakeListeners = new Set<(waking: boolean) => void>();
let waking = false;
function setWaking(v: boolean) {
  if (waking === v) return;
  waking = v;
  wakeListeners.forEach((l) => l(v));
}
/** Subscribe to "the backend is waking up" (true while a request is being retried). */
export function onBackendWaking(fn: (waking: boolean) => void) {
  wakeListeners.add(fn);
  fn(waking);
  return () => { wakeListeners.delete(fn); };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method || "GET").toUpperCase();
  const idempotent = method === "GET";
  let res: Response | null = null;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(`${API_URL}${path}`, {
        ...init,
        headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
        cache: "no-store",
      });
      if (!(idempotent && WAKE_STATUSES.has(res.status)) || attempt >= RETRY_DELAYS_MS.length) break;
    } catch {
      if (attempt >= RETRY_DELAYS_MS.length) {
        setWaking(false);
        throw new ApiError(0, "network", "Cannot reach the TWINCARE server. Check your connection and try again.");
      }
    }
    setWaking(true);
    await sleep(RETRY_DELAYS_MS[attempt]);
  }
  setWaking(false);
  if (!res.ok) {
    let body: { error?: { code?: string; message?: string; details?: unknown } } = {};
    try {
      body = await res.json();
    } catch {
      /* non-JSON error */
    }
    throw new ApiError(res.status, body.error?.code || "http_error", body.error?.message || `Request failed (${res.status})`, body.error?.details);
  }
  const type = res.headers.get("content-type") || "";
  return (type.includes("application/json") ? res.json() : res.text()) as Promise<T>;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) => request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) => request<T>(path, { method: "PUT", body: JSON.stringify(body) }),
  del: <T>(path: string) => request<T>(path, { method: "DELETE" }),
};

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (Array.isArray(e.details) && e.details.length) {
      const parts = e.details.map((d) => (typeof d === "string" ? d : d && typeof d === "object" && "message" in d ? `${(d as { field?: string }).field ? (d as { field: string }).field + ": " : ""}${(d as { message: string }).message}` : JSON.stringify(d)));
      return `${e.message} ${parts.join(" ")}`;
    }
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
