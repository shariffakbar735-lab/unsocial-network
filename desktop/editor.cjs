"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const project = require("./project.cjs");
const {
  githubSource,
  importRepository,
  account,
} = require("./github-import.cjs");
const { generate } = require("./coding-agent.cjs");
const { tasks, createTasks } = require("./project-tasks.cjs");
const { createRepository } = require("./repository.cjs");
async function discoverSkills(root) {
  const skills = [];
  let visited = 0;
  async function walk(dir, depth) {
    if (++visited > 1500 || depth > 10) return;
    const entries = await project.list(root, dir);
    for (const e of entries) {
      if (!e.directory && e.name === "SKILL.md") skills.push(e.path);
      if (
        e.directory &&
        (dir || ["skills", ".agents", ".claude"].includes(e.name))
      )
        await walk(e.path, depth + 1);
    }
  }
  await walk("", 0);
  return skills;
}
function createEditor({
  dialog,
  window,
  settings,
  save,
  secure,
  preview,
  sandboxDir,
  emitTask = () => {},
  fetcher = (...args) => fetch(...args),
}) {
  const runner = createTasks(emitTask);
  const git = createRepository(settings, fetcher);
  let current = null,
    restored = false,
    busy = false,
    controller,
    proposals = new Map();
  function info() {
    const settingsData = settings();
    return {
      project: current && {
        id: current.id,
        name: path.basename(current.root),
        root: current.root,
        sandbox: current.sandbox,
        manifests: current.manifests,
      },
      githubLogin: settingsData.githubLogin || "",
      keys: {
        openai: !!settingsData.providerKeys?.openai,
        anthropic: !!settingsData.providerKeys?.anthropic,
      },
      secure: secure(),
    };
  }
  async function select(dir) {
    const root = await fs.realpath(dir);
    if (!(await fs.stat(root)).isDirectory())
      throw Error("Choose a project folder.");
    const parent =
      sandboxDir && (await fs.realpath(sandboxDir).catch(() => null));
    const manifests = (await fs.readdir(root, { withFileTypes: true }))
      .filter(
        (e) =>
          e.isFile() &&
          /^(?:package(?:-lock)?\.json|pyproject\.toml|requirements\.txt|Cargo\.toml|go\.mod|Gemfile|composer\.json|pom\.xml|build\.gradle(?:\.kts)?|Package\.swift|[^/]+\.csproj)$/i.test(
            e.name,
          ),
      )
      .map((e) => e.name);
    restored = true;
    current = {
      root,
      manifests,
      id: randomUUID(),
      sandbox:
        !!parent && (root === parent || root.startsWith(parent + path.sep)),
    };
    proposals.clear();
    settings().codingProject = root;
    settings().recentProjects = [
      root,
      ...(settings().recentProjects || []).filter((p) => p !== root),
    ].slice(0, 12);
    save();
    return info();
  }
  async function chooseDirectory(title) {
    const choice = await dialog.showOpenDialog(window(), {
      title,
      properties: ["openDirectory", "createDirectory"],
    });
    return choice.canceled ? null : choice.filePaths[0];
  }
  async function dispatch(action, p = {}) {
    if (action === "deviceStart") return git.device(p.client);
    if (action === "devicePoll") {
      const result = await git.poll();
      if (!result) return null;
      settings().githubToken = result.token;
      settings().githubLogin = result.login;
      save();
      return info();
    }
    if (action === "deviceCancel") {
      git.cancel();
      return;
    }
    if (action === "browseRepos") return git.browse(p.query, p.mine);
    if (action === "repoInfo") return git.repoInfo(p.source, p.kind);
    if (action === "collaboration") return git.collaboration(p.source, p.op, p);
    if (action === "createRepo") return git.create(p.name, p.private);
    if (action === "recent") return settings().recentProjects || [];
    if (action === "cancel") {
      controller?.abort();
      return;
    }
    if (action === "stopTask") {
      runner.stop();
      return;
    }
    if (action === "state") {
      if (!restored) {
        restored = true;
        const last = settings().codingProject;
        if (last)
          try {
            await select(last);
          } catch {}
      }
      return info();
    }
    if (action === "key") {
      if (
        !["openai", "anthropic"].includes(p.provider) ||
        typeof p.value !== "string" ||
        p.value.length > 1024 ||
        /[\s\x00-\x1f]/.test(p.value)
      )
        throw Error("Enter a valid provider API key.");
      const s = settings();
      s.providerKeys ??= {};
      if (p.value) s.providerKeys[p.provider] = p.value;
      else delete s.providerKeys[p.provider];
      save();
      return info();
    }
    if (action === "githubAccount") {
      if (p.token === "") {
        delete settings().githubToken;
        delete settings().githubLogin;
      } else {
        const login = await account(p.token, fetcher);
        settings().githubToken = p.token;
        settings().githubLogin = login;
      }
      save();
      return info();
    }
    if (p.id !== (current?.id ?? null))
      throw Error("The project changed. Reopen the file.");
    if (action === "tasks")
      return current && !current.sandbox ? tasks(current.root) : [];
    if (action === "runTask" && current) {
      if (current.sandbox)
        throw Error("Native project tasks are disabled in a sandbox.");
      const item = current;
      const consent = await dialog.showMessageBox(window(), {
        type: "question",
        message: "Run this project task on your computer?",
        detail:
          item.root +
          "\n" +
          p.command +
          "\nThe task runs with your account permissions.",
        buttons: ["Cancel", "Run task"],
        defaultId: 0,
        cancelId: 0,
      });
      if (consent.response !== 1 || current !== item) throw Error("Cancelled.");
      return runner.start(item.root, p.key, p.command);
    }
    if (
      runner.active() &&
      ["open", "new", "import", "sandbox", "clone", "reopen"].includes(action)
    )
      throw Error("Stop the project task before switching projects.");
    if (action === "list" || action === "read" || action === "skills") {
      if (!current) throw Error("Open a project first.");
      if (action === "skills") return discoverSkills(current.root);
      return action === "list"
        ? project.list(current.root, p.path)
        : project.readText(current.root, p.path);
    }
    if (busy) throw Error("Finish the current workspace operation first.");
    busy = true;
    try {
      if (action === "reopen") {
        if (!(settings().recentProjects || []).includes(p.root))
          throw Error("Unknown recent project.");
        return await select(p.root);
      }
      if (action === "clone") {
        const dest = await chooseDirectory(
          "Clone GitHub repository into folder",
        );
        return dest ? await select(await git.clone(p.source, dest)) : null;
      }
      if (action === "git") {
        if (!current || current.sandbox)
          throw Error("Open a regular Git project.");
        const auth = await dialog.showMessageBox(window(), {
          type: "question",
          message: "Run Git " + p.op + " on this computer?",
          detail:
            current.root +
            "\nGit uses your account permissions and configured credentials.",
          buttons: ["Cancel", "Run Git"],
          defaultId: 0,
          cancelId: 0,
        });
        if (auth.response !== 1) throw Error("Cancelled.");
        return await git.local(current.root, p.op, p);
      }
      if (action === "search") {
        if (!current || typeof p.query !== "string" || !p.query.trim())
          throw Error("Enter text to find.");
        const hits = [],
          query = p.query.slice(0, 256).toLowerCase();
        let visited = 0;
        async function walk(dir) {
          for (const item of await project.list(current.root, dir)) {
            if (hits.length >= 250 || ++visited > 8000) return;
            if (item.directory) {
              if (!["target", "dist", "build"].includes(item.name))
                await walk(item.path);
              continue;
            }
            let file;
            try {
              file = await project.readText(current.root, item.path);
            } catch {
              continue;
            }
            file.text.split(/\r?\n/).some((line, i) => {
              if (line.toLowerCase().includes(query))
                hits.push({
                  path: item.path,
                  line: i + 1,
                  preview: line.trim().slice(0, 140),
                });
              return hits.length >= 250;
            });
          }
        }
        await walk("");
        return { hits, limited: visited > 8000 || hits.length >= 250 };
      }
      if (action === "sandbox") {
        await fs.mkdir(sandboxDir, { recursive: true, mode: 0o700 });
        const dir = await fs.mkdtemp(path.join(sandboxDir, "sandbox-"));
        try {
          await fs.writeFile(
            path.join(dir, "index.html"),
            '<!doctype html>\n<meta charset="utf-8">\n<title>Sandbox</title>\n<link rel="stylesheet" href="style.css">\n<h1>Hello, world!</h1>\n<script src="main.js"></script>\n',
          );
          await fs.writeFile(
            path.join(dir, "style.css"),
            "body { font: 18px system-ui; margin: 3rem; }\n",
          );
          await fs.writeFile(
            path.join(dir, "main.js"),
            'console.log("Sandbox ready");\n',
          );
          return await select(dir);
        } catch (error) {
          await fs.rm(dir, { recursive: true, force: true });
          throw error;
        }
      }
      if (action === "open" || action === "new") {
        let dir;
        const template =
          p.template &&
          require("./runtime-catalog.cjs").catalog.find(
            (t) => t.id === p.template && t.sample,
          );
        if (p.template && !template)
          throw Error("Select an available project template.");
        if (action === "open")
          dir = await chooseDirectory("Open project folder");
        else {
          const choice = await dialog.showSaveDialog(window(), {
            title: "Create a new project folder",
            buttonLabel: "Create project",
            defaultPath: "Untitled project",
          });
          if (!choice.canceled) {
            dir = choice.filePath;
            await fs.mkdir(dir);
            if (template)
              await fs.writeFile(
                path.join(
                  dir,
                  (template.id === "jdk" ? "Main" : "main") +
                    "." +
                    template.ext[0],
                ),
                template.sample,
                { flag: "wx", mode: 0o600 },
              );
          }
        }
        return dir ? await select(dir) : null;
      }
      if (action === "import" || action === "installSkill") {
        const source = githubSource(p.source, p.ref),
          skill = action === "installSkill";
        if (skill && !current)
          throw Error("Open a project before installing skills.");
        const parent = skill
          ? path.dirname(
              await project.location(
                current.root,
                ".agents/skills/placeholder",
                true,
              ),
            )
          : await chooseDirectory("Save GitHub project in folder");
        if (!parent) return null;
        controller = new AbortController();
        const result = await importRepository(source, parent, {
          skill,
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(300000),
          ]),
          fetcher,
          token: settings().githubToken,
        });
        return {
          ...(skill ? info() : await select(result.root)),
          files: result.files,
          skipped: result.skipped,
        };
      }
      if (!current) throw Error("Create or open a project first.");
      const { root } = current;
      if (action === "save")
        return await project.writeText(root, p.path, p.text, p.revision);
      if (action === "preview") {
        await preview(root, p.path || "index.html", window());
        return;
      }
      if (action === "generate") {
        if (
          !Array.isArray(p.files) ||
          !Array.isArray(p.skills) ||
          p.files.length + p.skills.length > 20
        )
          throw Error("Select up to 20 context files.");
        controller = new AbortController();
        const inputs = new Map();
        let total = 0;
        for (const name of new Set([...p.files, ...p.skills])) {
          const file = await project.readText(root, name);
          total += Buffer.byteLength(file.text);
          if (total > 180000)
            throw Error("Select fewer or smaller context files.");
          inputs.set(name, file);
        }
        const attach = (name) => ({
          path: name,
          content: inputs.get(name).text,
        });
        const output = await generate(
          {
            provider: p.provider,
            model: p.model,
            key: settings().providerKeys?.[p.provider],
            task: p.task,
            effort: p.effort,
            files: p.files.map(attach),
            skills: p.skills.map(attach),
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(600000),
            ]),
          },
          fetcher,
        );
        const next = new Map(),
          files = [];
        for (const file of output.files) {
          const base = inputs.get(file.path);
          if (!base) {
            // Existing files can only be replaced when the user attached the original.
            let existing = true;
            try {
              await fs.lstat(path.join(root, ...project.partsOf(file.path)));
            } catch (e) {
              if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
              existing = false;
            }
            if (existing)
              throw Error(
                "Attach " + file.path + " before asking the agent to edit it.",
              );
          }
          const change = {
            ...file,
            before: base?.text ?? null,
            revision: base?.revision ?? null,
            token: randomUUID(),
          };
          next.set(change.token, change);
          files.push(change);
        }
        proposals = next;
        return { summary: output.summary, files };
      }
      if (action === "apply") {
        const change = proposals.get(p.token);
        if (!change)
          throw Error("This proposal expired. Generate changes again.");
        const saved = await project.writeText(
          root,
          change.path,
          change.content,
          change.revision,
        );
        proposals.delete(p.token);
        return saved;
      }
      throw Error("Unknown workspace action.");
    } catch (e) {
      if (controller?.signal.aborted) throw Error("Cancelled.");
      throw e;
    } finally {
      controller = undefined;
      busy = false;
    }
  }
  return {
    dispatch,
    current: () => current,
    cancel: () => {
      controller?.abort();
      runner.stop();
    },
  };
}
module.exports = { createEditor, discoverSkills };
