import { spawn } from "node:child_process";
export async function runProcess(
  command,
  args,
  {
    cwd,
    env = {},
    signal,
    onLine = () => {},
    timeoutMs = 120000,
    maxBytes = 8_000_000,
    keepTail = false,
  } = {},
) {
  if (signal?.aborted)
    return { code: null, cancelled: true, stdout: "", stderr: "" };
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env, NO_COLOR: "1", FORCE_COLOR: "0" },
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "",
      bytes = 0,
      reason = "",
      buffer = "",
      killTimer;
    const kill = (force = false) => {
      if (!child.pid) return;
      try {
        if (process.platform === "win32") {
          const killer = spawn(
            "taskkill",
            ["/PID", String(child.pid), "/T", "/F"],
            { windowsHide: true, stdio: "ignore" },
          );
          killer.on("error", () => child.kill());
        } else process.kill(-child.pid, force ? "SIGKILL" : "SIGTERM");
      } catch {}
    };
    const stop = (why) => {
      if (reason) return;
      reason = why;
      kill();
      killTimer = setTimeout(() => kill(true), 1000);
    };
    const abort = () => stop("cancelled");
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => stop("timed out"), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    // Runners with a separate report file may log freely; only the tail is kept.
    const tail = (text) =>
      keepTail && text.length > 400_000 ? text.slice(-200_000) : text;
    child.stdout.on("data", (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes && !keepTail) {
        stop("output limit exceeded");
        return;
      }
      stdout = tail(stdout + chunk);
      buffer += chunk;
      let p;
      while ((p = buffer.indexOf("\n")) >= 0) {
        onLine(buffer.slice(0, p));
        buffer = buffer.slice(p + 1);
      }
    });
    child.stderr.on("data", (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes && !keepTail) {
        stop("output limit exceeded");
        return;
      }
      stderr = tail(stderr + chunk);
    });
    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    child.on("close", (code) => {
      if (reason) kill(true);
      cleanup();
      if (buffer) onLine(buffer);
      resolve({
        code,
        stdout,
        stderr,
        cancelled: reason === "cancelled",
        error: reason && reason !== "cancelled" ? reason : null,
      });
    });
  });
}
