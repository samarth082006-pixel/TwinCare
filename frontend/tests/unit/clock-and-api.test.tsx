import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Transport } from "@/components/simulator";
import { api, ApiError, errorText } from "@/lib/api";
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
});

describe("API errors", () => {
  it("turns a backend validation error into readable text", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: { code: "validation_error", message: "The request is invalid.", details: [{ field: "name", message: "too short" }] } }), { status: 422 }));
    const e = await api.post("/api/scenarios", {}).catch((x: ApiError) => x) as ApiError;
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(422);
    expect(errorText(e)).toBe("The request is invalid. name: too short");
  });
  it("reports an unreachable backend", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    const e = await api.get("/api/health").catch((x: ApiError) => x) as ApiError;
    expect(e.code).toBe("network");
    expect(errorText(e)).toMatch(/Cannot reach the TWINCARE backend/);
  });
});
