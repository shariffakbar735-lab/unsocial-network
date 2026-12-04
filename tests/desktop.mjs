import { _electron as electron } from "playwright-core";
import { createRequire } from "node:module";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const exe = process.env.UNSOCIAL_TEST_EXECUTABLE || require("electron");
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "unsocial-ui-")),
  screens = path.resolve("artifacts");
await fs.mkdir(screens, { recursive: true });
const apps = [],
  errors = [];
async function launch(name) {
  const started = performance.now();
  const profile = path.join(tmp, name);
  const args = process.env.UNSOCIAL_TEST_EXECUTABLE ? [] : [path.resolve(".")];
  const env = {
    ...process.env,
    UNSOCIAL_PROFILE: profile,
    UNSOCIAL_ADVERTISE: "127.0.0.1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    executablePath: exe,
    chromiumSandbox: true,
    args: [
      ...args,
      "--user-data-dir=" + profile,
      ...(process.env.UNSOCIAL_TEST_HEADLESS ? ["--headless"] : []),
    ],
    env,
    timeout: 45000,
  });
  apps.push(app);
  const w = await app.firstWindow();
  w.setDefaultTimeout(20000);
  w.on("pageerror", (e) => errors.push(e.message));
  await w.getByRole("heading", { name: "Home", exact: true }).waitFor();
  if (name === "host")
    console.log(
      "Home visible in " +
        Math.round(performance.now() - started) +
        " ms; main process RSS " +
        Math.round(
          (await app.evaluate(() => process.memoryUsage().rss)) / 1048576,
        ) +
        " MiB",
    );
  await w.locator("[data-nav=rooms]").click();
  await w.getByRole("heading", { name: "Room directory" }).waitFor();
  return { app, w };
}
async function openSavedRoom(w, name) {
  await w
    .locator("#recents .row")
    .filter({ has: w.getByText(name, { exact: true }) })
    .getByRole("button", { name: "Open room" })
    .click();
  await w.getByRole("heading", { name, exact: true }).waitFor();
}
try {
  const h = await launch("host");
  await h.w.locator("[data-nav=tools]").click();
  await h.w.locator("#tool-query").fill("Go");
  await h.w.locator("#catalog-item").selectOption("go");
  await h.w.getByRole("button", { name: "Check native Go releases" }).waitFor();
  await h.w.locator("[data-nav=code]").click();
  await h.app.evaluate(
    ({ dialog }, folder) => {
      const original = dialog.showSaveDialog;
      dialog.showSaveDialog = async () => {
        dialog.showSaveDialog = original;
        return { canceled: false, filePath: folder };
      };
    },
    path.join(tmp, "editor-project"),
  );
  await h.w.locator("#project-template").selectOption("node");
  await h.w.locator("#new-project").click();
  await h.w
    .locator("#project-tree")
    .getByRole("button", { name: "main.js" })
    .click();
  const cm = h.w.locator("#enhanced-source .cm-content");
  await cm.fill('console.log("saved from the editor")');
  await h.w.locator("#save-file").click();
  await h.w.locator("#studio-status").getByText("Saved main.js").waitFor();
  assert.match(
    await fs.readFile(path.join(tmp, "editor-project", "main.js"), "utf8"),
    /saved from the editor/,
  );
  await h.app.evaluate(({ dialog }) => {
    const original = dialog.showMessageBox;
    dialog.showMessageBox = async () => {
      dialog.showMessageBox = original;
      return { response: 1 };
    };
  });
  await h.w.getByText("Terminals", { exact: true }).click();
  await h.w.getByText("Terminal profile settings", { exact: true }).click();
  await fs.mkdir(path.join(tmp, "editor-project", "work"));
  await h.w.locator("#term-directory").fill("work");
  await h.w.locator("#term-profile-name").fill("Project shell");
  await h.w
    .locator("#term-shell")
    .selectOption(process.platform === "win32" ? "cmd" : "sh");
  await h.w.locator("#term-save-profile").click();
  await h.w.locator("#term-directory").fill("");
  await h.w.locator("#term-profiles").selectOption("");
  await h.w.locator("#term-profiles").selectOption("Project shell");
  assert.equal(await h.w.locator("#term-directory").inputValue(), "work");
  await h.w
    .locator("#term-vars")
    .fill("UNSOCIAL_TERM_TEST=UNSOCIAL_TERMINAL_OK");
  await h.w.locator("#term-start").click();
  const terminal = h.w.locator("#term-sessions .terminal-session");
  await terminal
    .getByLabel("Terminal command")
    .fill(
      process.platform === "win32"
        ? "echo %UNSOCIAL_TERM_TEST%"
        : 'echo "$UNSOCIAL_TERM_TEST"',
    );
  await terminal.getByRole("button", { name: "Send" }).click();
  await terminal
    .locator("pre")
    .filter({ hasText: "UNSOCIAL_TERMINAL_OK" })
    .waitFor();
  await h.w.locator("#term-theme").selectOption("Amber");
  assert.equal(await terminal.getAttribute("data-theme"), "Amber");
  await terminal.getByRole("button", { name: "Close", exact: true }).click();
  await h.w
    .locator("#file-tabs")
    .getByRole("button", { name: "Scratchpad" })
    .click();
  await h.w.locator("#enhanced-toggle").uncheck();
  await h.w.locator("#compile-code").click();
  await h.w
    .locator("#code-status")
    .getByText("Compiled successfully.")
    .waitFor();
  await h.w.locator("#debug-code").click();
  await h.w.locator("#code-status").getByText("Paused before line 2").waitFor();
  await h.w.locator("#step-code").click();
  await h.w.locator("#code-status").getByText("Paused before line 3").waitFor();
  assert.match(await h.w.locator("#code-vars").innerText(), /count = 2/);
  await h.w.locator("#resume-code").click();
  await h.w.locator("#code-status").getByText("Finished.").waitFor();
  assert.equal((await h.w.locator("#code-output").innerText()).trim(), "2");
  await h.w.locator("#source").fill("const value = ;");
  await h.w.locator("#compile-code").click();
  await h.w.locator("#explain-code").click();
  await h.w.locator("#hardware-panel summary").click();
  await h.w
    .locator("#hardware-specs")
    .getByText("Processor", { exact: true })
    .waitFor();
  assert.match(await h.w.locator("#ai-prompt").inputValue(), /SyntaxError/);
  assert.equal(await h.w.locator("#model-choice option").count(), 3);
  await h.w.locator("[data-nav=code]").click();
  await h.w.locator("#source").fill("while (true) {}");
  await h.w.locator("#run-code").click();
  await h.w.locator("#stop-code").click();
  await h.w.locator("#code-status").getByText("Stopped.").waitFor();
  await h.w.locator("#new-sandbox").click();
  await h.w.locator("#source-caption").getByText("index.html").waitFor();
  const previewPromise = h.app.waitForEvent("window");
  await h.w.locator("#preview-project").click();
  const preview = await previewPromise;
  await preview.getByRole("heading", { name: "Hello, world!" }).waitFor();
  assert.equal(
    await preview.evaluate(() => typeof window.network),
    "undefined",
  );
  await preview.close();
  await h.w
    .locator("#project-tree")
    .getByRole("button", { name: "style.css" })
    .click();
  await h.w.locator("#source").fill("body { color: teal; }");
  await h.w
    .locator("#file-tabs")
    .getByRole("button", { name: "index.html" })
    .click();
  await h.w
    .locator("#file-tabs")
    .getByRole("button", { name: /style.css/ })
    .click();
  assert.equal(
    await h.w.locator("#source").inputValue(),
    "body { color: teal; }",
  );
  await h.w.locator("#save-file").click();
  await h.w.locator("#studio-status").getByText("Saved style.css").waitFor();
  await h.app.evaluate(() => {
    const original = globalThis.fetch;
    globalThis.fetch = (url, ...args) =>
      String(url) === "https://api.openai.com/v1/responses"
        ? Promise.resolve(
            Response.json({
              output: [
                {
                  content: [
                    {
                      type: "output_text",
                      text: JSON.stringify({
                        summary: "Added a page.",
                        files: [
                          { path: "about.html", content: "<h1>About</h1>" },
                        ],
                      }),
                    },
                  ],
                },
              ],
            }),
          )
        : original(url, ...args);
    globalThis.restoreAgentTest = () => {
      globalThis.fetch = original;
    };
  });
  await h.w.locator("#agent-provider").selectOption("openai");
  await h.w.locator("#agent-key").fill("fixture-for-local-test");
  await h.w.locator("#key-save").click();
  await h.w
    .locator("#key-status")
    .getByText(/Key configured/)
    .waitFor();
  await h.w.locator("#ai-prompt").fill("Add an about page.");
  await h.w.locator("#agent-generate").click();
  await h.w
    .locator("#agent-review")
    .getByRole("button", { name: "Apply to project" })
    .click();
  await h.w.locator("#source-caption").getByText("about.html").waitFor();
  assert.equal(await h.w.locator("#source").inputValue(), "<h1>About</h1>");
  await h.w.locator("#key-remove").click();
  await h.app.evaluate(() => globalThis.restoreAgentTest());
  await h.w.locator("[data-nav=security]").click();
  await h.w.locator("#inspect-url").fill("http://example.org/team");
  await h.w.locator("#check-link").click();
  await h.w
    .locator("#link-result")
    .getByText(/unencrypted HTTP/)
    .waitFor();
  const report = path.join(tmp, "alerts.json");
  await fs.writeFile(
    report,
    JSON.stringify([
      { rule: { description: "Login review" }, agent: { name: "desktop" } },
    ]),
  );
  await h.app.evaluate(({ dialog }, file) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [file] };
    };
  }, report);
  await h.w.locator("#open-report").click();
  await h.w
    .locator("#report-results")
    .getByText(/Login review/)
    .waitFor();
  await h.w.locator("#report-filter").fill("no matches");
  await h.w
    .locator("#report-name")
    .getByText(/0 matching rows/)
    .waitFor();
  let g = await launch("guest");
  await h.w.locator("[data-nav=rooms]").click();
  await h.w.locator("[data-nav=ethernet]").click();
  await h.w.getByRole("heading", { name: "Wired adapters" }).waitFor();
  await h.w.waitForFunction(
    () =>
      !document
        .getElementById("wired-ports")
        .textContent.includes("Checking wired adapters"),
  );
  const wire = await h.w.evaluate(
    async () =>
      (await window.network.state()).ethernet?.flatMap((p) => p.addresses)[0],
  );
  await h.w.locator("[data-nav=settings]").click();
  const storeBuild = await h.app.evaluate(({ app, shell }) => {
    const path = process.getBuiltinModule("node:path");
    if (
      app.isPackaged &&
      process.platform === "win32" &&
      process
        .getBuiltinModule("node:fs")
        .existsSync(
          path.join(path.dirname(process.execPath), "store-updates.exe"),
        )
    )
      return true;
    const fetchRelease = globalThis.fetch,
      open = shell.openExternal;
    const suffix = {
      win32: "Windows-x64-Setup.exe",
      linux: "Linux-x64.deb",
      darwin: "macOS.pkg",
    }[process.platform];
    globalThis.fetch = (url, ...args) =>
      String(url).startsWith(
        "https://api.github.com/repositories/1469742560/releases",
      )
        ? Promise.resolve(
            Response.json([
              {
                tag_name: "v91.2.3",
                assets: [
                  {
                    name: "Unsocial-Network-91.2.3-" + suffix,
                    state: "uploaded",
                    size: 100,
                  },
                ],
              },
            ]),
          )
        : fetchRelease(url, ...args);
    shell.openExternal = async (target) => {
      globalThis.testReleaseURL = target;
    };
    globalThis.restoreUpdateTest = () => {
      globalThis.fetch = fetchRelease;
      shell.openExternal = open;
    };
    return false;
  });
  await h.w.locator("#check-updates").click({ timeout: 50000 });
  if (storeBuild) {
    await h.w
      .locator("#update-status")
      .getByText(/Microsoft Store/)
      .waitFor({ timeout: 50000 });
  } else {
    await h.w
      .locator("#update-banner")
      .getByText(/91\.2\.3/)
      .waitFor();
    await h.w.locator("#open-update").click();
    assert.match(
      await h.app.evaluate(() => globalThis.testReleaseURL),
      /\/releases\/tag\/v91\.2\.3$/,
    );
    await h.app.evaluate(() => globalThis.restoreUpdateTest());
    await h.w.locator("#check-updates").click();
  }
  const themes = await h.w
    .locator("#theme option")
    .evaluateAll((options) => options.map((o) => o.value));
  assert.equal(themes.length, 8);
  for (const theme of themes) {
    await h.w.locator("#theme").selectOption(theme);
    assert.equal(await h.w.locator("html").getAttribute("data-theme"), theme);
  }
  await h.w.locator("#host-start").click();
  await h.w.locator("#host-stop").waitFor();
  await h.w.locator("#host-stop").click();
  await h.w.locator("#submit").click();
  await h.w.locator("#host-start").waitFor();
  await h.w.locator("[data-nav=rooms]").click();
  await h.w.screenshot({ path: path.join(screens, "directory.png") });
  if (wire) {
    await h.w.locator("[data-nav=ethernet]").click();
    await h.w
      .getByRole("button", { name: "Create wired room" })
      .first()
      .click();
  } else await h.w.getByRole("button", { name: "Create room" }).click();
  await h.w.getByLabel("Room name").fill("Night shift");
  await h.w.getByLabel("Your display name").fill("Ada");
  await h.w.locator("#submit").click();
  await h.w
    .locator("#status")
    .getByText("Connected", { exact: true })
    .waitFor();
  await h.app.evaluate(({ clipboard }) => {
    clipboard.writeText = (v) => {
      globalThis.testInvitation = v;
    };
  });
  await h.w.locator("#copy").click();
  const invite = await h.app.evaluate(() => globalThis.testInvitation);
  assert.ok(invite.startsWith("unsocial://"));
  if (wire) {
    assert.equal(
      new URL(
        JSON.parse(
          Buffer.from(invite.slice("unsocial://join/".length), "base64url"),
        ).origin,
      ).hostname,
      wire,
    );
    await g.w.locator("[data-nav=ethernet]").click();
    await g.w.getByRole("button", { name: "Join wired room" }).first().click();
  } else await g.w.getByRole("button", { name: "Join room" }).click();
  await g.w.getByLabel("Room invitation").fill(invite);
  await g.w.getByLabel("Your display name").fill("Lin");
  await g.w.locator("#submit").click();
  await g.w
    .locator("#status")
    .getByText("Connected", { exact: true })
    .waitFor();
  await h.w.locator("#members").getByText("Lin", { exact: true }).waitFor();
  await h.w.getByLabel("Message the room").fill("Can you check the transfer?");
  await h.w.locator("#chat-form button").click();
  await g.w
    .locator("#messages")
    .getByText("Can you check the transfer?")
    .waitFor();
  const copy = h.w.getByRole("button", { name: "Copy message" });
  const opacity = () => copy.evaluate((b) => getComputedStyle(b).opacity);
  const message = h.w.locator(".message-text").first();
  const bounds = await message.boundingBox();
  await h.w.mouse.move(
    bounds.x + bounds.width + 12,
    bounds.y + bounds.height / 2,
  );
  assert.equal(await opacity(), "0");
  await message.hover();
  assert.equal(await opacity(), "1");
  await copy.click();
  assert.equal(
    await h.app.evaluate(() => globalThis.testInvitation),
    "Can you check the transfer?",
  );
  await h.w.locator("#chat-text").hover();
  assert.equal(await opacity(), "0");
  const site = path.join(tmp, "site");
  await fs.mkdir(site);
  await fs.writeFile(
    path.join(site, "index.html"),
    '<h1>Team demo</h1><script src="/demo.js"></script><a href="next.html">Next</a>',
  );
  await fs.writeFile(
    path.join(site, "demo.js"),
    'document.body.dataset.loaded = "yes"',
  );
  await fs.writeFile(path.join(site, "next.html"), "<h1>Next page</h1>");
  await h.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folder],
    });
  }, site);
  await h.w.locator("#site-share").click();
  const opening = g.app.waitForEvent("window");
  await g.w.locator("#site-open").click();
  const viewer = await opening;
  await viewer.getByRole("heading", { name: "Team demo" }).waitFor();
  await viewer.locator('body[data-loaded="yes"]').waitFor();
  assert.equal(await viewer.evaluate(() => typeof window.network), "undefined");
  await viewer.getByRole("link", { name: "Next" }).click();
  await viewer.getByRole("heading", { name: "Next page" }).waitFor();
  const closed = viewer.waitForEvent("close");
  await h.w.locator("#site-stop").click();
  await closed;
  await g.w.locator("#site-open").waitFor({ state: "hidden" });
  const source = path.join(tmp, "protocol-note.txt"),
    out = path.join(tmp, "received");
  await fs.mkdir(out);
  await fs.writeFile(
    source,
    "Two independent desktops verified these bytes.\n",
  );
  await h.app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
  }, source);
  await g.app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [folder],
    });
  }, out);
  await g.w.locator("[data-nav=settings]").click();
  await g.w.locator("#folder").click();
  await g.w.locator("[data-nav=rooms]").click();
  await openSavedRoom(g.w, "Night shift");
  await h.w.locator("#pick").click();
  await g.w.locator("#files button").first().click();
  const receipt = g.w
    .locator("#room-jobs")
    .getByRole("button", { name: /Show in folder|Save after review/ });
  await receipt.first().waitFor({ timeout: 200000 });
  if ((await receipt.first().innerText()) === "Save after review") {
    g.w.once("dialog", (dialog) => dialog.accept());
    await receipt.first().click();
  }
  await g.w.locator("#room-jobs").getByText("Show in folder").waitFor();
  assert.equal(
    await fs.readFile(path.join(out, "protocol-note.txt"), "utf8"),
    await fs.readFile(source, "utf8"),
  );
  await g.w.screenshot({ path: path.join(screens, "room.png") });
  await h.w.locator("#chat-text").fill("Draft for Night shift");
  await h.w.getByRole("button", { name: "Workspace", exact: true }).click();
  await h.w.getByRole("heading", { name: "Room directory" }).waitFor();
  await h.w.getByRole("button", { name: "Create room" }).click();
  await h.w.getByLabel("Room name").fill("Design review");
  await h.w.locator("#submit").click();
  await h.w.getByRole("heading", { name: "Design review" }).waitFor();
  await h.w.waitForFunction(async () => {
    const { rooms } = await window.network.state();
    return (
      rooms.length === 2 && rooms.every((r) => r.connection === "Connected")
    );
  });
  assert.equal(await h.w.locator("#chat-text").inputValue(), "");
  await h.w.locator("#copy").click();
  const secondInvite = await h.app.evaluate(() => globalThis.testInvitation);
  await g.w
    .locator("#members .row")
    .filter({ hasText: "Ada" })
    .getByText("Online")
    .waitFor();
  await g.w.locator("#chat-text").fill("Update for Night shift only");
  await g.w.locator("#chat-form button").click();
  await g.w
    .locator("#messages")
    .getByText("Update for Night shift only")
    .waitFor();
  await g.w.locator("#back").click();
  await g.w.getByRole("button", { name: "Join room" }).click();
  await g.w.getByLabel("Room invitation").fill(secondInvite);
  await g.w.locator("#submit").click();
  await g.w.getByRole("heading", { name: "Design review" }).waitFor();
  await h.w
    .locator("#members .row")
    .filter({ hasText: "Lin" })
    .getByText("Online")
    .waitFor();
  await h.w.locator("#chat-text").fill("Design review only");
  await h.w.locator("#chat-form button").click();
  await g.w.locator("#messages").getByText("Design review only").waitFor();
  assert.equal(
    await g.w
      .locator("#messages")
      .getByText("Update for Night shift only")
      .count(),
    0,
  );
  assert.equal(await g.w.locator("#files button").count(), 0);
  await h.w.locator("#leave").click();
  await h.w.locator("#submit").click();
  await h.w.getByRole("heading", { name: "Room directory" }).waitFor();
  assert.equal(await h.w.locator("#recents .row").count(), 1);
  await openSavedRoom(h.w, "Night shift");
  await h.w
    .locator("#messages")
    .getByText("Update for Night shift only")
    .waitFor();
  assert.equal(
    await h.w.locator("#chat-text").inputValue(),
    "Draft for Night shift",
  );
  await h.w
    .locator("#members .row")
    .filter({ hasText: "Lin" })
    .getByText("Online")
    .waitFor();
  assert.equal(
    await h.w.locator("#messages").getByText("Design review only").count(),
    0,
  );
  await g.w.locator("[data-nav=settings]").click();
  await g.w.locator("#workspace").click();
  await g.w.getByRole("heading", { name: "Room directory" }).waitFor();
  assert.equal(await g.w.locator("#recents .row").count(), 2);
  if (await g.w.evaluate(async () => (await window.network.state()).secure)) {
    await g.app.close();
    apps.splice(apps.indexOf(g.app), 1);
    g = await launch("guest");
    await g.w.waitForFunction(async () => {
      const { room, rooms } = await window.network.state();
      return (
        !room &&
        rooms.length === 2 &&
        rooms.every((r) => r.connection === "Connected")
      );
    });
  }
  await openSavedRoom(g.w, "Night shift");
  await h.w.locator("#leave").click();
  await h.w.locator("#submit").click();
  await h.w.getByRole("heading", { name: "Room directory" }).waitFor();
  await h.app.close();
  apps.splice(apps.indexOf(h.app), 1);
  await g.w
    .locator("#status")
    .getByText("Reconnecting", { exact: true })
    .waitFor();
  const restored = await launch("host");
  assert.equal(
    await restored.w.locator("html").getAttribute("data-theme"),
    themes.at(-1),
  );
  await g.w
    .locator("#status")
    .getByText("Connected", { exact: true })
    .waitFor();
  await g.w.waitForFunction(async () =>
    (await window.network.state()).rooms.every(
      (r) => r.connection === "Connected",
    ),
  );
  await g.w
    .getByLabel("Message the room")
    .fill("Back after the host restarted.");
  await g.w.locator("#chat-form button").click();
  await g.w
    .locator("#messages")
    .getByText("Back after the host restarted.")
    .waitFor();
  await g.w.locator("#leave").click();
  await g.w.locator("#submit").click();
  await g.w.getByRole("heading", { name: "Room directory" }).waitFor();
  await openSavedRoom(g.w, "Design review");
  await g.w.locator("#messages").getByText("Design review only").waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "PASS: simultaneous room presence, Workspace navigation, isolated messages, files and drafts, independent leave, verified transfer and host reconnect. Transport: " +
      (wire ? "wired " + wire : "loopback") +
      ".",
  );
} finally {
  for (const app of apps.reverse()) await app.close().catch(() => {});
  await fs.rm(tmp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 150,
  });
}
