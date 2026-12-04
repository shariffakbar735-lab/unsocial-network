"use strict";
(() => {
  let data,
    doc = {},
    resources,
    versions = [],
    poll,
    refreshInFlight,
    latestPage = 0;
  const op = (action, args = {}) => api.platform(action, args);
  function list(id, values, empty) {
    $(id).replaceChildren(
      ...(values.length ? values : [empty]).map((s) => el("div", s)),
    );
  }
  function home() {
    if (page !== "home" || !state) return;
    const rooms = state.rooms.filter((r) => r.connection === "Connected"),
      peers = rooms.flatMap((r) =>
        (r.peers || []).map((p) => p + " · " + r.name),
      );
    list(
      "home-rooms",
      [rooms.length + " connected rooms", ...peers.slice(0, 6)],
      "No other connected members",
    );
    list(
      "home-transfers",
      state.jobs
        .slice(-4)
        .reverse()
        .map((j) => j.name + " · " + j.status),
      "No recent transfers",
    );
    const processMemory = resources?.processes.reduce(
      (n, x) => n + x.memory,
      0,
    );
    list(
      "home-system",
      resources
        ? [
            resources.cpu == null
              ? "Measuring CPU…"
              : Math.round(resources.cpu) + "% CPU",
            size(resources.free) + " RAM available of " + size(resources.total),
            resources.disk != null
              ? size(resources.disk) + " free on app drive"
              : "Disk usage unavailable",
            size(processMemory) +
              " used by " +
              resources.processes.length +
              " app processes",
          ]
        : [],
      "Reading resources…",
    );
    list(
      "home-work",
      data
        ? [
            data.envs.filter((e) => e.state === "running").length +
              " running containers",
            data.terminals.filter((t) => t.status === "Running").length +
              " open terminals",
            data.images.length +
              " managed images · " +
              data.managed.length +
              " managed compilers",
            data.task.state === "Running"
              ? data.task.title
              : "No platform operation running",
            $("net-scan").disabled
              ? "Checking local services"
              : "Local service check idle",
          ]
        : [],
      "Reading workspaces…",
    );
    const events = [
      ...state.activity.map((x) => ({ at: x.time, text: x.message })),
      ...(data?.history || []).map((x) => ({
        at: x.time,
        text: x.title + " · " + x.result,
      })),
    ].sort((a, b) => b.at - a.at);
    list(
      "home-activity",
      events.slice(0, 6).map((x) => time(x.at) + " · " + x.text),
      "No recent activity",
    );
  }
  function options(select, items) {
    const signature = JSON.stringify(items);
    if (select.dataset.items === signature) return;
    const previous = select.value;
    select.replaceChildren(
      ...items.map(([id, label]) => new Option(label, id)),
    );
    select.dataset.items = signature;
    if (items.some(([id]) => id === previous)) select.value = previous;
  }
  function toolDetails() {
    if (!data) return;
    const q = $("tool-query").value.toLowerCase(),
      matches = data.catalog.filter((t) =>
        [t.name, t.publisher, t.category || "Language runtime"]
          .join(" ")
          .toLowerCase()
          .includes(q),
      );
    options(
      $("catalog-item"),
      matches.map((t) => [t.id, t.name]),
    );
    const t = matches.find((x) => x.id === $("catalog-item").value);
    const body = $("tool-description"),
      actions = $("tool-actions");
    body.replaceChildren();
    actions.replaceChildren();
    if (!t) {
      body.textContent = "No matching tools.";
      return;
    }
    const native = data.installed[t.id],
      probepresent = Object.hasOwn(data.installed, t.id);
    body.append(
      el("strong", t.name),
      el("p", t.publisher + " · " + t.license),
      el("p", t.site),
      el(
        "p",
        native
          ? "System installation: " + native.version + " · " + native.bin
          : probepresent
            ? "No verified system installation."
            : "System installation has not been checked.",
      ),
    );
    if (t.tags) {
      body.append(
        el(
          "p",
          "Container source: " +
            t.image +
            ". Requires a local Linux Docker engine. Docker selects the architecture and verifies downloaded layers.",
        ),
      );
      const select = el("select");
      select.setAttribute("aria-label", "Container image version");
      for (const v of t.tags) select.add(new Option(v, v));
      actions.append(
        select,
        button("Install or update image", () =>
          job("pull", { tool: t.id, version: select.value }),
        ),
      );
      for (const img of data.images.filter((i) => i.id === t.id)) {
        body.append(
          el("p", img.version + " · " + size(img.size) + " · " + img.digest),
          button("Remove " + img.version, async () => {
            if (confirm("Remove the managed image " + img.image + "?"))
              await job("removeImage", { tool: t.id, version: img.version });
          }),
        );
      }
    }
    if (t.id === "go") {
      actions.append(
        button("Check native Go releases", async () => {
          versions = await op("versions");
          toolDetails();
        }),
      );
      if (versions.length) {
        const select = el("select");
        select.setAttribute("aria-label", "Native compiler version");
        for (const v of versions)
          select.add(new Option(v.version + " · " + size(v.size), v.version));
        actions.append(
          select,
          button("Install verified compiler", () =>
            job("installGo", { version: select.value }),
          ),
        );
        body.append(
          el(
            "p",
            "Downloads directly from the Go project and verifies the published SHA-256. Installs only into this app’s storage.",
          ),
        );
      }
      for (const v of data.managed)
        body.append(
          el("p", "Managed native compiler · " + v),
          button("Uninstall " + v, async () => {
            if (confirm("Remove managed compiler " + v + "?"))
              await job("removeGo", { version: v });
          }),
        );
    }
  }
  const terminalHistory = new Map();
  function terminals() {
    const pane = $("term-sessions"),
      existing = new Map([...pane.children].map((n) => [n.dataset.id, n]));
    for (const t of data.terminals) {
      let card = existing.get(t.id);
      existing.delete(t.id);
      if (!card) {
        card = el("section", undefined, "terminal-session");
        card.dataset.id = t.id;
        const title = el("strong"),
          pre = el("pre"),
          form = el("form"),
          input = el("input"),
          submit = el("button", "Send", "light");
        input.setAttribute("aria-label", "Terminal command");
        input.spellcheck = false;
        input.autocomplete = "off";
        const h = { commands: [], index: 0 };
        terminalHistory.set(t.id, h);
        input.onkeydown = (e) => {
          if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
          e.preventDefault();
          h.index = Math.max(
            0,
            Math.min(
              h.commands.length,
              h.index + (e.key === "ArrowUp" ? -1 : 1),
            ),
          );
          input.value = h.commands[h.index] || "";
        };
        form.onsubmit = (e) => {
          e.preventDefault();
          run(async () => {
            const text = input.value;
            await op("input", { id: t.id, text });
            if (text) {
              h.commands.push(text);
              if (h.commands.length > 100) h.commands.shift();
              h.index = h.commands.length;
            }
            input.value = "";
          });
        };
        form.append(input, submit);
        const stage = button("Add selected output to coding task", () => {
          stageSelectedContext(pre, "Terminal output");
        });
        stage.onmousedown = (e) => e.preventDefault();
        card.append(
          title,
          pre,
          form,
          stage,
          button("Close", () => op("closeTerminal", { id: t.id })),
        );
        pane.append(card);
      }
      card.querySelector("strong").textContent = t.title + " · " + t.status;
      const pre = card.querySelector("pre");
      if (pre.textContent !== t.output) {
        pre.textContent = t.output;
        pre.scrollTop = pre.scrollHeight;
      }
      card.dataset.theme = $("term-theme").value;
      pre.style.fontSize =
        Math.max(10, Math.min(28, Number($("term-size").value) || 13)) + "px";
      pre.style.fontFamily = $("term-font").value + ", monospace";
    }
    for (const [id, card] of existing) {
      card.remove();
      terminalHistory.delete(id);
    }
  }
  let toolSignature = "",
    envSignature = "";
  function draw() {
    if (!data) return;
    home();
    const work = data.task,
      progress = work.progress;
    $("dev-status").textContent = work.title
      ? work.title + " · " + work.state
      : "";
    $("dev-output").textContent = work.output;
    $("installation-progress").textContent = [
      work.title,
      work.state,
      progress
        ? progress.phase +
          " · " +
          size(progress.n) +
          " / " +
          size(progress.total)
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
    $("installation-log").textContent = work.output;
    $("cancel-install").hidden = $("dev-stop").hidden =
      work.state !== "Running";
    list(
      "tool-history",
      data.history
        .slice(0, 6)
        .map(
          (e) =>
            new Date(e.time).toLocaleString() +
            " · " +
            e.title +
            " · " +
            e.result,
        ),
      "No installation history",
    );
    const signature = JSON.stringify([
      data.installed,
      data.images,
      data.managed,
    ]);
    if (signature !== toolSignature) {
      toolSignature = signature;
      toolDetails();
    }
    options(
      $("env-image"),
      data.images.map((i) => [i.image, i.image]),
    );
    $("env-create").disabled = !doc.project || !data.images.length;
    options($("project-template"), [
      ["", "Empty folder"],
      ...data.catalog.filter((t) => t.sample).map((t) => [t.id, t.name]),
    ]);
    options($("dev-target"), [
      ["", "This computer · full user access"],
      ...data.envs
        .filter((e) => e.state === "running" && e.root === doc.project?.root)
        .map((e) => [e.id, e.name + " · " + e.tool + " · " + e.id.slice(-6)]),
    ]);
    const extension = (doc.path || "").split(".").pop().toLowerCase(),
      container = data.envs.find((e) => e.id === $("dev-target").value);
    const runtimes = data.catalog.filter(
      (t) =>
        t.ext?.includes(extension) && (!container || container.tool === t.id),
    );
    options($("dev-runtime"), [
      ...runtimes.map((t) => [
        t.id,
        t.name + (container ? " · container" : " · system"),
      ]),
      ...(!container && extension === "go"
        ? data.managed.map((v) => ["go:" + v, v + " · managed"])
        : []),
    ]);
    $("dev-run").disabled =
      !doc.project ||
      !doc.path ||
      doc.dirty ||
      !$("dev-runtime").value ||
      work.state === "Running" ||
      (!container && doc.project.sandbox);
    $("debug-python").hidden = extension !== "py";
    $("debug-python").disabled = $("dev-run").disabled;
    const envKey = JSON.stringify(data.envs);
    if (envKey !== envSignature) {
      envSignature = envKey;
      $("env-list").replaceChildren(
        ...data.envs.map((e) => {
          const box = el("div", undefined, "row");
          box.append(
            el("strong", e.name + " · " + e.tool),
            el("span", e.state + " · " + e.ram + " MiB", "meta"),
          );
          if (e.state === "running") {
            if (e.localPort)
              box.append(el("span", "Port " + e.port + " → " + e.localPort));
            const usage = el("span", undefined, "meta");
            box.append(
              button("Resource usage", async () => {
                usage.textContent = await op("envUsage", { id: e.id });
              }),
              usage,
            );
          }
          for (const a of e.state === "running"
            ? ["snapshot", "stop", "destroy"]
            : ["start", "destroy"])
            box.append(
              button(a, async () => {
                if (
                  a !== "destroy" ||
                  confirm("Delete this container and its snapshot?")
                )
                  await job(a, { id: e.id });
              }),
            );
          return box;
        }),
      );
    }
    terminals();
  }
  async function update() {
    data = await op("state");
    draw();
  }
  async function job(action, args) {
    try {
      await op(action, args);
    } finally {
      await update();
    }
  }
  window.addEventListener("editor-document", (e) => {
    const next = e.detail;
    if (
      next.project?.id === doc.project?.id &&
      next.path === doc.path &&
      next.dirty === doc.dirty
    )
      return;
    doc = next;
    draw();
  });
  window.addEventListener("room-state", home);
  api.onPlatformChange(() => {
    if (["home", "code", "tools"].includes(page)) run(update);
  });
  async function monitor() {
    if (page === "home") {
      resources = await op("resources");
      home();
    }
  }
  function enter() {
    const generation = ++latestPage;
    clearInterval(poll);
    if (!["home", "code", "tools"].includes(page)) return;
    run(async () => {
      await update();
      if (generation !== latestPage) return;
      if (page === "home") {
        await monitor();
        if (generation === latestPage)
          poll = setInterval(() => run(monitor), 5000);
      }
    });
  }
  window.addEventListener("platform-page", enter);
  enter();
  $("tool-query").oninput = $("catalog-item").onchange = toolDetails;
  $("probe-tools").onclick = () =>
    run(async () => {
      if (refreshInFlight) return;
      refreshInFlight = true;
      $("probe-tools").disabled = true;
      try {
        data = await op("refresh");
        draw();
      } finally {
        refreshInFlight = false;
        $("probe-tools").disabled = false;
      }
    });
  $("cancel-install").onclick = $("dev-stop").onclick = () =>
    run(() => op("cancel"));
  $("dev-target").onchange = draw;
  $("debug-python").onclick = () =>
    run(async () => {
      await job("debugPython", {
        project: doc.project?.id,
        file: doc.path,
        environment: $("dev-target").value,
      });
      $("term-shell").closest("details").open = true;
      $("debug-python-help").hidden = false;
      $("term-sessions").scrollIntoView({ block: "nearest" });
    });
  $("dev-run").onclick = () =>
    run(() => {
      const [tool, version] = $("dev-runtime").value.split(":");
      return job("run", {
        tool,
        version,
        file: doc.path,
        project: doc.project?.id,
        environment: $("dev-target").value,
      });
    });
  function variables(id) {
    const vars = Object.create(null);
    for (const line of $(id).value.split(/\r?\n/).filter(Boolean)) {
      const at = line.indexOf("=");
      if (at < 1) throw Error("Use KEY=value.");
      vars[line.slice(0, at)] = line.slice(at + 1);
    }
    return vars;
  }
  $("env-create").onclick = () =>
    run(async () => {
      const img = data.images.find((i) => i.image === $("env-image").value);
      if (!img) return;
      await job("createEnv", {
        project: doc.project?.id,
        tool: img.id,
        version: img.version,
        ram: Number($("env-ram").value),
        cpu: Number($("env-cpu").value),
        network: $("env-network").checked,
        port: $("env-port").value,
        vars: variables("env-vars"),
      });
    });
  $("term-start").onclick = () =>
    run(async () => {
      await op("terminal", {
        project: doc.project?.id,
        environment: $("dev-target").value,
        shell: $("term-shell").value,
        directory: $("term-directory").value.trim(),
        vars: variables("term-vars"),
      });
      await update();
    });
  let profiles = [];
  try {
    profiles = JSON.parse(localStorage.getItem("terminal-profiles") || "[]");
    if (!Array.isArray(profiles)) profiles = [];
  } catch {}
  function profileList() {
    options($("term-profiles"), [
      ["", "Choose a profile"],
      ...profiles.map((p) => [p.name, p.name]),
    ]);
  }
  function saveProfiles() {
    localStorage.setItem("terminal-profiles", JSON.stringify(profiles));
    profileList();
  }
  profileList();
  $("term-save-profile").onclick = () =>
    run(() => {
      const name = $("term-profile-name").value.trim();
      if (!name) throw Error("Enter a profile name.");
      profiles = profiles.filter((p) => p.name !== name);
      if (profiles.length >= 30) throw Error("Remove an unused profile first.");
      profiles.push({
        name,
        shell: $("term-shell").value,
        directory: $("term-directory").value.trim(),
      });
      saveProfiles();
      $("term-profiles").value = name;
    });
  $("term-profiles").onchange = () => {
    const p = profiles.find((p) => p.name === $("term-profiles").value);
    if (p) {
      $("term-shell").value = p.shell;
      $("term-directory").value = p.directory;
      $("term-profile-name").value = p.name;
      $("term-vars").value = "";
    }
  };
  $("term-remove-profile").onclick = () => {
    profiles = profiles.filter((p) => p.name !== $("term-profiles").value);
    saveProfiles();
  };
  for (const key of ["term-size", "term-theme", "term-font"]) {
    $(key).value = localStorage.getItem(key) || $(key).value;
    $(key).onchange = () => {
      localStorage.setItem(key, $(key).value);
      if (data) terminals();
    };
  }
})();
