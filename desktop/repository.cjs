"use strict";
const fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { locate, execute } = require("./processes.cjs"),
  { githubSource } = require("./github-import.cjs");
function branchName(s) {
  if (
    typeof s !== "string" ||
    !/^[A-Za-z0-9][\w./-]{0,150}$/.test(s) ||
    s.includes("..") ||
    s.includes("//") ||
    s.endsWith("/") ||
    s.endsWith(".lock")
  )
    throw Error("Invalid branch name.");
  return s;
}
const apiURL = "https://api.github.com";
async function requestGitHub(route, token, options, fetcher) {
  const res = await fetcher(apiURL + route, {
    method: options.body ? "POST" : "GET",
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "Unsocial-Network",
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok)
    throw Error(
      "GitHub returned HTTP " + res.status + ". Check access and rate limits.",
    );
  return res.json();
}
function createRepository(settings, fetcher = (...args) => fetch(...args)) {
  const github = (route, token, options = {}) =>
    requestGitHub(route, token, options, fetcher);
  let pending;
  async function device(client) {
    if (typeof client !== "string" || !/^[\w.-]{8,80}$/.test(client))
      throw Error(
        "Enter the client ID of a GitHub OAuth app with device flow enabled.",
      );
    const response = await fetch("https://github.com/login/device/code", {
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams({ client_id: client, scope: "repo" }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    const out = await response.json();
    if (!response.ok || !out.user_code || !out.device_code)
      throw Error("GitHub could not start device authorization.");
    pending = {
      client,
      code: out.device_code,
      next: Date.now() + out.interval * 1000,
      interval: out.interval * 1000,
      expires: Date.now() + out.expires_in * 1000,
    };
    return { code: out.user_code, expires: pending.expires };
  }
  async function poll() {
    const p = pending;
    if (!p || Date.now() > p.expires) throw Error("Start authorization again.");
    if (Date.now() < p.next) return null;
    p.next = Date.now() + p.interval;
    const res = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams({
        client_id: p.client,
        device_code: p.code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    const answer = await res.json();
    if (p !== pending) throw Error("Authorization cancelled.");
    if (answer.error === "authorization_pending") return null;
    if (answer.error === "slow_down") {
      p.interval += 5000;
      p.next = Date.now() + p.interval;
      return null;
    }
    pending = null;
    if (!answer.access_token) throw Error("GitHub authorization ended.");
    const user = await github("/user", answer.access_token);
    return { token: answer.access_token, login: user.login };
  }
  async function browse(query, mine) {
    const token = settings().githubToken;
    if (mine && !token)
      throw Error("Connect GitHub to browse your repositories.");
    const result = mine
      ? await github("/user/repos?sort=updated&per_page=40", token)
      : (
          await github(
            "/search/repositories?per_page=25&q=" +
              encodeURIComponent(String(query).trim().slice(0, 160)),
            token,
          )
        ).items;
    return result.map((r) => ({
      name: r.full_name,
      description: r.description,
      private: r.private,
    }));
  }
  async function repoInfo(source, kind) {
    const { owner, repo } = githubSource(source);
    if (!["issues", "pulls", "readme"].includes(kind))
      throw Error("Invalid GitHub view.");
    const response = await github(
      "/repos/" + owner + "/" + repo + "/" + kind,
      settings().githubToken,
    );
    if (kind === "readme")
      return Buffer.from(response.content || "", "base64")
        .toString("utf8")
        .slice(0, 80000);
    return (
      response
        .slice(0, 30)
        .map((x) => "#" + x.number + " " + x.title)
        .join("\n") || "No open entries."
    );
  }
  async function collaboration(source, op, p) {
    const { owner, repo } = githubSource(source),
      token = settings().githubToken,
      base = "/repos/" + owner + "/" + repo;
    if (op === "patch") {
      if (
        !Number.isSafeInteger(p.number) ||
        p.number < 1 ||
        !Number.isSafeInteger(p.page) ||
        p.page < 1 ||
        p.page > 375
      )
        throw Error("Choose a pull request number and page.");
      const files = await github(
        base + "/pulls/" + p.number + "/files?per_page=8&page=" + p.page,
        token,
      );
      return (
        files
          .map(
            (f) =>
              f.filename +
              " · " +
              f.status +
              "\n" +
              (typeof f.patch === "string"
                ? f.patch.length > 8000
                  ? f.patch.slice(0, 8000) + "\n[excerpt ends]"
                  : f.patch
                : "[GitHub supplied no text diff]"),
          )
          .join("\n\n") || "No changed files on this page."
      );
    }
    if (
      !token ||
      typeof p.title !== "string" ||
      !p.title.trim() ||
      p.title.length > 200 ||
      typeof p.body !== "string" ||
      p.body.length > 10000
    )
      throw Error(
        "Connect GitHub and enter a title and description within the displayed limits.",
      );
    const body = { title: p.title.trim(), body: p.body };
    if (op === "pull") {
      body.head = branchName(p.head);
      body.base = branchName(p.base);
      if (body.head === body.base)
        throw Error("Choose different source and destination branches.");
    } else if (op !== "issue") throw Error("Unknown collaboration action.");
    const created = await github(
      base + (op === "pull" ? "/pulls" : "/issues"),
      token,
      { body },
    );
    return (
      (op === "pull" ? "Pull request" : "Issue") +
      " #" +
      created.number +
      " created in " +
      owner +
      "/" +
      repo +
      "."
    );
  }
  async function create(name, isPrivate) {
    if (
      !settings().githubToken ||
      typeof name !== "string" ||
      !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/.test(name)
    )
      throw Error("Connect GitHub and enter a repository name.");
    return (
      await github("/user/repos", settings().githubToken, {
        body: { name, private: isPrivate !== false },
      })
    ).full_name;
  }
  async function clone(source, parent) {
    const { owner, repo } = githubSource(source),
      dest = path.join(parent, repo),
      url = "https://github.com/" + owner + "/" + repo + ".git";
    const bin = await locate("git");
    if (!bin) throw Error("Install Git to clone a repository.");
    async function ensureAvailable() {
      try {
        await fs.lstat(dest);
      } catch (e) {
        if (e.code === "ENOENT") return;
        throw e;
      }
      throw Error("A folder with this repository name already exists.");
    }
    await ensureAvailable();
    const stage = await fs.mkdtemp(path.join(parent, ".unsocial-clone-"));
    const checkout = path.join(stage, "checkout"),
      empty = path.join(stage, "empty");
    try {
      await fs.mkdir(empty, { mode: 0o700 });
      const env = {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: os.devNull,
        GIT_CONFIG_COUNT: "0",
        GIT_ALLOW_PROTOCOL: "https",
        GIT_LFS_SKIP_SMUDGE: "1",
      };
      const token = settings().githubToken;
      if (token) {
        env.GIT_CONFIG_COUNT = "1";
        env.GIT_CONFIG_KEY_0 = "http." + url + ".extraheader";
        env.GIT_CONFIG_VALUE_0 =
          "Authorization: Basic " +
          Buffer.from("x-access-token:" + token).toString("base64");
      }
      await execute(
        bin,
        [
          "-c",
          "core.hooksPath=" + empty,
          "-c",
          "init.templateDir=" + empty,
          "-c",
          "http.followRedirects=false",
          "clone",
          "--no-recurse-submodules",
          "--",
          url,
          checkout,
        ],
        { env, timeout: 300000 },
      );
      await ensureAvailable();
      await fs.rename(checkout, dest);
      return dest;
    } finally {
      await fs.rm(stage, { recursive: true, force: true });
    }
  }
  async function local(root, op, p = {}) {
    const bin = await locate("git");
    if (!bin) throw Error("Install Git to use version control.");
    const env = {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_OPTIONAL_LOCKS: "0",
    };
    const base = [
      "-c",
      "core.hooksPath=" + os.devNull,
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.pager=cat",
      "-c",
      "submodule.recurse=false",
      "-C",
      root,
    ];
    const top = await execute(bin, [...base, "rev-parse", "--show-toplevel"], {
      env,
    });
    if ((await fs.realpath(top)) !== root)
      throw Error("Open the root of a Git working tree.");
    let args;
    switch (op) {
      case "status":
        args = ["status", "--short", "--branch"];
        break;
      case "diff":
        args = ["diff", "--no-ext-diff", "--no-textconv", "HEAD", "--"];
        break;
      case "branches":
        args = ["branch", "--list"];
        break;
      case "branch":
        args = ["switch", "-c", branchName(p.branch)];
        break;
      case "switch":
        args = ["switch", branchName(p.branch)];
        break;
      case "commit": {
        if (
          !Array.isArray(p.files) ||
          !p.files.length ||
          typeof p.message !== "string" ||
          !p.message.trim()
        )
          throw Error("Select specific files and enter a commit message.");
        const files = p.files.map((f) => {
          require("./project.cjs").partsOf(f);
          return f;
        });
        await execute(
          bin,
          [...base, "--literal-pathspecs", "add", "--", ...files],
          { env },
        );
        args = [
          "--literal-pathspecs",
          "commit",
          "-m",
          p.message.slice(0, 2000),
          "--",
          ...files,
        ];
        break;
      }
      case "pull":
      case "push": {
        const remote = await execute(
          bin,
          [
            ...base,
            "remote",
            "get-url",
            ...(op === "push" ? ["--push"] : []),
            "origin",
          ],
          { env },
        );
        githubSource(remote);
        args =
          op === "push"
            ? ["push", "origin", "HEAD"]
            : ["pull", "--ff-only", "--no-recurse-submodules", "origin"];
        break;
      }
      default:
        throw Error("Unsupported Git operation.");
    }
    return (
      (await execute(bin, [...base, ...args], { env, timeout: 120000 })) ||
      "Completed."
    );
  }
  return {
    browse,
    clone,
    local,
    repoInfo,
    collaboration,
    create,
    device,
    poll,
    cancel: () => {
      pending = null;
    },
  };
}
module.exports = { createRepository };
