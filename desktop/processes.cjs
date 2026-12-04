"use strict";
const path = require("node:path"),
  os = require("node:os"),
  fs = require("node:fs/promises");
const { spawn } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
async function locate(name, extra = []) {
  if (!/^[\w.+-]+$/.test(name)) throw Error("Invalid program name.");
  const win = process.platform === "win32";
  const dirs = [
    ...extra,
    ...(process.env.PATH || "").split(path.delimiter),
    ...(!win
      ? ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
      : []),
  ];
  for (const raw of new Set(dirs)) {
    const dir = raw.replace(/^"|"$/g, "");
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, name + (win ? ".exe" : ""));
    if (
      await fs.access(candidate, win ? 0 : 1).then(
        () => true,
        () => false,
      )
    )
      return candidate;
  }
  return null;
}
function stop(child) {
  if (!child?.pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    const killer = spawn(
      path.join(process.env.SystemRoot, "System32", "taskkill.exe"),
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore" },
    );
    killer.on("error", () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill();
  }
}
function start(file, args, options = {}) {
  return spawn(file, args, {
    cwd: options.cwd || os.tmpdir(),
    env: options.env || process.env,
    windowsHide: true,
    detached: process.platform !== "win32",
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
  });
}
async function execute(
  file,
  args,
  { cwd, env, signal, timeout = 30000, input, onOutput, limit = 65536 } = {},
) {
  signal?.throwIfAborted();
  if (!file) throw Error("Required executable is unavailable.");
  const child = start(file, args, { cwd, env });
  let output = "",
    expired = false;
  const capture = (b) => {
    output = (output + b).slice(-limit);
    onOutput?.(b);
  };
  for (const s of [child.stdout, child.stderr]) {
    s.setEncoding("utf8");
    s.on("data", capture);
  }
  const cancel = () => stop(child),
    timer = setTimeout(() => {
      expired = true;
      cancel();
    }, timeout);
  signal?.addEventListener("abort", cancel, { once: true });
  child.stdin.on("error", () => {});
  const completion = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolve(output.trim())
        : reject(
            Error(
              output.trim().slice(-2000) ||
                "Program exited with status " + code,
            ),
          ),
    );
  });
  try {
    if (input) await Promise.all([completion, pipeline(input, child.stdin)]);
    else {
      child.stdin.end();
      await completion;
    }
    return output.trim();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    signal?.throwIfAborted();
    if (expired) throw Error("Operation timed out.");
  }
}
module.exports = { locate, start, stop, execute };
