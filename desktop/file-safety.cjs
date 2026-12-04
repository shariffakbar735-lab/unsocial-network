"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const exec = promisify(execFile);
const maxImage = 16 * 1024 * 1024;

async function installed(name) {
  const win = process.platform === "win32";
  const roots = win
    ? [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter(
        Boolean,
      )
    : ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"];
  const dirs = {
    clamscan: "ClamAV",
    tshark: "Wireshark",
    nmap: "Nmap",
    yara: "YARA",
  };
  for (const root of roots) {
    const file = win
      ? path.join(root, dirs[name], name + ".exe")
      : path.join(root, name);
    if (
      await fs.access(file, win ? 0 : 1).then(
        () => true,
        () => false,
      )
    )
      return file;
  }
  return null;
}
let definitionsCache;
async function signatures(executable, mp) {
  if (
    definitionsCache?.file === executable &&
    Date.now() < definitionsCache.expires
  )
    return definitionsCache.value;
  const file = mp
    ? path.join(
        process.env.SystemRoot,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      )
    : executable;
  const args = mp
    ? [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-MpComputerStatus).AntivirusSignatureVersion",
      ]
    : ["--version"];
  const value = exec(file, args, {
    windowsHide: true,
    timeout: 8000,
    maxBuffer: 4096,
  }).then(
    ({ stdout }) => stdout.trim().slice(0, 160) || "Unavailable",
    () => "Unavailable",
  );
  definitionsCache = { file: executable, expires: Date.now() + 300000, value };
  return value;
}
async function yaraIndicators(file, signal) {
  const engine = await installed("yara");
  if (!engine)
    return {
      state: "unavailable",
      rules: "Document indicators v1",
      matches: [],
    };
  try {
    const { stdout } = await exec(
      engine,
      ["-a", "15", path.join(__dirname, "document-indicators.yar"), file],
      { timeout: 20000, windowsHide: true, signal, maxBuffer: 16384 },
    );
    return {
      state: "checked",
      rules: "Document indicators v1",
      matches: stdout
        .split(/\r?\n/)
        .map((line) => line.split(/\s+/)[0])
        .filter((n) =>
          ["PDF_Embedded_Attachment", "PDF_JavaScript_Action"].includes(n),
        ),
    };
  } catch {
    signal?.throwIfAborted();
    return {
      state: "incomplete",
      rules: "Document indicators v1",
      matches: [],
    };
  }
}
async function defender() {
  const base = path.join(
    process.env.ProgramData,
    "Microsoft",
    "Windows Defender",
    "Platform",
  );
  const dirs = (await fs.readdir(base).catch(() => [])).sort((a, b) =>
    b.localeCompare(a, undefined, { numeric: true }),
  );
  for (const file of [
    ...dirs.map((d) => path.join(base, d, "MpCmdRun.exe")),
    path.join(process.env.ProgramFiles, "Windows Defender", "MpCmdRun.exe"),
  ]) {
    if (
      await fs.access(file).then(
        () => true,
        () => false,
      )
    )
      return file;
  }
}
async function antivirus(file, signal) {
  const mp = process.platform === "win32" ? await defender() : null;
  const executable = mp || (await installed("clamscan"));
  const engine = mp ? "Microsoft Defender" : "ClamAV";
  if (!executable)
    return {
      state: "unavailable",
      message: "No supported antivirus engine found.",
    };
  const version = await signatures(executable, mp);
  try {
    const { stdout } = await exec(
      executable,
      mp
        ? ["-Scan", "-ScanType", "3", "-File", file, "-DisableRemediation"]
        : ["--stdout", file],
      { windowsHide: true, timeout: 180000, maxBuffer: 1024 * 1024, signal },
    );
    if (!mp && !/Scanned files:\s*[1-9]/i.test(stdout))
      return {
        engine,
        version,
        state: "unavailable",
        message: "ClamAV did not confirm scanning this file.",
      };
    return {
      engine,
      version,
      state: "clear",
      message: engine + " reported no detection.",
    };
  } catch (e) {
    signal?.throwIfAborted();
    if ((mp && e.code === 2) || (!mp && e.code === 1))
      return {
        engine,
        version,
        state: "blocked",
        message: mp
          ? "Defender detected a threat or could not clear this file."
          : "ClamAV detected a threat.",
      };
    return {
      engine,
      version,
      state: "unavailable",
      message:
        engine +
        " could not finish the scan. Check the engine and its definitions.",
    };
  }
}
function imageStructure(buf, name) {
  const ext = path.extname(name).toLowerCase(),
    notes = [];
  let mime = "",
    width = 0,
    height = 0,
    end = 0,
    metadata = false;
  if (buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
    mime = "image/png";
    let p = 8,
      hasPixels = false;
    while (p + 12 <= buf.length) {
      const len = buf.readUInt32BE(p),
        kind = buf.toString("ascii", p + 4, p + 8);
      if (p + len + 12 > buf.length) break;
      if (p === 8 && (kind !== "IHDR" || len !== 13)) break;
      if (
        require("node:zlib").crc32(buf.subarray(p + 4, p + 8 + len)) !==
        buf.readUInt32BE(p + 8 + len)
      )
        break;
      if (kind === "IDAT" && len) hasPixels = true;
      if (kind === "IHDR" && len === 13) {
        width = buf.readUInt32BE(p + 8);
        height = buf.readUInt32BE(p + 12);
      }
      if (["tEXt", "iTXt", "zTXt", "eXIf"].includes(kind)) metadata = true;
      p += len + 12;
      if (kind === "IEND" && len === 0 && hasPixels) {
        end = p;
        break;
      }
    }
  } else if (buf[0] === 255 && buf[1] === 216) {
    mime = "image/jpeg";
    let p = 2,
      scan = false,
      hasPixels = false;
    while (p < buf.length) {
      if (scan) {
        p = buf.indexOf(255, p);
        if (p < 0) break;
      } else if (buf[p] !== 255) break;
      while (buf[p] === 255) p++;
      const code = buf[p++];
      if (scan && (code === 0 || (code >= 208 && code <= 215))) continue;
      if (code === 217) {
        if (hasPixels) end = p;
        break;
      }
      scan = false;
      if (p + 2 > buf.length) break;
      const len = buf.readUInt16BE(p);
      if (len < 2 || p + len > buf.length) break;
      if ([192, 193, 194].includes(code) && len >= 8) {
        height = buf.readUInt16BE(p + 3);
        width = buf.readUInt16BE(p + 5);
      }
      if ([225, 237, 254].includes(code)) metadata = true;
      p += len;
      scan = code === 218;
      if (scan) hasPixels = true;
    }
  } else if ([".png", ".jpg", ".jpeg"].includes(ext))
    return {
      attention: true,
      notes: ["The file signature does not match its image extension."],
    };
  else return null;
  if (!end) notes.push("Incomplete or unsupported image structure.");
  if (end && end < buf.length)
    notes.push("Extra data follows the end of the image.");
  if (
    (ext === ".png" && mime !== "image/png") ||
    ([".jpg", ".jpeg"].includes(ext) && mime !== "image/jpeg")
  )
    notes.push("Image extension and format disagree.");
  const attention = notes.length > 0;
  if (metadata)
    notes.push("Image contains metadata or text. This is common in photos.");
  return {
    mime,
    width,
    height,
    attention,
    notes,
    preview: !!end && width > 0 && height > 0 && width * height <= 16000000,
  };
}
async function inspectFile(file, name, signal, scan = antivirus, options = {}) {
  const stat = await fs.lstat(file);
  if (!stat.isFile()) throw Error("Choose a regular file.");
  let image = null;
  const content = await require("./content-inspection.cjs").contentInspection(
    file,
    name,
    signal,
    options,
  );
  const av = content.knownMalicious
    ? {
        state: "blocked",
        engine: "Local SHA-256 blocklist",
        message: "Exact match to a blocked file hash.",
      }
    : await scan(file, signal);
  if (av.state !== "blocked" && stat.size <= maxImage) {
    const ext = path.extname(name).toLowerCase();
    if ([".png", ".jpg", ".jpeg"].includes(ext))
      image = imageStructure(await fs.readFile(file), name);
  }
  const flags = [...content.flags];
  const yara =
    av.state === "blocked" ? null : await yaraIndicators(file, signal);
  if (yara?.state === "incomplete")
    flags.push("YARA could not finish its document checks.");
  for (const match of yara?.matches || [])
    flags.push("YARA indicator: " + match);
  if (
    /\.(?:exe|msi|scr|com|bat|cmd|ps1|vbs|js|jar|lnk|app|pkg|desktop|sh|hta)$/i.test(
      name,
    )
  )
    flags.push("Executable file or script.");
  if (/[\u202a-\u202e\u2066-\u2069]/.test(name))
    flags.push("Filename contains text direction controls.");
  if (/\.(?:png|jpg|pdf|docx?|txt)\.[^.]+$/i.test(name))
    flags.push("Filename has a double extension.");
  if (!image && /\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?|heic)$/i.test(name))
    flags.push("Image structure was not checked for this format or size.");
  return {
    sha256: content.sha256,
    signature: content.signature,
    mime: content.mime,
    archive: content.archive,
    verdict:
      av.state === "blocked"
        ? content.knownMalicious || av.engine === "ClamAV"
          ? "Malicious"
          : "Blocked by scanner"
        : av.state !== "clear"
          ? "Scan incomplete"
          : flags.length || image?.attention
            ? "Suspicious"
            : "Clean according to available checks",
    av,
    yara,
    image,
    flags,
    checked: Date.now(),
    needsReview: av.state !== "clear" || !!image?.attention || flags.length > 0,
  };
}
module.exports = { inspectFile, imageStructure, installed, maxImage };
