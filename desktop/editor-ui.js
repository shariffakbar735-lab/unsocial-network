"use strict";
(() => {
  let info = { project: null, keys: {}, secure: false },
    initial,
    active = "",
    scratch = $("source").value;
  let skills = [],
    treeVersion = 0,
    generating = false,
    importing = false,
    debugBusy = false;
  const tabs = new Map(),
    folders = new Set(),
    contexts = new Set(),
    chosenSkills = new Set();
  let projectTasks = [],
    taskRunning = false;
  const modelDefaults = {
    openai: "gpt-6.2-astra",
    anthropic: "claude-sonnet-5-5",
  };
  const call = (action, args = {}) =>
    api.editor(action, { ...args, id: info.project?.id ?? null });
  const status = (message) => {
    $("studio-status").textContent = message;
  };
  function bind(id, fn) {
    $(id).onclick = async () => {
      try {
        await fn();
      } catch (e) {
        status(cleanError(e));
      }
    };
  }
  const dirty = (tab) => tab.text !== tab.saved;
  function maySwitch() {
    if (debugBusy || generating || importing)
      throw Error("Finish the current task before switching projects.");
    return (
      ![...tabs.values()].some(dirty) ||
      window.confirm("Discard unsaved project edits and switch folders?")
    );
  }
  function displayFiles() {
    const tab = tabs.get(active);
    $("file-tabs").replaceChildren(
      ...[["", null], ...tabs].map(([name, item]) => {
        const b = button(
          (name ? name.split("/").at(-1) : "Scratchpad") +
            (item && dirty(item) ? " •" : ""),
          () => selectFile(name),
        );
        b.title = name || "Temporary JavaScript snippet";
        b.setAttribute("aria-pressed", String(active === name));
        return b;
      }),
    );
    $("source-caption").textContent = active || "JavaScript scratchpad";
    window.dispatchEvent(
      new CustomEvent("editor-document", {
        detail: {
          path: active,
          project: info.project,
          dirty: !!tab && dirty(tab),
        },
      }),
    );
    $("save-file").disabled = !tab || !dirty(tab);
    $("close-file").disabled = !tab;
    $("preview-project").disabled = !info.project;
    $("js-tools").hidden = !!active && !/\.(?:js|mjs|cjs)$/i.test(active);
    $("new-path").disabled = $("new-file-form").querySelector(
      "button",
    ).disabled = !info.project;
    $("skill-install").disabled = !info.project || importing;
  }
  function selectFile(name) {
    if (debugBusy) throw Error("Stop the debugger before switching files.");
    active = name;
    $("source").value = tabs.get(name)?.text ?? scratch;
    window.dispatchEvent(new Event("editor-selected"));
    displayFiles();
  }
  function receive(file, focus = true) {
    if (!tabs.has(file.path))
      tabs.set(file.path, {
        text: file.text,
        saved: file.text,
        revision: file.revision,
      });
    if (focus) selectFile(file.path);
    showContext();
  }
  async function openFile(name) {
    if (debugBusy) throw Error("Stop the debugger before switching files.");
    const id = info.project?.id;
    if (!tabs.has(name)) {
      const file = await call("read", { path: name });
      if (info.project?.id !== id) return;
      receive(file);
    } else selectFile(name);
  }
  function showContext() {
    function checks(items, selection, empty) {
      return items.length
        ? items.map((name) => {
            const label = el("label"),
              input = el("input");
            input.type = "checkbox";
            input.checked = selection.has(name);
            input.onchange = () => {
              if (input.checked) selection.add(name);
              else selection.delete(name);
            };
            label.append(input, document.createTextNode(name));
            return label;
          })
        : [el("span", empty, "meta")];
    }
    $("agent-context").replaceChildren(
      ...checks(
        [...tabs.keys()],
        contexts,
        "Open a file to include its contents.",
      ),
    );
    const available = [
      ...new Set([
        ...skills,
        ...[...tabs.keys()].filter((p) => /(^|\/)SKILL\.md$/.test(p)),
      ]),
    ];
    $("agent-skills").replaceChildren(
      ...checks(
        available,
        chosenSkills,
        "Install a skill repository or open a SKILL.md file.",
      ),
    );
  }
  async function drawTree() {
    const seq = ++treeVersion,
      id = info.project?.id;
    if (!id) {
      $("project-tree").replaceChildren(
        el("p", "Open a project to browse its files.", "meta"),
      );
      return;
    }
    async function branch(dir) {
      const group = el("div", undefined, "tree-branch");
      for (const item of await call("list", { path: dir })) {
        const b = button(
          (item.directory ? (folders.has(item.path) ? "▾ " : "▸ ") : "") +
            item.name,
          async () => {
            if (item.directory) {
              if (folders.has(item.path)) folders.delete(item.path);
              else folders.add(item.path);
              await drawTree();
            } else await openFile(item.path);
          },
        );
        b.title = item.path;
        group.append(b);
        if (item.directory && folders.has(item.path))
          group.append(await branch(item.path));
      }
      return group;
    }
    const tree = await branch("");
    if (seq === treeVersion && info.project?.id === id)
      $("project-tree").replaceChildren(tree);
  }
  async function refreshFiles() {
    const id = info.project?.id;
    await drawTree();
    const found = id ? await call("skills") : [];
    const available = id
      ? await call("tasks").catch((e) => {
          status(cleanError(e));
          return [];
        })
      : [];
    if (id === info.project?.id) {
      skills = found;
      showContext();
      projectTasks = available;
      const old = $("task-choice").value;
      $("task-choice").replaceChildren(
        ...available.map((t) => new Option(t.label, t.key)),
      );
      if (available.some((t) => t.key === old)) $("task-choice").value = old;
      $("project-tasks").hidden = !available.length && !taskRunning;
      showTask();
    }
  }
  async function showProject(next) {
    if (!next) return;
    const changed = next.project?.id !== info.project?.id;
    info = next;
    if (changed) {
      tabs.clear();
      folders.clear();
      contexts.clear();
      chosenSkills.clear();
      skills = [];
      selectFile("");
      $("agent-review").replaceChildren();
      $("ai-prompt").value = "";
      $("agent-status").textContent = "";
    }
    $("project-name").textContent = info.project?.name || "Scratchpad";
    $("project-path").textContent = info.project?.root || "";
    $("project-manifests").textContent = info.project?.manifests?.length
      ? "Dependency manifests · " + info.project.manifests.join(", ")
      : "";
    const recent = await call("recent");
    $("recent-project").replaceChildren(...recent.map((p) => new Option(p, p)));
    accountStatus();
    displayFiles();
    providerUI();
    await refreshFiles();
  }
  for (const [id, action] of [
    ["open-project", "open"],
    ["new-project", "new"],
    ["new-sandbox", "sandbox"],
  ])
    bind(id, async () => {
      await initial;
      if (maySwitch()) {
        const next = await call(
          action,
          action === "new" ? { template: $("project-template").value } : {},
        );
        if (next) {
          await showProject(next);
          if (action === "sandbox") await openFile("index.html");
          status(
            next.project.sandbox
              ? "Sandbox preview runs locally. Native project tasks are disabled."
              : "",
          );
        }
      }
    });
  bind("tree-refresh", refreshFiles);
  bind("recent-open", async () => {
    if (maySwitch() && $("recent-project").value)
      await showProject(
        await call("reopen", { root: $("recent-project").value }),
      );
  });
  bind("git-clone", async () => {
    if (maySwitch())
      await showProject(
        await call("clone", { source: $("git-source").value.trim() }),
      );
  });
  for (const [id, mine] of [
    ["github-search", false],
    ["github-mine", true],
  ])
    bind(id, async () => {
      const result = await call("browseRepos", {
        query: $("git-search").value,
        mine,
      });
      $("github-results").replaceChildren(
        ...result.map((r) =>
          button(r.name + (r.private ? " · private" : ""), () => {
            $("git-source").value = r.name;
          }),
        ),
      );
      $("git-output").textContent = result.length + " repositories.";
    });
  for (const kind of ["readme", "issues", "pulls"])
    bind("git-" + kind, async () => {
      $("git-output").textContent = await call("repoInfo", {
        source: $("git-source").value,
        kind,
      });
    });
  bind("git-create", async () => {
    const name = $("git-source").value.trim();
    if (!confirm("Create the private GitHub repository " + name + "?")) return;
    $("git-source").value = await call("createRepo", { name, private: true });
  });
  for (const [id, op] of [
    ["pr-read", "patch"],
    ["issue-create", "issue"],
    ["pr-create", "pull"],
  ])
    bind(id, async () => {
      const source = $("git-source").value.trim();
      if (
        op !== "patch" &&
        !confirm(
          "Publish this " +
            (op === "issue" ? "issue" : "pull request") +
            " to " +
            source +
            "?",
        )
      )
        return;
      $("git-output").textContent = await call("collaboration", {
        source,
        op,
        number: Number($("pr-number").value),
        page: Number($("pr-page").value),
        title: $("git-title").value,
        body: $("git-body").value,
        head: $("pr-head").value.trim(),
        base: $("pr-base").value.trim(),
      });
    });
  bind("git-stage", () => stageSelectedContext($("git-output"), "Git output"));
  $("git-stage").onmousedown = (e) => e.preventDefault();
  for (const op of [
    "status",
    "diff",
    "branches",
    "branch",
    "switch",
    "pull",
    "push",
  ])
    $("git-actions").append(
      button(op === "branch" ? "New branch" : op, async () => {
        $("git-output").textContent = await call("git", {
          op,
          branch: $("git-branch").value,
        });
        await refreshFiles();
      }),
    );
  bind("git-commit", async () => {
    $("git-output").textContent = await call("git", {
      op: "commit",
      message: $("git-message").value,
      files: $("git-files").value.split(/\r?\n/).filter(Boolean),
    });
  });
  let deviceTimer;
  function endDevice() {
    clearTimeout(deviceTimer);
    $("device-cancel").hidden = $("device-verify").hidden = true;
    $("git-device").disabled = false;
  }
  bind("git-device", async () => {
    const out = await call("deviceStart", {
      client: $("git-client").value.trim(),
    });
    $("git-device").disabled = true;
    $("device-cancel").hidden = $("device-verify").hidden = false;
    $("device-code").textContent =
      "Enter " +
      out.code +
      " at github.com/login/device. GitHub will show the requested repository permissions.";
    async function poll() {
      try {
        const next = await call("devicePoll");
        if (next) {
          info = next;
          accountStatus();
          $("device-code").textContent = "Connected as " + info.githubLogin;
          endDevice();
        } else deviceTimer = setTimeout(poll, 5000);
      } catch (e) {
        $("device-code").textContent = cleanError(e);
        endDevice();
      }
    }
    deviceTimer = setTimeout(poll, 5000);
  });
  bind("device-verify", () => api.githubVerification());
  bind("device-cancel", async () => {
    await call("deviceCancel");
    endDevice();
    $("device-code").textContent = "Cancelled.";
  });
  bind("project-search", async () => {
    const r = await call("search", { query: $("project-query").value });
    $("search-results").replaceChildren(
      el(
        "p",
        r.hits.length +
          " matches" +
          (r.limited ? " (search limit reached)" : ""),
      ),
      ...r.hits.map((h) =>
        button(h.path + ":" + h.line + " · " + h.preview, () =>
          openFile(h.path),
        ),
      ),
    );
  });
  function showTask() {
    const task = projectTasks.find((t) => t.key === $("task-choice").value);
    $("task-command").textContent = task?.command || "";
    $("task-run").disabled = taskRunning || !task;
    $("task-stop").hidden = !taskRunning;
  }
  $("task-choice").onchange = showTask;
  bind("task-run", async () => {
    if ([...tabs.values()].some(dirty))
      throw Error("Save edited files before running a project task.");
    const task = projectTasks.find((t) => t.key === $("task-choice").value);
    await call("runTask", { key: task.key, command: task.command });
  });
  bind("task-stop", () => call("stopTask"));
  api.onProjectTask((s) => {
    taskRunning = s.state === "running";
    $("task-output").textContent = s.output;
    $("task-status").textContent = s.state;
    showTask();
  });
  $("source").addEventListener("input", () => {
    const tab = tabs.get(active);
    if (tab) tab.text = $("source").value;
    else scratch = $("source").value;
    displayFiles();
  });
  async function saveFile() {
    const name = active,
      tab = tabs.get(name);
    if (!tab || !dirty(tab)) return;
    const text = tab.text;
    const saved = await call("save", {
      path: name,
      text,
      revision: tab.revision,
    });
    tab.saved = text;
    tab.revision = saved.revision;
    displayFiles();
    status("Saved " + name);
  }
  bind("save-file", saveFile);
  $("source").addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      run(saveFile);
    }
    if (
      event.key === "Tab" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !$("source").readOnly
    ) {
      event.preventDefault();
      const field = $("source");
      field.setRangeText("  ", field.selectionStart, field.selectionEnd, "end");
      field.dispatchEvent(new Event("input"));
    }
  });
  bind("close-file", () => {
    if (debugBusy) throw Error("Stop the debugger first.");
    if (
      dirty(tabs.get(active)) &&
      !window.confirm("Discard unsaved edits to " + active + "?")
    )
      return;
    contexts.delete(active);
    tabs.delete(active);
    selectFile([...tabs.keys()].at(-1) || "");
    showContext();
  });
  $("new-file-form").onsubmit = async (event) => {
    event.preventDefault();
    try {
      if (debugBusy) throw Error("Stop the debugger first.");
      const name = $("new-path").value.trim(),
        file = await call("save", { path: name, text: "", revision: null });
      receive(file);
      $("new-path").value = "";
      await drawTree();
      status("Created " + name);
    } catch (e) {
      status(cleanError(e));
    }
  };
  bind("preview-project", async () => {
    if ([...tabs.values()].some(dirty))
      throw Error("Save edited files before opening the website preview.");
    await call("preview", {
      path: /\.html?$/i.test(active) ? active : "index.html",
    });
  });
  bind("import-toggle", () => {
    const form = $("repo-form");
    form.hidden = !form.hidden;
    $("import-toggle").setAttribute("aria-expanded", String(!form.hidden));
    if (!form.hidden) $("repo-source").focus();
  });
  async function download(skill) {
    if (importing || (!skill && !maySwitch())) return;
    importing = true;
    $("repo-download").disabled = $("skill-install").disabled = true;
    $("import-cancel").hidden = false;
    status("Downloading GitHub files…");
    try {
      const result = await call(skill ? "installSkill" : "import", {
        source: $("repo-source").value.trim(),
        ref: $("repo-ref").value.trim(),
      });
      if (!result) {
        status("");
        return;
      }
      if (skill) await refreshFiles();
      else await showProject(result);
      status(
        "Downloaded " +
          result.files +
          " files." +
          (result.skipped
            ? " Skipped " + result.skipped + " linked or generated entries."
            : ""),
      );
      $("repo-form").hidden = true;
      $("import-toggle").setAttribute("aria-expanded", "false");
    } finally {
      importing = false;
      $("import-cancel").hidden = true;
      $("repo-download").disabled = false;
      displayFiles();
    }
  }
  $("repo-form").onsubmit = async (event) => {
    event.preventDefault();
    try {
      await download(false);
    } catch (e) {
      status(cleanError(e));
    }
  };
  bind("skill-install", () => download(true));
  bind("import-cancel", () => call("cancel"));
  function accountStatus() {
    $("github-account").textContent = info.githubLogin
      ? "Connected as " +
        info.githubLogin +
        (info.secure ? "." : " for this session.")
      : "No account connected.";
    $("github-disconnect").disabled = !info.githubLogin;
  }
  for (const [id, disconnect] of [
    ["github-connect", false],
    ["github-disconnect", true],
  ])
    bind(id, async () => {
      const token = disconnect ? "" : $("github-token").value.trim();
      if (!disconnect && !token) throw Error("Enter your GitHub token.");
      info = await call("githubAccount", { token });
      $("github-token").value = "";
      accountStatus();
    });
  function providerUI() {
    const provider = $("agent-provider").value,
      local = provider === "ollama";
    $("cloud-config").hidden = local;
    $("local-config").hidden = !local;
    $("effort-label").hidden = $("agent-effort").hidden = provider !== "openai";
    if (!local) {
      $("agent-model").value =
        localStorage.getItem("studio-model-" + provider) ||
        modelDefaults[provider];
      $("key-status").textContent =
        (info.keys[provider]
          ? "Key configured. "
          : "Enter your own API key. ") +
        (info.secure
          ? "Keys are saved in OS-protected storage."
          : "Keys last for this session.");
      $("key-remove").disabled = !info.keys[provider];
    }
    $("agent-key").value = "";
    $("agent-destination").textContent = local
      ? "Runs on this computer with a downloaded model."
      : "Your task, checked files and checked skills will be sent to " +
        (provider === "openai" ? "OpenAI" : "Anthropic") +
        ". Provider billing applies.";
    if (local && !$("agent-panel").hidden)
      window.dispatchEvent(new Event("inspect-hardware"));
  }
  $("agent-provider").onchange = providerUI;
  $("agent-model").onchange = () =>
    localStorage.setItem(
      "studio-model-" + $("agent-provider").value,
      $("agent-model").value.trim(),
    );
  for (const [id, remove] of [
    ["key-save", false],
    ["key-remove", true],
  ])
    bind(id, async () => {
      const value = remove ? "" : $("agent-key").value.trim();
      if (!remove && !value) throw Error("Enter a key first.");
      info = await call("key", { provider: $("agent-provider").value, value });
      providerUI();
    });
  function toggleAgent(show) {
    $("agent-panel").hidden = !show;
    $("agent-toggle").setAttribute("aria-expanded", String(show));
    if (show) {
      providerUI();
      showContext();
      $("agent-panel").scrollIntoView({ block: "start" });
    }
  }
  bind("agent-toggle", () => toggleAgent($("agent-panel").hidden));
  window.addEventListener("open-agent", () => toggleAgent(true));
  function review(change) {
    const box = el("details", undefined, "file-review");
    box.open = true;
    box.append(
      el(
        "summary",
        (change.before === null ? "Create " : "Edit ") + change.path,
      ),
    );
    const compare = el("div", undefined, "review-columns");
    if (change.before !== null) {
      const before = el("div");
      before.append(el("b", "On disk"), el("pre", change.before));
      compare.append(before);
    }
    const after = el("div");
    after.append(el("b", "Proposed"), el("pre", change.content));
    compare.append(after);
    const apply = button("Apply to project", async () => {
      if (debugBusy) throw Error("Stop the debugger before applying changes.");
      if (tabs.has(change.path) && dirty(tabs.get(change.path)))
        throw Error("Save or discard your unsaved edits before applying.");
      apply.disabled = true;
      try {
        const file = await call("apply", { token: change.token });
        tabs.delete(file.path);
        receive(file);
        await refreshFiles();
        box.replaceChildren(el("p", "Applied " + file.path));
        box.open = true;
      } catch (e) {
        apply.disabled = false;
        throw e;
      }
    });
    box.append(compare, apply);
    return box;
  }
  bind("agent-generate", async () => {
    if (generating) return;
    const provider = $("agent-provider").value;
    const message = (msg) => {
      $("agent-status").textContent = msg;
    };
    if (!info.project) {
      message("Create or open a project first.");
      return;
    }
    if (
      [...new Set([...contexts, ...chosenSkills])].some(
        (p) => tabs.has(p) && dirty(tabs.get(p)),
      )
    ) {
      message("Save selected files before sending them to the agent.");
      return;
    }
    generating = true;
    $("agent-generate").disabled = $("agent-provider").disabled = true;
    $("agent-cancel").hidden = false;
    message("Generating project changes…");
    try {
      const result = await call("generate", {
        task: $("ai-prompt").value,
        provider,
        model:
          provider === "ollama"
            ? $("model-choice").value
            : $("agent-model").value.trim(),
        effort: $("agent-effort").value,
        files: [...contexts],
        skills: [...chosenSkills],
      });
      message(result.summary);
      $("agent-review").replaceChildren(...result.files.map(review));
    } catch (e) {
      message(cleanError(e));
    } finally {
      generating = false;
      $("agent-generate").disabled = $("agent-provider").disabled = false;
      $("agent-cancel").hidden = true;
    }
  });
  bind("agent-cancel", () => call("cancel"));
  api.onScratchStatus((s) => {
    debugBusy = ["paused", "running"].includes(s.phase);
  });
  window.addEventListener("beforeunload", (e) => {
    if ([...tabs.values()].some(dirty)) {
      e.preventDefault();
      e.returnValue = false;
    }
  });
  window.addEventListener("enter-editor", () => {
    if (!initial)
      initial = call("state")
        .then(showProject)
        .catch((e) => {
          initial = null;
          status(cleanError(e));
        });
  });
  displayFiles();
})();
