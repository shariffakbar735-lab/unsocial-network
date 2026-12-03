"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises"),
  path = require("node:path"),
  os = require("node:os");
const { createHash } = require("node:crypto");
const { createEditor } = require("../desktop/editor.cjs");
const { inspectFile, imageStructure } = require("../desktop/file-safety.cjs");
const {
  inspectLink,
  reputation,
  captureSummary,
} = require("../desktop/security.cjs");
const { Transfers } = require("../desktop/transfers.cjs");
const {
  githubSource,
  importRepository,
} = require("../desktop/github-import.cjs");
const { generate } = require("../desktop/coding-agent.cjs");
const rootFor = async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "unsocial-studio-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
};
const fileHash = (data) => createHash("sha256").update(data).digest("hex");
test("sandbox, explicit agent context, reviewed edits, conflict detection and secret storage", async (t) => {
  const root = await rootFor(t),
    settings = {};
  let changes = [],
    sent;
  const editor = createEditor({
    settings: () => settings,
    save() {},
    secure: () => false,
    sandboxDir: root,
    fetcher: async (url, opts) => {
      assert.equal(url, "https://api.openai.com/v1/responses");
      assert.equal(opts.headers.Authorization, "Bearer dummy");
      assert.equal(opts.redirect, "error");
      sent = JSON.parse(opts.body);
      return Response.json({
        output: [
          {
            content: [
              {
                type: "output_text",
                text: JSON.stringify({ summary: "Updated", files: changes }),
              },
            ],
          },
        ],
      });
    },
  });
  const result = await editor.dispatch("sandbox", { id: null });
  assert.equal(result.project.sandbox, true);
  const call = (op, args) =>
    editor.dispatch(op, { id: result.project.id, ...args });
  await call("key", { provider: "openai", value: "dummy" });
  assert.doesNotMatch(JSON.stringify(await call("state")), /dummy/);
  const doc = await call("read", { path: "index.html" });
  await assert.rejects(call("read", { path: "../outside" }));
  await assert.rejects(call("runTask", { key: "deps" }), /sandbox/);
  const ask = () =>
    call("generate", {
      provider: "openai",
      model: "fixture",
      task: "Edit page",
      files: ["index.html"],
      skills: [],
    });
  changes = [
    { path: "index.html", content: "v2" },
    { path: "nested/about.html", content: "About" },
  ];
  const plan = await ask();
  assert.equal(sent.store, false);
  assert.deepEqual(JSON.parse(sent.input).files, [
    { path: "index.html", content: doc.text },
  ]);
  await call("save", {
    path: "index.html",
    revision: doc.revision,
    text: "human edit",
  });
  await assert.rejects(
    call("apply", { token: plan.files[0].token }),
    /changed/,
  );
  await call("apply", { token: plan.files[1].token });
  assert.equal(
    (await call("read", { path: "nested/about.html" })).text,
    "About",
  );
  changes = [{ path: "style.css", content: "" }];
  await assert.rejects(ask(), /Attach/);
  await call("key", { provider: "openai", value: "" });
  assert.equal(settings.providerKeys.openai, undefined);
});
test("Anthropic and loopback Ollama return proposals", async () => {
  for (const provider of ["anthropic", "ollama"]) {
    const proposal = {
      summary: "Created a page",
      files: [{ path: "index.html", content: "hello" }],
    };
    const result = await generate(
      {
        provider,
        model: provider === "ollama" ? "qwen2.5-coder:0.5b" : "fixture",
        key: "fixture",
        task: "Make a page",
        files: [],
        skills: [],
        signal: new AbortController().signal,
      },
      async (url, opts) => {
        if (provider === "anthropic") {
          assert.equal(opts.headers["x-api-key"], "fixture");
          return Response.json({
            content: [
              { type: "tool_use", name: "propose_files", input: proposal },
            ],
          });
        }
        assert.equal(new URL(url).hostname, "127.0.0.1");
        assert.equal(opts.headers.Authorization, undefined);
        return Response.json({
          message: { content: JSON.stringify(proposal) },
        });
      },
    );
    assert.deepEqual(result, proposal);
  }
});
test("GitHub account token goes only to the API and skill files stay available offline", async (t) => {
  const root = await rootFor(t),
    zip = new (require("yazl").ZipFile)(),
    buffers = [];
  zip.addBuffer(Buffer.from("# Demo"), "project-123/skills/demo/SKILL.md");
  zip.end();
  for await (const b of zip.outputStream) buffers.push(b);
  const result = await importRepository(githubSource("owner/project"), root, {
    skill: true,
    token: "dummy",
    signal: new AbortController().signal,
    fetcher: async (url, opts) => {
      if (new URL(url).host === "api.github.com") {
        assert.equal(opts.headers.Authorization, "Bearer dummy");
        return new Response(null, {
          status: 302,
          headers: {
            location: "https://codeload.github.com/owner/project/zip/123",
          },
        });
      }
      assert.equal(opts.headers, undefined);
      return new Response(Buffer.concat(buffers));
    },
  });
  assert.equal(
    await fs.readFile(path.join(result.root, "skills/demo/SKILL.md"), "utf8"),
    "# Demo",
  );
  await assert.rejects(
    importRepository(githubSource("owner/project"), root, { skill: true }),
    /already exists/,
  );
});
test("image checks flag appended content and disguised images; a clear antivirus alone does not release them", async (t) => {
  const root = await rootFor(t),
    file = path.join(root, "image.part");
  const structured = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  assert.equal(imageStructure(structured, "photo.png").attention, false);
  await fs.writeFile(file, Buffer.concat([structured, Buffer.from("extra")]));
  const report = await inspectFile(file, "photo.png", undefined, async () => ({
    state: "clear",
    message: "fixture scan",
  }));
  assert.equal(report.needsReview, true);
  assert.match(report.image.notes.join(), /Extra data/);
  assert.equal(
    imageStructure(Buffer.from("text"), "photo.jpg").attention,
    true,
  );
});
test("download review persists, blocks detections, and verifies bytes on manual release", async (t) => {
  const root = await rootFor(t),
    data = Buffer.from("harmless fixture");
  const job = {
    id: "fixture",
    room: "r",
    kind: "download",
    part: path.join(root, ".file.part"),
    dir: root,
    name: "file.txt",
    hash: fileHash(data),
    size: data.length,
    status: "held",
    safety: { av: { state: "blocked" }, needsReview: true },
  };
  await fs.writeFile(job.part, data);
  const queue = new Transfers({
    jobs: [job],
    save() {},
    update() {},
    session: () => null,
    inspect: async () => ({ av: { state: "unavailable" }, needsReview: true }),
  });
  assert.equal(job.status, "held");
  await assert.rejects(queue.action(job.id, "release"), /cannot be released/);
  await assert.rejects(queue.action(job.id, "rescan"), /previous block/);
  assert.equal(job.safety.av.state, "blocked");
  job.safety = { av: { state: "unavailable" }, needsReview: true };
  await fs.writeFile(job.part, "changed");
  await assert.rejects(queue.action(job.id, "release"), /changed/);
  await fs.writeFile(job.part, data);
  await queue.action(job.id, "release");
  assert.equal(job.status, "complete");
  assert.deepEqual(await fs.readFile(job.output), data);
});
test("link checks isolate hostname disclosure; malformed capture files are rejected", async () => {
  assert.ok(inspectLink("http://user@example.com:8080/path").flags.length >= 3);
  assert.equal(inspectLink("https://127.0.0.1/token").publicDomain, false);
  const report = await reputation(
    "https://example.org/private?invite=secret",
    "test-key",
    async (url) => {
      assert.equal(
        url,
        "https://www.virustotal.com/api/v3/domains/example.org",
      );
      return new Response(null, { status: 404 });
    },
  );
  assert.match(report, /no report/);
  const pcap = Buffer.alloc(24 + 16 + 3);
  pcap.writeUInt32LE(0xa1b2c3d4);
  pcap.writeUInt32LE(3, 32);
  assert.match(captureSummary(pcap), /1 captured packets · 3/);
  assert.throws(() => captureSummary(pcap.subarray(0, 42)), /length/);
});
