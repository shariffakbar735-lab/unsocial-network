"use strict";
const assert = require("node:assert/strict"),
  fs = require("node:fs/promises"),
  os = require("node:os"),
  path = require("node:path");
const { createManagedGo } = require("../desktop/managed-go.cjs"),
  { execute } = require("../desktop/processes.cjs"),
  { createEnvironments } = require("../desktop/environments.cjs"),
  { createRepository } = require("../desktop/repository.cjs");
async function verify() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "unsocial-live-")),
    signal = AbortSignal.timeout(900000);
  try {
    if (process.argv.includes("--debugger")) {
      const projectRoot = await fs.realpath(root),
        file = "debug-target.py";
      await fs.writeFile(path.join(root, file), "answer = 42\nprint(answer)\n");
      const app = require("../desktop/platform.cjs").createPlatform({
        base: path.join(root, "profile"),
        current: () => ({ root: projectRoot, id: "debug" }),
        authorize: async () => true,
      });
      try {
        const id = await app.dispatch("debugPython", {
          project: "debug",
          file,
        });
        const output = () =>
          app.snapshot().terminals.find((t) => t.id === id)?.output || "";
        async function waitFor(re) {
          for (let n = 0; n < 100; n++) {
            if (re.test(output())) return;
            await new Promise((r) => setTimeout(r, 50));
          }
          throw Error("Missing Python debugger response: " + output());
        }
        await waitFor(/\(Pdb\)/);
        await app.dispatch("input", { id, text: "next" });
        await waitFor(/-> print\(answer\)/);
        await app.dispatch("input", { id, text: "p answer" });
        await waitFor(/\(Pdb\) 42/);
        await app.dispatch("input", { id, text: "quit" });
        console.log(
          "PASS Python breakpoint session, stepping and local variable inspection",
        );
      } finally {
        app.shutdown();
      }
    }
    if (process.argv.includes("--language-server")) {
      const uri = require("node:url").pathToFileURL(root).href;
      const bin = await require("../desktop/processes.cjs").locate("clangd");
      assert.ok(bin, "clangd required");
      const client = require("../desktop/language-server.cjs").createLsp(
        bin,
        ["--background-index=false"],
        { cwd: root, rootUri: uri },
      );
      try {
        await client.init();
        const source = "int   main(){return 0;}\n";
        client.update(uri + "/main.cpp", "cpp", source);
        const edits = await client.format();
        assert.ok(edits.length > 0);
        assert.ok(edits.every((e) => e.range && typeof e.newText === "string"));
        console.log("PASS live clangd session and C++ document formatting");
      } finally {
        client.close();
      }
    }
    if (process.argv.includes("--yara")) {
      const pdf = path.join(root, "review.pdf");
      await fs.writeFile(pdf, "%PDF-1.7\n/JavaScript\n");
      const scan = await require("../desktop/file-safety.cjs").inspectFile(
        pdf,
        "review.pdf",
        signal,
        async () => ({ state: "unavailable" }),
      );
      assert.equal(scan.yara.state, "checked");
      assert.ok(scan.yara.matches.includes("PDF_JavaScript_Action"));
      assert.ok(scan.needsReview);
      console.log(
        "PASS installed YARA engine detected a document indicator in a harmless fixture",
      );
    }
    if (process.argv.includes("--compiler")) {
      const go = createManagedGo(root),
        [release] = await go.versions();
      let phase = "";
      await go.install(
        release.version,
        (p) => {
          if (phase !== p) {
            phase = p;
            console.log(p);
          }
        },
        signal,
      );
      const file = path.join(root, "hello.go");
      await fs.writeFile(
        file,
        'package main\nimport "fmt"\nfunc main(){fmt.Print("managed compiler works")}\n',
      );
      assert.equal(
        await execute(await go.program(release.version), ["run", file], {
          cwd: root,
          timeout: 180000,
        }),
        "managed compiler works",
      );
      await go.remove(release.version);
      assert.deepEqual(await go.installed(), []);
      console.log(
        "PASS managed compiler installation, execution and removal",
        release.version,
      );
    }
    if (process.argv.includes("--docker")) {
      const store = {
          owner: require("node:crypto").randomUUID(),
          images: {},
          envs: {},
        },
        envs = createEnvironments(root, store, () => {});
      const git = createRepository(() => ({})),
        repo = await git.clone("octocat/Hello-World", root);
      assert.match(
        await fs.readFile(path.join(repo, "README"), "utf8"),
        /hello/i,
      );
      await fs.writeFile(path.join(repo, ".env"), "fixture");
      await fs.writeFile(
        path.join(repo, "check.py"),
        'from pathlib import Path\nassert not Path(".env").exists()\nprint(Path("README").read_text().strip())\n',
      );
      await envs.pull("python", "3.13-slim", { signal, timeout: 300000 });
      const e = await envs.create(
        { tool: "python", version: "3.13-slim", ram: 256, cpu: 0.5 },
        repo,
        signal,
      );
      try {
        const inspect = JSON.parse(await envs.command(["inspect", e.id]))[0];
        assert.equal(inspect.HostConfig.NetworkMode, "none");
        assert.equal(inspect.HostConfig.Memory, 256 * 1048576);
        assert.equal(inspect.HostConfig.NanoCpus, 500000000);
        assert.equal(inspect.Config.User, "65534:65534");
        assert.ok(inspect.HostConfig.ReadonlyRootfs);
        assert.ok(!inspect.Mounts.some((m) => m.Type === "bind"));
        assert.match(await envs.usage(e.id), /CPU .*memory .*processes/i);
        await fs.appendFile(
          path.join(repo, "check.py"),
          'print("saved after environment creation")\n',
        );
        let output = "";
        await envs.run(
          e.id,
          "check.py",
          { signal, onOutput: (s) => (output += s) },
          repo,
        );
        assert.match(output, /hello/i);
        assert.match(output, /saved after environment creation/);
        await envs.control(e.id, "stop", signal);
        await envs.control(e.id, "start", signal);
        assert.match(
          await envs.command(["exec", e.id, "cat", "/work/README"]),
          /hello/i,
        );
      } finally {
        await envs.control(e.id, "destroy", signal);
      }
      const web = await envs.create(
        {
          tool: "python",
          version: "3.13-slim",
          ram: 128,
          network: true,
          port: 8000,
        },
        repo,
        signal,
      );
      try {
        assert.match(web.localPort, /^127\.0\.0\.1:\d+$/);
        await envs.command([
          "exec",
          "-d",
          web.id,
          "python",
          "-m",
          "http.server",
          "8000",
        ]);
        let value;
        for (let attempt = 0; attempt < 10; attempt++) {
          try {
            const res = await fetch("http://" + web.localPort + "/README", {
              signal: AbortSignal.timeout(1500),
            });
            if (res.ok) {
              value = await res.text();
              break;
            }
          } catch {}
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        assert.match(value || "", /hello/i);
        console.log(
          "PASS development server reachable on the loopback forwarded port",
        );
      } finally {
        await envs.control(web.id, "destroy", signal);
      }
      await envs.removeImage("python", "3.13-slim");
      console.log(
        "PASS GitHub clone, isolated Python run, resource limits, snapshot recovery, destroy and uninstall",
      );
    }
  } finally {
    await fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}
verify().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
