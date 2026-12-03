"use strict";
const path = require("node:path");
const fs = require("node:fs/promises");
const { createWriteStream } = require("node:fs");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const yauzl = require("yauzl");
const { partsOf } = require("./project.cjs");

function githubSource(input, ref = "") {
  if (typeof input !== "string" || typeof ref !== "string")
    throw Error("Enter a public GitHub repository.");
  const match =
    /^(?:https:\/\/github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)\/?$/.exec(
      input.trim(),
    );
  if (!match)
    throw Error(
      "Use owner/repo or the GitHub repository’s main URL. Enter the branch separately.",
    );
  const repo = match[2].replace(/\.git$/i, "");
  partsOf(repo);
  if (ref.length > 255 || (ref && !/^[\w./-]+$/.test(ref)))
    throw Error("Invalid branch, tag or commit.");
  return { owner: match[1], repo, ref };
}
function limiter(limit) {
  let used = 0;
  return new Transform({
    transform(chunk, _encoding, cb) {
      used += chunk.length;
      cb(
        used > limit
          ? Error("Repository exceeds the download size limit.")
          : null,
        chunk,
      );
    },
  });
}
async function unpack(archive, dest) {
  const zip = await yauzl.openPromise(archive, {
    lazyEntries: true,
    strictFileNames: true,
  });
  let total = 0,
    count = 0,
    files = 0,
    skipped = 0,
    top;
  try {
    for await (const entry of zip.eachEntry()) {
      if (
        ++count > 20000 ||
        (total += entry.uncompressedSize) > 256 * 1024 * 1024
      )
        throw Error("Repository exceeds the extraction limit.");
      const [root, ...parts] = entry.fileName.replace(/\/$/, "").split("/");
      top ??= root;
      if (root !== top || !root)
        throw Error("Unexpected GitHub archive structure.");
      if (!parts.length) continue;
      const mode = entry.externalFileAttributes >>> 16,
        type = mode & 0o170000;
      if (
        (type && ![0o100000, 0o040000].includes(type)) ||
        parts.some((p) =>
          [".git", "node_modules", ".hg", ".svn", "__pycache__"].includes(
            p.toLowerCase(),
          ),
        )
      ) {
        skipped++;
        continue;
      }
      partsOf(parts.join("/"));
      const filename = path.join(dest, ...parts);
      if (entry.fileName.endsWith("/")) {
        await fs.mkdir(filename, { recursive: true });
        continue;
      }
      await fs.mkdir(path.dirname(filename), { recursive: true });
      await pipeline(
        await zip.openReadStreamPromise(entry),
        limiter(entry.uncompressedSize),
        createWriteStream(filename, {
          flags: "wx",
          mode: mode & 0o111 ? 0o755 : 0o644,
        }),
      );
      files++;
    }
    if (!files) throw Error("No usable files in this repository.");
    return { files, skipped };
  } finally {
    zip.close();
  }
}
function githubHeaders(token) {
  return {
    "User-Agent": "Unsocial-Network",
    Accept: "application/vnd.github+json",
    ...(token ? { Authorization: "Bearer " + token } : {}),
  };
}
async function account(token, fetcher = fetch) {
  if (typeof token !== "string" || !/^[a-zA-Z0-9_]{16,512}$/.test(token))
    throw Error("Enter a GitHub access token.");
  const response = await fetcher("https://api.github.com/user", {
    headers: githubHeaders(token),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw Error(
      "GitHub could not verify the token (HTTP " + response.status + ").",
    );
  const login = (await response.json()).login;
  if (typeof login !== "string" || !login || login.length > 100)
    throw Error("GitHub returned an invalid account.");
  return login;
}
async function importRepository(
  source,
  parent,
  { skill = false, signal, fetcher = fetch, token } = {},
) {
  const { owner, repo, ref } = source;
  const name = skill ? owner + "-" + repo : repo;
  const target = path.join(parent, name);
  async function requireNew() {
    if (
      await fs.lstat(target).then(
        () => true,
        (e) => {
          if (e.code === "ENOENT") return false;
          throw e;
        },
      )
    )
      throw Error(
        "A folder named " +
          name +
          " already exists. Choose another destination.",
      );
  }
  await requireNew();
  const stage = await fs.mkdtemp(path.join(parent, ".unsocial-import-"));
  try {
    const url =
      "https://api.github.com/repos/" +
      owner +
      "/" +
      repo +
      "/zipball" +
      (ref ? "/" + encodeURIComponent(ref) : "");
    const redirect = await fetcher(url, {
      redirect: "manual",
      signal,
      headers: githubHeaders(token),
    });
    if (![301, 302, 307, 308].includes(redirect.status))
      throw Error(
        "GitHub could not download that repository or ref (HTTP " +
          redirect.status +
          ").",
      );
    const archiveURL = new URL(redirect.headers.get("location"));
    if (archiveURL.origin !== "https://codeload.github.com")
      throw Error("Unexpected GitHub download host.");
    const response = await fetcher(archiveURL, { redirect: "error", signal });
    if (!response.ok || !response.body)
      throw Error("GitHub archive unavailable (HTTP " + response.status + ").");
    const archive = path.join(stage, "archive.zip"),
      tree = path.join(stage, "files");
    await pipeline(
      Readable.fromWeb(response.body),
      limiter(96 * 1024 * 1024),
      createWriteStream(archive, { flags: "wx" }),
      { signal },
    );
    await fs.mkdir(tree);
    const result = await unpack(archive, tree);
    signal?.throwIfAborted();
    await requireNew();
    await fs.rename(tree, target);
    return { ...result, root: target };
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}
module.exports = { githubSource, importRepository, unpack, account };
