const test = require("node:test");
const assert = require("node:assert/strict");
const { createAI, recommendations } = require("../desktop/local-ai.cjs");
const { publishedRelease, createUpdates } = require("../desktop/updates.cjs");
const GiB = 2 ** 30;
const model = "qwen2.5-coder:0.5b";
function release(tag) {
  return {
    tag_name: "v" + tag,
    assets: [
      {
        name: "Unsocial-Network-" + tag + "-Windows-x64-Setup.exe",
        state: "uploaded",
        size: 5,
      },
    ],
  };
}
test("recommendations account for free resources, low battery, CPU and verified GPU use", () => {
  const best = (free, disk, tags, device) =>
    recommendations(free * GiB, disk, tags, device).find((m) => m.recommended)
      ?.tag;
  assert.equal(best(1, 10 * GiB, []), undefined);
  assert.equal(best(4, null, []), undefined);
  assert.equal(best(3, 0, [model]), model);
  assert.equal(best(12, 10 * GiB, []), "qwen2.5-coder:1.5b");
  assert.equal(best(12, 10 * GiB, [], { battery: 12 }), model);
  assert.equal(
    best(12, 10 * GiB, [], { gpuMemory: 5 * GiB }),
    "qwen2.5-coder:7b",
  );
});
test("direct releases match the OS and compare semantic versions numerically", () => {
  const releases = [
    release("0.2.0"),
    release("0.10.0"),
    { ...release("0.11.0"), draft: true },
    release("1.0.0-rc"),
  ];
  assert.equal(publishedRelease(releases, "0.1.5", "win32"), "0.10.0");
  assert.equal(publishedRelease(releases, "0.10.0", "win32"), null);
  assert.equal(publishedRelease(releases, "0.1.5", "darwin"), null);
});
test("update notice opens only the eligible release; offline check stays retryable", async (t) => {
  if (
    process.platform === "win32" &&
    require("node:fs").existsSync(
      require("node:path").join(
        require("node:path").dirname(process.execPath),
        "store-updates.exe",
      ),
    )
  )
    return;
  const asset = {
    win32: "Windows-x64-Setup.exe",
    darwin: "macOS.pkg",
    linux: "Linux-x64.deb",
  }[process.platform];
  const entry = release("0.2.0");
  entry.assets[0].name = "Unsocial-Network-0.2.0-" + asset;
  const mock = t.mock.method(globalThis, "fetch", async () =>
    Response.json([entry]),
  );
  const opened = [];
  const build = () =>
    createUpdates(
      { getVersion: () => "0.1.5" },
      { openExternal: (target) => opened.push(target) },
    );
  const updates = build();
  await assert.rejects(updates.open());
  assert.equal((await updates.check(true)).status, "available");
  await updates.check(false);
  assert.equal(mock.mock.callCount(), 1);
  await updates.open();
  assert.deepEqual(opened, [
    "https://github.com/shariffakbar735-lab/unsocial-network/releases/tag/v0.2.0",
  ]);
  mock.mock.mockImplementation(async () => {
    throw Error("offline");
  });
  assert.equal((await build().check(true)).status, "unavailable");
});
test("local chat streams only the approved prompt to loopback and rejects truncated replies", async () => {
  const sent = [],
    received = [];
  let ndjson =
    '{"message":{"content":"Hello "}}\n{"message":{"content":"team"},"done":true}\n';
  const ai = createAI(
    {},
    (text) => received.push(text),
    async (url, options) => {
      assert.equal(new URL(url).origin, "http://127.0.0.1:11434");
      assert.equal(options.redirect, "error");
      if (url.endsWith("/tags"))
        return Response.json({ models: [{ name: model }] });
      assert.equal(new URL(url).pathname, "/api/chat");
      sent.push(JSON.parse(options.body));
      return new Response(ndjson);
    },
  );
  assert.equal(await ai.perform("chat", { model, prompt: "Hi" }), "Hello team");
  assert.equal(received.at(-1), "Hello team");
  assert.deepEqual(sent[0].messages[1], { role: "user", content: "Hi" });
  ndjson = '{"message":{"content":"partial"}}\n';
  await assert.rejects(
    ai.perform("chat", { model, prompt: "Hi" }),
    /disconnected/,
  );
  await assert.rejects(
    ai.perform("chat", { model: "cloud", prompt: "Hi" }),
    /listed/,
  );
});
test("an outstanding AI task can be cancelled and retried", async () => {
  let ready;
  const pending = new Promise((resolve) => {
    ready = resolve;
  });
  const ai = createAI(
    {},
    () => {},
    async (url, options) => {
      if (url.endsWith("/tags"))
        return Response.json({ models: [{ name: model }] });
      ready();
      return new Promise((_resolve, reject) =>
        options.signal.addEventListener(
          "abort",
          () => reject(Error("aborted")),
          { once: true },
        ),
      );
    },
  );
  const result = ai.perform("chat", { model, prompt: "Hi" });
  await pending;
  await assert.rejects(
    ai.perform("chat", { model, prompt: "Hi" }),
    /current AI task/,
  );
  ai.cancel();
  await assert.rejects(result, /Cancelled/);
  assert.equal(await ai.perform("pull", { model }), "Model already installed.");
});
