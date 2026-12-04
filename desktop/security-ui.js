"use strict";
(() => {
  const check = (action, args) => api.security(action, args);
  let info,
    previewJob,
    reportRows = [],
    resultVersion = 0,
    fileVersion = 0;
  function handle(id, out, action) {
    $(id).onclick = async () => {
      const control = $(id);
      control.disabled = true;
      try {
        await action();
      } catch (error) {
        $(out).textContent = cleanError(error);
      } finally {
        control.disabled = false;
        if (id === "check-domain") domainButton();
      }
    };
  }
  function domainButton() {
    $("check-domain").disabled = !info?.key || !$("inspect-url").value.trim();
  }
  async function refresh() {
    info = await check("info");
    $("net-interfaces").textContent =
      info.interfaces.join("\n") || "No interfaces found.";
    $("net-tools").textContent =
      (info.nmap
        ? "Nmap available."
        : "Using the operating system’s TCP listener list.") +
      " " +
      (info.tshark
        ? "TShark protocol statistics available."
        : "Install Wireshark with TShark for protocol statistics.");
    $("vt-status").textContent = info.key
      ? info.secure
        ? "Key saved in the OS-protected session."
        : "Key available for this session."
      : "No key configured.";
    domainButton();
  }
  window.addEventListener("enter-security", () => run(refresh));
  handle("net-refresh", "net-result", refresh);
  function safetyResult(name, safety, id) {
    previewJob = id;
    $("checked-image").hidden = true;
    $("checked-image").removeAttribute("src");
    $("inspect-result").textContent = [
      name,
      safety.verdict || "",
      safety.sha256 ? "SHA-256 " + safety.sha256 : "",
      safety.signature || "",
      new Date(safety.checked).toLocaleString(),
      safety.av.message,
      safety.av.engine
        ? safety.av.engine +
          " · definitions " +
          (safety.av.version || "unavailable")
        : "",
      safety.yara
        ? "YARA · " + safety.yara.state + " · " + safety.yara.rules
        : "",
      ...safety.flags,
      ...(safety.image?.notes || []),
    ].join("\n");
    $("inspect-preview").hidden = !(
      safety.image?.preview && safety.av.state === "clear"
    );
  }
  handle("inspect-file", "inspect-result", async () => {
    const v = ++fileVersion;
    previewJob = undefined;
    $("inspect-preview").hidden = $("checked-image").hidden = true;
    $("inspect-result").textContent = "Waiting for file selection and scan…";
    const result = await check("file");
    if (v !== fileVersion) return;
    if (result) safetyResult(result.name, result.safety);
    else $("inspect-result").textContent = "No file selected.";
  });
  async function preview() {
    const v = fileVersion,
      src = await check("preview", { id: previewJob });
    const image = new Image();
    image.src = src;
    await image.decode();
    if (v !== fileVersion) return;
    const scale = Math.min(
      1,
      1200 / Math.max(image.naturalWidth, image.naturalHeight),
    );
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    $("checked-image").src = canvas.toDataURL("image/jpeg", 0.8);
    $("checked-image").hidden = false;
  }
  handle("inspect-preview", "inspect-result", preview);
  window.addEventListener("preview-transfer", (e) => {
    ++fileVersion;
    safetyResult(e.detail.name, e.detail.safety, e.detail.id);
    run(preview);
  });
  async function localLink() {
    const v = ++resultVersion,
      report = await check("link", { url: $("inspect-url").value.trim() });
    if (v !== resultVersion) return;
    $("link-result").textContent = [
      report.verdict,
      "Destination: " +
        (report.display || "(no hostname)") +
        (report.host !== report.display ? " (" + report.host + ")" : ""),
      ...(report.flags.length
        ? report.flags
        : [
            "No address warnings found. The page and its owner have not been verified.",
          ]),
    ].join("\n");
  }
  $("inspect-url").oninput = () => {
    ++resultVersion;
    $("link-result").textContent = "";
    domainButton();
  };
  window.addEventListener("inspect-shared-link", (e) => {
    $("inspect-url").value = e.detail;
    domainButton();
    run(localLink);
  });
  handle("check-link", "link-result", localLink);
  handle("check-domain", "link-result", async () => {
    const v = ++resultVersion,
      url = $("inspect-url").value.trim();
    $("link-result").textContent = "Checking domain reputation…";
    const result = await check("reputation", { url });
    if (v === resultVersion) $("link-result").textContent = result;
  });
  for (const [id, forget] of [
    ["vt-save", false],
    ["vt-clear", true],
  ])
    handle(id, "vt-status", async () => {
      const key = forget ? "" : $("vt-key").value.trim();
      if (!forget && !key) throw Error("Enter an API key.");
      await check("vtKey", { key });
      $("vt-key").value = "";
      await refresh();
    });
  function xmlRows(text) {
    if (/<!ENTITY|<!DOCTYPE[^>]*\b(?:SYSTEM|PUBLIC)\b/i.test(text))
      throw Error("External resources are unsupported in XML reports.");
    const doc = new DOMParser().parseFromString(text, "application/xml");
    if (doc.querySelector("parsererror")) throw Error("Invalid XML report.");
    if (doc.documentElement.tagName === "nmaprun") {
      const rows = [];
      for (const host of doc.querySelectorAll("nmaprun > host")) {
        const addr =
          host.querySelector("address")?.getAttribute("addr") || "Unknown host";
        const ports = host.querySelectorAll("ports > port");
        if (!ports.length)
          rows.push(
            addr +
              " · " +
              (host.querySelector("status")?.getAttribute("state") ||
                "No ports reported"),
          );
        for (const port of ports) {
          if (rows.length >= 5000) return rows;
          rows.push(
            [
              addr,
              port.getAttribute("portid") + "/" + port.getAttribute("protocol"),
              port.querySelector("state")?.getAttribute("state"),
              port.querySelector("service")?.getAttribute("name"),
            ]
              .filter(Boolean)
              .join(" · "),
          );
        }
        if (rows.length >= 5000) break;
      }
      return rows;
    }
    if (doc.documentElement.tagName === "issues")
      return Array.from(doc.querySelectorAll("issues > issue"))
        .slice(0, 5000)
        .map((issue) =>
          ["severity", "name", "host", "path", "confidence"]
            .map((tag) => issue.querySelector(tag)?.textContent?.slice(0, 500))
            .filter(Boolean)
            .join(" · "),
        );
    throw Error("Choose Nmap scan XML or a Burp issue report.");
  }
  function jsonRows(text) {
    let records;
    try {
      const doc = JSON.parse(text);
      records = Array.isArray(doc)
        ? doc
        : (doc?.results ?? doc?.hits?.hits ?? [doc]);
    } catch {
      try {
        records = text
          .split(/\r?\n/)
          .filter((line) => line.trim())
          .slice(0, 5000)
          .map((line) => JSON.parse(line));
      } catch {
        throw Error("Invalid JSON or newline-delimited JSON report.");
      }
    }
    if (!Array.isArray(records)) throw Error("Unsupported report structure.");
    return records.slice(0, 5000).map((record) => {
      const row = record?.result ?? record?._source ?? record;
      return [
        row?.timestamp || row?._time,
        row?.rule?.description || row?.message,
        row?.agent?.name || row?.host,
        JSON.stringify(row)?.slice(0, 1200),
      ]
        .filter(Boolean)
        .join(" · ");
    });
  }
  handle("net-scan", "net-result", async () => {
    $("net-result").textContent = "Checking local TCP services…";
    const result = await check("localScan");
    $("net-result").textContent =
      result.kind === "text"
        ? result.text
        : xmlRows(result.text).join("\n") ||
          "No services reported on the checked ports.";
  });
  let reportName = "";
  function showReport() {
    const query = $("report-filter").value.toLowerCase(),
      rows = reportRows.filter((r) => r.toLowerCase().includes(query));
    $("report-name").textContent =
      reportName +
      " · " +
      rows.length +
      " matching rows · showing " +
      Math.min(300, rows.length);
    $("report-results").textContent = rows.slice(0, 300).join("\n");
  }
  $("report-filter").oninput = showReport;
  handle("open-report", "report-name", async () => {
    const report = await check("report");
    if (!report) return;
    reportRows = [];
    $("report-results").textContent = "";
    $("report-filter").value = "";
    $("report-filter").disabled = true;
    reportRows =
      report.kind === "xml"
        ? xmlRows(report.text)
        : ["capture", "log"].includes(report.kind)
          ? report.text.trim().split(/\r?\n/)
          : jsonRows(report.text);
    reportName =
      report.name + (reportRows.length === 5000 ? " (first 5,000 rows)" : "");
    $("report-filter").disabled = false;
    showReport();
  });
  handle("inspect-https", "link-result", async () => {
    const r = await check("https", { url: $("inspect-url").value });
    $("link-result").textContent =
      r.rows
        .map((s) =>
          [
            s.host + " · HTTP " + s.status,
            s.tls + " · certificate expires " + s.expires,
            ...s.checks,
          ].join("\n"),
        )
        .join("\n\n") + (r.complete ? "" : "\nRedirect limit reached.");
  });
  handle("diagnostic-run", "net-result", async () => {
    $("net-result").textContent = await check("diagnostic", {
      kind: $("diagnostic-kind").value,
      host: $("diagnostic-host").value.trim(),
    });
  });
  handle("monitor-fetch", "report-name", async () => {
    const token = $("monitor-token").value;
    $("monitor-token").value = "";
    const txt = await check("alerts", {
      type: $("monitor-type").value,
      origin: $("monitor-origin").value,
      token,
    });
    reportRows = jsonRows(txt);
    reportName = "Monitoring service";
    $("report-filter").value = "";
    $("report-filter").disabled = false;
    showReport();
  });
  handle("import-hashes", "security-history", async () => {
    const n = await check("importHashes");
    if (n !== null)
      $("security-history").textContent = n + " SHA-256 entries loaded.";
  });
  handle("import-urls", "security-history", async () => {
    const n = await check("importURLs");
    if (n !== null)
      $("security-history").textContent = n + " blocked addresses loaded.";
  });
  handle("show-history", "security-history", async () => {
    $("security-history").textContent =
      (await check("history"))
        .map(
          (r) =>
            new Date(r.time).toLocaleString() +
            " · " +
            r.kind +
            " · " +
            r.subject +
            " · " +
            r.result,
        )
        .join("\n") || "No recorded assessments.";
  });
  handle("export-history", "security-history", () => check("exportHistory"));
})();
