"use strict";
const fs = require("node:fs"),
  fsp = fs.promises,
  path = require("node:path"),
  os = require("node:os"),
  { randomUUID } = require("node:crypto");
const { catalog, programSteps } = require("./runtime-catalog.cjs");
const { locate, execute, start, stop } = require("./processes.cjs");
const { createManagedGo } = require("./managed-go.cjs"),
  { createEnvironments, settingsFor } = require("./environments.cjs"),
  project = require("./project.cjs");
function createPlatform({
  base,
  current,
  authorize,
  notify = () => {},
  appMetrics = () => [],
}) {
  const db = path.join(base, "platform.json");
  let store;
  try {
    store = JSON.parse(fs.readFileSync(db, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT")
      throw Error("Could not read the platform inventory.");
    store = {
      schema: 1,
      owner: randomUUID(),
      images: {},
      envs: {},
      history: [],
    };
  }
  function persist() {
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    fs.writeFileSync(db + ".tmp", JSON.stringify(store), {
      mode: 0o600,
      flush: true,
    });
    fs.renameSync(db + ".tmp", db);
  }
  const go = createManagedGo(base),
    containers = createEnvironments(base, store, persist),
    terminals = new Map();
  let installed = {},
    controller,
    task = { state: "Idle", title: "", output: "" },
    timer,
    lastCPU;
  let language,
    languageProject,
    languageRoot,
    languageExt,
    languageNotes = [],
    lspEpoch = 0;
  function closeLanguage() {
    lspEpoch++;
    language?.close();
    language = null;
    languageNotes = [];
  }
  function changed() {
    if (!timer)
      timer = setTimeout(() => {
        timer = null;
        notify();
      }, 100);
  }
  function append(t) {
    task.output = (task.output + t).slice(-48000);
    changed();
  }
  function history(title, result) {
    store.history.push({ time: Date.now(), title, result });
    store.history = store.history.slice(-150);
    persist();
  }
  async function job(title, fn) {
    if (controller) throw Error("Another platform operation is running.");
    const ac = new AbortController();
    controller = ac;
    task = { title, state: "Running", output: "", started: Date.now() };
    changed();
    try {
      const result = await fn(ac.signal);
      task.state = "Finished";
      history(title, task.state);
      return result;
    } catch (error) {
      task.state = ac.signal.aborted ? "Cancelled" : "Failed";
      append("\n" + error.message);
      history(title, task.state);
      throw error;
    } finally {
      controller = null;
      changed();
    }
  }
  function snapshot() {
    return {
      catalog,
      installed,
      images: Object.values(store.images),
      envs: Object.values(store.envs),
      history: store.history.slice(-25).reverse(),
      task: { ...task },
      terminals: [...terminals.values()].map(
        ({ id, title, output, status, environment }) => ({
          id,
          title,
          output,
          status,
          environment,
        }),
      ),
      platform: process.platform,
      arch: process.arch,
      managed: store.go || [],
    };
  }
  async function refresh() {
    store.go = await go.installed();
    const items = [...catalog];
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (items.length) {
          const item = items.shift();
          let result = null;
          for (const cmd of item.commands) {
            try {
              const bin = await locate(cmd);
              if (!bin) continue;
              const version = await execute(
                bin,
                item.version || ["--version"],
                { timeout: 5000, limit: 2048 },
              );
              if (version.trim()) {
                result = { bin, version: version.split(/\r?\n/).find(Boolean) };
                break;
              }
            } catch {}
          }
          installed[item.id] = result;
        }
      }),
    );
    await containers.refresh();
    changed();
    return snapshot();
  }
  function selected(id) {
    const item = current();
    if (!item || item.id !== id)
      throw Error("Open the intended project before continuing.");
    return item;
  }
  async function grant(id, message) {
    const item = selected(id);
    if (item.sandbox)
      throw Error("Use a container for native programs in a sandbox project.");
    if (
      !(await authorize(
        message +
          "\n\n" +
          item.root +
          "\n\nThis process can access files available to your operating-system account.",
      ))
    )
      throw Error("Cancelled.");
    return selected(id);
  }
  async function native(p, signal) {
    const root = (
      await grant(p.project, "Run this saved file on this computer?\n" + p.file)
    ).root;
    const name = await project.location(root, p.file);
    if (!(await fsp.stat(name)).isFile()) throw Error("Choose a file.");
    const out = await fsp.mkdtemp(path.join(os.tmpdir(), "unsocial-run-"));
    try {
      for (const step of programSteps(p.tool, name, out)) {
        const managed = p.tool === "go" && p.version,
          bin = path.isAbsolute(step.cmd)
            ? step.cmd
            : managed
              ? await go.program(p.version)
              : step.cmd === "python3" && installed.python
                ? installed.python.bin
                : await locate(step.cmd);
        if (!bin) throw Error("Missing executable: " + step.cmd);
        append("$ " + [step.cmd, ...step.args].join(" ") + "\n");
        await execute(bin, step.args, {
          cwd: root,
          timeout: 300000,
          signal,
          onOutput: append,
          input: step.stdinFile
            ? fs.createReadStream(step.stdinFile)
            : undefined,
        });
      }
    } finally {
      await fsp.rm(out, { recursive: true, force: true });
    }
  }
  async function openTerminal(p) {
    if (terminals.size >= 8)
      throw Error("Close a terminal before opening another.");
    let args, file, cwd;
    const { vars } = settingsFor({ vars: p.vars });
    const directory = p.directory || "";
    if (directory) project.partsOf(directory);
    if (p.environment) {
      ({ file, args } = await containers.terminal(
        p.environment,
        p.shell,
        selected(p.project).root,
        directory,
        vars,
      ));
    } else {
      const item = await grant(
        p.project,
        "Open a local " + p.shell + " terminal for this project?",
      );
      cwd = directory
        ? await project.location(item.root, directory)
        : item.root;
      if (!(await fsp.stat(cwd)).isDirectory())
        throw Error("Select a project directory.");
      const profiles = {
        pwsh: ["-NoLogo", "-NoProfile", "-Command", "-"],
        powershell: ["-NoLogo", "-NoProfile", "-Command", "-"],
        cmd: ["/D", "/Q"],
        bash: ["--noprofile", "--norc"],
        zsh: ["-f"],
        sh: [],
      };
      if (!Object.hasOwn(profiles, p.shell))
        throw Error("Unsupported shell profile.");
      file = await locate(p.shell);
      if (!file && p.shell === "bash" && process.platform === "win32") {
        const candidate = path.join(
          process.env.ProgramFiles,
          "Git",
          "bin",
          "bash.exe",
        );
        if (fs.existsSync(candidate)) file = candidate;
      }
      if (!file) throw Error("The selected shell is unavailable.");
      args = profiles[p.shell];
    }
    return startSession(p.shell, p.environment, file, args, {
      cwd,
      env: p.environment ? undefined : { ...process.env, ...vars },
    });
  }
  function startSession(title, environment, file, args, options) {
    if (terminals.size >= 8)
      throw Error("Close a terminal before opening another.");
    const id = randomUUID(),
      child = start(file, args, options),
      t = {
        id,
        child,
        title,
        environment: environment || "",
        output: "",
        status: "Running",
      };
    terminals.set(id, t);
    const add = (b) => {
      t.output = (t.output + b).slice(-64000);
      changed();
    };
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", add);
    }
    child.stdin.on("error", () => {});
    child.on("error", (e) => add(e.message));
    child.once("close", (code) => {
      t.status = "Exited (" + code + ")";
      changed();
    });
    changed();
    return id;
  }
  async function debugPython(p, signal) {
    const item = selected(p.project);
    if (path.extname(p.file).toLowerCase() !== ".py")
      throw Error("Select a saved Python file.");
    const source = await project.location(item.root, p.file);
    if (!(await fsp.stat(source)).isFile())
      throw Error("Choose a Python source file.");
    let file, args;
    if (p.environment) {
      const e = await containers.owned(p.environment);
      if (e.root !== item.root || e.tool !== "python")
        throw Error("Choose this project's Python environment.");
      await containers.copyProject(e, item.root, signal);
      ({ file, args } = await containers.server(e.id, "python3", [
        "-u",
        "-m",
        "pdb",
        "/work/" + p.file,
      ]));
    } else {
      await grant(
        p.project,
        "Start Python's debugger on this saved file?\n" + p.file,
      );
      for (const name of ["python3", "python"]) {
        const candidate = await locate(name);
        if (!candidate) continue;
        const version = await execute(candidate, ["--version"], {
          timeout: 4000,
          signal,
        }).catch(() => "");
        if (/^Python 3\./.test(version)) {
          file = candidate;
          break;
        }
      }
      if (!file) throw Error("Install Python 3 or select a Python container.");
      args = ["-u", "-m", "pdb", source];
    }
    signal.throwIfAborted();
    selected(p.project);
    return startSession(
      "Python debugger · " + p.file,
      p.environment,
      file,
      args,
      { cwd: item.root },
    );
  }
  async function resources() {
    const cpus = os.cpus(),
      free = os.freemem(),
      total = os.totalmem(),
      now = cpus.reduce(
        (v, c) => {
          v.idle += c.times.idle;
          v.all += Object.values(c.times).reduce((a, b) => a + b, 0);
          return v;
        },
        { idle: 0, all: 0 },
      );
    const cpu =
      lastCPU && now.all > lastCPU.all
        ? Math.max(
            0,
            Math.min(
              100,
              100 * (1 - (now.idle - lastCPU.idle) / (now.all - lastCPU.all)),
            ),
          )
        : null;
    lastCPU = now;
    const disk = await fsp.statfs(base).catch(() => null);
    return {
      cpu,
      free,
      total,
      disk: disk ? disk.bavail * disk.bsize : null,
      processes: appMetrics().map((x) => ({
        type: x.type,
        pid: x.pid,
        memory: x.memory.workingSetSize * 1024,
        cpu: x.cpu.percentCPUUsage,
      })),
    };
  }
  async function dispatch(action, p = {}) {
    if (action === "lspStop") {
      closeLanguage();
      return;
    }
    if (action === "lspStart") {
      const { servers, createLsp } = require("./language-server.cjs"),
        item = selected(p.project),
        ext = path.extname(p.file).slice(1).toLowerCase(),
        profile = servers[ext];
      if (!profile) throw Error("No language-server adapter for this file.");
      closeLanguage();
      const epoch = lspEpoch;
      let file, args, rootUri;
      if (p.environment) {
        if ((await containers.owned(p.environment)).root !== item.root)
          throw Error("Select an environment for this project.");
        const launch = await containers.server(
          p.environment,
          profile[0],
          profile[1],
        );
        file = launch.file;
        args = launch.args;
        rootUri = "file:///work";
      } else {
        await grant(p.project, "Start " + profile[0] + " for this project?");
        file = await locate(profile[0]);
        if (!file)
          throw Error(
            "Install " + profile[0] + " in the selected environment.",
          );
        args = profile[1];
        rootUri = require("node:url").pathToFileURL(item.root).href;
      }
      if (epoch !== lspEpoch) throw Error("Language server selection changed.");
      const instance = createLsp(file, args, {
        cwd: item.root,
        rootUri,
        diagnostics: (notes) => {
          if (language === instance) languageNotes = notes;
        },
      });
      language = instance;
      languageProject = item.id;
      languageRoot = rootUri;
      languageExt = ext;
      try {
        await instance.init();
      } catch (e) {
        if (language === instance) closeLanguage();
        throw e;
      }
      return profile[0];
    }
    if (["lspSync", "lspComplete", "lspFormat"].includes(action)) {
      selected(p.project);
      if (
        !language ||
        languageProject !== p.project ||
        path.extname(p.file).slice(1).toLowerCase() !== languageExt
      )
        throw Error("Start a language server for the selected file.");
      const uri =
        languageRoot +
        "/" +
        project.partsOf(p.file).map(encodeURIComponent).join("/");
      language.update(
        uri,
        require("./language-server.cjs").servers[languageExt][2],
        p.text,
      );
      if (action === "lspComplete") return language.completion(p.position);
      if (action === "lspFormat") return language.format();
      return languageNotes;
    }
    if (action === "state") return snapshot();
    if (action === "refresh") return refresh();
    if (action === "resources") return resources();
    if (action === "envUsage") return containers.usage(p.id);
    if (action === "cancel") {
      controller?.abort();
      return;
    }
    if (action === "versions") return go.versions();
    if (action === "installGo")
      return job("Install " + p.version, async (signal) => {
        await go.install(
          p.version,
          (phase, n, total) => {
            task.progress = { phase, n, total };
            changed();
          },
          signal,
        );
        store.go = await go.installed();
      });
    if (action === "removeGo")
      return job("Remove managed Go", async () => {
        await go.remove(p.version);
        store.go = await go.installed();
      });
    if (action === "pull")
      return job("Install " + imageLabel(p), (signal) =>
        containers.pull(p.tool, p.version, {
          signal,
          timeout: 1200000,
          onOutput: append,
        }),
      );
    if (action === "removeImage")
      return job("Remove " + imageLabel(p), () =>
        containers.removeImage(p.tool, p.version),
      );
    if (action === "createEnv")
      return job("Create isolated workspace", (signal) =>
        containers.create(p, selected(p.project).root, signal),
      );
    if (["start", "stop", "destroy", "snapshot"].includes(action))
      return job(action + " environment", (signal) =>
        containers.control(p.id, action, signal),
      );
    if (action === "run")
      return job("Run " + String(p.file).slice(0, 120), (signal) =>
        p.environment
          ? containers.run(
              p.environment,
              p.file,
              { signal, timeout: 300000, onOutput: append },
              selected(p.project).root,
            )
          : native(p, signal),
      );
    if (action === "terminal") return openTerminal(p);
    if (action === "debugPython")
      return job("Start Python debugger", (signal) => debugPython(p, signal));
    if (action === "input" || action === "closeTerminal") {
      const t = terminals.get(p.id);
      if (!t) throw Error("Terminal is unavailable.");
      if (action === "closeTerminal") {
        stop(t.child);
        terminals.delete(t.id);
        changed();
        return;
      }
      if (
        t.status !== "Running" ||
        typeof p.text !== "string" ||
        Buffer.byteLength(p.text) > 65536
      )
        throw Error("Invalid terminal input.");
      t.child.stdin.write(p.text + "\n");
      return;
    }
    throw Error("Unknown platform action.");
  }
  function imageLabel(p) {
    return String(p.tool).slice(0, 40) + " " + String(p.version).slice(0, 50);
  }
  return {
    dispatch,
    snapshot,
    shutdown() {
      closeLanguage();
      controller?.abort();
      for (const t of terminals.values()) stop(t.child);
      clearTimeout(timer);
    },
  };
}
module.exports = { createPlatform };
