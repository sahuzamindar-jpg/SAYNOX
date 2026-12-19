const $ = (id) => document.getElementById(id);
const show = (v) => ["lobby", "wait", "game", "over"].forEach((x) => ($(x).hidden = x !== v));
let ws, model, stream, isHost = false, live = false, solo = false, busy = false;
let shotGap = 500, kits = 2, myHp = 100, roomCode, myId, target, players = [], cur = 0, nextShot = 0, scanMs = 0, ticking = false, kills = 0, ac;
const cv = document.createElement("canvas"), cx = cv.getContext("2d");
const H = 192; // scan strip height in pixels: a thin strip = very fast scan
let zoom = 1;

// mag = bullets, rl = full reload seconds (when mag is empty), d = solo damage range
const G = [
  { k: "smg", n: "SMG", mag: 12, rl: 0.8, d: [6, 9] },
  { k: "ar", n: "AR", mag: 8, rl: 1.4, d: [10, 14] },
  { k: "shotgun", n: "Shotgun", mag: 4, rl: 2.2, d: [25, 35] },
  { k: "sniper", n: "Sniper", mag: 3, rl: 2.5, d: [40, 50] },
];
G.forEach((g) => { g.ammo = g.mag; g.rt = 0; });

// Small side-view gun pictures drawn as SVG (no image files, so nothing to load).
const ICON = {
  smg: '<rect x="18" y="16" width="12" height="5" rx="1"/><rect x="30" y="14" width="50" height="12" rx="2"/><rect x="44" y="10" width="14" height="4"/><rect x="80" y="17" width="26" height="5"/><rect x="104" y="15" width="7" height="9" rx="1"/><rect x="52" y="26" width="9" height="16" rx="1"/><polygon points="36,26 46,26 42,40 34,40"/>',
  ar: '<polygon points="4,14 26,16 26,28 4,30"/><rect x="26" y="14" width="44" height="13" rx="2"/><rect x="38" y="9" width="22" height="5" rx="1"/><rect x="70" y="15" width="26" height="10" rx="1"/><rect x="96" y="18" width="18" height="4"/><rect x="112" y="16" width="6" height="8" rx="1"/><polygon points="48,27 58,27 62,41 52,41"/><polygon points="32,27 40,27 38,40 31,40"/>',
  shotgun: '<polygon points="2,16 28,18 28,28 6,35"/><rect x="28" y="16" width="22" height="11" rx="2"/><rect x="50" y="16" width="66" height="6"/><rect x="50" y="23" width="56" height="4"/><rect x="68" y="24" width="20" height="8" rx="3"/><polygon points="36,27 43,27 41,37 34,37"/><rect x="112" y="12" width="3" height="4"/>',
  sniper: '<polygon points="0,16 30,17 30,28 6,33"/><rect x="30" y="17" width="26" height="9" rx="1"/><rect x="38" y="6" width="38" height="7" rx="3.5"/><rect x="45" y="13" width="3" height="4"/><rect x="66" y="13" width="3" height="4"/><rect x="56" y="19" width="56" height="4"/><rect x="110" y="17" width="8" height="8" rx="1"/><rect x="44" y="26" width="7" height="9" rx="1"/><polygon points="36,26 42,26 40,37 34,37"/><polygon points="88,23 91,23 84,41 81,41"/><polygon points="94,23 97,23 103,41 100,41"/>',
};

function goFull() {
  try {
    const e = document.documentElement;
    const p = (e.requestFullscreen || e.webkitRequestFullscreen).call(e);
    p && p.catch && p.catch(() => {});
  } catch (err) {}
}

async function scan() {
  const v = $("cam");
  if (!v.videoWidth) { cv.width = 86; cv.height = H; await model.detect(cv, 3, 0.55); return false; } // warm-up
  const sw = innerWidth, sh = innerHeight, s = Math.max(sw / v.videoWidth, sh / v.videoHeight);
  const [px, py] = aimPoint();
  const vh = sh / s / zoom, bw = vh * 0.45; // visible height (zoom-aware) and strip width
  const sx = Math.min(Math.max(px - bw / 2, 0), v.videoWidth - bw);
  const sy = Math.min(Math.max(py - vh / 2, 0), v.videoHeight - vh);
  const k = H / vh;
  cv.width = Math.round(bw * k); cv.height = H;
  cx.drawImage(v, sx, sy, bw, vh, 0, 0, cv.width, H);
  const r = await model.detect(cv, 3, 0.55);
  const x = (px - sx) * k, y = (py - sy) * k;
  return r.some((o) => o.class === "person" && x > o.bbox[0] && x < o.bbox[0] + o.bbox[2] && y > o.bbox[1] && y < o.bbox[1] + o.bbox[3]);
}

