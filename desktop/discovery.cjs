"use strict";
const dgram = require("node:dgram"),
  os = require("node:os"),
  { randomUUID } = require("node:crypto");
const group = "239.255.84.27",
  port = 43879;
function createDiscovery(onChange) {
  const id = randomUUID(),
    peers = new Map();
  let socket,
    interval,
    status = "Off";
  function read() {
    const now = Date.now();
    for (const [key, p] of peers) if (now - p.seen > 45000) peers.delete(key);
    return { status, peers: [...peers.values()] };
  }
  function close() {
    clearInterval(interval);
    if (socket) {
      try {
        socket.close();
      } catch {}
      socket = null;
    }
    peers.clear();
    status = "Off";
    onChange();
  }
  async function enable() {
    if (socket) return;
    const udp = dgram.createSocket({ type: "udp4", reuseAddr: true });
    socket = udp;
    const local = Object.values(os.networkInterfaces())
      .flat()
      .filter((a) => a?.family === "IPv4" && !a.internal);
    const ipNum = (s) =>
      s.split(".").reduce((n, part) => (n << 8) | Number(part), 0);
    udp.on("message", (packet, peer) => {
      if (
        packet.length > 600 ||
        (peers.size >= 200 && !peers.has(peer.address)) ||
        !local.some(
          (a) =>
            (ipNum(peer.address) & ipNum(a.netmask)) ===
            (ipNum(a.address) & ipNum(a.netmask)),
        )
      )
        return;
      let m;
      try {
        m = JSON.parse(packet);
      } catch {
        return;
      }
      if (
        m?.app !== "unsocial-discovery/1" ||
        typeof m.id !== "string" ||
        m.id === id ||
        typeof m.name !== "string" ||
        !m.name.trim() ||
        m.name.length > 80 ||
        /[\x00-\x1f]/.test(m.name)
      )
        return;
      peers.set(peer.address, {
        name: m.name,
        address: peer.address,
        seen: Date.now(),
      });
      onChange();
    });
    try {
      await new Promise((res, rej) => {
        udp.once("error", rej);
        udp.bind(port, "0.0.0.0", res);
      });
      udp.setMulticastTTL(1);
      let joined = 0;
      for (const a of local) {
        try {
          udp.addMembership(group, a.address);
          joined++;
        } catch {}
      }
      if (!joined) throw Error("No multicast-capable LAN interface available.");
      const beacon = Buffer.from(
        JSON.stringify({
          app: "unsocial-discovery/1",
          id,
          name: os.hostname().slice(0, 80),
        }),
      );
      const send = () => {
        if (socket !== udp) return;
        for (const a of local)
          try {
            udp.setMulticastInterface(a.address);
            udp.send(beacon, port, group, () => {});
          } catch {}
        read();
        onChange();
      };
      status = "Advertising on local network";
      udp.on("error", () => {
        if (socket === udp) close();
      });
      send();
      interval = setInterval(send, 15000);
      interval.unref();
    } catch (e) {
      close();
      throw e;
    }
  }
  return { enable, close, read };
}
module.exports = { createDiscovery };
