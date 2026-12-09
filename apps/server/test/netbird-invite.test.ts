import { decodeConnectCode, encodeConnectCode } from "@vault/shared";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { memberInvite } from "../src/lib/email-templates.js";

const base = { DATABASE_URL: "postgres://x:y@localhost/vault", VAULT_TLS: "off", UPDATE_CHECK_ENABLED: "false" };

describe("NetBird invites", () => {
  it("config: both settings together turn it on, https only", () => {
    const on = loadConfig({
      ...base,
      NETBIRD_MANAGEMENT_URL: "https://netbird.example.com/",
      NETBIRD_SETUP_KEY: "A1B2C3D4-E5F6-4711-8899-AABBCCDDEEFF",
    } as NodeJS.ProcessEnv);
    expect(on.netbird).toEqual({
      managementUrl: "https://netbird.example.com",
      setupKey: "A1B2C3D4-E5F6-4711-8899-AABBCCDDEEFF",
    });
    expect(loadConfig({ ...base, NETBIRD_SETUP_KEY: "A1B2C3D4" } as NodeJS.ProcessEnv).netbird).toBeUndefined();
    expect(() =>
      loadConfig({ ...base, NETBIRD_MANAGEMENT_URL: "http://nb.example.com", NETBIRD_SETUP_KEY: "A1B2C3D4" } as NodeJS.ProcessEnv),
    ).toThrow();
  });

  it("the email puts the code first and says the link only opens after connecting", () => {
    const connectCode = encodeConnectCode({
      server: "https://10.99.0.20:8443",
      netbird: { managementUrl: "https://netbird.example.com", setupKey: "A1B2C3D4-E5F6" },
    });
    const mail = memberInvite({
      inviterName: "Pat",
      inviteUrl: "https://10.99.0.20:8443/invite?token=a.b",
      expiresAt: new Date("2030-01-01T00:00:00Z"),
      version: "0.2.2",
      connectCode,
    });
    expect(mail.text).toContain(connectCode);
    expect(mail.html).toContain(connectCode);
    expect(mail.html).toContain("Do step 3 first");
    expect(decodeConnectCode(mail.text)?.netbird?.managementUrl).toBe("https://netbird.example.com");
  });
});
