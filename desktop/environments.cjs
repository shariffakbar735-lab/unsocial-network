"use strict";
const fs = require("node:fs"),
  fsp = fs.promises,
  os = require("node:os"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  tar = require("tar");
const { pipeline } = require("node:stream/promises");
const { Readable } = require("node:stream");
const { execute, locate, start, stop } = require("./processes.cjs");
const { catalog, programSteps } = require("./runtime-catalog.cjs");
const { partsOf } = require("./project.cjs");
function imageFor(id, version) {
  const tool = catalog.find((t) => t.id === id);
  if (!tool?.image || !tool.tags.includes(version))
    throw Error("Choose a catalog image and version.");
  return tool.image + ":" + version;
}
function reference(image) {
  return image
    .replace(/^docker\.io\/(?:library\/)?/, "")
    .replace(/^library\//, "");
}
function safeSource(name, entry) {
  const parts = name.replace(/^\.\//, "").split("/");
  const regular =
    typeof entry.isFile === "function"
      ? entry.isDirectory() || (entry.isFile() && entry.nlink === 1)
      : ["Directory", "File", "OldFile"].includes(entry.type);
  return (
    regular &&
    !parts.some(
      (s) =>
        (s.startsWith(".") && s !== ".") ||
        ["node_modules", "target", "__pycache__"].includes(s) ||
        /\.(?:pem|key|p12|pfx|kdbx|env)$/i.test(s),
    )
  );
}
function settingsFor(p = {}) {
  const ram = Number(p.ram ?? 512),
    cpu = Number(p.cpu ?? 1);
  if (
    !Number.isInteger(ram) ||
    ram < 128 ||
    ram > 8192 ||
    !Number.isFinite(cpu) ||
    cpu < 0.25 ||
    cpu > 8
  )
    throw Error("Choose 128–8192 MiB RAM and 0.25–8 CPUs.");
  const vars = p.vars || {};
  if (
    typeof vars !== "object" ||
    Array.isArray(vars) ||
    Object.keys(vars).length > 32
  )
    throw Error("Invalid environment variables.");
  for (const [k, v] of Object.entries(vars))
    if (
      !/^[A-Za-z_][A-Za-z_0-9]{0,63}$/.test(k) ||
      typeof v !== "string" ||
      Buffer.byteLength(v) > 4096 ||
      v.includes("\0")
    )
      throw Error("Invalid environment variable.");
  const port = p.port ? Number(p.port) : null;
  if (
    port !== null &&
    (!Number.isInteger(port) || port < 1 || port > 65535 || p.network !== true)
  )
    throw Error(
      "Enable container networking and choose a TCP port from 1 to 65535.",
    );
  return { ram, cpu, network: p.network === true, vars, port };
}
function createEnvironments(base, store, persist) {
  let binding;
  async function docker() {
    if (binding) return binding;
    const file = await locate("docker");
    if (!file)
      throw Error("Install Docker with a local Linux container engine.");
    const endpoint =
      process.env.DOCKER_HOST ||
      (await execute(file, [
        "context",
        "inspect",
        "--format",
        "{{.Endpoints.docker.Host}}",
      ]));
    if (
      !/^unix:\/\/\/(?!\/)/.test(endpoint) &&
      !/^npipe:\/\/\/\/\.\/pipe\/[\w.-]+$/i.test(endpoint)
    )
      throw Error("Select a local Docker engine before sharing project files.");
    const args = ["--host", endpoint],
      osType = await execute(
        file,
        [...args, "info", "--format", "{{.OSType}}"],
        { timeout: 10000 },
      );
    if (osType !== "linux") throw Error("Switch Docker to Linux containers.");
    return (binding = { file, args });
  }
  async function command(args, options) {
    const d = await docker();
    return execute(d.file, [...d.args, ...args], options);
  }
  async function pull(id, version, options) {
    const image = imageFor(id, version);
    await command(["pull", image], options);
    const inspected = JSON.parse(
      await command(["image", "inspect", image, "--format", "{{json .}}"]),
    );
    const digest = inspected.RepoDigests?.find(
      (r) =>
        reference(r.split("@")[0]) === reference(image.split(":")[0]) &&
        /@sha256:[0-9a-f]{64}$/.test(r),
    );
    if (!digest)
      throw Error(
        "Docker returned no distribution digest for the catalog source.",
      );
    store.images[image] = {
      id,
      version,
      image,
      digest,
      size: inspected.Size,
      installed: Date.now(),
    };
    persist();
  }
  async function removeImage(id, version) {
    const image = imageFor(id, version),
      record = store.images[image];
    if (!record) throw Error("This image is not managed here.");
    if (Object.values(store.envs).some((e) => e.image === image))
      throw Error("Remove environments using this image first.");
    const digests = JSON.parse(
      await command([
        "image",
        "inspect",
        image,
        "--format",
        "{{json .RepoDigests}}",
      ]),
    );
    if (!digests.includes(record.digest))
      throw Error("This image was changed outside Unsocial.");
    await command(["image", "rm", image]);
    delete store.images[image];
    persist();
  }
  function env(id) {
    const e = Object.hasOwn(store.envs, id) && store.envs[id];
    if (!e || !/^unsocial-[0-9a-f]{32}$/.test(id))
      throw Error("Unknown environment.");
    return e;
  }
  async function owned(id) {
    const e = env(id),
      label = await command([
        "inspect",
        "--type",
        "container",
        "--format",
        '{{index .Config.Labels "io.unsocial.owner"}}',
        id,
      ]);
    if (label !== store.owner)
      throw Error("This container belongs to another installation.");
    return e;
  }
  async function copyProject(e, root, signal) {
    const archive = Readable.fromWeb(
      tar.c(
        {
          cwd: root,
          portable: true,
          follow: false,
          noMtime: true,
          filter: safeSource,
        },
        ["."],
      ),
    );
    try {
      await command(["exec", "-i", e.id, "tar", "-xf", "-", "-C", "/work"], {
        input: archive,
        signal,
        timeout: 300000,
      });
    } finally {
      archive.destroy();
    }
  }
  async function create(p, root, signal) {
    const image = imageFor(p.tool, p.version),
      record = store.images[image];
    if (!record) throw Error("Install the selected image first.");
    const { ram, cpu, network, vars, port } = settingsFor(p);
    const id = "unsocial-" + crypto.randomUUID().replaceAll("-", ""),
      e = {
        id,
        name: path.basename(root),
        root,
        image,
        tool: p.tool,
        ram,
        cpu,
        network,
        port,
        created: Date.now(),
        state: "creating",
      };
    store.envs[id] = e;
    persist();
    try {
      const args = [
        "create",
        "--pull=never",
        "--name",
        id,
        "--label",
        "io.unsocial.owner=" + store.owner,
        "--user",
        "65534:65534",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--pids-limit",
        "128",
        "--cpus",
        String(cpu),
        "--memory",
        ram + "m",
        "--memory-swap",
        ram + "m",
        "--network",
        network ? "bridge" : "none",
        "--restart",
        "no",
        "--tmpfs",
        "/work:rw,exec,nosuid,nodev,size=" + ram + "m,uid=65534,gid=65534",
        "--tmpfs",
        "/tmp:rw,exec,nosuid,nodev,size=" + Math.min(256, ram) + "m,mode=1777",
        "-w",
        "/work",
        "-e",
        "HOME=/tmp",
        "-e",
        "GOCACHE=/tmp/go-cache",
        "-e",
        "GOTOOLCHAIN=local",
        "-e",
        "DOTNET_CLI_HOME=/tmp",
      ];
      for (const [k, v] of Object.entries(vars)) args.push("-e", k + "=" + v);
      if (port) args.push("--publish", "127.0.0.1::" + port + "/tcp");
      await command(
        [
          ...args,
          "--entrypoint",
          "/bin/sh",
          record.digest,
          "-c",
          "while :; do sleep 3600; done",
        ],
        { signal },
      );
      await command(["start", id], { signal });
      if (port)
        e.localPort = await command(["port", id, port + "/tcp"], { signal });
      await copyProject(e, root, signal);
      e.state = "running";
      persist();
      return e;
    } catch (error) {
      try {
        await owned(id);
        await command(["rm", "-f", id]);
      } catch {}
      delete store.envs[id];
      persist();
      throw error;
    }
  }
  const snap = (id) => path.join(base, "snapshots", id + ".tar.gz");
  async function snapshot(id, signal) {
    await owned(id);
    await fsp.mkdir(path.dirname(snap(id)), { recursive: true, mode: 0o700 });
    const d = await docker(),
      child = start(d.file, [
        ...d.args,
        "exec",
        id,
        "tar",
        "-czf",
        "-",
        "-C",
        "/work",
        ".",
      ]),
      tmp = snap(id) + ".partial";
    const end = new Promise((res, rej) => {
      child.on("error", rej);
      child.on("close", (c) =>
        c === 0 ? res() : rej(Error("Snapshot failed.")),
      );
    });
    child.stderr.resume();
    child.stdin.end();
    try {
      await Promise.all([
        end,
        pipeline(child.stdout, fs.createWriteStream(tmp, { mode: 0o600 }), {
          signal,
        }),
      ]);
      await fsp.rename(tmp, snap(id));
      store.envs[id].snapshot = Date.now();
      persist();
    } finally {
      stop(child);
      await fsp.rm(tmp, { force: true });
    }
  }
  async function control(id, action, signal) {
    const e = await owned(id);
    if (action === "snapshot") return snapshot(id, signal);
    if (action === "stop") {
      await snapshot(id, signal);
      await command(["stop", "-t", "1", id]);
      e.state = "exited";
    } else if (action === "start") {
      if (
        (await command(["inspect", "--format", "{{.State.Running}}", id])) ===
        "true"
      )
        throw Error("Environment is already running.");
      if (!e.snapshot)
        throw Error(
          "No saved workspace snapshot. Create a fresh environment from the project.",
        );
      await command(["start", id]);
      if (e.port)
        e.localPort = await command(["port", id, e.port + "/tcp"], { signal });
      try {
        await command(["exec", "-i", id, "tar", "-xzf", "-", "-C", "/work"], {
          input: fs.createReadStream(snap(id)),
          signal,
          timeout: 300000,
        });
      } catch (err) {
        await command(["stop", "-t", "1", id]);
        throw err;
      }
      e.state = "running";
    } else if (action === "destroy") {
      await command(["rm", "-f", id]);
      delete store.envs[id];
      await fsp.rm(snap(id), { force: true });
    } else throw Error("Unknown environment action.");
    persist();
  }
  async function run(id, name, options, root) {
    const e = await owned(id);
    partsOf(name);
    if (!root || e.root !== root)
      throw Error("Choose an environment created for the open project.");
    await copyProject(e, root, options.signal);
    await snapshot(id, options.signal);
    const steps = programSteps(e.tool, "/work/" + name, "/tmp", path.posix);
    try {
      for (const s of steps)
        await command(["exec", id, s.cmd, ...s.args], options);
    } catch (error) {
      if (options.signal?.aborted || error.message === "Operation timed out.") {
        await command(["stop", "-t", "1", id]);
        e.state = "exited";
        persist();
      }
      throw error;
    }
  }
  async function refresh() {
    if (!Object.keys(store.envs).length) return;
    try {
      const lines = await command([
        "ps",
        "-a",
        "--filter",
        "label=io.unsocial.owner=" + store.owner,
        "--format",
        "{{.Names}} {{.State}}",
      ]);
      const states = new Map(lines.split("\n").map((s) => s.split(" ")));
      for (const e of Object.values(store.envs))
        e.state = states.get(e.id) || "missing";
    } catch {
      for (const e of Object.values(store.envs)) e.state = "unknown";
    }
  }
  async function terminal(id, shell, root, directory, vars) {
    if ((await owned(id)).root !== root)
      throw Error("Select an environment for the open project.");
    if (!["sh", "bash", "zsh", "pwsh"].includes(shell))
      throw Error("Unknown container shell.");
    const d = await docker();
    return {
      file: d.file,
      args: [
        ...d.args,
        "exec",
        "-i",
        "-w",
        directory ? "/work/" + partsOf(directory).join("/") : "/work",
        ...Object.entries(vars).flatMap(([key, value]) => [
          "-e",
          key + "=" + value,
        ]),
        id,
        shell,
        ...(shell === "pwsh" ? ["-NoLogo", "-NoProfile", "-Command", "-"] : []),
      ],
    };
  }
  async function server(id, cmd, args) {
    await owned(id);
    const d = await docker();
    return { file: d.file, args: [...d.args, "exec", "-i", id, cmd, ...args] };
  }
  async function usage(id) {
    await owned(id);
    return command(
      [
        "stats",
        "--no-stream",
        "--format",
        "CPU {{.CPUPerc}} · memory {{.MemUsage}} · network I/O {{.NetIO}} · processes {{.PIDs}}",
        id,
      ],
      { timeout: 10000 },
    );
  }
  return {
    pull,
    removeImage,
    create,
    control,
    run,
    refresh,
    terminal,
    command,
    owned,
    server,
    copyProject,
    usage,
  };
}
module.exports = { createEnvironments, imageFor, settingsFor, safeSource };
