"use strict";
const fs = require("node:fs"),
  fsp = fs.promises,
  path = require("node:path"),
  { createHash, randomUUID } = require("node:crypto");
const { Readable, Transform } = require("node:stream"),
  { pipeline } = require("node:stream/promises");
const yauzl = require("yauzl"),
  tar = require("tar");
const platform = { win32: "windows", darwin: "darwin", linux: "linux" }[
  process.platform
];
const arch = { x64: "amd64", arm64: "arm64" }[process.arch];
const versionPattern = /^go1\.\d+(?:\.\d+)?$/;
function createManagedGo(base, fetcher = (...a) => fetch(...a)) {
  let releases = [],
    busy = false;
  const dir = path.join(base, "runtimes", "go"),
    bin = (v) =>
      path.join(
        dir,
        v,
        "go",
        "bin",
        process.platform === "win32" ? "go.exe" : "go",
      );
  async function versions() {
    const response = await fetcher("https://go.dev/dl/?mode=json", {
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw Error("Go release catalog unavailable.");
    releases = (await response.json())
      .filter((r) => r.stable && versionPattern.test(r.version))
      .flatMap((r) =>
        r.files.filter(
          (f) =>
            f.version === r.version &&
            f.os === platform &&
            f.arch === arch &&
            f.kind === "archive" &&
            f.filename ===
              r.version +
                "." +
                platform +
                "-" +
                arch +
                (platform === "windows" ? ".zip" : ".tar.gz") &&
            /^[a-f0-9]{64}$/.test(f.sha256) &&
            Number.isSafeInteger(f.size) &&
            f.size > 0,
        ),
      );
    return releases.map(({ version, size, sha256, filename }) => ({
      version,
      size,
      sha256,
      source: "https://dl.google.com/go/" + filename,
    }));
  }
  async function installed() {
    const entries = await fsp
      .readdir(dir, { withFileTypes: true })
      .catch((e) => {
        if (e.code === "ENOENT") return [];
        throw e;
      });
    const found = [];
    for (const e of entries)
      if (
        e.isDirectory() &&
        versionPattern.test(e.name) &&
        (await fsp.access(bin(e.name)).then(
          () => true,
          () => false,
        ))
      )
        found.push(e.name);
    return found.sort((a, b) =>
      b.localeCompare(a, undefined, { numeric: true }),
    );
  }
  function valid(entry) {
    return (
      entry.split("/")[0] === "go" &&
      !entry.includes("\\") &&
      !entry.includes(":") &&
      !entry.split("/").some((s) => s === ".." || s === ".")
    );
  }
  async function install(version, progress, signal) {
    if (busy) throw Error("A Go installation is in progress.");
    busy = true;
    let stage;
    try {
      if (!releases.length) await versions();
      const f = releases.find((x) => x.version === version);
      if (!f) throw Error("Select a release from the official catalog.");
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      if ((await installed()).includes(version)) return;
      const disk = await fsp.statfs(dir),
        partial = path.join(dir, f.filename + ".partial");
      if (disk.bavail * disk.bsize < f.size * 6)
        throw Error(
          "Insufficient free space to download and expand this compiler.",
        );
      let offset = (await fsp.stat(partial).catch(() => ({ size: 0 }))).size;
      if (offset > f.size) {
        await fsp.rm(partial);
        offset = 0;
      }
      if (offset < f.size) {
        const res = await fetcher("https://dl.google.com/go/" + f.filename, {
          redirect: "error",
          headers: offset ? { Range: "bytes=" + offset + "-" } : {},
          signal,
        });
        if (res.status === 200) offset = 0;
        else if (
          res.status !== 206 ||
          res.headers.get("content-range") !==
            "bytes " + offset + "-" + (f.size - 1) + "/" + f.size
        )
          throw Error(
            "Official archive download failed (HTTP " + res.status + ").",
          );
        let received = offset;
        await pipeline(
          Readable.fromWeb(res.body),
          new Transform({
            transform(bytes, _, cb) {
              received += bytes.length;
              progress("Downloading", received, f.size);
              cb(
                received > f.size
                  ? Error("Archive length exceeded published size.")
                  : null,
                bytes,
              );
            },
          }),
          fs.createWriteStream(partial, {
            flags: offset ? "a" : "w",
            mode: 0o600,
          }),
          { signal },
        );
        if (received !== f.size)
          throw Error("Download interrupted. Retry to resume.");
      }
      progress("Verifying SHA-256", f.size, f.size);
      const h = createHash("sha256");
      for await (const chunk of fs.createReadStream(partial, { signal }))
        h.update(chunk);
      if (h.digest("hex") !== f.sha256) {
        await fsp.rm(partial);
        throw Error("Go archive checksum mismatch.");
      }
      stage = await fsp.mkdtemp(path.join(dir, ".install-"));
      progress("Extracting", f.size, f.size);
      if (f.filename.endsWith(".zip")) {
        const zip = await yauzl.openPromise(partial, {
          lazyEntries: true,
          autoClose: false,
        });
        try {
          for await (const entry of zip.eachEntry()) {
            signal.throwIfAborted();
            if (!valid(entry.fileName)) throw Error("Invalid Go archive path.");
            const dst = path.join(stage, entry.fileName);
            if (entry.fileName.endsWith("/")) {
              await fsp.mkdir(dst, { recursive: true });
              continue;
            }
            await fsp.mkdir(path.dirname(dst), { recursive: true });
            await pipeline(
              await zip.openReadStreamPromise(entry),
              fs.createWriteStream(dst, { flags: "wx" }),
              { signal },
            );
          }
        } finally {
          zip.close();
        }
      } else
        await tar.x({
          cwd: stage,
          file: partial,
          strict: true,
          preserveOwner: false,
          filter: (name, e) =>
            valid(name) && ["File", "Directory"].includes(e.type),
        });
      signal.throwIfAborted();
      await fsp.access(
        path.join(stage, "go", "bin", path.basename(bin(version))),
      );
      await fsp.rename(stage, path.join(dir, version));
      stage = null;
      await fsp.rm(partial, { force: true });
      progress("Installed", f.size, f.size);
    } finally {
      busy = false;
      if (stage) await fsp.rm(stage, { recursive: true, force: true });
    }
  }
  async function remove(version) {
    if (busy || !(await installed()).includes(version))
      throw Error("Select an installed managed version.");
    const target = path.join(dir, version),
      tomb = path.join(dir, ".remove-" + randomUUID());
    await fsp.rename(target, tomb);
    await fsp.rm(tomb, { recursive: true, force: true });
  }
  async function program(version) {
    if (!(await installed()).includes(version))
      throw Error("Managed compiler is unavailable.");
    return bin(version);
  }
  return { versions, installed, install, remove, program };
}
module.exports = { createManagedGo };
