"use strict";
const $ = (id) => document.getElementById(id),
  api = window.network;
let state,
  page = "rooms",
  modalType = "",
  toastTimer,
  lastRoom = "",
  lastChat = "",
  directorySignature = "",
  wiredSignature = "",
  modalAddress = "",
  modalRoom;
const drafts = new Map();
const recipients = new Map();
const pendingMessages = new Set();
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function stageSelectedContext(element, label) {
  const selection = window.getSelection();
  if (
    !selection?.rangeCount ||
    selection.isCollapsed ||
    !element.contains(selection.getRangeAt(0).commonAncestorContainer)
  )
    throw Error("Select the lines you want to share in the output.");
  const excerpt = selection
    .toString()
    .replace(/\b(Bearer\s+)[^\s]+/gi, "$1[redacted]")
    .replace(
      /\b(?:gh[pousr]_[\w]+|github_pat_[\w]+|sk-[\w-]{12,})\b/g,
      "[redacted]",
    );
  const prompt = $("ai-prompt"),
    value = prompt.value + "\n\n" + label + "\n" + excerpt;
  if (value.length > prompt.maxLength)
    throw Error("Select fewer lines for the coding task.");
  if ($("agent-panel").hidden) $("agent-toggle").click();
  prompt.value = value.trimStart();
  prompt.focus();
}
function button(label, fn) {
  const b = el("button", label, "light");
  b.type = "button";
  b.onclick = () => run(fn);
  return b;
}
function notify(msg) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 5500);
}
function cleanError(e) {
  return String(e?.message || e).replace(
    /^Error invoking remote method '[^']+': (?:Error: )?/,
    "",
  );
}
async function run(fn) {
  try {
    await fn();
  } catch (e) {
    notify(cleanError(e));
  }
}
function empty(title, desc, icon = "▱") {
  const box = el("div", undefined, "empty"),
    info = el("div");
  box.append(el("span", icon, "glyph"), info);
  info.append(el("b", title), el("p", desc));
  return box;
}
function row(name, meta, ...controls) {
  const wrap = el("div", undefined, "row"),
    group = el("div");
  group.append(el("strong", name), el("span", meta, "meta"));
  wrap.append(group, ...controls);
  return wrap;
}
function size(n) {
  let v = n,
    i = 0;
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return (i ? v.toFixed(v < 10 ? 1 : 0) : v) + " " + units[i];
}
function time(ms) {
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}
function clock() {
  $("clock").textContent = new Date().toLocaleTimeString([], { hour12: false });
}
clock();
setInterval(clock, 1000);
function nav(p) {
  page = p;
  const roomsPage = ["rooms", "ethernet", "transfers"].includes(p);
  $("room-navigation").hidden = !roomsPage;
  $("room-directory-tab").setAttribute(
    "aria-current",
    p === "rooms" ? "page" : "false",
  );
  for (const v of document.querySelectorAll(".view")) v.hidden = v.id !== p;
  for (const b of document.querySelectorAll("[data-nav]")) {
    const parentActive =
      (roomsPage && b.dataset.nav === "rooms") ||
      (p === "activity" && b.dataset.nav === "security");
    b.classList.toggle("on", b.dataset.nav === p || parentActive);
    b.setAttribute("aria-current", b.dataset.nav === p ? "page" : "false");
  }
  $("crumb").textContent = {
    home: "Home",
    tools: "Tools & Downloads",
    rooms: state?.room?.Name || "Rooms",
    ethernet: "Ethernet",
    transfers: "Transfers",
    activity: "Activity",
    code: "Developer",
    security: "Security",
    settings: "Settings",
  }[p];
  if (p === "code") window.dispatchEvent(new Event("enter-editor"));
  if (p === "security") window.dispatchEvent(new Event("enter-security"));
  window.dispatchEvent(new Event("platform-page"));
}
async function showDirectory() {
  await api.directory();
  render(await api.state());
  nav("rooms");
  window.scrollTo(0, 0);
}
$("room-directory-tab").onclick = () => run(showDirectory);
$("discovery-toggle").onclick = () =>
  run(() => api.discovery(state.discovery.status === "Off"));
