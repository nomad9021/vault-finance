/**
 * A connection code: one string an invited person pastes into the app's
 * Connect screen. It carries the server's address plus, when the server is
 * reached over NetBird, the NetBird server and a setup key, so the app can
 * install NetBird, join and connect without any other setup.
 *
 * The setup key is a credential: it lets a device join the private network
 * (only into the group the owner chose). Codes go only to invited people.
 */
export interface ConnectCode {
  /** Vault server address, https. */
  server: string;
  netbird?: { managementUrl: string; setupKey: string };
}

// Runtime globals in every browser and Node 18+. This package compiles
// without DOM or Node types, so describe just what's used here.
declare const URL: new (url: string) => { protocol: string };
declare const TextEncoder: new () => { encode(text: string): Uint8Array };
declare const TextDecoder: new () => { decode(bytes: Uint8Array): string };
declare function btoa(bin: string): string;
declare function atob(b64: string): string;

const PREFIX = "VAULT-";

const isHttps = (u: unknown): u is string => {
  if (typeof u !== "string") return false;
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
};
const isKey = (k: unknown): k is string => typeof k === "string" && /^[A-Za-z0-9-]{8,100}$/.test(k);

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(b64: string): string {
  const bin = atob(b64.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c: string) => c.charCodeAt(0)));
}

export function encodeConnectCode(code: ConnectCode): string {
  const body: Record<string, string> = { s: code.server };
  if (code.netbird) {
    body.n = code.netbird.managementUrl;
    body.k = code.netbird.setupKey;
  }
  return PREFIX + toBase64Url(JSON.stringify(body));
}

/** The code inside some pasted text, or null when it isn't one (or is damaged). */
export function decodeConnectCode(text: string): ConnectCode | null {
  const match = /VAULT-([A-Za-z0-9_-]+)/.exec(text.trim());
  if (!match) return null;
  let body: unknown;
  try {
    body = JSON.parse(fromBase64Url(match[1]!));
  } catch {
    return null;
  }
  const b = body as { s?: unknown; n?: unknown; k?: unknown };
  if (!isHttps(b.s)) return null;
  const code: ConnectCode = { server: b.s };
  if (b.n !== undefined || b.k !== undefined) {
    if (!isHttps(b.n) || !isKey(b.k)) return null;
    code.netbird = { managementUrl: b.n, setupKey: b.k };
  }
  return code;
}
