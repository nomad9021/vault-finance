import { encodeConnectCode } from "@vault/shared";
import { beforeEach, describe, expect, it } from "vitest";
import type { HostPlatform, TailscaleStatus } from "../platform/index.js";
import { joinWithCode } from "./joinWithCode.js";
import { getNetbirdManagementUrl, getPrivateNetwork } from "./privateNetwork.js";

const st = (state: string, installed = true): TailscaleStatus => ({ installed, state, ips: [], health: [] });
const code = encodeConnectCode({
  server: "https://10.99.0.20:8443",
  netbird: { managementUrl: "https://netbird.example.com", setupKey: "A1B2C3D4-E5F6" },
});
const noWait = async () => {};

const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: () => null,
  length: 0,
} as Storage;

describe("joinWithCode", () => {
  beforeEach(() => store.clear());

  it("passes ordinary addresses through untouched", async () => {
    expect(await joinWithCode("https://192.168.1.10:8443", {} as HostPlatform, () => {})).toBeNull();
  });

  it("installs, joins with the key, waits for the connection, and returns the server", async () => {
    const calls: string[] = [];
    let state = st("NotInstalled", false);
    const platform = {
      tailscaleStatus: async () => state,
      netbirdInstall: async () => {
        calls.push("install");
        state = st("NeedsLogin");
        return { ok: true, status: state };
      },
      netbirdJoin: async (key: string, url: string) => {
        calls.push(`join ${key} ${url}`);
        state = st("Starting");
        setTimeout(() => (state = st("Running")), 0);
        return { ok: true, status: state };
      },
    } as unknown as HostPlatform;
    const server = await joinWithCode(code, platform, () => {}, () => new Promise((r) => setTimeout(r, 1)));
    expect(server).toEqual({ server: "https://10.99.0.20:8443" });
    expect(calls).toEqual(["install", "join A1B2C3D4-E5F6 https://netbird.example.com"]);
    expect(getPrivateNetwork()).toBe("netbird");
    expect(getNetbirdManagementUrl()).toBe("https://netbird.example.com");
  });

  it("says what went wrong when the key is refused", async () => {
    const platform = {
      tailscaleStatus: async () => st("NeedsLogin"),
      netbirdInstall: async () => ({ ok: true, status: st("NeedsLogin") }),
      netbirdJoin: async () => ({ ok: false, status: st("NeedsLogin"), message: "key expired" }),
    } as unknown as HostPlatform;
    await expect(joinWithCode(code, platform, () => {}, noWait)).rejects.toThrow("key expired");
  });

  it("on Android, hands over to the NetBird app with what to enter", async () => {
    const platform = { netbirdHandoff: async () => {} } as unknown as HostPlatform;
    expect(await joinWithCode(code, platform, () => {}, noWait)).toEqual({
      server: "https://10.99.0.20:8443",
      handoff: { managementUrl: "https://netbird.example.com", setupKey: "A1B2C3D4-E5F6" },
    });
  });

  it("on devices the app can't drive NetBird on, explains the manual steps", async () => {
    await expect(joinWithCode(code, {} as HostPlatform, () => {}, noWait)).rejects.toThrow(/Install the NetBird app/);
  });
});
