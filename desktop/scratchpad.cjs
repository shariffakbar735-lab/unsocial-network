"use strict";
const { BrowserWindow, session } = require("electron");
const sourceURL = "scratchpad.js";
const blank =
  "data:text/html," +
  encodeURIComponent(
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; base-uri 'none'; form-action 'none'\"><title>JavaScript scratchpad</title>",
  );
function describe(value) {
  if (!value) return "undefined";
  return String(
    value.unserializableValue ?? value.value ?? value.description ?? value.type,
  ).slice(0, 500);
}
function exception(details) {
  const message =
    details.exception?.description || details.text || "JavaScript error";
  return ("Line " + (details.lineNumber + 1) + ": " + message).slice(0, 3000);
}
function createScratchpad(emit) {
  let current, isolated, timer, flush;
  let state = { phase: "idle", output: "", line: null, variables: [] };
  function finish(phase, message) {
    const win = current;
    current = null;
    clearTimeout(timer);
    clearTimeout(flush);
    state = { ...state, phase, message, line: null, variables: [] };
    if (win && !win.isDestroyed()) win.destroy();
    emit(state);
  }
  function arm() {
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        finish("error", "Stopped after 15 seconds of continuous execution."),
      15000,
    );
  }
  function getSession() {
    if (isolated) return isolated;
    isolated = session.fromPartition("unsocial-javascript-scratchpad");
    isolated.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on("will-download", (e) => e.preventDefault());
    isolated.webRequest.onBeforeRequest((details, cb) =>
      cb({ cancel: details.url !== blank }),
    );
    return isolated;
  }
  async function start({ source, mode, breakpoint } = {}) {
    if (current) throw Error("Stop the current program first.");
    if (
      typeof source !== "string" ||
      !source.trim() ||
      source.length > 32768 ||
      !["compile", "run", "debug"].includes(mode)
    )
      throw Error("Enter up to 32,768 characters of JavaScript.");
    if (
      mode === "debug" &&
      (!Number.isInteger(breakpoint) ||
        breakpoint < 1 ||
        breakpoint > source.split("\n").length)
    )
      throw Error("Choose a breakpoint line inside the snippet.");
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        session: getSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        webviewTag: false,
        webRTCIPHandlingPolicy: "disable_non_proxied_udp",
        backgroundThrottling: false,
        disableDialogs: true,
      },
    });
    current = win;
    flush = null;
    state = {
      phase: "running",
      output: "",
      line: null,
      variables: [],
      message: "Working…",
    };
    emit(state);
    arm();
    const wc = win.webContents,
      debug = wc.debugger;
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.on("will-frame-navigate", (e) => e.preventDefault());
    wc.once("render-process-gone", () => {
      if (current === win) finish("error", "The snippet process stopped.");
    });
    try {
      await win.loadURL(blank);
      if (current !== win) return;
      debug.attach("1.3");
      const command = (name, params) => debug.sendCommand(name, params);
      debug.on("message", async (_event, name, params) => {
        if (current !== win) return;
        if (name === "Runtime.consoleAPICalled") {
          const limit = 12000;
          if (state.output.length >= limit) return;
          state.output = (
            state.output +
            params.args.slice(0, 25).map(describe).join(" ") +
            "\n"
          ).slice(0, limit);
          if (!flush)
            flush = setTimeout(() => {
              flush = null;
              if (current === win) emit(state);
            }, 75);
        }
        if (name !== "Debugger.paused") return;
        clearTimeout(timer);
        const frame = params.callFrames[0];
        const values = [];
        try {
          for (const scope of frame.scopeChain) {
            if (
              !["local", "block", "script", "closure", "catch"].includes(
                scope.type,
              )
            )
              continue;
            const { result } = await command("Runtime.getProperties", {
              objectId: scope.object.objectId,
              ownProperties: true,
            });
            for (const variable of result) {
              if (values.length < 24 && variable.value)
                values.push(
                  variable.name.slice(0, 120) +
                    " = " +
                    describe(variable.value),
                );
            }
          }
        } catch {}
        if (current !== win) return;
        state = {
          ...state,
          phase: "paused",
          line: frame.location.lineNumber + 1,
          variables: values,
          message: "Paused",
        };
        emit(state);
      });
      await command("Runtime.enable");
      if (mode === "debug") await command("Debugger.enable");
      const compiled = await command("Runtime.compileScript", {
        expression: source,
        sourceURL,
        persistScript: true,
      });
      if (current !== win) return;
      if (compiled.exceptionDetails)
        return finish("error", exception(compiled.exceptionDetails));
      if (mode === "compile")
        return finish("finished", "Compiled successfully.");
      if (mode === "debug") {
        await command("Debugger.setBreakpoint", {
          location: { scriptId: compiled.scriptId, lineNumber: breakpoint - 1 },
        });
      }
      const result = await command("Runtime.runScript", {
        scriptId: compiled.scriptId,
        awaitPromise: true,
        silent: true,
      });
      if (current === win)
        finish(
          result.exceptionDetails ? "error" : "finished",
          result.exceptionDetails
            ? exception(result.exceptionDetails)
            : "Finished.",
        );
    } catch (err) {
      if (current === win) finish("error", err.message);
    }
  }
  async function control(action) {
    if (action === "stop") {
      if (current) finish("stopped", "Stopped.");
      return;
    }
    if (!current || state.phase !== "paused")
      throw Error("Wait until the debugger pauses.");
    const cmd = { step: "Debugger.stepOver", resume: "Debugger.resume" }[
      action
    ];
    if (!cmd) throw Error("Unknown debugger action.");
    const win = current;
    state = {
      ...state,
      phase: "running",
      line: null,
      variables: [],
      message: "Running…",
    };
    emit(state);
    arm();
    try {
      await win.webContents.debugger.sendCommand(cmd);
    } catch (err) {
      if (current === win) finish("error", err.message);
    }
  }
  return {
    start,
    control,
    stop: () => {
      if (current) finish("stopped", "Stopped.");
    },
  };
}
module.exports = { createScratchpad };