async function prep() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    $("cam").srcObject = stream;
    await tf.ready();
    model = await cocoSsd.load({ base: "lite_mobilenet_v2" });
    await scan(); // warm-up so the first real shot isn't slow
    $("ld").textContent = "Ready";
    if (solo) begin();
  } catch (e) { $("ld").textContent = "Allow camera access and reload the page"; }
}

// ---------- target list: "None" + every other living player ----------
function renderPl() {
  const o = players.filter((p) => p.id !== myId && p.alive);
  if (target !== "none" && !o.some((p) => p.id === target)) target = o[0] ? o[0].id : "none";
  const box = $("pl");
  box.innerHTML = "";
  if (solo) return;
  const add = (id, name) => {
    const b = document.createElement("button");
    b.textContent = name; if (id === target) b.className = "sel";
    b.onclick = () => { target = id; renderPl(); };
    box.appendChild(b);
  };
  add("none", "None");
  o.forEach((p) => add(p.id, p.name));
}

function toast(t) {
  const e = $("toast");
  e.textContent = t; e.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (e.hidden = true), 2500);
}

function connect(code) {
  ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws?room=" + code);
  ws.onopen = () => {
    roomCode = code;
    ws.send(JSON.stringify({ t: "name", name: $("name").value.trim() || "Player" }));
  };
  ws.onerror = () => ($("msg").textContent = "Connection failed");
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "full" || m.t === "busy") {
      $("msg").textContent = m.t === "full" ? "Room is full" : "Game already started";
      try { ws.close(); } catch (e) {}
    }
    if (m.t === "you") {
      myId = m.id; enterRoom();
      $("rc").textContent = roomCode; show("wait"); prep();
    }
    if (m.t === "kill") { kills++; $("kills").textContent = "Kills " + kills; }
    if (m.t === "list") { isHost = m.host === myId; $("start").hidden = !isHost; players = m.list; $("cnt").textContent = players.length + (players.length === 1 ? " player" : " players"); renderPl(); }
    if (m.t === "start") begin();
    if (m.t === "dmg") { dmgText("-" + m.d); hitMarker(); }
    if (m.t === "out") toast(m.name + " was eliminated");
    if (m.t === "hp") {
      const c = Math.round((255 * m.hp) / 100);
      $("hpb").style.width = m.hp + "%";
      $("hpb").style.background = `rgb(255,${c},${c})`;
      $("hpt").textContent = m.hp;
      myHp = m.hp;
      if (m.heal) { kits = m.kits; kitUi(); dmgText("+30"); }
      else {
        $("game").classList.remove("flash"); void $("game").offsetWidth; $("game").classList.add("flash");
        navigator.vibrate && navigator.vibrate(120);
      }
    }
    if (m.t === "over") {
      live = false; document.body.classList.remove("live", "room");
      $("res").textContent = m.win ? "You won" : "You lost"; show("over");
    }
  };
}

// "Rotate your phone" notice: shown in portrait once you are inside a room.
function enterRoom() { document.body.classList.add("room"); }
$("rotok").onclick = () => document.body.classList.add("rotok");

$("create").onclick = () => {
  goFull();
  connect(Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join(""));
};
$("join").onclick = () => {
  const c = $("code").value.trim().toUpperCase();
  if (c.length !== 4) return ($("msg").textContent = "Enter a 4-character code");
  goFull(); connect(c);
};
$("solo").onclick = () => {
  goFull(); solo = true; enterRoom();
  $("rc").textContent = "Practice"; $("cnt").hidden = true; $("start").hidden = true;
  show("wait"); prep();
};
$("start").onclick = () => {
  if (!model) return ($("ld").textContent = "Still loading, wait a moment...");
  goFull(); ws.send(JSON.stringify({ t: "start" }));
};
// Two taps to exit, so you can't leave a match by accident.
$("again").onclick = () => { show("wait"); enterRoom(); };
$("exit").onclick = () => {
  const b = $("exit");
  if (b.dataset.arm) return location.reload();
  b.dataset.arm = 1; b.textContent = "Tap again";
  setTimeout(() => { delete b.dataset.arm; b.textContent = "Exit"; }, 2000);
};

