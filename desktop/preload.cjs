const { contextBridge, ipcRenderer, webUtils } = require("electron");
const call = (op, arg, room) => ipcRenderer.invoke("command", op, arg, room);
contextBridge.exposeInMainWorld("network", {
  discovery: (enabled) => call("discovery", enabled),
  githubVerification: () => call("githubVerification"),
  platform: (action, args) => call("platform", { action, args }),
  onPlatformChange: (fn) => ipcRenderer.on("platform-change", () => fn()),
  security: (action, args) => call("security", { action, args }),
  editor: (action, args) => call("editor", { action, args }),
  onProjectTask: (fn) =>
    ipcRenderer.on("project-task", (_e, value) => fn(value)),
  hardware: () => call("hardware"),
  getOllama: () => call("getOllama"),
  downloadModel: (model) => call("downloadModel", { model }),
  askModel: (model, prompt, history) =>
    call("askModel", { model, prompt, history }),
  cancelAI: () => call("cancelAI"),
  onAIProgress: (fn) => ipcRenderer.on("ai-progress", (_e, value) => fn(value)),
  scratchStart: (mode, source, breakpoint) =>
    call("scratchStart", { mode, source, breakpoint }),
  scratchControl: (action) => call("scratchControl", action),
  onScratchStatus: (fn) =>
    ipcRenderer.on("scratch-status", (_e, value) => fn(value)),
  checkUpdates: (manual) => call("checkUpdates", manual),
  openUpdate: () => call("openUpdate"),
  state: () => call("state"),
  startHost: () => call("startHost"),
  stopHost: () => call("stopHost"),
  shareSite: (room) => call("shareSite", undefined, room),
  stopSite: (room) => call("stopSite", undefined, room),
  openSite: (room) => call("openSite", undefined, room),
  copyMessage: (seq, room) => call("copyMessage", seq, room),
  create: (d) => call("create", d),
  join: (d) => call("join", d),
  enter: (id) => call("enter", id),
  directory: () => call("directory"),
  invite: (room) => call("invite", undefined, room),
  chat: (text, key, room, to) => call("chat", { text, key, to }, room),
  leave: (room) => call("leave", undefined, room),
  forget: (id) => call("forget", id),
  send: (room) => call("send", undefined, room),
  drop: (files, room) =>
    call(
      "drop",
      Array.from(files, (f) => webUtils.getPathForFile(f)).filter(Boolean),
      room,
    ),
  receive: (id, room) => call("receive", id, room),
  transfer: (id, action) => call("transfer", { id, action }),
  show: (id) => call("show", id),
  folder: () => call("folder"),
  parallel: (n) => call("parallel", n),
  onState: (fn) => ipcRenderer.on("state", (_e, s) => fn(s)),
});
