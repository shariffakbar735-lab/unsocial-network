"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { domainToUnicode } = require("node:url");
const { promisify } = require("node:util");
const exec = promisify(require("node:child_process").execFile);
const { inspectFile, installed, maxImage } = require("./file-safety.cjs");
const { hashFile } = require("./transfers.cjs");

function urlDigest(url) {
  const canonical = new URL(url);
  canonical.hash = "";
  return require("node:crypto")
    .createHash("sha256")
    .update(canonical.href)
    .digest("hex");
}
function inspectLink(raw, blocked = []) {
  if (typeof raw !== "string" || raw.length > 8192)
    throw Error("Enter a web link.");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw Error("Enter a full link including https:// or http://.");
  }
  const flags = [],
    host = url.hostname.toLowerCase();
  if (!["http:", "https:"].includes(url.protocol))
    flags.push("This is not an HTTP or HTTPS web address.");
  if (url.protocol === "http:")
    flags.push("The connection would use unencrypted HTTP.");
  if (url.username || url.password)
    flags.push("The link embeds account information before the hostname.");
  if (net.isIP(host.replace(/^\[|\]$/g, "")))
    flags.push("The destination is an IP address.");
  if (host.split(".").some((p) => p.startsWith("xn--")))
    flags.push("The internationalized domain may resemble another name.");
  if (url.port) flags.push("The link uses a nonstandard port.");
  if (/[\u202a-\u202e\u2066-\u2069\\\u0000-\u0020]/.test(raw.trim()))
    flags.push("The link contains ambiguous characters.");
  const publicDomain =
    ["http:", "https:"].includes(url.protocol) &&
    !net.isIP(host.replace(/^\[|\]$/g, "")) &&
    /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) &&
    !/\.(?:local|lan|localhost|internal|test|invalid|onion|home|arpa|example)$/.test(
      host,
    );
  const listed = blocked.includes(urlDigest(url));
  if (listed)
    flags.push("Exact address matches the imported malicious URL list.");
  return {
    host,
    display: domainToUnicode(host),
    flags,
    publicDomain,
    verdict: listed
      ? "Malicious"
      : flags.length
        ? "Suspicious"
        : "Unable to verify",
  };
}
async function reputation(raw, key, fetcher = fetch) {
  const { host, publicDomain } = inspectLink(raw);
  if (!publicDomain || !key)
    throw Error("Use a public domain and configure a VirusTotal API key.");
  const res = await fetcher(
    "https://www.virustotal.com/api/v3/domains/" + encodeURIComponent(host),
    {
      headers: { "x-apikey": key },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    },
  );
  if (res.status === 404) return "VirusTotal has no report for this domain.";
  if (!res.ok)
    throw Error("Domain reputation unavailable (HTTP " + res.status + ").");
  const attrs = (await res.json()).data?.attributes,
    stats = attrs?.last_analysis_stats;
  if (
    !stats ||
    !Number.isInteger(stats.malicious) ||
    !Number.isInteger(stats.suspicious)
  )
    return "VirusTotal returned no usable analysis.";
  return (
    "Domain report for " +
    host +
    " · " +
    stats.malicious +
    " malicious · " +
    stats.suspicious +
    " suspicious" +
    (attrs.last_analysis_date
      ? " · analyzed " +
        new Date(attrs.last_analysis_date * 1000).toISOString().slice(0, 10)
      : "") +
    ". The specific page has not been checked."
  );
}
async function boundedFile(file, limit) {
  const h = await fs.open(file, "r");
  try {
    const st = await h.stat();
    if (!st.isFile() || st.size > limit)
      throw Error(
        "Choose a smaller regular file (limit " +
          Math.round(limit / 1048576) +
          " MiB).",
      );
    const buffer = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await h.read(
        buffer,
        offset,
        buffer.length - offset,
      );
      if (!bytesRead) throw Error("File changed while reading.");
      offset += bytesRead;
    }
    return buffer;
  } finally {
    await h.close();
  }
}
function captureSummary(b) {
  if (b.length < 12) throw Error("Incomplete capture header.");
  const magic = b.subarray(0, 4).toString("hex");
  let count = 0,
    bytes = 0;
  if (magic === "0a0d0d0a") {
    let le = true,
      p = 0;
    while (p < b.length) {
      if (p + 12 > b.length) throw Error("Truncated capture block.");
      if (b.readUInt32BE(p) === 0x0a0d0d0a) {
        const order = b.readUInt32BE(p + 8);
        if (![0x4d3c2b1a, 0x1a2b3c4d].includes(order))
          throw Error("Invalid pcapng byte order.");
        le = order === 0x4d3c2b1a;
      }
      const u = (i) => (le ? b.readUInt32LE(i) : b.readUInt32BE(i)),
        type = u(p),
        len = u(p + 4);
      if (len < 12 || len % 4 || len > b.length - p || u(p + len - 4) !== len)
        throw Error("Invalid pcapng block.");
      if (type === 6 || type === 2) {
        if (len < 32 || u(p + 20) > len - 32)
          throw Error("Invalid capture packet.");
        count++;
        bytes += u(p + 20);
      }
      if (type === 3) {
        if (len < 16) throw Error("Invalid simple packet.");
        count++;
        bytes += Math.min(u(p + 8), len - 16);
      }
      p += len;
    }
  } else {
    const formats = ["d4c3b2a1", "4d3cb2a1", "a1b2c3d4", "a1b23c4d"];
    if (!formats.includes(magic) || b.length < 24)
      throw Error("Choose a PCAP or PCAPNG capture.");
    let p = 24;
    while (p < b.length) {
      if (p + 16 > b.length) throw Error("Truncated capture record.");
      const len =
        formats.indexOf(magic) < 2
          ? b.readUInt32LE(p + 8)
          : b.readUInt32BE(p + 8);
      p += 16;
      if (len > b.length - p) throw Error("Invalid packet length.");
      count++;
      bytes += len;
      p += len;
    }
  }
  return count + " captured packets · " + bytes + " captured packet bytes";
}
function createSecurity({ dialog, window, settings, save, secure, job }) {
  let last = null;
  async function pick(title, extensions) {
    const result = await dialog.showOpenDialog(window(), {
      title,
      properties: ["openFile"],
      ...(extensions ? { filters: [{ name: title, extensions }] } : {}),
    });
    return result.canceled ? null : result.filePaths[0];
  }
  async function dispatch(action, p = {}) {
    if (action === "https")
      return require("./diagnostics.cjs").inspectHTTPS(p.url);
    if (action === "diagnostic")
      return require("./diagnostics.cjs").networkCheck(p.kind, p.host);
    if (action === "alerts") return require("./diagnostics.cjs").readAlerts(p);
    if (action === "info") {
      const interfaces = Object.entries(os.networkInterfaces()).flatMap(
        ([name, ips]) =>
          (ips || []).map(
            (ip) => name + " · " + ip.address + " / " + ip.family,
          ),
      );
      return {
        interfaces,
        key: !!settings().vtKey,
        secure: secure(),
        nmap: !!(await installed("nmap")),
        tshark: !!(await installed("tshark")),
      };
    }
    if (action === "vtKey") {
      if (typeof p.key !== "string" || (p.key && !/^[a-f\d]{64}$/i.test(p.key)))
        throw Error("Enter a 64-character VirusTotal API key.");
      settings().vtKey = p.key;
      save();
      return;
    }
    if (action === "importHashes") {
      const file = await pick("Select trusted SHA-256 blocklist", [
        "txt",
        "sha256",
      ]);
      if (!file) return null;
      const lines = (await boundedFile(file, 2 * 1048576))
        .toString("utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim() && !l.trim().startsWith("#"));
      if (lines.some((l) => !/^[0-9a-f]{64}(?:\s|$)/i.test(l.trim())))
        throw Error("Each line must start with a SHA-256 hash.");
      settings().blockedHashes = [
        ...new Set(lines.map((l) => l.trim().slice(0, 64).toLowerCase())),
      ];
      save();
      return settings().blockedHashes.length;
    }
    if (action === "history") return settings().securityHistory || [];
    if (action === "importURLs") {
      const file = await pick(
        "Choose a trusted blocklist with one full URL per line",
        ["txt"],
      );
      if (!file) return null;
      const lines = (await boundedFile(file, 2 * 1048576))
        .toString("utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"));
      const digests = lines.map((l) => {
        if (!/^https?:\/\//i.test(l) || l.length > 8192)
          throw Error(
            "Each line must contain a complete HTTP or HTTPS address.",
          );
        return urlDigest(l);
      });
      settings().blockedURLs = [...new Set(digests)];
      save();
      return settings().blockedURLs.length;
    }
    if (action === "exportHistory") {
      const choice = await dialog.showSaveDialog(window(), {
        title: "Export security history",
        defaultPath: "unsocial-security.json",
      });
      if (choice.canceled) return;
      await fs.writeFile(
        choice.filePath,
        JSON.stringify(settings().securityHistory || [], null, 2),
        { mode: 0o600 },
      );
      return;
    }
    if (action === "link") return inspectLink(p.url, settings().blockedURLs);
    if (action === "reputation") return reputation(p.url, settings().vtKey);
    if (action === "localScan") {
      const bin = await installed("nmap");
      if (!bin) {
        let program, args;
        if (process.platform === "win32") {
          program = path.join(
            process.env.SystemRoot,
            "System32",
            "WindowsPowerShell",
            "v1.0",
            "powershell.exe",
          );
          args = [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-NetTCPConnection -State Listen -ErrorAction Stop | Sort-Object LocalPort | Select-Object LocalAddress,LocalPort,OwningProcess | Format-Table -AutoSize | Out-String -Width 160",
          ];
        } else if (process.platform === "darwin") {
          program = "/usr/sbin/netstat";
          args = ["-anp", "tcp"];
        } else {
          program = await fs.access("/usr/bin/ss").then(
            () => "/usr/bin/ss",
            () => "/bin/ss",
          );
          args = ["-lnt"];
        }
        try {
          let { stdout } = await exec(program, args, {
            windowsHide: true,
            timeout: 15000,
            maxBuffer: 1048576,
          });
          if (process.platform === "darwin")
            stdout = stdout
              .split(/\r?\n/)
              .filter((line) => /\bLISTEN\b/.test(line))
              .join("\n");
          return {
            kind: "text",
            text: stdout.trim() || "No TCP listeners reported.",
          };
        } catch {
          throw Error(
            "The operating system could not list listening ports. Install Nmap to use the loopback check.",
          );
        }
      }
      const scan = (
        await exec(
          bin,
          [
            "--unprivileged",
            "-sT",
            "-n",
            "-Pn",
            "-F",
            "--max-retries",
            "0",
            "--host-timeout",
            "30s",
            "-oX",
            "-",
            "127.0.0.1",
          ],
          {
            cwd: os.tmpdir(),
            windowsHide: true,
            timeout: 40000,
            maxBuffer: 2000000,
          },
        )
      ).stdout;
      return { kind: "xml", text: scan };
    }
    if (action === "report") {
      const file = await pick("Open a security report", [
        "json",
        "jsonl",
        "ndjson",
        "xml",
        "pcap",
        "pcapng",
        "cap",
        "log",
      ]);
      if (!file) return null;
      const ext = path.extname(file).toLowerCase(),
        name = path.basename(file);
      if ([".pcap", ".pcapng", ".cap"].includes(ext)) {
        const summary = captureSummary(await boundedFile(file, 32 * 1048576)),
          bin = await installed("tshark");
        let protocols = "";
        if (bin)
          try {
            protocols = (
              await exec(bin, ["-n", "-r", file, "-q", "-z", "io,phs"], {
                cwd: os.tmpdir(),
                windowsHide: true,
                timeout: 20000,
                maxBuffer: 200000,
              })
            ).stdout;
          } catch {
            protocols = "TShark protocol analysis unavailable.";
          }
        return { name, kind: "capture", text: summary + "\n" + protocols };
      }
      return {
        name,
        kind: ext === ".xml" ? "xml" : ext === ".log" ? "log" : "json",
        text: (await boundedFile(file, 8 * 1048576))
          .toString("utf8")
          .replace(/^\uFEFF/, ""),
      };
    }
    if (action === "file") {
      const file = await pick("Check a local file");
      if (!file) return null;
      const name = path.basename(file),
        stat = await fs.lstat(file);
      const hash =
        stat.isFile() && stat.size <= maxImage && /\.(png|jpe?g)$/i.test(name)
          ? await hashFile(file)
          : null;
      const safety = await scan(file, name);
      last =
        hash &&
        safety.av.state === "clear" &&
        safety.image?.preview &&
        (await hashFile(file)) === hash
          ? { file, safety, hash }
          : null;
      return { name, safety };
    }
    if (action === "preview") {
      const j = p.id ? job(p.id) : null;
      const src = p.id
        ? j?.kind === "download"
          ? { file: j.output || j.part, safety: j.safety, hash: j.hash }
          : null
        : last;
      if (src?.safety?.av?.state !== "clear" || !src.safety.image?.preview)
        throw Error(
          "A clean antivirus scan and a supported PNG or JPEG are required.",
        );
      const bytes = await boundedFile(src.file, maxImage);
      if (
        require("node:crypto")
          .createHash("sha256")
          .update(bytes)
          .digest("hex") !== src.hash
      )
        throw Error("The image changed. Scan it again.");
      return (
        "data:" + src.safety.image.mime + ";base64," + bytes.toString("base64")
      );
    }
    throw Error("Unknown security action.");
  }
  function record(kind, subject, result) {
    const s = settings();
    s.securityHistory = [
      { time: Date.now(), kind, subject, result },
      ...(s.securityHistory || []),
    ].slice(0, 250);
    save();
  }
  async function scan(file, name, signal, mime) {
    const r = await inspectFile(file, name, signal, undefined, {
      mime,
      hashes: settings().blockedHashes,
    });
    record("File", name, r.verdict + " · SHA-256 " + r.sha256);
    return r;
  }
  return {
    dispatch: async (action, p) => {
      const result = await dispatch(action, p);
      if (action === "localScan")
        record("Network", "This computer", "Completed");
      if (action === "link" || action === "reputation")
        record(
          "Link",
          inspectLink(p.url).host,
          action === "link" ? result.verdict : result,
        );
      if (action === "report" && result)
        record("Report", result.name, "Opened " + result.kind);
      return result;
    },
    scan,
  };
}
module.exports = { inspectLink, reputation, captureSummary, createSecurity };
