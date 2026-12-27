import { spawn } from "node:child_process";

/**
 * Opens `url` in the system's default browser across macOS, Windows, and Linux.
 * Swallows all errors gracefully in headless/no-display environments.
 */
export async function openBrowser(url: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(url)) return false;

  const platform = process.platform;
  const cmd =
    platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args =
    platform === "win32" ? ["/c", "start", "", url] : [url];

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    try {
      const child = spawn(cmd, args, {
        detached: true,
        stdio: "ignore",
      });
      child.once("error", () => finish(false));
      child.once("spawn", () => {
        child.unref();
        finish(true);
      });
    } catch {
      finish(false);
    }
  });
}
