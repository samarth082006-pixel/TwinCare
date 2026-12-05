import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Transport } from "@/components/simulator";
import { api, ApiError, errorText, onBackendWaking } from "@/lib/api";
import { Clock } from "@/lib/use-playback";

afterEach(() => vi.restoreAllMocks());

describe("Clock", () => {
  it("clamps seeks and steps whole hours", () => {
    const c = new Clock();
    c.setMax(72);
    c.seek(100);
    expect(c.time).toBe(72);
    c.seek(10.6);
    c.step(1);
    expect(c.time).toBe(11);
    c.step(-20);
    expect(c.time).toBe(0);
  });

  it("goes live in step with the wall clock and leaves live mode on any manual control", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(3_600_000 * 100)); // 100 real hours since the epoch
    const c = new Clock();
    c.setMax(72);
    c.goLive();
    expect(c.live && c.playing).toBe(true);
    expect(c.speed).toBeCloseTo(1 / 60);
    expect(c.time).toBeCloseTo((360_000 / 60) % 72); // one simulated hour per real minute, looped
    c.seek(5);
    expect(c.live).toBe(false);
    c.goLive();
    c.pause();
    expect(c.live).toBe(false);
    vi.useRealTimers();
  });
});

describe("Transport controls", () => {
  it("steps and changes speed through accessible buttons", () => {
    const c = new Clock();
    c.setMax(24);
    render(<Transport clock={c} />);
    fireEvent.click(screen.getByRole("button", { name: "Forward one hour" }));
    expect(c.time).toBe(1);
    fireEvent.click(screen.getByRole("radio", { name: "3 h/s" }));
    expect(c.speed).toBe(3);
    act(() => c.pause());
  });

  it("offers a Live option that returns to live mode", () => {
    const c = new Clock();
    c.setMax(24);
    render(<Transport clock={c} liveOption />);
    fireEvent.click(screen.getByRole("radio", { name: "Live" }));
    expect(c.live).toBe(true);
    expect(screen.getByRole("radio", { name: "Live" }).getAttribute("aria-checked")).toBe("true");
    act(() => c.pause());
  });
});

describe("API errors", () => {
  it("turns a backend validation error into readable text", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: { code: "validation_error", message: "The request is invalid.", details: [{ field: "name", message: "too short" }] } }), { status: 422 }));
    const e = await api.post("/api/scenarios", {}).catch((x: ApiError) => x) as ApiError;
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(422);
    expect(errorText(e)).toBe("The request is invalid. name: too short");
  });
  it("retries while the server wakes, then reports it unreachable", async () => {
    vi.useFakeTimers();
    const f = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    const waking: boolean[] = [];
    const off = onBackendWaking((w) => waking.push(w));
    const p = api.get("/api/health").catch((x: ApiError) => x);
    await vi.runAllTimersAsync();
    const e = (await p) as ApiError;
    off();
    vi.useRealTimers();
    expect(f.mock.calls.length).toBe(8);
    expect(waking).toEqual([false, true, false]);
    expect(e.code).toBe("network");
    expect(errorText(e)).toMatch(/Cannot reach the TWINCARE server/);
  });
  it("recovers when the sleeping server answers", async () => {
    vi.useFakeTimers();
    const f = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "ok" }), { status: 200, headers: { "content-type": "application/json" } }));
    const p = api.get<{ status: string }>("/api/health");
    await vi.runAllTimersAsync();
    expect(await p).toEqual({ status: "ok" });
    vi.useRealTimers();
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("never repeats a write that reached the server", async () => {
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 503 }));
    const e = await api.post("/api/exercises", {}).catch((x: ApiError) => x) as ApiError;
    expect(f).toHaveBeenCalledTimes(1);
    expect(e.status).toBe(503);
  });
});
