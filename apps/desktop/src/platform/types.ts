import type { FetchLike, Platform as ApiPlatform, StreamFetchLike } from "@vault/shared";

export interface BiometricStatus {
  available: boolean;
  /** What the OS calls it: "Windows Hello", "Touch ID", "Fingerprint". */
  label: string;
  /** Why it's unavailable, phrased for the user. */
  reason?: string;
}

/**
 * Outcome of a biometric prompt. "cancelled" (the person backed out) and
 * "interrupted" (the system called it off, e.g. the app left the screen) are
 * not errors worth showing.
 */
export type BiometricResult =
  | { ok: true }
  | { ok: false; reason: "cancelled" | "interrupted" | "failed" | "unavailable"; message?: string };

export interface ProbeResult {
  reachable: boolean;
  /** SHA-256 of the server's TLS certificate (DER), hex. Absent when the OS trust store validated the chain or the probe used plain fetch. */
  fingerprint?: string;
  /** True when normal TLS validation succeeded — TOFU pinning is skipped (ADR-0004). */
  trustedByOs?: boolean;
  /** Transport error chain when unreachable (DNS, refused, timeout, TLS…). */
  error?: string;
  /** HTTP status when something answered, but not like a Vault server. */
  httpStatus?: number;
}

/** This computer's Tailscale, as reported by its CLI (src-tauri/src/tailscale.rs). */
export interface TailscaleStatus {
  installed: boolean;
  /** Running | Stopped | NeedsLogin | NeedsMachineAuth | Starting | NoState | DaemonDown | NotInstalled | Unknown */
  state: string;
  ips: string[];
  dnsName?: string;
  /** Sign-in link while state is NeedsLogin. */
  authUrl?: string;
  /** Problems tailscaled reports about itself. */
  health: string[];
  error?: string;
}

export interface TailscaleActionResult {
  ok: boolean;
  status: TailscaleStatus;
  message?: string;
}

/**
 * Everything the React app needs from its host. Two implementations:
 * tauri.ts (Rust shell: pinned TLS fetch, OS keychain, tauri store) and
 * browser.ts (dev mode: plain fetch, localStorage). The React tree never
 * imports Tauri APIs directly — that keeps the frontend reusable for the
 * Phase 2 iOS build, where this interface is re-implemented once.
 */
export interface HostPlatform {
  readonly kind: "tauri" | "browser";
  readonly platformName: ApiPlatform;
  readonly deviceName: string;
  /** Transport for the API client. In Tauri this enforces the pinned fingerprint. */
  readonly fetchImpl: FetchLike;
  /** Chunked transport for AI streaming (ADR-0005), same TLS policy. */
  readonly streamFetchImpl: StreamFetchLike;

  /** Reach the server and capture its certificate identity. */
  probeServer(address: string): Promise<ProbeResult>;
  /** Persist a pin for this address (no-op in browser dev). */
  trustServer(address: string, fingerprint: string | null): Promise<void>;
  /** Previously pinned fingerprint for this address, if any. */
  getPin(address: string): Promise<string | null>;
  /** Drop the pin (Settings → re-verify server identity). */
  forgetPin(address: string): Promise<void>;

  /** Small-value persistent storage (server address, theme). */
  loadValue(key: string): Promise<string | null>;
  saveValue(key: string, value: string): Promise<void>;
  deleteValue(key: string): Promise<void>;

  /**
   * Auto-update (Tauri only; dev mode always reports "no update"). Update
   * artifacts are signature-checked against the public key baked into the
   * app before install — see docs/releasing.md.
   */
  checkForUpdate(): Promise<{ version: string } | null>;
  installUpdateAndRestart(onProgress?: (fraction: number) => void): Promise<void>;

  /** Secret storage — OS keychain in Tauri. Refresh tokens live here. */
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;

  /**
   * Biometric user-presence check (Windows Hello / Touch ID / fprintd). A
   * local gate only — it releases the device key kept in getSecret(), and
   * nothing biometric ever reaches the server.
   */
  biometricStatus(): Promise<BiometricStatus>;
  biometricAuthenticate(reason: string): Promise<BiometricResult>;
  /** Abort a pending fingerprint scan (Linux; the other OSes own their dialog). */
  biometricCancel(): Promise<void>;

  /**
   * Open the hosting admin console in a separate window (Tauri only). Undefined
   * where there is no such window (browser dev, iOS) so callers can hide the
   * entry point entirely.
   */
  openAdminConsole?(): Promise<void>;

  /**
   * Tailscale control (Tauri only). Undefined in browser dev, so the UI hides
   * every Tailscale control there.
   */
  tailscaleStatus?(): Promise<TailscaleStatus>;
  tailscaleUp?(): Promise<TailscaleActionResult>;
  tailscaleDown?(): Promise<TailscaleActionResult>;
  /** Join NetBird with a setup key from an invite (desktop only). */
  netbirdJoin?(setupKey: string, managementUrl: string): Promise<TailscaleActionResult>;
  /** Android: open the NetBird app (or its Play Store page) to join there. */
  netbirdHandoff?(): Promise<void>;
  /** Download and run NetBird's official installer with an admin prompt. */
  netbirdInstall?(): Promise<TailscaleActionResult>;
  /**
   * Call `onLock` when the computer locks its screen or goes to sleep (Tauri:
   * lockwatch.rs). Returns an unsubscribe function. Undefined where the host
   * can't tell (browser dev); the app's own sleep and idle checks still apply.
   */
  /** `reason` "away": the app itself left the screen (iOS swipe away). */
  onSystemLock?(onLock: (reason?: "away" | "system") => void): () => void;
  /**
   * Resolves once the app is in front and able to show a Face ID / Touch ID
   * prompt (iOS: after UIApplicationDidBecomeActive). Absent = always able.
   */
  whenActive?(): Promise<void>;
  /** Is the app in front right now? Absent = always. */
  isActive?(): boolean;
  /** Put the app window in (or take it out of) full screen — the review presenter. */
  setFullscreen(on: boolean): Promise<void>;
  /** Open an https link in the default browser (Tauri only). */
  openExternal?(url: string): Promise<void>;
}
