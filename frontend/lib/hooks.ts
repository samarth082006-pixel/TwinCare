"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, API_URL, errorText } from "./api";

export type Resource<T> = {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
};

/** Fetch a backend path; optionally poll while `pollMs` is set. Pass null to skip. */
export function useApi<T>(path: string | null, pollMs?: number | null): Resource<T> {
  // `path` records which request the stored result answers. The last data is kept while a new
  // path loads (no flicker when scrubbing); errors and `loading` are reported per path.
  const [res, setRes] = useState<{ path: string | null; data?: T; error: string | null }>({ path: null, error: null });
  const pathRef = useRef(path);

  const load = useCallback(async () => {
    const p = pathRef.current;
    if (!p) return;
    try {
      const d = await api.get<T>(p);
      if (pathRef.current === p) setRes({ path: p, data: d, error: null });
    } catch (e) {
      if (pathRef.current === p) setRes((r) => ({ path: p, data: r.data, error: errorText(e) }));
    }
  }, []);

  useEffect(() => {
    pathRef.current = path;
    if (!path) return;
    load();
    if (!pollMs) return;
    const id = setInterval(load, pollMs);
    return () => clearInterval(id);
  }, [path, pollMs, load]);

  return {
    data: path ? res.data : undefined,
    error: path && res.path === path ? res.error : null,
    loading: !!path && res.path !== path,
    reload: load,
  };
}

/** Subscribe to a server-sent-events job stream. */
export function useJobStream<T = Record<string, unknown>>(path: string | null, onEnd?: () => void) {
  const [last, setLast] = useState<{ path: string; value: T } | null>(null);
  const endRef = useRef(onEnd);
  useEffect(() => {
    endRef.current = onEnd;
  });
  useEffect(() => {
    if (!path) return;
    const es = new EventSource(`${API_URL}${path}`);
    es.onmessage = (ev) => {
      try {
        setLast({ path, value: JSON.parse(ev.data) });
      } catch {
        /* ignore malformed frame */
      }
    };
    es.addEventListener("end", () => {
      es.close();
      endRef.current?.();
    });
    es.onerror = () => {
      es.close();
      endRef.current?.();
    };
    return () => es.close();
  }, [path]);
  return last && last.path === path ? last.value : null;
}

export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (...args: A): Promise<R | undefined> => {
      setPending(true);
      setError(null);
      try {
        return await fn(...args);
      } catch (e) {
        setError(errorText(e));
        return undefined;
      } finally {
        setPending(false);
      }
    },
    [fn],
  );
  return { run, pending, error, setError };
}
