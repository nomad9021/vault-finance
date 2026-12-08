import { Button, Field, Spinner } from "@vault/ui";
import { useState } from "react";
import { joinWithCode, type JoinResult } from "../lib/joinWithCode.js";
import { useApp } from "../state/store.js";
import { AuthHeading, AuthLayout } from "./AuthLayout.js";
import { NetbirdHandoff } from "./NetbirdHandoff.js";
import { TailscaleControl } from "./TailscaleControl.js";

export function ConnectScreen({ error }: { error?: string }) {
  const connectTo = useApp((s) => s.connectTo);
  const cancelConnect = useApp((s) => s.cancelConnect);
  const priorAddress = useApp((s) => s.priorAddress);
  const platform = useApp((s) => s.platform);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<JoinResult | null>(null);

  const connect = async (server: string) => {
    setBusy(true);
    try {
      await connectTo(server);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!address.trim() || busy) return;
    setBusy(true);
    setCodeError(null);
    try {
      // A connection code from an invite sets up NetBird first.
      const fromCode = await joinWithCode(address, platform, setStep);
      setStep(null);
      if (fromCode?.handoff) {
        setHandoff(fromCode);
        return;
      }
      await connectTo(fromCode?.server ?? address);
    } catch (err) {
      setCodeError(err instanceof Error ? err.message : String(err));
    } finally {
      setStep(null);
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <AuthHeading
        title="Connect to your server"
        subtitle="Vault Finance is self-hosted — your data lives on your own hardware"
      />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        style={{ display: "flex", flexDirection: "column", gap: 14 }}
      >
        <Field
          label="Server address or connection code"
          placeholder="https://192.168.1.10:8443"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          autoFocus
          spellCheck={false}
          autoCapitalize="off"
          error={codeError ?? error}
          hint="LAN IP, hostname or VPN address of your server, or the connection code from your invite."
        />
        <Button variant="primary" block type="submit" disabled={busy || !address.trim()}>
          {busy ? <Spinner label="Connecting" /> : "Connect"}
        </Button>
        {step && (
          <div role="status" className="card-meta">
            {step}
          </div>
        )}
        {priorAddress && (
          <Button
            variant="secondary"
            block
            type="button"
            disabled={busy}
            onClick={() => void cancelConnect()}
          >
            Cancel
          </Button>
        )}
      </form>
      {handoff?.handoff ? (
        <NetbirdHandoff
          managementUrl={handoff.handoff.managementUrl}
          setupKey={handoff.handoff.setupKey}
          busy={busy}
          onCancel={() => setHandoff(null)}
          onContinue={() => void connect(handoff.server)}
        />
      ) : (
        <TailscaleControl compact />
      )}
      <div className="text-muted" style={{ fontSize: "var(--text-xs)", marginTop: 16, lineHeight: 1.6 }}>
        Don't have a server yet? The self-hosting guide walks through starting
        one with Docker Compose in a few minutes.
      </div>
    </AuthLayout>
  );
}
