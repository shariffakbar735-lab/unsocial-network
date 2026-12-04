"use strict";
const { start, stop } = require("./processes.cjs");
const servers = {
  py: ["pylsp", [], "python"],
  go: ["gopls", ["serve"], "go"],
  rs: ["rust-analyzer", [], "rust"],
  c: ["clangd", [], "c"],
  cpp: ["clangd", [], "cpp"],
  js: ["typescript-language-server", ["--stdio"], "javascript"],
  ts: ["typescript-language-server", ["--stdio"], "typescript"],
  json: ["vscode-json-language-server", ["--stdio"], "json"],
  html: ["vscode-html-language-server", ["--stdio"], "html"],
  css: ["vscode-css-language-server", ["--stdio"], "css"],
};
function createLsp(file, args, { cwd, rootUri, diagnostics = () => {} }) {
  const child = start(file, args, { cwd });
  let pending = new Map(),
    buffer = Buffer.alloc(0),
    sequence = 0,
    closed = false,
    uri,
    version = 0,
    currentText,
    stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (s) => {
    stderr = (stderr + s).slice(-500);
  });
  child.stdin.on("error", () => {});
  function send(message) {
    if (closed) throw Error("Language server is closed.");
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
    child.stdin.write("Content-Length: " + body.length + "\r\n\r\n");
    child.stdin.write(body);
  }
  function close() {
    if (closed) return;
    closed = true;
    stop(child);
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error("Language server stopped. " + stderr));
    }
    pending.clear();
  }
  function request(method, params) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error("Language server timed out."));
      }, 15000);
      pending.set(id, { resolve, reject, timer });
      try {
        send({ id, method, params });
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(e);
      }
    });
  }
  child.once("error", close);
  child.once("close", close);
  child.stdout.on("data", (chunk) => {
    try {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length) {
        const split = buffer.indexOf("\r\n\r\n");
        if (split < 0) {
          if (buffer.length > 8192) throw Error();
          break;
        }
        const m = /(?:^|\r\n)Content-Length:\s*(\d+)(?:\r\n|$)/i.exec(
          buffer.toString("ascii", 0, split),
        );
        const len = m ? Number(m[1]) : -1;
        if (len < 0 || len > 4 * 1048576) throw Error();
        if (buffer.length < split + 4 + len) break;
        const msg = JSON.parse(
          buffer.toString("utf8", split + 4, split + 4 + len),
        );
        buffer = buffer.subarray(split + 4 + len);
        if (msg.method && msg.id != null) {
          if (msg.method === "workspace/configuration")
            send({
              id: msg.id,
              result: (msg.params?.items || []).map(() => null),
            });
          else
            send({
              id: msg.id,
              error: { code: -32601, message: "Unsupported client request" },
            });
          continue;
        }
        if (
          msg.method === "textDocument/publishDiagnostics" &&
          msg.params?.uri === uri
        ) {
          diagnostics(
            (msg.params.diagnostics || [])
              .slice(0, 100)
              .map((d) => ({
                line: d.range.start.line + 1,
                message: String(d.message).slice(0, 500),
              })),
          );
          continue;
        }
        const wait = pending.get(msg.id);
        if (wait) {
          pending.delete(msg.id);
          clearTimeout(wait.timer);
          if (msg.error)
            wait.reject(Error(String(msg.error.message).slice(0, 500)));
          else wait.resolve(msg.result);
        }
      }
    } catch {
      close();
    }
  });
  async function init() {
    await request("initialize", {
      processId: null,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: "Project" }],
      capabilities: {
        textDocument: {
          synchronization: { dynamicRegistration: false },
          completion: { completionItem: { snippetSupport: false } },
        },
      },
    });
    send({ method: "initialized", params: {} });
  }
  function update(nextUri, languageId, text) {
    if (typeof text !== "string" || Buffer.byteLength(text) > 1048576)
      throw Error("Document exceeds editor limit.");
    if (uri !== nextUri) {
      if (uri)
        send({
          method: "textDocument/didClose",
          params: { textDocument: { uri } },
        });
      uri = nextUri;
      version = 1;
      send({
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId, version, text } },
      });
    } else if (text !== currentText) {
      send({
        method: "textDocument/didChange",
        params: {
          textDocument: { uri, version: ++version },
          contentChanges: [{ text }],
        },
      });
    }
    currentText = text;
  }
  return {
    init,
    close,
    update,
    completion: async (position) => {
      const res = await request("textDocument/completion", {
        textDocument: { uri },
        position,
      });
      return (Array.isArray(res) ? res : res?.items || [])
        .slice(0, 100)
        .map((x) => ({
          label: String(x.label).slice(0, 150),
          detail: String(x.detail || "").slice(0, 200),
        }));
    },
    format: () =>
      request("textDocument/formatting", {
        textDocument: { uri },
        options: { tabSize: 2, insertSpaces: true },
      }),
  };
}
module.exports = { servers, createLsp };
