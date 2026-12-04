"use strict";
const https = require("node:https"),
  dns = require("node:dns/promises"),
  net = require("node:net"),
  os = require("node:os"),
  path = require("node:path");
const { locate, execute } = require("./processes.cjs");
function publicIPv4(ip) {
  if (net.isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split(".").map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 &&
      (b === 168 || b === 0 || b === 2 || (b === 88 && c === 99))) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0 && c === 113)
  );
}
async function headersFor(url, signal) {
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443")
  )
    throw Error(
      "Use a public HTTPS address on port 443 without embedded credentials.",
    );
  const records = await dns.lookup(url.hostname, { all: true, family: 4 });
  if (!records.length || records.some((r) => !publicIPv4(r.address)))
    throw Error("This address resolves outside the public IPv4 scope.");
  const addr = records[0].address;
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: "HEAD",
        agent: false,
        signal,
        autoSelectFamily: false,
        family: 4,
        lookup: (_name, opts, cb) =>
          opts.all
            ? cb(null, [{ address: addr, family: 4 }])
            : cb(null, addr, 4),
        headers: { "User-Agent": "Unsocial-Link-Inspector" },
        maxHeaderSize: 32768,
      },
      (res) => {
        const cert = res.socket.getPeerCertificate(),
          tls = res.socket.getProtocol();
        const checks = [
          "strict-transport-security",
          "content-security-policy",
          "x-content-type-options",
          "referrer-policy",
        ].map(
          (name) => name + " · " + (res.headers[name] ? "present" : "absent"),
        );
        const result = {
          host: url.hostname,
          status: res.statusCode,
          tls,
          expires: cert.valid_to,
          checks,
          location: res.headers.location,
        };
        res.destroy();
        resolve(result);
      },
    );
    req.once("error", reject);
    req.end();
  });
}
async function inspectHTTPS(raw) {
  let url = new URL(raw);
  const seen = new Set(),
    rows = [],
    signal = AbortSignal.timeout(18000);
  for (let i = 0; i < 5; i++) {
    if (seen.has(url.href)) throw Error("Redirect loop detected.");
    seen.add(url.href);
    const { location, ...row } = await headersFor(url, signal);
    rows.push(row);
    if (![301, 302, 303, 307, 308].includes(row.status) || !location)
      return { rows, complete: true };
    url = new URL(location, url);
    url.hash = "";
  }
  return { rows, complete: false };
}
async function networkCheck(kind, host) {
  if (
    typeof host !== "string" ||
    !host ||
    host.length > 253 ||
    !/^[a-zA-Z0-9][a-zA-Z0-9.:-]*$/.test(host)
  )
    throw Error("Enter a host name or IP address.");
  if (kind === "dns")
    return (await dns.lookup(host, { all: true }))
      .map((r) => r.address + " · IPv" + r.family)
      .join("\n");
  if (!["ping", "route"].includes(kind)) throw Error("Unknown diagnostic.");
  const win = process.platform === "win32",
    name = kind === "ping" ? "ping" : win ? "tracert" : "traceroute";
  const bin = win
    ? path.join(process.env.SystemRoot, "System32", name + ".exe")
    : await locate(name);
  if (!bin) throw Error("Install the system " + name + " utility first.");
  return execute(
    bin,
    kind === "ping"
      ? win
        ? ["-n", "3", "-w", "1500", host]
        : ["-c", "3", host]
      : win
        ? ["-d", "-h", "10", "-w", "800", host]
        : ["-n", "-m", "10", "-q", "1", "-w", "1", host],
    { timeout: 35000 },
  );
}
async function readAlerts({ type, origin, token }, fetcher = fetch) {
  const base = new URL(origin);
  if (
    base.protocol !== "https:" ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash
  )
    throw Error("Enter the HTTPS origin of the monitoring service.");
  if (
    typeof token !== "string" ||
    !token.trim() ||
    /[\r\n]/.test(token) ||
    token.length > 8192
  )
    throw Error("Enter a read-only service credential.");
  const routes = {
    elastic: "/logs-*/_search",
    wazuh: "/wazuh-alerts-*/_search",
    splunk: "/services/search/jobs/export",
  };
  if (!Object.hasOwn(routes, type)) throw Error("Unknown monitoring service.");
  const splunk = type === "splunk";
  const payload = splunk
    ? new URLSearchParams({
        search: "search earliest=-15m | head 50",
        output_mode: "json",
      })
    : JSON.stringify({
        size: 50,
        query: { match_all: {} },
        sort: [
          {
            [type === "elastic" ? "@timestamp" : "timestamp"]: {
              order: "desc",
              unmapped_type: "date",
            },
          },
        ],
      });
  const res = await fetcher(base.origin + routes[type], {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    headers: {
      Authorization:
        (type === "elastic"
          ? "ApiKey "
          : type === "wazuh"
            ? "Basic "
            : "Bearer ") + token,
      "Content-Type": splunk
        ? "application/x-www-form-urlencoded"
        : "application/json",
    },
    body: payload,
  });
  if (!res.ok)
    throw Error("Monitoring service returned HTTP " + res.status + ".");
  const chunks = [];
  let n = 0;
  for await (const b of res.body) {
    if ((n += b.length) > 4 * 1048576)
      throw Error("Monitoring response exceeded the report limit.");
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}
module.exports = { inspectHTTPS, networkCheck, readAlerts, publicIPv4 };
