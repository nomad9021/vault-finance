import { Button } from "@vault/ui";
import { useState } from "react";
import { useApp } from "../state/store.js";

/**
 * Android: the app can't switch another app's VPN on, so this walks the user
 * through joining in the NetBird app, with copy buttons for what to enter,
 * then connects once they're back.
 */
export function NetbirdHandoff({
  managementUrl,
  setupKey,
  onContinue,
  onCancel,
  busy,
}: {
  managementUrl: string;
  setupKey: string;
  onContinue: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const platform = useApp((s) => s.platform);
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (what: string, text: string) =>
    void navigator.clipboard
      .writeText(text)
      .then(() => setCopied(what))
      .catch(() => setCopied(null));

  const row = (label: string, value: string, what: string) => (
    <div style={{ display: "grid", gap: 4 }}>
      <div className="card-meta">{label}</div>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <code style={{ flex: 1, wordBreak: "break-all", fontSize: "var(--text-xs)", userSelect: "all" }}>{value}</code>
        <Button variant="secondary" type="button" onClick={() => copy(what, value)}>
          {copied === what ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );

  return (
    <div
      role="region"
      aria-label="Join the private network in NetBird"
      style={{
        display: "grid",
        gap: 12,
        marginTop: 16,
        padding: "14px 14px",
        borderRadius: "var(--radius-md)",
        border: "1px solid var(--color-divider)",
        background: "var(--color-bg)",
        fontSize: "var(--text-sm)",
      }}
    >
      <strong>One more step: join the private network</strong>
      <ol style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 6, color: "var(--content-secondary)" }}>
        <li>Open NetBird (it opens the Play Store if it isn't installed yet).</li>
        <li>
          In NetBird, open the menu, choose <strong>Change server</strong>, and paste the server address and setup
          key below.
        </li>
        <li>Turn NetBird on, come back here and tap Continue.</li>
      </ol>
      <Button variant="secondary" type="button" onClick={() => void platform.netbirdHandoff?.()}>
        Open NetBird
      </Button>
      {row("NetBird server address", managementUrl, "url")}
      {row("Setup key (keep it to yourself)", setupKey, "key")}
      <div style={{ display: "flex", gap: 8 }}>
        <Button variant="ghost" type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" type="button" block onClick={onContinue} disabled={busy}>
          Continue
        </Button>
      </div>
    </div>
  );
}
