import { decodeConnectCode } from "@vault/shared";
import type { HostPlatform } from "../platform/index.js";
import { setNetbirdManagementUrl, setPrivateNetwork } from "./privateNetwork.js";

/**
 * Turn a pasted connection code into a reachable server address: switch this
 * device to NetBird, install it if needed, join with the code's setup key and
 * wait until it's connected. Returns the server address to connect to, or
 * null when the text isn't a code (an ordinary address). On Android, where
 * the app can't drive NetBird, it returns `handoff` for the user to join in
 * the NetBird app first.
 */
export interface JoinResult {
  server: string;
  handoff?: { managementUrl: string; setupKey: string };
}

export async function joinWithCode(
  text: string,
  platform: HostPlatform,
  progress: (step: string) => void,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<JoinResult | null> {
  const code = decodeConnectCode(text);
  if (!code) return null;
  if (!code.netbird) return { server: code.server };

  const { managementUrl, setupKey } = code.netbird;
  setPrivateNetwork("netbird");
  setNetbirdManagementUrl(managementUrl);
  if (platform.netbirdHandoff) return { server: code.server, handoff: { managementUrl, setupKey } };
  if (!platform.tailscaleStatus || !platform.netbirdJoin) {
    throw new Error(
      `This server is reached through NetBird. Install the NetBird app, join ${managementUrl} with the setup key from your invite, then connect to ${code.server}.`,
    );
  }

  let status = await platform.tailscaleStatus();
  if (!status.installed) {
    if (!platform.netbirdInstall) throw new Error("Install NetBird from netbird.io, then paste the code again.");
    progress("Installing NetBird (approve the administrator prompt)…");
    const r = await platform.netbirdInstall();
    if (!r.ok) throw new Error(r.message ?? "Installing NetBird didn't work.");
    status = r.status;
  }
  if (status.state !== "Running") {
    progress("Joining the private network…");
    const r = await platform.netbirdJoin(setupKey, managementUrl);
    if (!r.ok) throw new Error(r.message ?? "Joining NetBird didn't work.");
    status = r.status;
  }
  for (let i = 0; status.state !== "Running" && i < 15; i++) {
    progress("Waiting for the secure connection…");
    await wait(2_000);
    status = await platform.tailscaleStatus();
  }
  if (status.state !== "Running") throw new Error("NetBird joined but hasn't connected yet. Wait a moment and try again.");
  return { server: code.server };
}
