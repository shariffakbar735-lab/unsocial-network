"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { createPlatform } = require("../desktop/platform.cjs"),
  {
    imageFor,
    settingsFor,
    safeSource,
  } = require("../desktop/environments.cjs");
const { inspectFile } = require("../desktop/file-safety.cjs"),
  { createHash } = require("node:crypto"),
  { publicIPv4, readAlerts } = require("../desktop/diagnostics.cjs");
async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "unsocial-platform-"));
  t.after(() =>
    fs.rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    }),
  );
  return fs.realpath(dir);
}
test("GitHub collaboration confines credentials, paginates patches and validates branch selection before writes", async () => {
  const calls = [],
    git = require("../desktop/repository.cjs").createRepository(
      () => ({ githubToken: "fixture" }),
      async (url, options) => {
        const u = new URL(url);
        assert.equal(u.origin, "https://api.github.com");
        assert.equal(options.redirect, "error");
        assert.equal(options.headers.Authorization, "Bearer fixture");
        calls.push([
          u.pathname + u.search,
          options.method,
          options.body && JSON.parse(options.body),
        ]);
        return Response.json(
          options.method === "POST"
            ? { number: 12 }
            : [{ filename: "readme.md", status: "modified", patch: "+hello" }],
        );
      },
    );
  const repo = "example/project",
    draft = {
      title: "Review",
      body: "Description",
      head: "feature",
      base: "main",
    };
  assert.match(
    await git.collaboration(repo, "patch", { number: 1, page: 2 }),
    /\+hello/,
  );
  await assert.rejects(
    git.collaboration(repo, "pull", { ...draft, base: "feature" }),
    /different/,
  );
  assert.match(await git.collaboration(repo, "issue", draft), /#12/);
  assert.match(await git.collaboration(repo, "pull", draft), /#12/);
  assert.deepEqual(
    calls.map((c) => c.slice(0, 2)),
    [
      ["/repos/example/project/pulls/1/files?per_page=8&page=2", "GET"],
      ["/repos/example/project/issues", "POST"],
      ["/repos/example/project/pulls", "POST"],
    ],
  );
  assert.deepEqual(calls[2][2], draft);
});
test("a security scan releases the network worker while holding the verified download", async (t) => {
  const { Transfers } = require("../desktop/transfers.cjs"),
    dir = await temp(t);
  let release, started;
  const entered = new Promise((r) => (started = r)),
    gate = new Promise((r) => (release = r));
  const meta = {
    ID: "file",
    Name: "empty.txt",
    Size: 0,
    Hash: createHash("sha256").digest("hex"),
  };
  const queue = new Transfers({
    session: () => ({ Room: "a", conn: {} }),
    folder: () => dir,
    save() {},
    update() {},
    parallel: 1,
    inspect: async () => {
      started();
      await gate;
      return { av: { state: "unavailable" }, needsReview: true };
    },
  });
  t.after(async () => {
    release();
    await queue.shutdown();
  });
  queue.receive(meta, "a");
  await entered;
  let uploading;
  const next = new Promise((resolve) => (uploading = resolve));
  queue.upload = async () => uploading();
  queue.add({ kind: "upload", name: "other", room: "a", size: 0 });
  await Promise.race([
    next,
    require("node:timers/promises")
      .setTimeout(1500)
      .then(() => {
        throw Error("Scan blocked unrelated transfer");
      }),
  ]);
  release();
});
test("an imported URL list matches the exact canonical address offline", async (t) => {
  const root = await temp(t),
    file = path.join(root, "blocked.txt"),
    prefs = {};
  await fs.writeFile(file, "https://example.test/fixture\n");
  const sec = require("../desktop/security.cjs").createSecurity({
    dialog: { showOpenDialog: async () => ({ filePaths: [file] }) },
    window: () => null,
    settings: () => prefs,
    save() {},
  });
  assert.equal(await sec.dispatch("importURLs"), 1);
  assert.equal(
    (
      await sec.dispatch("link", {
        url: "https://EXAMPLE.test:443/fixture#position",
      })
    ).verdict,
    "Malicious",
  );
  assert.equal(
    (await sec.dispatch("link", { url: "https://example.test/another" }))
      .verdict,
    "Unable to verify",
  );
  assert.ok(!JSON.stringify(prefs.blockedURLs).includes("fixture"));
});
test("native runner compiles and executes Go and JavaScript offline, preserves files and requires host permission", async (t) => {
  const root = await temp(t),
    base = await temp(t);
  let allowed = false,
    sandbox = false;
  const p = createPlatform({
    base,
    current: () => ({ root, id: "test", sandbox }),
    authorize: async () => allowed,
  });
  t.after(() => p.shutdown());
  await fs.writeFile(path.join(root, "hello.js"), 'console.log("actual JS")\n');
  await fs.writeFile(
    path.join(root, "main.go"),
    'package main\nimport "fmt"\nfunc main(){fmt.Print("actual Go")}\n',
  );
  const run = (tool, file) =>
    p.dispatch("run", { project: "test", tool, file });
  await assert.rejects(run("node", "hello.js"), /Cancelled/);
  allowed = true;
  await run("node", "hello.js");
  assert.match(p.snapshot().task.output, /actual JS/);
  await run("go", "main.go");
  assert.match(p.snapshot().task.output, /actual Go/);
  sandbox = true;
  await assert.rejects(run("node", "hello.js"), /container/i);
  assert.deepEqual((await fs.readdir(root)).sort(), ["hello.js", "main.go"]);
  assert.ok((await p.dispatch("resources")).total > 0);
});
test("catalog scope, container limits, source exclusions and local-only credential destinations", async () => {
  assert.equal(
    imageFor("python", "3.13-slim"),
    "docker.io/library/python:3.13-slim",
  );
  assert.throws(() => imageFor("python", "unlisted"));
  assert.throws(() => settingsFor({ ram: 0 }));
  assert.equal(settingsFor({}).network, false);
  assert.throws(() => settingsFor({ port: 3000 }), /networking/);
  assert.throws(
    () => settingsFor({ port: "4000:80", network: true }),
    /TCP port/,
  );
  assert.equal(settingsFor({ port: "3000", network: true }).port, 3000);
  assert.equal(safeSource(".git/config", { type: "File" }), false);
  assert.equal(safeSource("key.pem", { type: "File" }), false);
  assert.equal(safeSource("src/file", { type: "SymbolicLink" }), false);
  assert.equal(publicIPv4("127.0.0.1"), false);
  assert.equal(publicIPv4("172.16.0.1"), false);
  assert.equal(publicIPv4("1.1.1.1"), true);
  await assert.rejects(
    readAlerts({
      type: "elastic",
      origin: "http://localhost",
      token: "fixture",
    }),
    /HTTPS/,
  );
  const rows = await readAlerts(
    { type: "elastic", origin: "https://example.invalid", token: "fixture" },
    async (url, opts) => {
      assert.equal(opts.redirect, "error");
      assert.equal(new URL(url).pathname, "/logs-*/_search");
      return Response.json({ hits: { hits: [] } });
    },
  );
  assert.match(rows, /hits/);
});
test("a harmless blocked-hash fixture is held even without an AV engine; PDF and archive indicators are surfaced", async (t) => {
  const root = await temp(t),
    file = path.join(root, "document.pdf"),
    bytes = Buffer.from("%PDF-1.7\n/JavaScript\n");
  await fs.writeFile(file, bytes);
  const scan = async () => ({
    state: "unavailable",
    message: "No test engine.",
  });
  const result = await inspectFile(file, "document.pdf", undefined, scan);
  assert.equal(result.verdict, "Scan incomplete");
  assert.match(result.flags.join(), /PDF/);
  const malicious = await inspectFile(file, "document.pdf", undefined, scan, {
    hashes: [createHash("sha256").update(bytes).digest("hex")],
  });
  assert.equal(malicious.verdict, "Malicious");
  assert.equal(malicious.av.state, "blocked");
  const zip = new (require("yazl").ZipFile)();
  zip.addBuffer(Buffer.from("fixture"), "word/vbaProject.bin");
  zip.end();
  const chunks = [];
  for await (const b of zip.outputStream) chunks.push(b);
  await fs.writeFile(file, Buffer.concat(chunks));
  const macro = await inspectFile(file, "report.docm", undefined, async () => ({
    state: "clear",
    message: "fixture",
  }));
  assert.match(macro.flags.join(), /macros/);
});
