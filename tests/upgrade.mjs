import { _electron as electron } from "playwright-core";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";

const [phase, profile, executablePath, expectedVersion] = process.argv.slice(2);
assert.ok(["before", "after"].includes(phase));
const record = path.join(profile, "upgrade-fixture.json");
await fs.mkdir(profile, { recursive: true, mode: 0o700 });
const app = await electron.launch({
  executablePath,
  args: ["--user-data-dir=" + profile],
  env: {
    ...process.env,
    UNSOCIAL_PROFILE: profile,
    UNSOCIAL_ADVERTISE: "127.0.0.1",
  },
  timeout: 45000,
});
try {
  assert.equal(
    await app.evaluate(({ app }) => app.getVersion()),
    expectedVersion,
  );
  const page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  if (phase === "before") {
    await page.locator("[data-nav=settings]").click();
    const theme = await page
      .locator("#theme option")
      .last()
      .getAttribute("value");
    await page.locator("#theme").selectOption(theme);
    await page.locator("[data-nav=rooms]").click();
    await page
      .getByRole("button", { name: "Create room", exact: true })
      .click();
    await page.getByLabel("Room name").fill("Upgrade room");
    await page.getByLabel("Your display name").fill("Host");
    await page.locator("#submit").click();
    await page
      .locator("#status")
      .getByText("Connected", { exact: true })
      .waitFor();
    await page
      .getByLabel("Message the room")
      .fill("Created before the upgrade");
    await page.locator("#chat-form button").click();
    await page
      .locator("#messages")
      .getByText("Created before the upgrade")
      .waitFor();
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = (v) => {
        globalThis.upgradeInvitation = v;
      };
    });
    await page.locator("#copy").click();
    const invite = await app.evaluate(() => globalThis.upgradeInvitation);
    assert.ok(invite?.startsWith("unsocial://"));
    await fs.writeFile(record, JSON.stringify({ theme, invite }), {
      mode: 0o600,
      flag: "wx",
    });
  } else {
    const { theme, invite } = JSON.parse(await fs.readFile(record, "utf8"));
    await page.getByRole("heading", { name: "Home", exact: true }).waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    await page.waitForFunction(async () =>
      Boolean((await window.network.state()).hostPort),
    );
    await page.locator("[data-nav=rooms]").click();
    const existing = page
      .locator("#recents .row")
      .filter({ has: page.getByText("Upgrade room", { exact: true }) });
    if (await existing.count())
      await existing.getByRole("button", { name: "Open room" }).click();
    else {
      await page
        .getByRole("button", { name: "Join room", exact: true })
        .click();
      await page.getByLabel("Room invitation").fill(invite);
      await page.getByLabel("Your display name").fill("Returning member");
      await page.locator("#submit").click();
    }
    await page
      .locator("#messages")
      .getByText("Created before the upgrade")
      .waitFor();
    await page.getByLabel("Message the room").fill("Sent after the upgrade");
    await page.locator("#chat-form button").click();
    await page
      .locator("#messages")
      .getByText("Sent after the upgrade")
      .waitFor();
    await fs.unlink(record);
  }
  console.log("PASS", phase, "installer upgrade", expectedVersion);
} finally {
  await app.close();
}
