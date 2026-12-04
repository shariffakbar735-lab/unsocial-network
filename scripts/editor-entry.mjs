import { basicSetup } from "codemirror";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState, Compartment } from "@codemirror/state";
import { indentWithTab } from "@codemirror/commands";
import { StreamLanguage, syntaxTree } from "@codemirror/language";
import { linter } from "@codemirror/lint";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { java } from "@codemirror/lang-java";
import { cpp } from "@codemirror/lang-cpp";
import { rust } from "@codemirror/lang-rust";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { sql } from "@codemirror/lang-sql";
import { json } from "@codemirror/lang-json";
import { go } from "@codemirror/legacy-modes/mode/go";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { swift } from "@codemirror/legacy-modes/mode/swift";
import { kotlin, csharp } from "@codemirror/legacy-modes/mode/clike";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { powerShell } from "@codemirror/legacy-modes/mode/powershell";
const legacy = (m) => () => StreamLanguage.define(m);
const languages = {
  js: javascript,
  mjs: javascript,
  cjs: javascript,
  ts: () => javascript({ typescript: true }),
  jsx: () => javascript({ jsx: true }),
  tsx: () => javascript({ jsx: true, typescript: true }),
  py: python,
  java,
  c: cpp,
  cpp,
  cc: cpp,
  h: cpp,
  rs: rust,
  html,
  css,
  sql,
  json,
  go: legacy(go),
  rb: legacy(ruby),
  swift: legacy(swift),
  kt: legacy(kotlin),
  cs: legacy(csharp),
  sh: legacy(shell),
  ps1: legacy(powerShell),
};
const source = document.getElementById("source"),
  mount = document.getElementById("enhanced-source"),
  toggle = document.getElementById("enhanced-toggle"),
  readOnly = new Compartment();
let view, previousPath;
let documentInfo,
  connected = false,
  revision = 0,
  syncTimer;
const ui = (id) => document.getElementById(id);
function lsp(action, extra = {}) {
  return window.network.platform(action, {
    project: documentInfo?.project?.id,
    file: documentInfo?.path,
    text: source.value,
    environment: ui("dev-target").value,
    ...extra,
  });
}
function message(error) {
  ui("lsp-status").textContent = String(error?.message || error).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    "",
  );
}
function disconnect() {
  clearTimeout(syncTimer);
  connected = false;
  revision++;
  ui("lsp-stop").hidden = ui("lsp-format").hidden = true;
  ui("lsp-status").textContent = ui("lsp-notes").textContent = "";
  window.network.platform("lspStop").catch(message);
}
async function sync() {
  if (!connected) return;
  const v = revision;
  try {
    const notes = await lsp("lspSync");
    if (v === revision)
      ui("lsp-notes").textContent = notes
        .map((n) => "Line " + n.line + " · " + n.message)
        .join("\n");
  } catch (e) {
    if (v === revision) message(e);
  }
}
ui("lsp-start").onclick = async () => {
  if (!documentInfo?.path) {
    message("Open a project file first.");
    return;
  }
  const v = ++revision;
  try {
    const server = await lsp("lspStart");
    if (v !== revision) return;
    connected = true;
    ui("lsp-status").textContent = "Connected to " + server;
    ui("lsp-stop").hidden = ui("lsp-format").hidden = false;
    await sync();
  } catch (e) {
    message(e);
  }
};
ui("lsp-stop").onclick = disconnect;
ui("lsp-format").onclick = async () => {
  if (!view) return;
  const editor = view,
    original = source.value;
  try {
    const edits = await lsp("lspFormat");
    if (view !== editor || source.value !== original)
      throw Error("Document changed while formatting.");
    const pos = (p) => editor.state.doc.line(p.line + 1).from + p.character;
    editor.dispatch({
      changes: (edits || [])
        .map((e) => ({
          from: pos(e.range.start),
          to: pos(e.range.end),
          insert: e.newText,
        }))
        .sort((a, b) => a.from - b.from),
    });
  } catch (e) {
    message(e);
  }
};
async function completions(ctx) {
  if (!connected) return null;
  const word = ctx.matchBefore(/[\w$]+/);
  if (!word && !ctx.explicit) return null;
  const line = ctx.state.doc.lineAt(ctx.pos);
  try {
    const results = await lsp("lspComplete", {
      position: { line: line.number - 1, character: ctx.pos - line.from },
    });
    return ctx.aborted
      ? null
      : { from: word?.from ?? ctx.pos, options: results };
  } catch {
    return null;
  }
}
toggle.checked = localStorage.getItem("enhanced-editor") !== "off";
function refresh(name) {
  const enabled = toggle.checked && Boolean(name);
  source.hidden = enabled;
  mount.hidden = !enabled;
  if (!enabled) {
    view?.destroy();
    view = null;
    previousPath = null;
    return;
  }
  if (
    view &&
    previousPath === name &&
    view.state.doc.toString() === source.value
  )
    return;
  view?.destroy();
  previousPath = name;
  const mode = languages[name.split(".").pop()?.toLowerCase()]?.() || [];
  const diagnostics = linter((editor) => {
    const issues = [];
    syntaxTree(editor.state).iterate({
      enter(node) {
        if (node.type.isError && issues.length < 40)
          issues.push({
            from: node.from,
            to: node.to,
            severity: "error",
            message: "Unexpected syntax",
          });
      },
    });
    return issues;
  });
  view = new EditorView({
    parent: mount,
    state: EditorState.create({
      doc: source.value,
      extensions: [
        basicSetup,
        mode,
        diagnostics,
        EditorState.languageData.of(() => [{ autocomplete: completions }]),
        EditorView.cspNonce.of("unsocial-editor-style"),
        readOnly.of(EditorState.readOnly.of(source.readOnly)),
        EditorView.contentAttributes.of({
          "aria-label": "Project file editor",
        }),
        keymap.of([
          indentWithTab,
          {
            key: "Mod-s",
            run() {
              document.getElementById("save-file").click();
              return true;
            },
          },
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            source.value = u.state.doc.toString();
            source.dispatchEvent(new Event("input"));
          }
        }),
      ],
    }),
  });
}
window.addEventListener("editor-document", (e) => {
  if (
    documentInfo &&
    (e.detail.path !== documentInfo.path ||
      e.detail.project?.id !== documentInfo.project?.id)
  )
    disconnect();
  documentInfo = e.detail;
  refresh(e.detail.path);
  clearTimeout(syncTimer);
  if (connected) syncTimer = setTimeout(sync, 350);
});
ui("dev-target").addEventListener("change", disconnect);
toggle.onchange = () => {
  localStorage.setItem("enhanced-editor", toggle.checked ? "on" : "off");
  const caption = document.getElementById("source-caption").textContent;
  refresh(caption === "JavaScript scratchpad" ? "" : caption);
};
new MutationObserver(() => {
  if (view)
    view.dispatch({
      effects: readOnly.reconfigure(EditorState.readOnly.of(source.readOnly)),
    });
}).observe(source, { attributes: true, attributeFilter: ["readonly"] });
