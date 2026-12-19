export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname === "/ws") {
      const code = (u.searchParams.get("room") || "").toUpperCase().slice(0, 4);
      return env.ROOM.get(env.ROOM.idFromName(code)).fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
};

const send = (p, m) => { try { p.ws.send(JSON.stringify(m)); } catch (e) {} };

export class Room {
  constructor() { this.players = new Map(); this.on = false; }
  all() { return [...this.players.values()]; }
  async fetch() {
    const [c, s] = Object.values(new WebSocketPair());
    s.accept();
    const id = crypto.randomUUID();
    const p = { id, ws: s, hp: 100, alive: true };
    const host = this.players.size === 0;
    this.players.set(id, p);
    send(p, { t: "you", host });
    this.all().forEach((q) => send(q, { t: "n", n: this.players.size }));

    s.addEventListener("message", (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.t === "start" && host && this.players.size > 1 && !this.on) {
        this.on = true;
        this.all().forEach((q) => { q.hp = 100; q.alive = true; send(q, { t: "start" }); });
      }
      if (m.t === "hit" && this.on && p.alive) {
        const o = this.all().filter((q) => q !== p && q.alive);
        if (!o.length) return;
        const q = o[Math.floor(Math.random() * o.length)];
        const d = 10 + Math.floor(Math.random() * 11);
        q.hp = Math.max(0, q.hp - d);
        send(p, { t: "dmg", d });
        send(q, { t: "hp", hp: q.hp });
        if (q.hp <= 0) {
          q.alive = false;
          send(q, { t: "over", win: false });
          const a = this.all().filter((x) => x.alive);
          if (a.length === 1) { send(a[0], { t: "over", win: true }); this.on = false; }
        }
      }
    });
    s.addEventListener("close", () => {
      this.players.delete(id);
      this.all().forEach((q) => send(q, { t: "n", n: this.players.size }));
    });
    return new Response(null, { status: 101, webSocket: c });
  }
}
