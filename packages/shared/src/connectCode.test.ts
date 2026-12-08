import { describe, expect, it } from "vitest";
import { decodeConnectCode, encodeConnectCode } from "./connectCode.js";

describe("connect codes", () => {
  const full = {
    server: "https://10.99.0.20:8443",
    netbird: { managementUrl: "https://netbird.example.com", setupKey: "A1B2C3D4-E5F6-4711-8899-AABBCCDDEEFF" },
  };

  it("round-trips, also from inside surrounding text", () => {
    const code = encodeConnectCode(full);
    expect(code.startsWith("VAULT-")).toBe(true);
    expect(decodeConnectCode(code)).toEqual(full);
    expect(decodeConnectCode(`Your code:\n  ${code}  \nthanks`)).toEqual(full);
  });

  it("works without NetBird", () => {
    expect(decodeConnectCode(encodeConnectCode({ server: "https://192.168.1.10:8443" }))).toEqual({
      server: "https://192.168.1.10:8443",
    });
  });

  it("rejects plain addresses, damage, and non-https or odd values", () => {
    expect(decodeConnectCode("https://192.168.1.10:8443")).toBeNull();
    expect(decodeConnectCode("VAULT-!!!")).toBeNull();
    expect(decodeConnectCode(encodeConnectCode({ server: "http://x:8443" }))).toBeNull();
    expect(
      decodeConnectCode(encodeConnectCode({ ...full, netbird: { managementUrl: "http://nb", setupKey: "abcdefgh" } })),
    ).toBeNull();
    expect(
      decodeConnectCode(encodeConnectCode({ ...full, netbird: { managementUrl: "https://nb", setupKey: "bad key;rm" } })),
    ).toBeNull();
  });
});