function begin() {
  if (!model || live) return;
  live = true; show("game"); setScope(false); kits = 2; myHp = 100; $("kit").hidden = solo; kitUi();
  document.body.classList.remove("rotok"); document.body.classList.add("live");
  G.forEach((g) => { g.ammo = g.mag; g.rt = 0; });
  nextShot = 0; kills = 0; $("kills").textContent = "Kills 0"; $("kills").hidden = solo;
  $("hpb").style.width = "100%"; $("hpb").style.background = "#fff"; $("hpt").textContent = 100;
  ui(); renderPl();
  if (!ticking) { ticking = true; setInterval(ui, 100); }
  try { screen.orientation.lock("landscape").catch(() => {}); } catch (e) {}
}

// ---------- gun switching: only changes a variable, so it is instant ----------
function swapGun(d) { cur = (cur + d + G.length) % G.length; ui(); }
$("gun").onclick = () => swapGun(1);
(function swipe() {
  const a = $("gsw-area");
  let x0 = null;
  a.addEventListener("pointerdown", (e) => { x0 = e.clientX; });
  a.addEventListener("pointerup", (e) => {
    if (x0 === null) return;
    const dx = e.clientX - x0; x0 = null;
    if (Math.abs(dx) > 28) {
      swapGun(dx < 0 ? 1 : -1);
      a.classList.add("nudge"); setTimeout(() => a.classList.remove("nudge"), 120);
    }
  });
  a.addEventListener("pointercancel", () => (x0 = null));
})();

function reload(g) {
  g.rt = Date.now() + g.rl * 1000;
  setTimeout(() => { g.ammo = g.mag; g.rt = 0; ui(); }, g.rl * 1000);
}

let lastIcon = "";
function ui() {
  const g = G[cur], now = Date.now(), left = g.rt - now, r = g.rt && left > 0;
  if (lastIcon !== g.k) { $("gico").innerHTML = ICON[g.k]; lastIcon = g.k; }
  $("gname").textContent = g.n;
  $("gammo").textContent = r ? "Reloading" : g.ammo + "/" + g.mag;
  $("fire").classList.toggle("lock", !!r || now < nextShot);
  $("rl").hidden = !r;
  if (!$("scopeUI").hidden) {
    $("sHp").textContent = myHp; $("sHpBar").style.width = myHp + "%";
    $("sAm").textContent = g.ammo; $("sAmBar").style.width = (g.ammo / g.mag) * 100 + "%";
  }
  const gl = nextShot - now; // ring also runs during the short pause after every shot
  $("rprog").style.strokeDashoffset = r ? 100 * (left / (g.rl * 1000)) : gl > 0 ? 100 * (gl / shotGap) : 100;
  if (r) {
    $("rl").style.background = `conic-gradient(#ffffffb3 ${(1 - left / (g.rl * 1000)) * 100}%,#0006 0)`;
    $("rlt").textContent = (left / 1000).toFixed(1);
  }
}

function aimPoint() {
  const v = $("cam"), sw = innerWidth, sh = innerHeight;
  const s = Math.max(sw / v.videoWidth, sh / v.videoHeight);
  return [(sw / 2 - (sw - v.videoWidth * s) / 2) / s, (sh / 2 - (sh - v.videoHeight * s) / 2) / s];
}

function dmgText(t) {
  const d = document.createElement("div");
  d.className = "dmg"; d.textContent = t;
  d.style.marginLeft = (Math.random() * 60 - 30) + "px";
  $("game").appendChild(d);
  setTimeout(() => d.remove(), 800);
}

