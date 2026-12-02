"use strict";
const path = require("node:path");
const fs = require("node:fs");
const { promisify } = require("node:util");
const { execFile } = require("node:child_process");
const exec = promisify(execFile);
const repo = "shariffakbar735-lab/unsocial-network";
const releasesAPI =
  "https://api.github.com/repositories/1469742560/releases?per_page=30";
const storeURL = "ms-windows-store://pdp/?ProductId=9NGVFL0F1VKL";
function newer(a, b) {
  for (let i = 0; i < 3; i++) {
    const difference = Number(a.split(".")[i]) - Number(b.split(".")[i]);
    if (difference) return difference > 0;
  }
  return false;
}
function publishedRelease(releases, current, platform) {
  const suffix = {
    win32: "Windows-x64-Setup.exe",
    darwin: "macOS.pkg",
    linux: "Linux-x64.deb",
  }[platform];
  let version = current;
  for (const release of releases) {
    if (release.draft || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)) continue;
    const candidate = release.tag_name.slice(1);
    const filename = "Unsocial-Network-" + candidate + "-" + suffix;
    if (
      newer(candidate, version) &&
      release.assets?.some(
        (a) => a.name === filename && a.state === "uploaded" && a.size > 0,
      )
    )
      version = candidate;
  }
  return version === current ? null : version;
}
function createUpdates(app, shell, handle) {
  const helper = path.join(path.dirname(process.execPath), "store-updates.exe");
  const packageRoot = path.dirname(path.dirname(process.execPath));
  const store =
    process.platform === "win32" &&
    app.isPackaged &&
    fs.existsSync(path.join(packageRoot, "AppxManifest.xml")) &&
    fs.existsSync(path.join(packageRoot, "AppxBlockMap.xml"));
  let result,
    checkedAt = 0,
    pending;
  async function check(manual) {
    if (pending) return pending;
    if (!manual && result && Date.now() - checkedAt < 300000) return result;
    pending = (async () => {
      const channel = store ? "Microsoft Store" : "GitHub Releases";
      try {
        let target = null,
          version = null;
        if (store) {
          const { stdout } = await exec(helper, [handle()], {
            windowsHide: true,
            timeout: 35000,
          });
          const answer = stdout.trim();
          if (!["available", "current"].includes(answer))
            throw Error("Unrecognized Store response.");
          if (answer === "available") target = storeURL;
        } else {
          const res = await fetch(releasesAPI, {
            signal: AbortSignal.timeout(9000),
            redirect: "error",
            headers: { Accept: "application/vnd.github+json" },
          });
          if (!res.ok) throw Error("GitHub is unavailable.");
          version = publishedRelease(
            await res.json(),
            app.getVersion(),
            process.platform,
          );
          if (version)
            target = "https://github.com/" + repo + "/releases/tag/v" + version;
        }
        result = {
          status: target ? "available" : "current",
          channel,
          version,
          target,
        };
      } catch {
        result = { status: "unavailable", channel };
      }
      checkedAt = Date.now();
      return result;
    })().finally(() => {
      pending = null;
    });
    return pending;
  }
  async function open() {
    if (result?.status !== "available")
      throw Error("Check for an available update first.");
    await shell.openExternal(result.target);
  }
  return { check, open };
}
module.exports = { createUpdates, publishedRelease };
