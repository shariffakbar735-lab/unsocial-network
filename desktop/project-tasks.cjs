"use strict";
const path = require("node:path");
const fs = require("node:fs/promises");
const { spawn } = require("node:child_process");
const { readText } = require("./project.cjs");
async function tasks(root) {
  let manifest;
  try {
    manifest = JSON.parse((await readText(root, "package.json")).text);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw Error("Cannot read project scripts. Check package.json.");
  }
  const found = Object.entries(manifest.scripts || {})
    .filter(
      ([key, cmd]) =>
        /^[\w][\w:.-]{0,99}$/.test(key) && typeof cmd === "string",
    )
    .map(([key, command]) => ({ key: "script:" + key, label: key, command }));
  const locked = await fs.access(path.join(root, "package-lock.json")).then(
    () => true,
    () => false,
  );
  return [
    ...found,
    {
      key: "deps",
      label: "Install dependencies",
      command: locked ? "npm ci" : "npm install",
    },
  ];
}
async function npmCommand() {
  for (const part of (process.env.PATH || "").split(path.delimiter)) {
    const dir = part.replace(/^"|"$/g, "");
    if (!path.isAbsolute(dir)) continue;
    if (process.platform === "win32") {
      const cli = path.join(dir, "node_modules", "npm", "bin", "npm-cli.js"),
        node = path.join(dir, "node.exe");
      if (
        await Promise.all([fs.access(cli), fs.access(node)]).then(
          () => true,
          () => false,
        )
      )
        return [node, [cli]];
    } else {
      const bin = path.join(dir, "npm");
      if (
        await fs.access(bin, 1).then(
          () => true,
          () => false,
        )
      )
        return [bin, []];
    }
  }
  throw Error(
    "Install Node.js with npm and restart Unsocial Network to run project tasks.",
  );
}
function createTasks(emit) {
  let child = null,
    pending = false;
  async function start(root, key, expected) {
    if (child || pending) throw Error("Stop the running project task first.");
    pending = true;
    try {
      const task = (await tasks(root)).find((t) => t.key === key);
      if (!task || expected !== task.command)
        throw Error(
          "The task changed. Refresh project files and review the command.",
        );
      const [bin, prefix] = await npmCommand();
      const args =
        key === "deps" ? [task.command.split(" ")[1]] : ["run", key.slice(7)];
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const running = spawn(bin, [...prefix, ...args], {
        cwd: root,
        env,
        windowsHide: true,
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      child = running;
      let output = "",
        flush;
      const send = (state) => emit({ state, output });
      const append = (chunk) => {
        output = (output + chunk).slice(-48000);
        if (!flush)
          flush = setTimeout(() => {
            flush = null;
            if (child === running) send("running");
          }, 100);
      };
      for (const pipe of [running.stdout, running.stderr]) {
        pipe.setEncoding("utf8");
        pipe.on("data", append);
      }
      running.on("error", (e) => append(e.message));
      running.once("close", (code, signal) => {
        clearTimeout(flush);
        if (child === running) {
          child = null;
          send(code === 0 ? "Finished" : "Stopped (" + (signal || code) + ")");
        }
      });
      send("running");
    } finally {
      pending = false;
    }
  }
  function stop() {
    const running = child;
    if (!running?.pid) return;
    if (process.platform === "win32") {
      const kill = spawn(
        path.join(process.env.SystemRoot, "System32", "taskkill.exe"),
        ["/PID", String(running.pid), "/T", "/F"],
        { windowsHide: true, stdio: "ignore" },
      );
      kill.on("error", () => running.kill());
    } else {
      try {
        process.kill(-running.pid, "SIGTERM");
      } catch {}
      const timer = setTimeout(() => {
        if (child === running)
          try {
            process.kill(-running.pid, "SIGKILL");
          } catch {}
      }, 1500);
      timer.unref();
    }
  }
  return { start, stop, active: () => !!child || pending };
}
module.exports = { tasks, createTasks };