// Muzzle flash at the crosshair (CSS only, removed right after).
function flash(k) {
  const f = document.createElement("div");
  f.className = "mf " + k; $("game").appendChild(f);
  setTimeout(() => f.remove(), 160);
}
// White X on the crosshair when a shot really hits a person.
function hitMarker() {
  const h = $("hm");
  h.classList.remove("on"); void h.getBoundingClientRect(); h.classList.add("on");
}
// Pause between shots: 0.5s, or longer on a slow phone (1.5x its measured scan time).
const gap = () => Math.max(500, Math.round(scanMs * 1.5));

// Detection runs only when you fire, one scan at a time, so the camera stays smooth.
$("fire").addEventListener("pointerdown", async () => {
  const v = $("cam"), g = G[cur], now = Date.now();
  if (!live || busy || !v.videoWidth || g.rt || now < nextShot) return;
  if (!document.fullscreenElement) goFull();
  busy = true; g.ammo--; shotGap = gap(); nextShot = now + shotGap;
  if (g.ammo <= 0) reload(g);
  ui();
  flash(g.k);
  let hit = false;
  try {
    const t0 = performance.now();
    hit = await scan();
    const dt = performance.now() - t0;
    scanMs = scanMs ? scanMs * 0.6 + dt * 0.4 : dt;
  } catch (e) {}
  busy = false;
  if (hit && live) {
    if (solo) { dmgText("-" + (g.d[0] + Math.floor(Math.random() * (g.d[1] - g.d[0] + 1)))); hitMarker(); }
    else if (target && target !== "none") ws.send(JSON.stringify({ t: "hit", target, gun: g.k }));
  }
});

function setZoom(z) {
  zoom = z; $("cam2").style.transform = `scale(${z})`; $("zlab").textContent = z + "×";
  document.querySelectorAll("#zbar button").forEach((b) => b.classList.toggle("on", +b.dataset.z === z));
}
document.querySelectorAll("#zbar button").forEach((b) => (b.onclick = () => setZoom(+b.dataset.z)));

// One Scope button opens the zoom bar (starts at 1.5x); tap it again to close and go back to 1x.
function setScope(on) {
  $("zbar").hidden = !on; $("scope").classList.toggle("on", on);
  $("scopeUI").hidden = !on; $("game").classList.toggle("scoped", on);
  const c = $("cam2"); // the zoomed picture lives only inside the lens; the camera feed runs only while scoped
  if (on) {
    Object.assign(c.style, { width: innerWidth + "px", height: innerHeight + "px", marginLeft: -innerWidth / 2 + "px", marginTop: -innerHeight / 2 + "px" });
    if (c.srcObject !== stream) c.srcObject = stream;
    c.play && c.play().catch(() => {});
  } else c.srcObject = null;
  setZoom(on ? 1.5 : 1);
}
$("scope").onclick = () => setScope($("zbar").hidden);

// Medkit: 2 per match, +30 HP. The server checks everything; this just sends the request.
function kitUi() {
  $("kit").querySelector("b").textContent = kits;
  $("kit").classList.toggle("lock", kits <= 0);
}
$("kit").onclick = () => {
  if (!live || solo || kits <= 0 || myHp >= 100) return;
  kits--; kitUi();
  ws.send(JSON.stringify({ t: "heal" }));
};

