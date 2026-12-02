"use strict";
const os = require("node:os");
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const exec = promisify(execFile);
const GiB = 2 ** 30;
const catalog = [
  {
    tag: "qwen2.5-coder:0.5b",
    bytes: 398e6,
    freeGiB: 2,
    label: "Qwen Coder 0.5B",
  },
  {
    tag: "qwen2.5-coder:1.5b",
    bytes: 986e6,
    freeGiB: 3,
    label: "Qwen Coder 1.5B",
  },
  { tag: "qwen2.5-coder:7b", bytes: 4.7e9, freeGiB: 8, label: "Qwen Coder 7B" },
];
function recommendations(
  free,
  disk,
  installed,
  { battery, gpuMemory = 0, cores = 4 } = {},
) {
  const choices = catalog.map((model) => {
    const present = installed.includes(model.tag);
    const ramOK = free >= model.freeGiB * GiB;
    const diskOK = disk !== null && disk >= model.bytes + GiB;
    return {
      ...model,
      present,
      ramOK,
      diskOK,
      fits: ramOK && (present || diskOK),
    };
  });
  const lowPower = (battery != null && battery < 20) || cores <= 2;
  const preferred = lowPower
    ? choices.slice(0, 1)
    : gpuMemory >= 4 * GiB
      ? choices
      : choices.slice(0, 2);
  const best =
    preferred.filter((m) => m.fits).at(-1) || choices.find((m) => m.fits);
  if (best) best.recommended = true;
  return choices;
}
async function modelDisk() {
  let dir =
    process.env.OLLAMA_MODELS || path.join(os.homedir(), ".ollama", "models");
  if (
    !process.env.OLLAMA_MODELS &&
    process.platform === "linux" &&
    (await fs.stat("/usr/share/ollama").then(
      (s) => s.isDirectory(),
      () => false,
    ))
  )
    dir = "/usr/share/ollama/.ollama/models";
  dir = path.resolve(dir);
  for (;;) {
    try {
      const s = await fs.statfs(dir);
      return s.bavail * s.bsize;
    } catch (e) {
      if (e.code !== "ENOENT" || path.dirname(dir) === dir) return null;
      dir = path.dirname(dir);
    }
  }
}
async function batteryAndGPU(app) {
  const options = { timeout: 6000, windowsHide: true, maxBuffer: 65536 };
  let battery = null,
    gpu = "";
  try {
    if (process.platform === "win32") {
      const ps = path.join(
        process.env.SystemRoot,
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      );
      const script =
        "$b=Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1; [pscustomobject]@{battery=$b.EstimatedChargeRemaining; gpu=((Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue).Name -join ', ')} | ConvertTo-Json -Compress";
      const data = JSON.parse(
        (
          await exec(
            ps,
            ["-NoProfile", "-NonInteractive", "-Command", script],
            options,
          )
        ).stdout,
      );
      battery = data.battery;
      gpu = data.gpu;
    } else if (process.platform === "darwin") {
      const match = (
        await exec("/usr/bin/pmset", ["-g", "batt"], options)
      ).stdout.match(/(\d+)%/);
      if (match) battery = Number(match[1]);
    } else {
      const base = "/sys/class/power_supply";
      for (const item of await fs.readdir(base)) {
        if (
          (await fs.readFile(path.join(base, item, "type"), "utf8")).trim() !==
          "Battery"
        )
          continue;
        battery = Number(
          (await fs.readFile(path.join(base, item, "capacity"), "utf8")).trim(),
        );
        break;
      }
    }
  } catch {}
  if (!gpu) {
    try {
      const { gpuDevice = [] } = await app.getGPUInfo("basic");
      gpu = gpuDevice
        .map(
          (d) =>
            d.deviceString ||
            d.vendorString ||
            (d.vendorId
              ? "Adapter 0x" +
                d.vendorId.toString(16) +
                ":0x" +
                d.deviceId.toString(16)
              : ""),
        )
        .filter(Boolean)
        .join(", ");
    } catch {}
  }
  return {
    battery:
      Number.isFinite(battery) && battery >= 0 && battery <= 100
        ? battery
        : null,
    gpu,
  };
}
const baseURL = "http://127.0.0.1:11434/api/";
function createAI(app, progress, fetcher = fetch) {
  let operation;
  const request = (route, options) =>
    fetcher(baseURL + route, { ...options, redirect: "error" });
  async function installed() {
    const response = await request("tags", {
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) throw Error("Ollama is unavailable.");
    return (await response.json()).models.map((m) => m.name);
  }
  async function inspect() {
    const [devices, disk, tags, gpuMemory] = await Promise.all([
      batteryAndGPU(app),
      modelDisk(),
      installed().catch(() => null),
      request("ps", { signal: AbortSignal.timeout(2500) })
        .then(async (r) =>
          r.ok
            ? Math.max(
                0,
                ...(await r.json()).models.map((m) => Number(m.size_vram) || 0),
              )
            : 0,
        )
        .catch(() => 0),
    ]);
    const free = os.freemem();
    return {
      ...devices,
      disk,
      free,
      total: os.totalmem(),
      cpu: os.cpus()[0]?.model || os.arch(),
      runtime: tags !== null,
      models: recommendations(free, disk, tags || [], {
        battery: devices.battery,
        gpuMemory,
        cores: os.availableParallelism(),
      }),
    };
  }
  async function perform(kind, payload) {
    if (operation) throw Error("Finish or cancel the current AI task first.");
    const model = catalog.find((m) => m.tag === payload?.model);
    if (!model) throw Error("Choose a listed local model.");
    const controller = new AbortController();
    operation = controller;
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(kind === "pull" ? 7200000 : 600000),
    ]);
    try {
      const tags = await installed().catch(() => {
        throw Error("Start Ollama on this computer first.");
      });
      let response;
      if (kind === "pull") {
        if (tags.includes(model.tag)) return "Model already installed.";
        const fit = recommendations(os.freemem(), await modelDisk(), tags).find(
          (m) => m.tag === model.tag,
        );
        if (!fit.fits)
          throw Error(
            "This model needs more available RAM or storage. Refresh the hardware check.",
          );
        response = await request("pull", {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: model.tag, stream: true }),
        });
      } else {
        if (!tags.includes(model.tag))
          throw Error("Download the selected model first.");
        if (
          typeof payload.prompt !== "string" ||
          !payload.prompt.trim() ||
          payload.prompt.length > 5000
        )
          throw Error("Enter a question of up to 5,000 characters.");
        const history = [];
        if (Array.isArray(payload.history)) {
          for (const turn of payload.history.slice(-2)) {
            if (
              typeof turn?.question === "string" &&
              typeof turn.answer === "string"
            )
              history.push(
                { role: "user", content: turn.question.slice(0, 550) },
                { role: "assistant", content: turn.answer.slice(0, 900) },
              );
          }
        }
        response = await request("chat", {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: model.tag,
            stream: true,
            keep_alive: "1m",
            options: { num_ctx: 2048, num_predict: 384 },
            messages: [
              {
                role: "system",
                content:
                  "Help developers understand code and errors. Answer concisely.",
              },
              ...history,
              { role: "user", content: payload.prompt },
            ],
          }),
        });
      }
      if (!response.ok)
        throw Error("Ollama request failed (HTTP " + response.status + ").");
      let buffer = "",
        answer = "",
        complete = false,
        lastUpdate = 0;
      function line(raw) {
        if (!raw.trim()) return;
        const entry = JSON.parse(raw);
        if (entry.error) throw Error(String(entry.error).slice(0, 500));
        if (kind === "pull") complete ||= entry.status === "success";
        else {
          answer += entry.message?.content || "";
          if (answer.length > 65536)
            throw Error("Local response exceeded its size limit.");
          complete ||= entry.done === true;
        }
        if (Date.now() - lastUpdate > 100 || complete) {
          const percent =
            entry.total > 0
              ? " " +
                Math.min(
                  100,
                  Math.floor((100 * (entry.completed || 0)) / entry.total),
                ) +
                "%"
              : "";
          progress(
            kind === "pull"
              ? String(entry.status || "Downloading").slice(0, 160) + percent
              : answer,
          );
          lastUpdate = Date.now();
        }
      }
      for await (const chunk of response.body.pipeThrough(
        new TextDecoderStream(),
      )) {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          line(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
        }
        if (buffer.length > 131072)
          throw Error("Invalid local runtime response.");
      }
      line(buffer);
      if (!complete)
        throw Error("Ollama disconnected before finishing. Try again.");
      return kind === "pull" ? "Model installed." : answer;
    } catch (error) {
      if (controller.signal.aborted) throw Error("Cancelled.");
      if (signal.aborted) throw Error("Ollama timed out.");
      throw error;
    } finally {
      controller.abort();
      operation = undefined;
    }
  }
  return { inspect, perform, cancel: () => operation?.abort() };
}
module.exports = { createAI, recommendations };
