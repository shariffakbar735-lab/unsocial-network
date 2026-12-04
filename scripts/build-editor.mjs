import { build } from "esbuild";
import fs from "node:fs/promises";
import path from "node:path";
const result = await build({
  entryPoints: ["scripts/editor-entry.mjs"],
  outfile: "desktop/editor-bundle.js",
  bundle: true,
  minify: true,
  legalComments: "inline",
  metafile: true,
  platform: "browser",
  target: "es2023",
});
const packages = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const name = /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input)?.[1];
  if (name) packages.add(name);
}
const notices = [];
for (const name of [...packages].sort()) {
  const dir = path.join("node_modules", name);
  const files = (await fs.readdir(dir)).filter((f) =>
    /^(?:licen[cs]e|copying|notice)(?:\..*)?$/i.test(f),
  );
  if (!files.length) throw Error("Missing redistribution license for " + name);
  for (const file of files)
    notices.push(
      name + "\n" + (await fs.readFile(path.join(dir, file), "utf8")),
    );
}
await fs.writeFile("desktop/editor-licenses.txt", notices.join("\n\n"));
