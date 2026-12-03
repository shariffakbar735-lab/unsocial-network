"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { TextDecoder } = require("node:util");
const textLimit = 1024 * 1024;
const skipped = new Set([".git", ".hg", ".svn", "node_modules", "__pycache__"]);

function partsOf(relative) {
  if (typeof relative !== "string" || !relative || relative.length > 2048)
    throw Error("Enter a project-relative file name.");
  const parts = relative.split("/");
  for (const part of parts) {
    if (
      !part ||
      part === "." ||
      part === ".." ||
      part.length > 255 ||
      /[\\:<>|"?*\x00-\x1f]/.test(part) ||
      /[. ]$/.test(part) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) ||
      skipped.has(part.toLowerCase())
    )
      throw Error("Unsupported project path.");
  }
  return parts;
}
async function location(root, relative, parents = false) {
  const parts = partsOf(relative);
  if ((await fs.realpath(root)) !== root)
    throw Error("The project folder moved. Open it again.");
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const info = await fs.lstat(current).catch((e) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    if (info?.isSymbolicLink())
      throw Error("Linked files are outside the editor.");
    if (i < parts.length - 1) {
      if (!info && parents) await fs.mkdir(current);
      else if (!info?.isDirectory())
        throw Error("Project subfolder does not exist.");
    }
  }
  return current;
}
async function readBytes(root, name, limit) {
  const filename = await location(root, name);
  if (!(await fs.lstat(filename)).isFile())
    throw Error("Choose a regular project file.");
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = require("node:fs").constants;
  const handle = await fs.open(
    filename,
    O_RDONLY | (O_NOFOLLOW || 0) | (O_NONBLOCK || 0),
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit)
      throw Error(
        "This file exceeds the editor limit or is not a regular file.",
      );
    const buffer = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size)
      throw Error("File changed while reading. Reopen it.");
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function readText(root, name) {
  const bytes = await readBytes(root, name, textLimit);
  if (bytes.includes(0)) throw Error("Choose a UTF-8 text file to edit.");
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw Error("Choose a UTF-8 text file to edit.");
  }
  return { path: name, text, revision: digest(bytes) };
}
async function list(root, folder = "") {
  const dir = folder ? await location(root, folder) : root;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries
    .filter(
      (e) =>
        (e.isDirectory() || e.isFile()) && !skipped.has(e.name.toLowerCase()),
    )
    .map((e) => ({
      name: e.name,
      path: folder ? folder + "/" + e.name : e.name,
      directory: e.isDirectory(),
    }))
    .sort(
      (a, b) =>
        Number(b.directory) - Number(a.directory) ||
        a.name.localeCompare(b.name),
    );
}
async function writeText(root, name, text, revision) {
  if (typeof text !== "string" || Buffer.byteLength(text) > textLimit)
    throw Error("Text files must fit within 1 MiB.");
  const filename = await location(root, name, true);
  const stat = await fs.lstat(filename).catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  if (stat) {
    if (!revision) throw Error("File already exists. Open it before editing.");
    const previous = await readText(root, name);
    if (previous.revision !== revision)
      throw Error("The file changed on disk. Reopen it before applying edits.");
    if (previous.text.includes("\r\n") && !/(?<!\r)\n/.test(previous.text))
      text = text.replace(/\r?\n/g, "\r\n");
  } else if (revision !== null)
    throw Error("The file was removed. Reopen the project.");
  const temp = path.join(
    path.dirname(filename),
    ".unsocial-edit-" + randomUUID(),
  );
  try {
    await fs.writeFile(temp, text, { flag: "wx", mode: stat?.mode ?? 0o644 });
    if (stat) {
      if ((await readText(root, name)).revision !== revision)
        throw Error("The file changed on disk.");
      await fs.rename(temp, filename);
    } else await fs.link(temp, filename);
  } finally {
    await fs.rm(temp, { force: true });
  }
  return { path: name, text, revision: digest(Buffer.from(text)) };
}
module.exports = { partsOf, location, readBytes, readText, writeText, list };
