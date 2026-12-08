import { Button, Field, Spinner } from "@vault/ui";
import { useEffect, useState } from "react";
import {
  getNetbirdManagementUrl,
  getPrivateNetwork,
  PRIVATE_NETWORKS,
  setNetbirdManagementUrl,
  usesTailscaleClient,
} from "../lib/privateNetwork.js";
import { TAILSCALE_DOWNLOAD_URL } from "../lib/startupChecks.js";
import type { TailscaleStatus } from "../platform/index.js";
import { useApp } from "../state/store.js";

function describe(s: TailscaleStatus, label: string): { text: string; color: string } {
  switch (s.state) {
    case "Running": {
      const ip = s.ips.find((i) => !i.includes(":"));
      return { text: `Connected${ip ? ` · ${ip}` : ""}`, color: "var(--color-positive)" };
    }
    case "NeedsLogin":
      return { text: "Needs you to sign in", color: "var(--color-warning)" };
    case "NeedsMachineAuth":
      return { text: `Waiting for approval in the ${label} admin console`, color: "var(--color-warning)" };
    case "Starting":
      return { text: "Connecting…", color: "var(--color-warning)" };
    case "DaemonDown":
      return { text: `${label} service isn't running`, color: "var(--color-negative)" };
    case "NotInstalled":
      return { text: "Not installed", color: "var(--content-tertiary)" };
    default:
      return { text: "Off", color: "var(--content-tertiary)" };
  }
}

/**
 * Tailscale on/off from inside the app. `compact` is the one-line strip on
 * the connect screen (only shown when Tailscale is installed but off);
 * otherwise it's the full Settings control including "Turn off".
 */
export function TailscaleControl({ compact = false }: { compact?: boolean }) {
  const platform = useApp((s) => s.platform);
  const status = useApp((s) => s.tailscale);
  const refresh = useApp((s) => s.refreshTailscale);
  const turnOn = useApp((s) => s.turnOnTailscale);
  const turnOff = useApp((s) => s.turnOffTailscale);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [setupKey, setSetupKey] = useState("");
  const [managementUrl, setManagementUrl] = useState(getNetbirdManagementUrl);

  const network = getPrivateNetwork();
  const netbird = network === "netbird";
  const label = PRIVATE_NETWORKS[network].label;
  const supported = Boolean(platform?.tailscaleStatus) && usesTailscaleClient(network);
  useEffect(() => {
    if (supported) void refresh();
  }, [supported, refresh]);

  // While waiting on a browser sign-in, keep polling until it connects.
  useEffect(() => {
    if (!status || (status.state !== "NeedsLogin" && status.state !== "Starting")) return;
    const t = setInterval(() => void refresh(), 3_000);
    return () => clearInterval(t);
  }, [status, refresh]);

  if (!supported || !status) return null;
  if (compact && (status.state === "Running" || status.state === "NotInstalled")) return null;

  const act = async (fn: () => Promise<{ ok: boolean; message?: string; status: TailscaleStatus } | null>) => {
    setBusy(true);
    setMessage(null);
    try {
      const r = await fn();
      if (r && !r.ok) setMessage(r.message ?? "That didn't work.");
      else if (r?.status.authUrl) setMessage(`Finish signing in to ${label} in your browser.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const install = () =>
    act(async () => {
      if (!platform.netbirdInstall) return null;
      setMessage("Installing NetBird. Approve the administrator prompt when it appears…");
      const r = await platform.netbirdInstall();
      await refresh();
      return r;
    });

  const join = () =>
    act(async () => {
      if (!platform.netbirdJoin) return null;
      const url = managementUrl.trim();
      const r = await platform.netbirdJoin(setupKey.trim(), url);
      if (r.ok) {
        setNetbirdManagementUrl(url);
        setSetupKey("");
      }
      await refresh();
      return r;
    });

  const look = describe(status, label);
  const running = status.state === "Running";

  return (
    <div
      style={{
        display: "grid",
        gap: 8,
        ...(compact
          ? {
              marginTop: 16,
              padding: "10px 12px",
              borderRadius: "var(--radius-md)",
              border: "1px solid var(--color-divider)",
              background: "var(--color-bg)",
            }
          : {}),
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: look.color, flex: "none" }} />
        <span style={{ fontSize: "var(--text-sm)" }}>
          <strong>{label}</strong> — {look.text}
        </span>
        <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          {status.state === "NotInstalled" ? (
            netbird && platform.netbirdInstall ? (
              <Button variant="primary" onClick={() => void install()} disabled={busy}>
                {busy ? <Spinner label="Installing" /> : "Install NetBird"}
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => void platform.openExternal?.(TAILSCALE_DOWNLOAD_URL)}>
                Get Tailscale
              </Button>
            )
          ) : running ? (
            !compact && (
              <Button variant="ghost" onClick={() => void act(turnOff)} disabled={busy}>
                {busy ? <Spinner label="Turning off" /> : "Turn off"}
              </Button>
            )
          ) : status.state === "NeedsLogin" && status.authUrl ? (
            <Button variant="primary" onClick={() => void platform.openExternal?.(status.authUrl!)} disabled={busy}>
              Open sign-in page
            </Button>
          ) : (
            <Button variant="primary" onClick={() => void act(turnOn)} disabled={busy || status.state === "DaemonDown"}>
              {busy ? <Spinner label="Turning on" /> : status.state === "NeedsLogin" ? "Sign in" : "Turn on"}
            </Button>
          )}
        </span>
      </div>
      {!compact && running && status.dnsName && (
        <div className="card-meta">
          This computer is {status.dnsName} on your {netbird ? "NetBird network" : "tailnet"}.
        </div>
      )}
      {netbird && !running && status.installed && platform.netbirdJoin && (
        <form
          style={{ display: "grid", gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            void join();
          }}
        >
          <div className="card-meta">
            Joining with a setup key from your invite needs no NetBird account. Leave the key empty to sign in
            through the browser instead.
          </div>
          <Field
            label="NetBird server"
            placeholder="https://netbird.example.com"
            value={managementUrl}
            onChange={(e) => setManagementUrl(e.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          <Field
            label="Setup key"
            placeholder="From your invite"
            value={setupKey}
            onChange={(e) => setSetupKey(e.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          <Button type="submit" variant="primary" disabled={busy || (setupKey.trim() !== "" && !managementUrl.trim())}>
            {busy ? <Spinner label="Joining" /> : setupKey.trim() ? "Join with setup key" : "Sign in with browser"}
          </Button>
        </form>
      )}
      {status.health[0] && <div className="card-meta">{status.health[0]}</div>}
      {status.state === "DaemonDown" && status.error && <div className="card-meta">{status.error}</div>}
      {message && (
        <div role="status" style={{ fontSize: "var(--text-sm)", color: "var(--content-secondary)" }}>
          {message}
        </div>
      )}
      {compact && (
        <div className="card-meta" style={{ fontSize: "var(--text-xs)" }}>
          Only needed if you're away from home and your server is on {label}.
        </div>
      )}
    </div>
  );
}
