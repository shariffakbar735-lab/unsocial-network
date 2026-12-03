"use strict";
// Run against a disposable Ollama instance on a CPU-only machine.
const assert = require("node:assert/strict");
const { createAI } = require("../desktop/local-ai.cjs");
async function verify() {
  const ai = createAI(
    { getGPUInfo: async () => ({ gpuDevice: [] }) },
    () => {},
  );
  const model = "qwen2.5-coder:0.5b";
  const before = await ai.inspect();
  assert.equal(before.runtime, true);
  assert.ok(before.models.find((m) => m.tag === model).fits);
  assert.equal(await ai.perform("pull", { model }), "Model installed.");
  assert.ok((await ai.inspect()).models.find((m) => m.tag === model).present);
  const reply = await ai.perform("chat", {
    model,
    prompt: "In JavaScript, what does console.log(2 + 2) print?",
  });
  assert.ok(reply.trim().length > 0);
  const proposal = await require("../desktop/coding-agent.cjs").generate({
    provider: "ollama",
    model,
    task: "Create a new text file named hello.txt containing Hello.",
    files: [],
    skills: [],
    signal: AbortSignal.timeout(180000),
  });
  assert.ok(
    proposal.files.some(
      (f) => f.path === "hello.txt" && /hello/i.test(f.content),
    ),
    "CPU model must propose the requested file. Received " +
      JSON.stringify(proposal).slice(0, 600),
  );
  const running = await (await fetch("http://127.0.0.1:11434/api/ps")).json();
  assert.equal(running.models.find((m) => m.name === model)?.size_vram, 0);
  console.log(
    "CPU-only pull and inference passed. Model response:",
    reply.slice(0, 300),
  );
}
verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