document.querySelectorAll("[data-nav]").forEach((b) => {
  b.onclick = () =>
    b.dataset.nav === "rooms" ? run(showDirectory) : nav(b.dataset.nav);
});
function jobList(jobs) {
  if (!jobs.length)
    return [
      empty(
        "No transfers yet",
        "Files you send or receive will appear here.",
        "⇅",
      ),
    ];
  return [...jobs].reverse().map((j) => {
    const wrap = row(
      j.name,
      (j.kind === "upload" ? "↑ Send" : "↓ Receive") +
        " · " +
        j.status +
        " · " +
        size(j.progress) +
        " / " +
        size(j.size),
    );
    const main = wrap.firstChild;
    main.className = "job-main";
    if (!["complete", "cancelled"].includes(j.status)) {
      const p = el("progress", undefined, "progress");
      p.max = j.size || 1;
      p.value = j.progress;
      p.setAttribute("aria-label", j.name + " progress");
      main.append(p);
      wrap.append(button("Cancel", () => api.transfer(j.id, "cancel")));
      if (["queued", "hashing", "uploading", "downloading"].includes(j.status))
        wrap.append(button("Pause", () => api.transfer(j.id, "pause")));
    }
    if (j.error) main.append(el("span", j.error, "error"));
    if (["failed", "paused"].includes(j.status))
      wrap.append(button("Resume", () => api.transfer(j.id, "retry")));
    if (j.kind === "download" && ["complete", "held"].includes(j.status)) {
      main.append(
        el(
          "span",
          j.safety
            ? [
                j.safety.av.message,
                ...j.safety.flags,
                ...(j.safety.image?.notes || []),
              ].join(" ")
            : "Received before file checks were enabled.",
          "meta",
        ),
      );
      wrap.append(button("Recheck", () => api.transfer(j.id, "rescan")));
      if (j.safety?.av.state === "clear" && j.safety.image?.preview)
        wrap.append(
          button("Image preview", () => {
            nav("security");
            window.dispatchEvent(
              new CustomEvent("preview-transfer", { detail: j }),
            );
          }),
        );
      if (j.status === "held" && j.safety && j.safety.av.state !== "blocked")
        wrap.append(
          button("Save after review", async () => {
            if (
              window.confirm(
                "Save " +
                  j.name +
                  " to your download folder despite this file check?",
              )
            )
              await api.transfer(j.id, "release");
          }),
        );
      if (j.status === "complete" && j.safety?.av.state !== "blocked")
        wrap.append(button("Show in folder", () => api.show(j.id)));
    }
    return wrap;
  });
}
function render(s) {
  state = s;
  const discover = s.discovery || { status: "Off", peers: [] };
  $("discovery-status").textContent = discover.status;
  $("discovery-toggle").textContent =
    discover.status === "Off" ? "Enable LAN discovery" : "Stop discovery";
  $("discovery-peers").replaceChildren(
    ...discover.peers.map((d) =>
      row(d.name, d.address + " · advertised device"),
    ),
  );
  window.dispatchEvent(new Event("room-state"));
  const r = s.room;
  const portsKey = JSON.stringify([s.ethernet, s.ethernetError]);
  if (portsKey !== wiredSignature) {
    wiredSignature = portsKey;
    const ports = (s.ethernet || []).flatMap((port) =>
      port.addresses.length
        ? port.addresses.map((address) =>
            row(
              port.name,
              address,
              button("Create wired room", () => openModal("create", address)),
              button("Join wired room", () => openModal("join", address)),
            ),
          )
        : [row(port.name, "Cable connected · Waiting for an IPv4 address")],
    );
    $("wired-ports").replaceChildren(
      ...(ports.length
        ? ports
        : [
            empty(
              s.ethernetError
                ? "Adapter status unavailable"
                : s.ethernet
                  ? "No Ethernet connection"
                  : "Checking wired adapters…",
              "Connect an Ethernet cable to your router, switch or teammate’s computer.",
              "⇄",
            ),
          ]),
    );
  }
  $("host-status").textContent = s.hostStopping
    ? "Stopping…"
    : s.hostPort
      ? "Listening on port " + s.hostPort
      : "Stopped";
  $("host-start").hidden = !!s.hostPort;
  $("host-stop").hidden = !s.hostPort;
  $("host-stop").disabled = s.hostStopping;
  $("directory").hidden = !!r;
  $("room").hidden = !r;
  if (page === "rooms") $("crumb").textContent = r?.Name || "Rooms";
  $("version").textContent = "Version " + s.version;
  $("footer-state").textContent = r
    ? s.connection
    : s.ips.length
      ? "Local network available"
      : "Loopback only";
  $("room-count").textContent =
    s.rooms.length + (s.rooms.length === 1 ? " ROOM" : " ROOMS");
  const directoryKey = JSON.stringify(
    s.rooms.map((room) => [room, room.expires * 1000 <= Date.now()]),
  );
  if (directorySignature !== directoryKey) {
    directorySignature = directoryKey;
    for (const id of drafts.keys()) {
      if (!s.rooms.some((room) => room.id === id)) drafts.delete(id);
    }
    $("recents").replaceChildren(
      ...(s.rooms.length
        ? s.rooms.map((x) => {
            const expired = x.expires * 1000 <= Date.now();
            return row(
              x.name,
              (x.hosted ? "Hosted here" : "Remote room") +
                " · " +
                (expired
                  ? "Expired"
                  : x.connection +
                    " · Expires " +
                    new Date(x.expires * 1000).toLocaleString()),
              expired
                ? button("Remove", () => api.forget(x.id))
                : button("Open room", () => api.enter(x.id)),
            );
          })
        : [
            empty(
              "No rooms yet",
              "Create a room or join one with an invitation.",
            ),
          ]),
    );
  }
  $("job-count").textContent =
    s.jobs.filter(
      (j) => !["complete", "cancelled", "failed", "paused"].includes(j.status),
    ).length || "";
  $("all-jobs").replaceChildren(...jobList(s.jobs));
  $("events").replaceChildren(
    ...[...s.activity].reverse().map((a) => {
      const p = el("div");
      p.append(el("time", time(a.time)), el("span", a.message));
      return p;
    }),
  );
  $("folder-name").textContent = s.folder;
  if (document.activeElement !== $("parallel"))
    $("parallel").value = s.parallel;
  $("interfaces").textContent = s.ips.join(" · ") || "Loopback only";
  $("store-status").textContent = s.secure
    ? "OS-encrypted session file"
    : "Memory only";
  if (!r) {
    lastRoom = "";
    lastChat = "";
    return;
  }
  if (lastRoom !== r.Room) {
    $("chat-text").value = drafts.get(r.Room)?.text || "";
    lastRoom = r.Room;
  }
  $("room-name").textContent = r.Name;
  const recipient = $("chat-recipient"),
    chosen = recipients.get(r.Room) || "",
    others = r.Members.filter((m) => m.ID !== s.member);
  const choices = [
    ["", "Everyone in room"],
    ...others.map((m) => [m.ID, "Direct · " + m.Name]),
  ];
  if (chosen && !choices.some((c) => c[0] === chosen))
    choices.push([chosen, "Recipient left · choose another"]);
  const choiceKey = JSON.stringify(choices);
  if (recipient.dataset.choices !== choiceKey) {
    recipient.replaceChildren(
      ...choices.map(([id, name]) => new Option(name, id)),
    );
    recipient.dataset.choices = choiceKey;
  }
  recipient.value = chosen;
  $("room-id").textContent = "ID " + r.Room;
  $("chat-form").querySelector("button").disabled = pendingMessages.has(r.Room);
  $("status").textContent = s.connection;
  $("wired-status").hidden = !s.wired;
  $("wired-status").textContent = s.wired ? "Ethernet · " + s.wired : "";
  $("site-panel").hidden = !s.hosted && !r.Site;
  $("site-share").hidden = !s.hosted || r.Site;
  $("site-stop").hidden = !s.hosted || !r.Site;
  $("site-open").hidden = !r.Site;
  $("site-status").textContent = r.Site
    ? "Available to members of this room."
    : "Share a static website with this room. Choose its published folder containing index.html.";
  const msgs = r.Events.filter((e) => ["chat", "direct"].includes(e.Kind)),
    signature = r.Room + ":" + (msgs.at(-1)?.Seq || 0);
  if (signature !== lastChat) {
    lastChat = signature;
    const box = $("messages"),
      near = box.scrollHeight - box.scrollTop - box.clientHeight < 65;
    box.replaceChildren(
      ...(msgs.length
        ? msgs.map((m) => {
            const item = el("div", undefined, "message");
            const line = el("p"),
              group = el("span", undefined, "copy-group");
            const words = el("span", m.Text, "message-text");
            const copy = button("Copy", async () => {
              await api.copyMessage(m.Seq, r.Room);
              notify("Message copied.");
            });
            copy.className = "message-copy";
            copy.setAttribute("aria-label", "Copy message");
            words.onpointerenter = () => group.classList.add("show-copy");
            group.onpointerleave = () => group.classList.remove("show-copy");
            group.append(words, copy);
            line.append(group);
            item.append(el("b", m.Sender), el("time", time(m.Time)), line);
            if (m.Kind === "direct")
              item.prepend(
                el(
                  "small",
                  "Direct to " +
                    (m.To === s.member
                      ? "you"
                      : r.Members.find((member) => member.ID === m.To)?.Name ||
                        "former member") +
                    " · ",
                ),
              );
            for (const link of new Set(
              (m.Text.match(/https?:\/\/[^\s<>"']+/gi) || []).slice(0, 8),
            )) {
              const addr = link.replace(/[.,;!]+$/, "");
              const check = button("Check link", () => {
                nav("security");
                window.dispatchEvent(
                  new CustomEvent("inspect-shared-link", { detail: addr }),
                );
              });
              check.title = addr;
              item.append(check);
            }
            return item;
          })
        : [el("p", "No messages yet.", "quiet")]),
    );
    if (near) box.scrollTop = box.scrollHeight;
  }
  $("members").replaceChildren(
    ...r.Members.map((m) => {
      const div = el("div", undefined, "row");
      const p = el("span", undefined, "person");
      p.append(
        el("i", undefined, "led " + (m.Online ? "online" : "")),
        el("b", m.Name),
      );
      div.append(
        p,
        el(
          "small",
          m.ID === s.member ? "You" : m.Online ? "Online" : "Offline",
          "meta",
        ),
      );
      return div;
    }),
  );
  $("files").replaceChildren(
    ...[...r.Files].reverse().map((f) =>
      row(
        f.Name,
        size(f.Size) + " · " + f.Sender + " · " + time(f.Time),
        button("Download", () => api.receive(f.ID, r.Room)),
      ),
    ),
  );
  $("room-jobs").replaceChildren(
    ...jobList(s.jobs.filter((j) => j.room === r.Room)),
  );
}
api.onState(render);
api
  .state()
  .then(render)
  .catch((e) => notify(cleanError(e)));
nav("home");
function field(name, label, type = "text", value = "") {
  const l = el("label", label),
    i = el(type === "textarea" ? "textarea" : "input");
  if (type !== "textarea") i.type = type;
  else i.rows = 4;
  i.name = name;
  i.value = value;
  i.autocomplete = "off";
  l.append(i);
  return l;
}
function openModal(type, address = "") {
  modalType = type;
  modalAddress = address;
  modalRoom = state.room?.Room;
  $("form-error").textContent = "";
  const f = $("fields");
  f.replaceChildren();
  const titles = {
    create: "Create room",
    join: "Join room",
    leave: "Leave room",
    stopHost: "Stop server",
  };
  $("modal-title").textContent = titles[type].toUpperCase();
  $("submit").textContent = titles[type];
  if (type === "create") {
    f.append(
      field("name", "Room name"),
      field("password", "Room password (optional)", "password"),
      field("readonly", "Guests can only read and download", "checkbox", "yes"),
      field("display", "Your display name", "text", state.display),
      el(
        "p",
        "This desktop hosts the room on your network. Keep it open while sharing.",
      ),
    );
    const det = el("details");
    det.append(
      el("summary", "Use a standalone server"),
      el(
        "p",
        "Use an existing HTTPS room server and its creation key. The room stays online when you close this app.",
      ),
      field("origin", "HTTPS server address", "url"),
      field("admin", "Server creation key", "password"),
    );
    if (!address && state.ips.length > 1) {
      const label = el("label", "Host network address"),
        select = el("select");
      select.name = "lan";
      const auto = el("option", "Automatic");
      auto.value = "";
      select.append(auto);
      for (const address of state.ips) {
        const opt = el("option", address);
        opt.value = address;
        select.append(opt);
      }
      label.append(select);
      f.append(label);
    }
    if (!address) f.append(det);
  } else if (type === "join") {
    f.append(
      field("invite", "Room invitation", "textarea"),
      field("password", "Room password (if required)", "password"),
      field("display", "Your display name", "text", state.display),
      el(
        "p",
        "Join only through an invitation you trust. A LAN invitation also identifies the host certificate.",
      ),
    );
  } else if (type === "stopHost") {
    f.append(
      el(
        "p",
        "Stopping disconnects everyone in rooms hosted here and ends website sharing. Start the server again to reopen unexpired rooms.",
      ),
    );
  } else
    f.append(
      el(
        "p",
        "Leaving removes you from this room and cancels its unfinished transfers. To stay joined, select Workspace.",
      ),
    );
  if (address) f.append(el("p", "Ethernet adapter · " + address));
  f.querySelectorAll('[name="name"],[name="display"],[name="invite"]').forEach(
    (i) => (i.required = true),
  );
  $("modal").showModal();
}
document
  .querySelectorAll("[data-open]")
  .forEach((b) => (b.onclick = () => openModal(b.dataset.open)));
$("close").onclick = $("dismiss").onclick = () => $("modal").close();
$("modal-form").onsubmit = async (e) => {
  e.preventDefault();
  const b = $("submit");
  b.disabled = true;
  const d = Object.fromEntries(new FormData(e.target));
  if (modalAddress) d.wired = modalAddress;
  try {
    if (modalType === "leave") await api.leave(modalRoom);
    else await api[modalType](d);
    if (modalType === "create" || modalType === "join") nav("rooms");
    $("modal").close();
    render(await api.state());
  } catch (err) {
    $("form-error").textContent = cleanError(err);
  } finally {
    b.disabled = false;
  }
};
$("back").onclick = $("workspace").onclick = () => run(showDirectory);
$("leave").onclick = () => openModal("leave");
$("copy").onclick = () =>
  run(async () => {
    await api.invite(state.room.Room);
    notify("Invitation copied. Share it privately.");
  });
$("pick").onclick = () => run(() => api.send(state.room.Room));
$("folder").onclick = () => run(() => api.folder());
$("parallel").onchange = () =>
  run(() => api.parallel(Number($("parallel").value)));
$("host-start").onclick = () => run(() => api.startHost());
$("host-stop").onclick = () => openModal("stopHost");
$("site-share").onclick = () => run(() => api.shareSite(state.room.Room));
$("site-stop").onclick = () => run(() => api.stopSite(state.room.Room));
$("site-open").onclick = () => run(() => api.openSite(state.room.Room));
function applyTheme(value) {
  const select = $("theme");
  select.value = value;
  if (!select.value) select.value = "original";
  document.documentElement.dataset.theme = select.value;
  drawGlobe();
}
applyTheme(localStorage.getItem("desktop-theme") || "original");
$("theme").onchange = () => {
  applyTheme($("theme").value);
  localStorage.setItem("desktop-theme", $("theme").value);
};
$("chat-text").oninput = (e) => {
  if (state.room) drafts.set(state.room.Room, { text: e.target.value });
};
$("chat-recipient").onchange = () => {
  if (!state.room) return;
  recipients.set(state.room.Room, $("chat-recipient").value);
  drafts.set(state.room.Room, { text: $("chat-text").value });
};
$("chat-form").onsubmit = async (e) => {
  e.preventDefault();
  const input = $("chat-text"),
    text = input.value.trim();
  const room = state.room?.Room;
  if (!text || !room || pendingMessages.has(room)) return;
  const draft = drafts.get(room) || { text: input.value };
  draft.key ??= crypto.randomUUID().replaceAll("-", "");
  drafts.set(room, draft);
  const b = e.target.querySelector("button");
  pendingMessages.add(room);
  b.disabled = true;
  try {
    await api.chat(text, draft.key, room, recipients.get(room) || "");
    if (drafts.get(room) === draft) {
      drafts.delete(room);
      if (state.room?.Room === room) input.value = "";
    }
  } catch (err) {
    notify(cleanError(err));
  } finally {
    pendingMessages.delete(room);
    if (state.room?.Room === room) {
      b.disabled = false;
      if (page === "rooms") input.focus();
    }
  }
};
for (const name of ["dragover", "drop"])
  document.addEventListener(name, (e) => e.preventDefault());
const drop = $("drop");
drop.ondragover = (e) => {
  e.preventDefault();
  drop.classList.add("over");
};
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  run(() => api.drop(Array.from(e.dataTransfer.files), state.room.Room));
};
function drawGlobe() {
  const c = $("globe"),
    w = c.clientWidth,
    h = c.clientHeight;
  if (!w || !h) return;
  const d = devicePixelRatio;
  c.width = w * d;
  c.height = h * d;
  const g = c.getContext("2d");
  g.scale(d, d);
  const style = getComputedStyle(c);
  const color = (key) => style.getPropertyValue(key).trim();
  g.fillStyle = color("--screen");
  g.fillRect(0, 0, w, h);
  g.lineWidth = 0.5;
  g.strokeStyle = color("--grid");
  for (let x = 0; x < w; x += 22) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, h);
    g.stroke();
  }
  for (let y = 0; y < h; y += 22) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
  }
  const cx = w * 0.77,
    cy = h * 0.5,
    rad = Math.min(h * 0.365, w * 0.156),
    tau = Math.PI * 2;
  function proj(lat, lon) {
    const x = Math.cos(lat) * Math.cos(lon),
      y = Math.sin(lat),
      z = Math.cos(lat) * Math.sin(lon);
    const yy = y * 0.96 - z * 0.28,
      zz = y * 0.28 + z * 0.96;
    return [
      cx + rad * (x * 0.92 - yy * 0.39),
      cy + rad * (x * 0.39 + yy * 0.92),
      zz,
    ];
  }
  function curve(points, color) {
    g.strokeStyle = color;
    g.beginPath();
    let pen = false;
    for (const [x, y, z] of points) {
      if (z < 0) {
        pen = false;
        continue;
      }
      if (pen) g.lineTo(x, y);
      else g.moveTo(x, y);
      pen = true;
    }
    g.stroke();
  }
  g.lineWidth = 1;
  for (let k = -8; k <= 8; k++) {
    const pts = [];
    for (let t = 0; t <= 128; t++)
      pts.push(proj((k * Math.PI) / 18, (t * tau) / 128));
    curve(pts, color("--green"));
  }
  for (let k = 0; k < 36; k++) {
    const pts = [];
    for (let t = 0; t <= 64; t++)
      pts.push(proj(-Math.PI / 2 + (Math.PI * t) / 64, (k * tau) / 36));
    curve(pts, color("--green"));
  }
  g.strokeStyle = color("--green");
  g.beginPath();
  g.arc(cx, cy, rad, 0, tau);
  g.stroke();
  g.strokeStyle = "#9dafa0";
  g.setLineDash([3, 6]);
  g.beginPath();
  g.ellipse(cx, cy, rad * 1.53, rad * 0.42, -0.43, 0, tau);
  g.stroke();
  g.setLineDash([]);
  for (const [x, y] of [
    [-0.96, -0.7],
    [1.22, 0.58],
    [-1.36, 0.64],
  ]) {
    g.fillStyle = "#ff6bc9";
    g.fillRect(cx + rad * x - 3, cy + rad * y - 3, 6, 6);
  }
}
new ResizeObserver(drawGlobe).observe($("globe"));
