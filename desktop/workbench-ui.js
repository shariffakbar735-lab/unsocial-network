"use strict";
(() => {
  let machine,
    task,
    checking = false,
    snippetError = "";
  const text = (id, value) => {
    $(id).textContent = value;
  };
  function showModel() {
    const model = machine?.models.find(
      (m) => m.tag === $("model-choice").value,
    );
    const pulling = task === "download";
    $("model-choice").disabled = !machine || !!task;
    $("refresh-hardware").disabled = checking || !!task;
    $("download-model").hidden = !!model?.present;
    $("download-model").disabled =
      !machine?.runtime || !model?.fits || !!task || checking;
    $("cancel-ai").hidden = !task;
    if (!model) return;
    const details = [model.freeGiB + " GiB available RAM suggested"];
    if (model.present) details.push("Installed");
    if (!model.ramOK) details.push("Low available RAM");
    if (!model.diskOK && !model.present)
      details.push(
        machine.disk === null ? "Free storage unknown" : "Insufficient storage",
      );
    text("model-fit", details.join(" · "));
    text(
      "download-model",
      pulling ? "Downloading…" : "Download model (" + size(model.bytes) + ")",
    );
  }
  async function refresh() {
    if (checking || task) return;
    checking = true;
    showModel();
    text("hardware-status", "Checking this computer…");
    try {
      const previous = machine ? $("model-choice").value : null;
      machine = await api.hardware();
      const { cpu, free, total, gpu, battery, disk, models } = machine;
      const fields = [
        ["Processor", cpu],
        [
          "RAM",
          size(total - free) +
            " used · " +
            size(free) +
            " free · " +
            size(total) +
            " total",
        ],
        [
          "Model storage",
          disk === null
            ? "Unavailable"
            : size(disk) + " free on the expected model drive",
        ],
        ["Graphics", gpu || "Adapter unavailable"],
        ["Battery", battery === null ? "No reading available" : battery + "%"],
      ];
      $("hardware-specs").replaceChildren(
        ...fields.flatMap(([k, v]) => [el("dt", k), el("dd", v)]),
      );
      text(
        "hardware-status",
        battery !== null && battery < 20
          ? "Battery is low. Plug in for longer model sessions."
          : "",
      );
      text(
        "runtime-status",
        machine.runtime
          ? "Ollama is running on this computer."
          : "Install or start Ollama on this computer, then choose Refresh. A dedicated GPU is optional.",
      );
      $("install-runtime").hidden = machine.runtime;
      $("model-choice").replaceChildren(
        ...models.map(
          (m) =>
            new Option(
              m.label + (m.recommended ? " · Recommended" : ""),
              m.tag,
            ),
        ),
      );
      $("model-choice").value =
        previous ||
        (
          models.find((m) => m.present && m.fits) ||
          models.find((m) => m.recommended) ||
          models[0]
        ).tag;
    } catch (err) {
      text("hardware-status", cleanError(err));
    } finally {
      checking = false;
      showModel();
    }
  }
  async function downloadModel() {
    if (task) return;
    task = "download";
    showModel();
    text("ai-status", "Starting download…");
    try {
      text("ai-status", await api.downloadModel($("model-choice").value));
    } catch (err) {
      text("ai-status", cleanError(err));
    } finally {
      task = null;
      await refresh();
    }
  }
  api.onAIProgress((value) => {
    if (task) text("ai-status", value);
  });
  window.addEventListener("inspect-hardware", refresh);
  $("refresh-hardware").onclick = refresh;
  $("model-choice").onchange = showModel;
  $("install-runtime").onclick = () => run(() => api.getOllama());
  $("download-model").onclick = downloadModel;
  $("cancel-ai").onclick = () => run(() => api.cancelAI());
  api.onScratchStatus((s) => {
    const paused = s.phase === "paused",
      busy = paused || s.phase === "running";
    text("code-status", paused ? "Paused before line " + s.line : s.message);
    text("code-output", s.output);
    text("code-vars", s.variables.join("\n") || "No local variables in scope.");
    $("code-vars").hidden = !paused;
    $("step-code").hidden = $("resume-code").hidden = !paused;
    $("stop-code").hidden = !busy;
    $("source").readOnly = $("break-line").disabled = busy;
    for (const id of ["compile-code", "run-code", "debug-code"])
      $(id).disabled = busy;
    $("explain-code").hidden = s.phase !== "error";
  });
  for (const mode of ["compile", "run", "debug"]) {
    $(mode + "-code").onclick = () =>
      run(async () => {
        snippetError = $("source").value;
        await api.scratchStart(
          mode,
          snippetError,
          Number($("break-line").value),
        );
      });
  }
  for (const action of ["step", "resume", "stop"])
    $(action + "-code").onclick = () => run(() => api.scratchControl(action));
  $("explain-code").onclick = () => {
    if (task) return notify("Finish the current AI task first.");
    $("ai-prompt").value = (
      "Explain this JavaScript error and suggest a fix.\n\n" +
      $("code-status").textContent.slice(0, 1400) +
      "\n\n" +
      snippetError
    ).slice(0, 5000);
    window.dispatchEvent(new Event("open-agent"));
    $("ai-prompt").focus();
  };
  async function checkUpdates(manual = false) {
    $("check-updates").disabled = true;
    text("update-status", "Checking for updates…");
    try {
      const result = await api.checkUpdates(manual);
      const available = result.status === "available";
      const message = available
        ? (result.version ? "Version " + result.version : "An update") +
          " is available on " +
          result.channel +
          "."
        : result.status === "current"
          ? "You’re up to date on " + result.channel + "."
          : "Couldn’t check " + result.channel + ". Try again later.";
      text("update-status", message);
      text("update-title", message);
      $("update-banner").hidden = !available;
      text(
        "open-update",
        result.channel === "Microsoft Store"
          ? "Open Microsoft Store"
          : "View release",
      );
    } catch (err) {
      text("update-status", cleanError(err));
    } finally {
      $("check-updates").disabled = false;
    }
  }
  $("check-updates").onclick = () => checkUpdates(true);
  $("open-update").onclick = () => run(() => api.openUpdate());
  checkUpdates();
  setInterval(() => checkUpdates(), 6 * 3600000);
})();