// ---- 3D hands + gun made from blocks (Three.js). Drawn only while it animates, so it costs almost nothing. ----
(function () {
  if (!window.THREE) return;
  const T = THREE, cv3 = $("g3d");
  const R = new T.WebGLRenderer({ canvas: cv3, alpha: true, antialias: true });
  const sc = new T.Scene(), cam = new T.PerspectiveCamera(45, 1, 0.1, 10);
  sc.add(new T.AmbientLight(0xffffff, 0.85));
  const dl = new T.DirectionalLight(0xffffff, 0.9); dl.position.set(1, 2, 2); sc.add(dl);
  const M = {}, skin = 0xc68642, sleeve = 0x222831, dark = 0x15181a;
  const mat = (c) => M[c] || (M[c] = new T.MeshLambertMaterial({ color: c }));
  const box = (g, w, h, d, c, x, y, z, rx = 0) => {
    const m = new T.Mesh(new T.BoxGeometry(w, h, d), mat(c)); m.position.set(x, y, z); m.rotation.x = rx; g.add(m);
  };
  const tube = (g, r, l, c, x, y, z) => {
    const m = new T.Mesh(new T.CylinderGeometry(r, r, l, 10), mat(c)); m.rotation.x = Math.PI / 2; m.position.set(x, y, z); g.add(m);
  };
  const SPEC = { smg: [0x3a3f45, 0.7, -0.35], ar: [0x3b4a3a, 1.0, -0.55], shotgun: [0x5a3a22, 1.0, -0.5], sniper: [0x2a3440, 1.3, -0.65] };
  function mk(k) {
    const [c, L, lh] = SPEC[k] || SPEC.ar, g = new T.Group();
    box(g, 0.1, 0.14, L, c, 0, 0, -L / 2 + 0.15);                 // body
    tube(g, 0.025, 0.35, dark, 0, 0.02, 0.15 - L - 0.02);         // barrel
    box(g, 0.07, 0.2, 0.09, dark, 0, -0.15, 0.08, 0.2);           // grip
    if (k !== "shotgun") box(g, 0.07, 0.28, 0.1, dark, 0, -0.2, -L * 0.35, k === "ar" ? 0.15 : 0); // magazine
    if (k !== "smg") box(g, 0.09, 0.16, 0.32, k === "shotgun" ? 0x6b4a2c : c, 0, -0.03, 0.42);   // stock
    if (k === "sniper") tube(g, 0.05, 0.5, 0x111111, 0, 0.14, -0.2);                             // scope
    if (k === "shotgun") box(g, 0.11, 0.09, 0.3, 0x6b4a2c, 0, -0.1, -0.45);                      // pump
    box(g, 0.12, 0.16, 0.14, skin, 0, -0.17, 0.08);                    // right hand
    box(g, 0.13, 0.13, 0.5, sleeve, 0.03, -0.28, 0.45, -0.3);          // right sleeve
    box(g, 0.12, 0.1, 0.18, skin, -0.01, -0.12, lh);                   // left hand
    box(g, 0.13, 0.13, 0.55, sleeve, -0.12, -0.28, lh + 0.4, 0.1);     // left sleeve
    return g;
  }
  const cache = {}, A = { kick: -1e9, rl: -1e9, rd: 1, sw: -1e9 }, base = { x: 0.28, y: -0.36, z: -0.85 };
  let gun, shown = "", run = false, sized = false;
  function size() {
    const w = cv3.clientWidth, h = cv3.clientHeight; if (!w) return false;
    R.setPixelRatio(Math.min(devicePixelRatio, 1.5)); R.setSize(w, h, false);
    cam.aspect = w / h; cam.updateProjectionMatrix(); return true;
  }
  function draw() {
    const n = performance.now(); let busy = false, k = 0, p = 0, w = 0;
    if (n - A.kick < 150) { k = 1 - (n - A.kick) / 150; busy = true; }
    if (n - A.rl < A.rd) { p = Math.sin(Math.PI * ((n - A.rl) / A.rd)); busy = true; }
    if (n - A.sw < 220) { w = 1 - (n - A.sw) / 220; busy = true; }
    gun.position.set(base.x, base.y - 0.5 * p - 0.5 * w, base.z + 0.12 * k);
    gun.rotation.set(0.12 * k - 0.7 * p, 0.15, 0.35 * p);
    R.render(sc, cam);
    run = busy; busy && requestAnimationFrame(draw);
  }
  const go = () => { if (!run && gun) { run = true; requestAnimationFrame(draw); } };
  function swap() {
    if (!sized && size()) sized = true;
    const g = G[cur]; if (g.k === shown) return;
    shown = g.k; gun && sc.remove(gun);
    gun = cache[g.k] || (cache[g.k] = mk(g.k)); sc.add(gun);
    A.sw = performance.now();
    const left = g.rt - Date.now();
    if (left > 0) { A.rl = performance.now() - (g.rl * 1000 - left); A.rd = g.rl * 1000; } else A.rl = -1e9;
    go();
  }
  const _fl = flash, _rl = reload, _ui = ui;
  flash = (k) => { _fl(k); A.kick = performance.now(); go(); };            // recoil on every shot
  reload = (g) => { _rl(g); if (g === G[cur]) { A.rl = performance.now(); A.rd = g.rl * 1000; go(); } }; // lower the gun while reloading
  ui = () => { _ui(); swap(); };
  addEventListener("resize", () => { size(); go(); });
})();
