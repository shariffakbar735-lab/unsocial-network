"use strict";
const fs = require("node:fs"),
  path = require("node:path"),
  { createHash } = require("node:crypto");
const yauzl = require("yauzl");
const types = [
  ["PNG", "89504e470d0a1a0a", ["png"], "image/png"],
  ["JPEG", "ffd8ff", ["jpg", "jpeg"], "image/jpeg"],
  ["PDF", "255044462d", ["pdf"], "application/pdf"],
  [
    "ZIP",
    "504b0304",
    [
      "zip",
      "docx",
      "docm",
      "xlsx",
      "xlsm",
      "pptx",
      "pptm",
      "odt",
      "ods",
      "jar",
      "apk",
      "epub",
      "whl",
      "msix",
    ],
    "application/zip",
  ],
  [
    "Windows executable",
    "4d5a",
    ["exe", "dll", "sys", "scr", "com"],
    "application/vnd.microsoft.portable-executable",
  ],
  ["ELF binary", "7f454c46", ["so", "elf", "bin", "out"], "application/x-elf"],
  ["GIF", "47494638", ["gif"], "image/gif"],
  [
    "Office binary",
    "d0cf11e0a1b11ae1",
    ["doc", "xls", "ppt", "msi"],
    "application/x-ole-storage",
  ],
];
async function archives(zip, result, budget, depth, signal) {
  try {
    for await (const e of zip.eachEntry()) {
      signal?.throwIfAborted();
      if (--budget.entries < 0) {
        result.incomplete = true;
        return;
      }
      const n = e.fileName;
      result.entries++;
      if (e.generalPurposeBitFlag & 1) {
        result.flags.add("Archive contains encrypted entries.");
        continue;
      }
      if (/(?:^|\/)vbaProject\.bin$/i.test(n))
        result.flags.add("Office document contains macros.");
      if (/\.(?:exe|bat|cmd|ps1|scr|dll|hta|vbs|lnk)$/i.test(n))
        result.flags.add("Archive contains executable or script entries.");
      if (!/\.(?:zip|docx|xlsx|pptx|jar)$/i.test(n)) continue;
      if (depth >= 2 || e.uncompressedSize > budget.bytes) {
        result.incomplete = true;
        continue;
      }
      budget.bytes -= e.uncompressedSize;
      const chunks = [];
      let length = 0;
      for await (const chunk of await zip.openReadStreamPromise(e)) {
        length += chunk.length;
        if (length > e.uncompressedSize) throw Error("Entry size changed");
        chunks.push(chunk);
      }
      const nested = await yauzl.fromBufferPromise(Buffer.concat(chunks), {
        lazyEntries: true,
      });
      await archives(nested, result, budget, depth + 1, signal);
    }
  } finally {
    zip.close();
  }
}
async function contentInspection(file, name, signal, options = {}) {
  const hash = createHash("sha256");
  let prefix = Buffer.alloc(0);
  for await (const block of fs.createReadStream(file, { signal })) {
    hash.update(block);
    if (prefix.length < 65536)
      prefix = Buffer.concat([
        prefix,
        block.subarray(0, 65536 - prefix.length),
      ]);
  }
  const sha256 = hash.digest("hex"),
    hex = prefix.subarray(0, 8).toString("hex"),
    ext = path.extname(name).slice(1).toLowerCase();
  const type = types.find((t) => hex.startsWith(t[1])),
    flags = new Set(),
    text = prefix.toString("latin1");
  if (type && ext && !type[2].includes(ext))
    flags.add(
      "File signature (" + type[0] + ") differs from the filename extension.",
    );
  if (
    !type &&
    ["pdf", "docx", "xlsx", "pptx", "exe", "png", "jpg", "jpeg"].includes(ext)
  )
    flags.add("Expected file signature is missing.");
  const senderMime = (options.mime || "").split(";")[0].toLowerCase();
  if (
    type &&
    senderMime &&
    senderMime !== "application/octet-stream" &&
    senderMime !== type[3] &&
    !["ZIP", "Office binary"].includes(type[0])
  )
    flags.add("Sender-declared MIME type differs from the file signature.");
  if (
    type?.[0] === "PDF" &&
    /\/(?:JavaScript|JS|Launch|EmbeddedFile)\b/.test(text)
  )
    flags.add(
      "PDF contains a script, launch action or embedded-file indicator.",
    );
  if (
    /\.(?:ps1|js|vbs|sh|bat|cmd)$/i.test(name) &&
    /(?:FromBase64String|EncodedCommand|eval\s*\(\s*atob)/i.test(text)
  )
    flags.add("Script contains an encoded execution indicator.");
  let archive;
  if (type?.[0] === "ZIP") {
    const result = { entries: 0, incomplete: false, flags };
    try {
      await archives(
        await yauzl.openPromise(file, { lazyEntries: true, autoClose: false }),
        result,
        { entries: 4000, bytes: 8 * 1024 * 1024 },
        0,
        signal,
      );
    } catch {
      signal?.throwIfAborted();
      result.incomplete = true;
    }
    if (result.incomplete)
      flags.add(
        "Archive inspection was incomplete or reached a resource limit.",
      );
    archive = { entries: result.entries, incomplete: result.incomplete };
  }
  return {
    sha256,
    signature: type?.[0] || "Unrecognized",
    mime: type?.[3] || "",
    flags: [...flags],
    archive,
    knownMalicious: !!options.hashes?.includes(sha256),
  };
}
module.exports = { contentInspection };
