import { afterEach, describe, expect, it, vi } from "vitest";
import { getSeatToken, setSeatToken } from "../src/lib/multiplayer";
import { consumeLaunch, hostHref, parseLaunch } from "../src/webmcp/launch";

const TOKEN = "d".repeat(64);

afterEach(() => vi.unstubAllGlobals());

describe("launch URL", () => {
  it("treats no join param as the host and ?join=CODE as the viewer", () => {
    expect(parseLaunch("https://o.example/").launch).toEqual({ role: "host", roomCode: null, sound: false, enumMode: "dynamic" });
    expect(parseLaunch("https://o.example/?join=abc234").launch).toMatchObject({ role: "viewer", roomCode: "ABC234" });
    expect(parseLaunch("https://o.example/?join=nope").launch).toMatchObject({ role: "viewer", roomCode: null });
    expect(parseLaunch("https://o.example/?host=ABC234&sound=on&enum=static").launch).toEqual({ role: "host", roomCode: "ABC234", sound: true, enumMode: "static" });
    expect(parseLaunch("https://o.example/?sound=yes&enum=other").launch).toMatchObject({ sound: false, enumMode: "dynamic" });
  });

  it("consumes the resume-URL seat token into storage and strips the fragment", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
    const replaceState = vi.fn();
    const launch = consumeLaunch({ location: { href: `https://o.example/?host=ABC234#seat=${TOKEN}` }, history: { replaceState } }, setSeatToken);
    expect(launch).toMatchObject({ role: "host", roomCode: "ABC234" });
    expect(replaceState).toHaveBeenCalledWith(null, "", "https://o.example/?host=ABC234");
    expect(getSeatToken()).toBe(TOKEN);
  });

  it("strips a malformed seat fragment without adopting it, and leaves other URLs alone", () => {
    const store = vi.fn();
    const replaceState = vi.fn();
    consumeLaunch({ location: { href: "https://o.example/?host=ABC234#seat=short" }, history: { replaceState } }, store);
    expect(store).not.toHaveBeenCalled();
    expect(replaceState).toHaveBeenCalledWith(null, "", "https://o.example/?host=ABC234");
    replaceState.mockClear();
    consumeLaunch({ location: { href: "https://o.example/?join=ABC234" }, history: { replaceState } }, store);
    expect(replaceState).not.toHaveBeenCalled();
    expect(setSeatToken("not-hex")).toBe(false);
  });

  it("sets and clears the host room param while keeping other params", () => {
    expect(hostHref("https://o.example/?sound=on&enum=static", "ABC234")).toBe("https://o.example/?sound=on&enum=static&host=ABC234");
    expect(hostHref("https://o.example/?host=ABC234&sound=on", null)).toBe("https://o.example/?sound=on");
  });
});
