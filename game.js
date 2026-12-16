'use strict';
/* Pixel Quiz — Future Simple Challenge | ไฟล์เดียว รันด้วย: node game.js (ต้องมี Node.js 18+) */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const { EventEmitter } = require('events'), os = require('os');
// ---- WebSocket server ขนาดเล็ก (ไม่ต้องติดตั้งแพ็กเกจเพิ่ม) ----
class WS extends EventEmitter {
  constructor(sock) { super(); this.sock = sock; this.readyState = 1; this.buf = Buffer.alloc(0); sock.setNoDelay(true);
    sock.on('data', d => { this.buf = Buffer.concat([this.buf, d]); this._parse(); });
    sock.on('close', () => this._closed()); sock.on('error', () => this._closed()); }
  _closed() { if (this.readyState === 3) return; this.readyState = 3; this.emit('close'); }
  _parse() {
    for (;;) {
      const b = this.buf; if (b.length < 2) return;
      const op = b[0] & 15, masked = b[1] & 128; let len = b[1] & 127, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (len > 65536) return this.terminate();
      if (b.length < off + (masked ? 4 : 0) + len) return;
      let payload;
      if (masked) { const m = b.subarray(off, off + 4); payload = Buffer.from(b.subarray(off + 4, off + 4 + len)); for (let i = 0; i < len; i++) payload[i] ^= m[i & 3]; off += 4 + len; }
      else { payload = b.subarray(off, off + len); off += len; }
      this.buf = b.subarray(off);
      if (op === 1 || op === 0) this.emit('message', payload.toString('utf8'));
      else if (op === 8) { this.close(); return; }
      else if (op === 9) this._frame(10, payload);
      else if (op === 10) this.emit('pong');
    }
  }
  _frame(op, payload) {
    if (this.readyState === 3) return; const len = payload.length; let h;
    if (len < 126) h = Buffer.from([0x80 | op, len]);
    else if (len < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(len, 2); }
    else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(len), 2); }
    try { this.sock.write(Buffer.concat([h, payload])); } catch {}
  }
  send(str) { if (this.readyState === 1) this._frame(1, Buffer.from(str)); }
  ping() { if (this.readyState === 1) this._frame(9, Buffer.alloc(0)); }
  close() { if (this.readyState !== 1) return; this._frame(8, Buffer.alloc(0)); this.readyState = 2; this.sock.end(); }
  terminate() { this.sock.destroy(); this._closed(); }
}
const wss = new EventEmitter(); wss.clients = new Set();
const lanIP = () => { for (const l of Object.values(os.networkInterfaces())) for (const i of l) if (i.family === 'IPv4' && !i.internal) return i.address; return 'localhost'; };

// แก้คำถามได้ที่ไฟล์นี้ (สูงสุด 10 ข้อ เพราะแผนที่มีกล่องคำถาม 10 กล่อง)
// o = ตัวเลือก 4 ข้อ, a = ลำดับคำตอบที่ถูก (เริ่มนับจาก 0) — ระบบสลับตัวเลือกให้เองทุกครั้ง
const QUESTIONS = [
  { q: "Tomorrow, my sister ___ her grandparents.", o: ["visited", "will visit", "visits", "is visit"], a: 1 },
  { q: "I'm very tired, so I ___ go to the party tonight.", o: ["won't", "didn't", "don't will", "am not"], a: 0 },
  { q: "___ you help me with my homework tomorrow?", o: ["Do", "Did", "Will", "Are"], a: 2 },
  { q: "Which sentence is correct?", o: ["He will goes to Paris next year.", "He will going to Paris next year.", "He will go to Paris next year.", "He wills go to Paris next year."], a: 2 },
  { q: "\"Will it be sunny tomorrow?\"  \"No, it ___.\"", o: ["isn't", "won't", "doesn't", "didn't"], a: 1 },
  { q: "Where ___ they stay in London next month?", o: ["did", "are", "do", "will"], a: 3 },
  { q: "Choose the negative form of: \"I will study tonight.\"", o: ["I don't will study tonight.", "I won't study tonight.", "I not will study tonight.", "I will not to study tonight."], a: 1 },
  { q: "Next year, Tom ___ 18 years old.", o: ["was", "is being", "will is", "will be"], a: 3 },
  { q: "Make a question: \"You will join the club.\"", o: ["Do you will join the club?", "Are you will join the club?", "Will you join the club?", "Join you will the club?"], a: 2 },
  { q: "Which time word is often used with the future simple?", o: ["yesterday", "last week", "two days ago", "next weekend"], a: 3 }
];


const PORT = process.env.PORT || 3000;
const HOST_KEY = process.env.HOST_KEY || '';               // ใส่เพื่อกันคนอื่นเปิดหน้าโฮสต์
const GAME_MS = (+process.env.GAME_MINUTES || 10) * 60000;  // เวลาเล่น (นาที)
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');

// ---------- แผนที่ ----------
const W = 32, H = 20;
const OBS = [[6,3,2,3],[12,2,3,2],[18,4,2,3],[24,3,2,3],[9,9,3,2],[15,8,2,4],[21,10,3,2],[5,14,3,2],[12,15,3,2],[19,15,2,3],[26,14,3,2],[28,8,1,3]];
const BOXES_ALL = [[3,3],[10,6],[16,1],[22,7],[29,3],[6,9],[14,13],[24,13],[3,17],[22,17]];
const N = Math.min(QUESTIONS.length, BOXES_ALL.length);
const MAP = { W, H, obs: OBS, boxes: BOXES_ALL.slice(0, N) };
const grid = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!x || !y || x === W - 1 || y === H - 1) grid[y * W + x] = 1;
for (const [x, y, w, h] of OBS) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) grid[j * W + i] = 1;
const isSolid = (x, y) => grid[Math.floor(y) * W + Math.floor(x)];

// ---------- สถานะเกม ----------
let G, nid = 1;
function newGame() { G = { token: crypto.randomBytes(4).toString('hex'), phase: 'lobby', players: new Map(), endsAt: 0, result: null, dirty: false }; }
newGame();
const hosts = new Set();
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const send = (ws, o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
const bcast = o => { const s = JSON.stringify(o); for (const p of G.players.values()) if (p.ws && p.ws.readyState === 1) p.ws.send(s); for (const h of hosts) if (h.readyState === 1) h.send(s); };
const roster = () => [...G.players.values()].map(p => ({ n: p.n, name: p.name, team: p.team }));
const bcastRoster = () => bcast({ t: 'roster', list: roster() });
const left = () => Math.max(0, G.endsAt - Date.now());
const hstate = () => ({ t: 'hstate', phase: G.phase, list: roster(), map: MAP, left: left(), result: G.result });

function sendFull(ws, p) {
  if (G.phase === 'playing') {
    send(ws, { t: 'start', n: p.n, team: p.team, x: p.x, y: p.y, map: MAP, left: left(), answered: [...p.answered], score: p.score });
    send(ws, { t: 'roster', list: roster() });
  } else if (G.phase === 'ended') {
    send(ws, { t: 'roster', list: roster() });
    send(ws, { t: 'end', ...G.result });
  }
}

function startGame() {
  if (G.phase !== 'lobby') return;
  for (const p of [...G.players.values()]) if (!p.ws) G.players.delete(p.id);
  if (G.players.size < 2) return;
  shuffle([...G.players.values()]).forEach((p, i) => {      // สุ่มแบ่ง 2 ทีมเท่าๆ กัน
    p.team = i % 2;
    p.x = p.team ? 29.5 + Math.random() : 1.5 + Math.random();
    p.y = 1.5 + Math.random() * 17;
    p.d = 0;
  });
  G.phase = 'playing'; G.endsAt = Date.now() + GAME_MS; G.dirty = true;
  for (const p of G.players.values()) sendFull(p.ws, p);
  for (const h of hosts) send(h, hstate());
}

function results() {
  const rk = [...G.players.values()].map(p => ({ n: p.n, name: p.name, team: p.team, score: p.score, correct: p.correct, done: p.answered.size, fin: p.finishedAt || 0 }));
  rk.sort((a, b) => b.score - a.score || (a.fin || 9e15) - (b.fin || 9e15));
  rk.forEach((r, i) => r.rank = i + 1);
  const teams = [0, 1].map(i => {
    const m = rk.filter(r => r.team === i), total = m.reduce((s, r) => s + r.score, 0);
    return { count: m.length, total, avg: m.length ? Math.round(total / m.length) : 0 };
  });
  const winner = teams[0].avg === teams[1].avg ? -1 : (teams[0].avg > teams[1].avg ? 0 : 1);
  return { ranking: rk, teams, winner };
}
function endGame() {
  if (G.phase !== 'playing') return;
  G.phase = 'ended'; G.result = results();
  bcast({ t: 'end', ...G.result });
}
function checkFinish() {
  if (G.phase !== 'playing') return;
  const on = [...G.players.values()].filter(p => p.ws);
  if (on.length && on.every(p => p.answered.size >= N)) endGame();
}
function reset() {
  for (const p of G.players.values()) { send(p.ws, { t: 'reset' }); if (p.ws) p.ws.p = null; }
  newGame();
  for (const h of hosts) send(h, hstate());
}

// ---------- ข้อความจากผู้เล่น ----------
function playerMsg(ws, m) {
  if (m.t === 'join') {
    if (m.k !== G.token) return send(ws, { t: 'err', msg: 'QR นี้หมดอายุหรือไม่ถูกต้อง กรุณาสแกน QR ใหม่จากหน้าจอ' });
    let p = m.pid && [...G.players.values()].find(q => q.id === m.pid);
    if (p) { if (p.ws && p.ws !== ws) { p.ws.p = null; try { p.ws.close(); } catch {} } p.ws = ws; }
    else {
      if (G.phase !== 'lobby') return send(ws, { t: 'err', msg: 'เกมเริ่มไปแล้ว รอรอบถัดไปนะ' });
      const name = String(m.name || '').replace(/\s+/g, ' ').trim().slice(0, 14) || 'Player';
      p = { id: crypto.randomBytes(8).toString('hex'), n: nid++, name, ws, team: null, x: 0, y: 0, d: 0, answered: new Set(), score: 0, correct: 0, open: null, finishedAt: 0 };
      G.players.set(p.id, p);
    }
    ws.p = p;
    send(ws, { t: 'joined', pid: p.id, n: p.n });
    if (G.phase === 'lobby') bcastRoster(); else sendFull(ws, p);
    return;
  }
  const p = ws.p;
  if (!p || p.ws !== ws || G.phase !== 'playing') return;

  if (m.t === 'pos') {
    const x = +m.x, y = +m.y;
    if (!(x > 0 && x < W && y > 0 && y < H) || isSolid(x, y)) return;
    if (Math.hypot(x - p.x, y - p.y) > 2.5) return;
    p.x = x; p.y = y; p.d = (m.d | 0) & 3; G.dirty = true;
  } else if (m.t === 'open') {
    const q = m.q | 0;
    if (q < 0 || q >= N || p.answered.has(q)) return;
    const b = MAP.boxes[q];
    if (Math.hypot(p.x - (b[0] + .5), p.y - (b[1] + .5)) > 1.8) return;   // ต้องยืนใกล้กล่องจริงถึงจะเปิดได้
    if (!p.open || p.open.q !== q) p.open = { q, order: shuffle([0, 1, 2, 3]) };
    const Q = QUESTIONS[q];
    send(ws, { t: 'question', q, text: Q.q, opts: p.open.order.map(i => Q.o[i]) });
  } else if (m.t === 'ans') {
    if (!p.open || p.open.q !== (m.q | 0)) return;
    const q = p.open.q, Q = QUESTIONS[q], chosen = p.open.order[m.i | 0];
    if (chosen === undefined) return;
    const ok = chosen === Q.a;
    p.answered.add(q);
    if (ok) { p.score += 100; p.correct++; }
    const correct = p.open.order.indexOf(Q.a);
    p.open = null;
    let bonus = 0;
    if (p.answered.size >= N) { p.finishedAt = Date.now(); bonus = Math.round(left() / 6000); p.score += bonus; }   // ตอบครบเร็ว = โบนัสสูงสุด 100
    send(ws, { t: 'result', q, ok, correct, score: p.score, bonus });
    checkFinish();
  }
}

// ---------- HTTP ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const ASSETS = {"play.html":"<!doctype html>\n<html lang=\"th\"><head><meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover\">\n<title>Pixel Quiz</title>\n<style>\n*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}\nhtml,body{margin:0;height:100%;background:#14141f;color:#fff;font-family:system-ui,-apple-system,\"Noto Sans Thai\",sans-serif;overflow:hidden;-webkit-user-select:none;user-select:none}\n.scr{position:fixed;inset:0;display:none;flex-direction:column;align-items:center;justify-content:center;padding:20px;text-align:center}\n.scr.on{display:flex}\n.card{background:#232336;border:4px solid #fff;box-shadow:6px 6px 0 #000;padding:22px;width:100%;max-width:400px}\nh1{margin:0 0 6px;font-size:26px}p{margin:8px 0;opacity:.85}\ninput{width:100%;font:inherit;font-size:20px;padding:14px;border:4px solid #fff;background:#0e0e18;color:#fff;margin:14px 0;text-align:center;border-radius:0;-webkit-user-select:text;user-select:text}\n.btn{font:inherit;font-weight:800;font-size:18px;width:100%;padding:14px;background:#ffd23f;color:#111;border:4px solid #111;box-shadow:0 5px 0 #111;cursor:pointer;border-radius:0}\n.btn:active{transform:translateY(4px);box-shadow:0 1px 0 #111}\n#s-game{padding:0;display:none}#s-game.on{display:block}\ncanvas#cv{position:absolute;inset:0;width:100%;height:100%;image-rendering:pixelated}\n#hud{position:absolute;left:0;right:0;top:0;padding:calc(env(safe-area-inset-top) + 8px) 10px 6px;background:linear-gradient(#000a,#0000);pointer-events:none;font-weight:800}\n.row{display:flex;justify-content:space-between;align-items:center;gap:8px}\n#tm{font-size:24px;font-variant-numeric:tabular-nums}\n#bar{display:flex;height:12px;border:2px solid #000;margin:4px 0 2px;background:#000}\n#barA{background:#ff5a5f;width:50%;transition:width .5s}#barB{background:#4a90ff;flex:1}\n.sm{font-size:12px;opacity:.95}\n#banner{position:absolute;left:50%;top:38%;transform:translate(-50%,-50%);background:#000c;border:4px solid #fff;padding:14px 20px;font-size:20px;font-weight:800;text-align:center;display:none;pointer-events:none;width:80%;max-width:360px}\n#joy{position:absolute;left:calc(env(safe-area-inset-left) + 22px);bottom:calc(env(safe-area-inset-bottom) + 26px);width:136px;height:136px;border-radius:50%;background:#ffffff26;border:3px solid #ffffff80;touch-action:none}\n#knob{position:absolute;left:41px;top:41px;width:54px;height:54px;border-radius:50%;background:#fff;opacity:.8;pointer-events:none}\n#conn{position:absolute;right:8px;bottom:8px;font-size:12px;background:#c0392b;padding:3px 8px;display:none}\n#q{position:fixed;inset:0;background:#000b;display:none;align-items:center;justify-content:center;padding:16px;z-index:5}\n#q.on{display:flex}\n#q .card{max-width:480px;text-align:left;position:relative}\n#qn{font-size:13px;opacity:.7}#qt{font-size:21px;font-weight:700;margin:8px 0 14px;line-height:1.3}\n.opt{display:block;width:100%;margin:8px 0;padding:13px 12px;font:inherit;font-size:17px;font-weight:700;text-align:left;background:#33334d;color:#fff;border:3px solid #fff;border-radius:0}\n.opt:active{background:#46466b}.opt.ok{background:#1f9d55;border-color:#7dffb0}.opt.bad{background:#c0392b;border-color:#ff9a8f}\n#fb{min-height:24px;font-weight:800;margin-top:4px}\n#x{position:absolute;right:8px;top:6px;background:none;border:0;color:#fff;font-size:26px}\n#s-end{justify-content:flex-start;overflow:auto;padding-top:calc(env(safe-area-inset-top) + 20px);-webkit-user-select:text}\n</style></head><body>\n<div id=\"s-err\" class=\"scr\"><div class=\"card\"><h1>⚠️</h1><p id=\"errM\"></p></div></div>\n<div id=\"s-name\" class=\"scr\"><div class=\"card\"><h1>🎮 Pixel Quiz</h1><p>Future Simple Challenge</p>\n<input id=\"nm\" maxlength=\"14\" placeholder=\"ตั้งชื่อของคุณ\" autocomplete=\"off\"><button class=\"btn\" id=\"go\">เข้าร่วม</button></div></div>\n<div id=\"s-wait\" class=\"scr\"><div class=\"card\"><canvas id=\"hero\" width=\"96\" height=\"96\" style=\"image-rendering:pixelated;width:96px;height:96px\"></canvas>\n<h1 id=\"wn\"></h1><p>เข้าห้องแล้ว! รอโฮสต์กดเริ่มเกม</p><p>ผู้เล่นในห้อง: <b id=\"cnt\">1</b></p></div></div>\n<div id=\"s-game\" class=\"scr\"><canvas id=\"cv\"></canvas>\n<div id=\"hud\"><div class=\"row\"><span id=\"tm\">10:00</span><span id=\"me\"></span><span id=\"pg\">0/10</span></div>\n<div id=\"bar\"><div id=\"barA\"></div><div id=\"barB\"></div></div><div class=\"row sm\"><span id=\"avA\"></span><span id=\"avB\"></span></div></div>\n<div id=\"banner\"></div><div id=\"joy\"><div id=\"knob\"></div></div><div id=\"conn\">กำลังเชื่อมต่อใหม่…</div></div>\n<div id=\"q\"><div class=\"card\"><button id=\"x\" aria-label=\"ปิด\">✕</button><div id=\"qn\"></div><div id=\"qt\"></div><div id=\"opts\"></div><div id=\"fb\"></div></div></div>\n<div id=\"s-end\" class=\"scr\"><div id=\"endBody\" style=\"width:100%;max-width:440px\"></div></div>\n<script src=\"/shared.js\"></script>\n<script>\nconst $ = id => document.getElementById(id);\nconst show = id => document.querySelectorAll('.scr').forEach(e => e.classList.toggle('on', e.id === id));\nconst err = m => { $('errM').textContent = m; show('s-err'); $('q').classList.remove('on'); };\nconst K = new URLSearchParams(location.search).get('k') || '';\nlet ws, stopped = false, pid = sessionStorage.getItem('pid') || '', name = localStorage.getItem('pname') || '';\nlet map, solid, mapCv, boxes = [], armed = [], answered = new Set(), roster = new Map(), others = new Map();\nconst me = { n: -1, team: 0, x: 2, y: 2, d: 0, score: 0, mv: false };\nlet endAt = 0, playing = false, ended = false, qOpen = false, lock = false, chosen = -1, moved = false, lastSend = 0, started = false, loopOn = false, tsTxt = '';\nconst keys = {}, joy = { x: 0, y: 0 };\nconst send = o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };\n\nfunction connect() {\n  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');\n  ws.onopen = () => { $('conn').style.display = 'none'; send({ t: 'join', k: K, name, pid }); };\n  ws.onmessage = e => on(JSON.parse(e.data));\n  ws.onclose = () => { if (stopped) return; $('conn').style.display = 'block'; setTimeout(connect, 1500); };\n}\nfunction on(m) {\n  switch (m.t) {\n    case 'err': stopped = true; err(m.msg); break;\n    case 'joined': pid = m.pid; me.n = m.n; sessionStorage.setItem('pid', pid); break;\n    case 'roster': roster = new Map(m.list.map(p => [p.n, p])); $('cnt').textContent = m.list.length; break;\n    case 'start': startGame(m); break;\n    case 'snap': for (const [n, x, y, d] of m.p) { if (n === me.n) continue; let o = others.get(n); if (!o) { o = { x, y, tx: x, ty: y, d }; others.set(n, o); } o.tx = x; o.ty = y; o.d = d; } break;\n    case 'tick': endAt = Date.now() + m.left; setBars(m.avg); break;\n    case 'question': showQ(m); break;\n    case 'result': gotResult(m); break;\n    case 'end': endScreen(m); break;\n    case 'reset': stopped = true; sessionStorage.removeItem('pid'); try { ws.close(); } catch {} err('รอบนี้จบแล้ว — สแกน QR ใหม่เพื่อเล่นรอบต่อไป'); break;\n  }\n}\n\n// ---------- เข้าห้อง ----------\nif (!K) err('กรุณาสแกน QR จากหน้าจอของโฮสต์เพื่อเข้าเกม');\nelse if (pid && name) { $('wn').textContent = name; show('s-wait'); connect(); }\nelse { show('s-name'); $('nm').value = name; }\n$('go').onclick = () => {\n  const v = $('nm').value.trim(); if (!v) { $('nm').focus(); return; }\n  name = v.slice(0, 14); localStorage.setItem('pname', name); $('wn').textContent = name; show('s-wait'); connect();\n};\n$('nm').addEventListener('keydown', e => { if (e.key === 'Enter') $('go').click(); });\n(function hero() { const c = $('hero').getContext('2d'); c.imageSmoothingEnabled = false; let f = 0; setInterval(() => { c.clearRect(0, 0, 96, 96); c.setTransform(6, 0, 0, 6, 0, 0); drawChar(c, 0, 0, Math.random() < .5 ? 0 : 1, 0, f ^= 1); }, 400); })();\n\n// ---------- เริ่มเกม ----------\nfunction startGame(m) {\n  map = m.map; solid = buildSolid(map); mapCv = prepMap(map, solid); boxes = map.boxes;\n  answered = new Set(m.answered); armed = boxes.map(() => true);\n  me.n = m.n; me.team = m.team; me.x = m.x; me.y = m.y; me.score = m.score; endAt = Date.now() + m.left;\n  playing = true; ended = false; show('s-game'); resize();\n  $('me').textContent = TEAMS[me.team].name; $('me').style.color = TEAMS[me.team].c; updHud();\n  if (!started) { started = true; const b = $('banner'); b.style.display = 'block'; b.style.borderColor = TEAMS[me.team].c;\n    b.innerHTML = `คุณอยู่ <span style=\"color:${TEAMS[me.team].c}\">${TEAMS[me.team].name}</span><br><span style=\"font-size:15px;font-weight:600\">เดินไปชนกล่อง ? เพื่อตอบคำถาม</span>`; setTimeout(() => b.style.display = 'none', 3500); }\n  if (!loopOn) { loopOn = true; requestAnimationFrame(loop); }\n}\nfunction setBars(avg) {\n  const s = avg[0] + avg[1]; $('barA').style.width = (s ? avg[0] / s * 100 : 50) + '%';\n  $('avA').textContent = `แดง เฉลี่ย ${avg[0]}`; $('avB').textContent = `น้ำเงิน เฉลี่ย ${avg[1]}`;\n}\nfunction updHud() { $('pg').textContent = `ตอบแล้ว ${answered.size}/${boxes.length}  •  ${me.score} แต้ม`; }\n\n// ---------- คำถาม ----------\nfunction showQ(m) {\n  qOpen = true; lock = false; chosen = -1; $('fb').textContent = '';\n  $('qn').textContent = `ข้อที่ ${answered.size + 1} จาก ${boxes.length}`; $('qt').textContent = m.text;\n  const box = $('opts'); box.innerHTML = '';\n  m.opts.forEach((o, i) => { const b = document.createElement('button'); b.className = 'opt'; b.textContent = 'ABCD'[i] + '.  ' + o;\n    b.onclick = () => { if (lock) return; lock = true; chosen = i; b.style.outline = '3px solid #ffd23f'; send({ t: 'ans', q: m.q, i }); }; box.appendChild(b); });\n  $('q').classList.add('on');\n}\nfunction gotResult(m) {\n  answered.add(m.q); me.score = m.score;\n  const bs = $('opts').children; if (bs[m.correct]) bs[m.correct].classList.add('ok'); if (!m.ok && bs[chosen]) bs[chosen].classList.add('bad');\n  $('fb').style.color = m.ok ? '#7dffb0' : '#ff9a8f';\n  $('fb').textContent = m.ok ? `✅ ถูกต้อง! +100${m.bonus ? '  +โบนัส ' + m.bonus : ''}` : '❌ ยังไม่ถูก';\n  updHud(); lock = true;\n  setTimeout(() => { $('q').classList.remove('on'); qOpen = false; if (answered.size >= boxes.length) { const b = $('banner'); b.style.display = 'block'; b.textContent = '🎉 ตอบครบแล้ว! รอเพื่อนๆ / รอเวลาหมด'; } }, 1500);\n}\n$('x').onclick = () => { if (lock && chosen >= 0) return; $('q').classList.remove('on'); qOpen = false; };\n\n// ---------- ควบคุม ----------\naddEventListener('keydown', e => { const k = e.key.length === 1 ? e.key.toLowerCase() : e.key; keys[k] = true; if (k.startsWith('Arrow')) e.preventDefault(); });\naddEventListener('keyup', e => { keys[e.key.length === 1 ? e.key.toLowerCase() : e.key] = false; });\nconst jb = $('joy'), kn = $('knob'); let jid = null;\nfunction jm(t) { const r = jb.getBoundingClientRect(); let dx = t.clientX - (r.left + r.width / 2), dy = t.clientY - (r.top + r.height / 2); const R = r.width / 2, l = Math.hypot(dx, dy); if (l > R) { dx *= R / l; dy *= R / l; } joy.x = dx / R; joy.y = dy / R; kn.style.transform = `translate(${dx}px,${dy}px)`; }\njb.addEventListener('touchstart', e => { e.preventDefault(); const t = e.changedTouches[0]; jid = t.identifier; jm(t); }, { passive: false });\njb.addEventListener('touchmove', e => { e.preventDefault(); for (const t of e.changedTouches) if (t.identifier === jid) jm(t); }, { passive: false });\nconst jend = e => { for (const t of e.changedTouches) if (t.identifier === jid) { jid = null; joy.x = joy.y = 0; kn.style.transform = ''; } };\njb.addEventListener('touchend', jend); jb.addEventListener('touchcancel', jend);\ndocument.addEventListener('touchmove', e => e.preventDefault(), { passive: false });\n\n// ---------- ลูปเกม ----------\nconst cv = $('cv'), g = cv.getContext('2d'); let dpr = 1, ts = 40;\nfunction resize() { dpr = devicePixelRatio || 1; cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; ts = Math.min(64, Math.max(26, Math.floor(Math.min(innerWidth, innerHeight) / 9))); }\naddEventListener('resize', resize);\nconst hit = (x, y) => { const r = .28; for (const [a, b] of [[x - r, y - r], [x + r, y - r], [x - r, y + r], [x + r, y + r]]) if (solid[Math.floor(b) * map.W + Math.floor(a)]) return true; return false; };\nlet last = performance.now();\nfunction loop(t) {\n  requestAnimationFrame(loop);\n  if (!playing) return;\n  const dt = Math.min(.05, (t - last) / 1000); last = t;\n  update(dt, t); draw(t);\n}\nfunction update(dt, t) {\n  for (const o of others.values()) { const k = Math.min(1, dt * 10); o.x += (o.tx - o.x) * k; o.y += (o.ty - o.y) * k; o.mv = Math.hypot(o.tx - o.x, o.ty - o.y) > .05; }\n  let dx = (keys.ArrowRight || keys.d ? 1 : 0) - (keys.ArrowLeft || keys.a ? 1 : 0), dy = (keys.ArrowDown || keys.s ? 1 : 0) - (keys.ArrowUp || keys.w ? 1 : 0);\n  if (Math.hypot(joy.x, joy.y) > .15) { dx = joy.x; dy = joy.y; }\n  if (qOpen || ended) dx = dy = 0;\n  const l = Math.hypot(dx, dy); me.mv = l > 0;\n  if (l > 0) {\n    if (l > 1) { dx /= l; dy /= l; }\n    const sp = 4.6 * dt, nx = me.x + dx * sp; if (!hit(nx, me.y)) me.x = nx;\n    const ny = me.y + dy * sp; if (!hit(me.x, ny)) me.y = ny;\n    me.d = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 3 : 2) : (dy > 0 ? 0 : 1); moved = true;\n  }\n  if (moved && t - lastSend > 100) { send({ t: 'pos', x: +me.x.toFixed(2), y: +me.y.toFixed(2), d: me.d }); moved = false; lastSend = t; }\n  boxes.forEach((b, i) => { if (answered.has(i)) return; const d = Math.hypot(me.x - (b[0] + .5), me.y - (b[1] + .5));\n    if (d > 1.6) armed[i] = true; else if (d < .85 && armed[i] && !qOpen) { armed[i] = false; send({ t: 'open', q: i }); } });\n  const s = Math.max(0, Math.ceil((endAt - Date.now()) / 1000)), txt = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');\n  if (txt !== tsTxt) { tsTxt = txt; $('tm').textContent = txt; }\n}\nfunction draw(t) {\n  const s = ts / 16, vw = innerWidth / ts, vh = innerHeight / ts;\n  let cx = map.W <= vw ? (map.W - vw) / 2 : Math.max(0, Math.min(map.W - vw, me.x - vw / 2));\n  let cy = map.H <= vh ? (map.H - vh) / 2 : Math.max(0, Math.min(map.H - vh, me.y - vh / 2));\n  g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#14141f'; g.fillRect(0, 0, cv.width, cv.height); g.imageSmoothingEnabled = false;\n  g.setTransform(dpr * s, 0, 0, dpr * s, -cx * 16 * dpr * s, -cy * 16 * dpr * s);\n  g.drawImage(mapCv, 0, 0);\n  boxes.forEach((b, i) => { if (!answered.has(i)) drawBox(g, b[0] * 16, b[1] * 16, t); });\n  const ents = [];\n  for (const [n, o] of others) { const r = roster.get(n); if (r) ents.push({ y: o.y, f: () => { drawChar(g, o.x * 16 - 8, o.y * 16 - 10, r.team, o.d, o.mv ? ((t / 150) | 0) % 2 : 0); drawLabel(g, r.name, o.x * 16 - 8, o.y * 16 - 10, '#fff'); } }); }\n  ents.push({ y: me.y, f: () => { drawChar(g, me.x * 16 - 8, me.y * 16 - 10, me.team, me.d, me.mv ? ((t / 150) | 0) % 2 : 0); drawLabel(g, '▼ ' + name, me.x * 16 - 8, me.y * 16 - 10, '#ffd23f'); } });\n  ents.sort((a, b) => a.y - b.y).forEach(e => e.f());\n}\n\n// ---------- จบเกม ----------\nfunction endScreen(m) {\n  playing = false; ended = true; $('q').classList.remove('on'); qOpen = false;\n  const mine = m.ranking.find(r => r.n === me.n), w = m.winner;\n  const head = w < 0 ? '🤝 เสมอกัน!' : `🏆 <span style=\"color:${TEAMS[w].c}\">${TEAMS[w].name}</span> ชนะ!`;\n  $('endBody').innerHTML = `<h1 style=\"font-size:30px\">${head}</h1>\n<p>คะแนนเฉลี่ย  <b style=\"color:${TEAMS[0].c}\">แดง ${m.teams[0].avg}</b> : <b style=\"color:${TEAMS[1].c}\">น้ำเงิน ${m.teams[1].avg}</b></p>\n${mine ? `<div class=\"card\" style=\"margin:12px auto\"><div style=\"font-size:14px;opacity:.7\">ผลของคุณ</div><div style=\"font-size:34px;font-weight:900\">อันดับ ${mine.rank}</div><div>${mine.score} แต้ม • ตอบถูก ${mine.correct}/${mine.done}</div></div>` : ''}\n<div style=\"margin:18px 0 8px;font-weight:800\">🏅 อันดับสูงสุด</div>${podiumHTML(m.ranking.slice(0, 3), .85)}\n<div style=\"margin:22px 0 6px;font-weight:800\">อันดับทั้งหมด</div>${rowsHTML(m.ranking, me.n)}<div style=\"height:30px\"></div>`;\n  show('s-end');\n}\n</script></body></html>\n","host.html":"<!doctype html>\n<html lang=\"th\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\n<title>Pixel Quiz — Host</title>\n<style>\n*{box-sizing:border-box}\nhtml,body{margin:0;height:100%;background:#14141f;color:#fff;font-family:system-ui,-apple-system,\"Noto Sans Thai\",sans-serif;overflow:hidden}\n.scr{position:fixed;inset:0;display:none;padding:3vh 3vw}.scr.on{display:flex}\n.btn{font:inherit;font-weight:800;font-size:clamp(18px,2.6vh,30px);padding:.7em 1.6em;background:#ffd23f;color:#111;border:4px solid #111;box-shadow:0 6px 0 #111;cursor:pointer;border-radius:0}\n.btn:active{transform:translateY(5px);box-shadow:0 1px 0 #111}.btn:disabled{background:#6b6b7a;cursor:not-allowed}\n.btn.ghost{background:#2c2c44;color:#fff;border-color:#fff;box-shadow:0 4px 0 #000;font-size:clamp(14px,2vh,20px);padding:.5em 1em}\nh1{margin:0;font-size:clamp(28px,6vh,64px)}\n#lobby{gap:4vw;align-items:center;justify-content:center}\n#qrbox{background:#fff;padding:12px;border:6px solid #ffd23f;box-shadow:10px 10px 0 #000}\n#qr{width:min(56vh,40vw);height:min(56vh,40vw)}#qr img,#qr canvas{display:block}\n#jurl{margin-top:12px;font-size:clamp(11px,1.6vh,16px);opacity:.7;word-break:break-all;max-width:min(56vh,40vw)}\n#side{flex:1;max-width:46vw;display:flex;flex-direction:column;gap:2vh;min-height:0;max-height:90vh}\n#chips{display:flex;flex-wrap:wrap;gap:8px;overflow:auto;align-content:flex-start;flex:1;min-height:80px}\n.chip{background:#2c2c44;border:3px solid #fff;padding:4px 12px;font-weight:700;font-size:clamp(14px,2.2vh,24px)}\n#play{gap:2vw}\n#mapwrap{flex:1;min-width:0;display:flex;align-items:center;justify-content:center}\n#hc{image-rendering:pixelated;border:5px solid #fff;box-shadow:8px 8px 0 #000}\n#panel{width:clamp(260px,26vw,420px);display:flex;flex-direction:column;gap:2vh;min-height:0}\n#timer{font-size:clamp(44px,11vh,120px);font-weight:900;font-variant-numeric:tabular-nums;line-height:1}\n#hbar{display:flex;height:3.4vh;border:4px solid #000;background:#000}#hbA{background:#ff5a5f;width:50%;transition:width .6s}#hbB{background:#4a90ff;flex:1}\n.lb{display:flex;gap:8px;padding:6px 10px;margin:3px 0;background:#1d1d2f;border-left:6px solid #fff;font-weight:700;font-size:clamp(14px,2.2vh,22px)}\n.lb span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n#end{flex-direction:column;align-items:center;gap:2vh;overflow:auto;text-align:center}\n</style></head><body>\n<div id=\"lobby\" class=\"scr on\">\n  <div><div id=\"qrbox\"><div id=\"qr\"></div></div><div id=\"jurl\"></div></div>\n  <div id=\"side\"><h1>🎮 Pixel Quiz</h1>\n    <div style=\"font-size:clamp(16px,2.6vh,28px);opacity:.85\">สแกน QR ด้วยมือถือเพื่อเข้าร่วม — Future Simple Challenge</div>\n    <div style=\"font-size:clamp(20px,3.4vh,38px);font-weight:800\">ผู้เล่น <span id=\"cnt\" style=\"color:#ffd23f\">0</span> คน</div>\n    <div id=\"chips\"></div>\n    <div><button class=\"btn\" id=\"start\" disabled>▶ เริ่มเกม</button></div></div>\n</div>\n<div id=\"play\" class=\"scr\">\n  <div id=\"mapwrap\"><canvas id=\"hc\"></canvas></div>\n  <div id=\"panel\">\n    <div id=\"timer\">10:00</div>\n    <div><div style=\"display:flex;justify-content:space-between;font-weight:800;font-size:clamp(14px,2.3vh,24px)\"><span style=\"color:#ff5a5f\" id=\"hA\">แดง 0</span><span style=\"color:#4a90ff\" id=\"hB\">น้ำเงิน 0</span></div>\n    <div id=\"hbar\"><div id=\"hbA\"></div><div id=\"hbB\"></div></div><div style=\"font-size:clamp(11px,1.6vh,16px);opacity:.7;margin-top:4px\">คะแนนเฉลี่ยต่อคน</div></div>\n    <div style=\"font-weight:800;font-size:clamp(14px,2.2vh,24px)\">ตอบครบแล้ว <span id=\"fin\">0/0</span></div>\n    <div style=\"flex:1;overflow:hidden\"><div style=\"font-weight:800;margin-bottom:4px\">🏅 อันดับสด</div><div id=\"lb\"></div></div>\n    <button class=\"btn ghost\" id=\"endnow\">จบเกมทันที</button>\n  </div>\n</div>\n<div id=\"end\" class=\"scr\"></div>\n<script src=\"https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js\"></script>\n<script src=\"/shared.js\"></script>\n<script>\nconst $ = id => document.getElementById(id);\nconst show = id => document.querySelectorAll('.scr').forEach(e => e.classList.toggle('on', e.id === id));\nconst key = new URLSearchParams(location.search).get('key') || '', kq = key ? '?key=' + encodeURIComponent(key) : '';\nlet ws, map, solid, mapCv, roster = new Map(), others = new Map(), phase = 'lobby', endAt = 0, hc = $('hc'), g = hc.getContext('2d'), loopOn = false, ts = 20;\nconst send = o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };\nfunction connect() {\n  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?role=host' + (key ? '&key=' + encodeURIComponent(key) : ''));\n  ws.onmessage = e => on(JSON.parse(e.data)); ws.onclose = () => setTimeout(connect, 2000);\n}\nfunction lobbyUI() {\n  $('cnt').textContent = roster.size; $('start').disabled = roster.size < 2;\n  $('chips').innerHTML = [...roster.values()].map(p => `<span class=\"chip\">${esc(p.name)}</span>`).join('');\n}\nfunction loadQR() {\n  fetch('/api/join' + kq).then(r => r.json()).then(j => {\n    $('jurl').textContent = j.url; const el = $('qr'); el.innerHTML = '';\n    const sz = Math.floor(Math.min(innerHeight * .56, innerWidth * .4));\n    try { new QRCode(el, { text: j.url, width: sz, height: sz, correctLevel: QRCode.CorrectLevel.M }); }\n    catch (e) { el.style.color = '#111'; el.textContent = 'โหลด QR ไม่ได้ (ต้องต่ออินเทอร์เน็ต) — ใช้ลิงก์ด้านล่างแทน'; }\n  }).catch(() => {});\n}\nfunction setMap(m) { map = m; solid = buildSolid(m); mapCv = prepMap(m, solid); }\nfunction on(m) {\n  if (m.t === 'hstate') {\n    phase = m.phase; setMap(m.map); roster = new Map(m.list.map(p => [p.n, p])); others.clear(); endAt = Date.now() + m.left;\n    if (phase === 'lobby') { show('lobby'); lobbyUI(); loadQR(); }\n    else if (phase === 'playing') { show('play'); fit(); if (!loopOn) { loopOn = true; requestAnimationFrame(loop); } }\n    else if (phase === 'ended') endScreen(m.result);\n  } else if (m.t === 'roster') { roster = new Map(m.list.map(p => [p.n, p])); if (phase === 'lobby') lobbyUI(); }\n  else if (m.t === 'snap') { for (const [n, x, y, d] of m.p) { let o = others.get(n); if (!o) { o = { x, y, tx: x, ty: y, d }; others.set(n, o); } o.tx = x; o.ty = y; o.d = d; } }\n  else if (m.t === 'tick' && phase === 'playing') {\n    endAt = Date.now() + m.left; const s = m.avg[0] + m.avg[1];\n    $('hbA').style.width = (s ? m.avg[0] / s * 100 : 50) + '%'; $('hA').textContent = 'แดง ' + m.avg[0]; $('hB').textContent = 'น้ำเงิน ' + m.avg[1];\n    $('fin').textContent = m.fin + '/' + m.total;\n    $('lb').innerHTML = m.top.map((p, i) => `<div class=\"lb\" style=\"border-color:${TEAMS[p.team].c}\"><b>${i + 1}</b><span>${esc(p.name)}</span><b>${p.score}</b></div>`).join('');\n  } else if (m.t === 'end') { phase = 'ended'; endScreen(m); }\n}\n$('start').onclick = () => send({ t: 'start' });\n$('endnow').onclick = () => { if (confirm('จบเกมตอนนี้เลยไหม?')) send({ t: 'end' }); };\n\nfunction fit() {\n  const w = $('mapwrap'), cw = w.clientWidth - 14, ch = w.clientHeight - 14; if (!map) return;\n  ts = Math.max(8, Math.floor(Math.min(cw / map.W, ch / map.H)));\n  const dpr = devicePixelRatio || 1; hc.style.width = map.W * ts + 'px'; hc.style.height = map.H * ts + 'px'; hc.width = map.W * ts * dpr; hc.height = map.H * ts * dpr;\n}\naddEventListener('resize', () => { if (phase === 'playing') fit(); });\nfunction loop(t) {\n  requestAnimationFrame(loop);\n  if (phase !== 'playing' || !map) return;\n  const dpr = devicePixelRatio || 1, s = ts / 16 * dpr;\n  g.setTransform(1, 0, 0, 1, 0, 0); g.imageSmoothingEnabled = false; g.setTransform(s, 0, 0, s, 0, 0);\n  g.drawImage(mapCv, 0, 0);\n  map.boxes.forEach(b => drawBox(g, b[0] * 16, b[1] * 16, t));\n  const arr = [];\n  for (const [n, o] of others) { const r = roster.get(n); if (!r) continue; o.x += (o.tx - o.x) * .25; o.y += (o.ty - o.y) * .25; arr.push([o, r]); }\n  arr.sort((a, b) => a[0].y - b[0].y).forEach(([o, r]) => { const mv = Math.hypot(o.tx - o.x, o.ty - o.y) > .05; drawChar(g, o.x * 16 - 8, o.y * 16 - 10, r.team, o.d, mv ? ((t / 150) | 0) % 2 : 0); drawLabel(g, r.name, o.x * 16 - 8, o.y * 16 - 10, '#fff'); });\n  const sec = Math.max(0, Math.ceil((endAt - Date.now()) / 1000)); $('timer').textContent = Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');\n}\nfunction endScreen(r) {\n  const w = r.winner, head = w < 0 ? '🤝 เสมอกัน!' : `🏆 <span style=\"color:${TEAMS[w].c}\">${TEAMS[w].name}</span> ชนะ!`;\n  $('end').innerHTML = `<h1>${head}</h1>\n<div style=\"font-size:clamp(18px,3vh,32px);font-weight:700\">คะแนนเฉลี่ยต่อคน  <span style=\"color:${TEAMS[0].c}\">แดง ${r.teams[0].avg}</span> : <span style=\"color:${TEAMS[1].c}\">น้ำเงิน ${r.teams[1].avg}</span>\n<span style=\"opacity:.6;font-size:.7em\"> (รวม ${r.teams[0].total} : ${r.teams[1].total})</span></div>\n${podiumHTML(r.ranking.slice(0, 3), Math.max(1.2, innerHeight / 480))}\n<div style=\"width:min(680px,92vw)\">${rowsHTML(r.ranking.slice(0, 15), -1)}</div>\n<button class=\"btn\" id=\"again\">🔄 เกมใหม่ (สร้าง QR ใหม่)</button><div style=\"height:20px\"></div>`;\n  show('end'); $('again').onclick = () => send({ t: 'reset' });\n}\nconnect();\n</script></body></html>\n","shared.js":"const TEAMS = [{ name: 'ทีมแดง', c: '#ff5a5f', d: '#a52a30' }, { name: 'ทีมน้ำเงิน', c: '#4a90ff', d: '#2152b3' }];\nconst esc = s => String(s).replace(/[&<>\"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' }[c]));\nfunction buildSolid(map) {\n  const s = new Uint8Array(map.W * map.H);\n  for (let y = 0; y < map.H; y++) for (let x = 0; x < map.W; x++) if (!x || !y || x === map.W - 1 || y === map.H - 1) s[y * map.W + x] = 1;\n  for (const [x, y, w, h] of map.obs) for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) s[j * map.W + i] = 1;\n  return s;\n}\nfunction R(c, col, x, y, w, h) { c.fillStyle = col; c.fillRect(x, y, w, h); }\nfunction tree(c, X, Y) {\n  R(c, '#6b4423', X + 7, Y + 10, 3, 5); R(c, '#1f6b2a', X + 2, Y + 9, 12, 2);\n  R(c, '#2e8b3a', X + 2, Y + 3, 12, 7); R(c, '#2e8b3a', X + 4, Y + 1, 8, 3); R(c, '#4cb050', X + 4, Y + 3, 4, 3);\n}\nfunction rock(c, X, Y) {\n  R(c, '#4d515a', X + 1, Y + 13, 14, 2); R(c, '#6c7079', X + 1, Y + 5, 14, 9);\n  R(c, '#9aa0aa', X + 3, Y + 3, 9, 4); R(c, '#bcc2cc', X + 4, Y + 4, 3, 2);\n}\nfunction prepMap(map, solid) {\n  const cv = document.createElement('canvas'); cv.width = map.W * 16; cv.height = map.H * 16;\n  const c = cv.getContext('2d');\n  for (let y = 0; y < map.H; y++) for (let x = 0; x < map.W; x++) {\n    const X = x * 16, Y = y * 16, h = ((x * 73856093) ^ (y * 19349663)) >>> 0;\n    R(c, (x + y) % 2 ? '#62bd5e' : '#5bb457', X, Y, 16, 16);\n    if (h % 5 === 0) R(c, '#7bd477', X + (h >> 3) % 12 + 2, Y + (h >> 6) % 12 + 2, 2, 2);\n    if (h % 13 === 0) { R(c, '#fff3b0', X + 5, Y + 8, 2, 2); R(c, '#ff8fa3', X + 5, Y + 7, 2, 1); }\n    if (solid[y * map.W + x]) {\n      if ((x + y * 7) % 5 === 0 && x && y && x < map.W - 1 && y < map.H - 1) rock(c, X, Y); else tree(c, X, Y);\n    }\n  }\n  return cv;\n}\nfunction drawChar(c, px, py, team, d, fr) {\n  const T = TEAMS[team] || TEAMS[0];\n  R(c, 'rgba(0,0,0,.28)', px + 3, py + 13, 10, 3);\n  R(c, '#2b2b3a', px + 5, py + (fr ? 11 : 12), 3, 3); R(c, '#2b2b3a', px + 9, py + (fr ? 12 : 11), 3, 3);\n  R(c, T.d, px + 4, py + 7, 9, 5); R(c, T.c, px + 4, py + 7, 9, 4);\n  R(c, '#f1c27d', px + 4, py + 1, 9, 7); R(c, '#3b2a20', px + 4, py, 9, 3);\n  if (d === 1) R(c, '#3b2a20', px + 4, py, 9, 6);\n  else { const ex = d === 2 ? -1 : d === 3 ? 1 : 0; R(c, '#222', px + 6 + ex, py + 4, 1, 2); R(c, '#222', px + 10 + ex, py + 4, 1, 2); }\n}\nfunction drawBox(c, px, py, t) {\n  const b = Math.round(Math.sin(t / 280));\n  R(c, 'rgba(0,0,0,.25)', px + 3, py + 13, 10, 3);\n  R(c, '#a96a0b', px + 2, py + 3 + b, 12, 11); R(c, '#f5b638', px + 3, py + 4 + b, 10, 9); R(c, '#ffe08a', px + 3, py + 4 + b, 10, 2);\n  c.fillStyle = '#6b3f00'; c.font = 'bold 9px monospace'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('?', px + 8, py + 10 + b);\n}\nfunction drawLabel(c, text, px, py, col) {\n  c.font = 'bold 6px system-ui,sans-serif'; c.textAlign = 'center'; c.textBaseline = 'alphabetic';\n  c.lineWidth = 2; c.strokeStyle = '#000'; c.strokeText(text, px + 8, py - 1); c.fillStyle = col || '#fff'; c.fillText(text, px + 8, py - 1);\n}\nfunction podiumHTML(r, k) {\n  k = k || 1; const slots = [[1, 100, '#c9d1dc'], [0, 140, '#ffd23f'], [2, 74, '#d08a4a']];\n  return `<div style=\"display:flex;align-items:flex-end;justify-content:center;gap:${8 * k}px\">` + slots.map(([i, h, col]) => {\n    const p = r[i]; if (!p) return `<div style=\"width:${96 * k}px\"></div>`;\n    return `<div style=\"width:${96 * k}px;text-align:center\"><div style=\"font-size:${22 * k}px\">${i === 0 ? '👑' : ''}</div>\n<div style=\"font-weight:800;font-size:${15 * k}px;word-break:break-word\">${esc(p.name)}</div>\n<div style=\"font-weight:800;color:${TEAMS[p.team].c};font-size:${14 * k}px\">${p.score}</div>\n<div style=\"height:${h * k}px;background:${col};border:3px solid #111;color:#111;font-weight:900;font-size:${30 * k}px;display:flex;justify-content:center;padding-top:${6 * k}px\">${p.rank}</div></div>`;\n  }).join('') + '</div>';\n}\nfunction rowsHTML(rk, meN) {\n  return rk.map(r => `<div style=\"display:flex;gap:10px;align-items:center;text-align:left;padding:8px 10px;margin:4px 0;background:${r.n === meN ? '#4b3f10' : '#1a1a28'};border-left:6px solid ${TEAMS[r.team].c}\">\n<b style=\"width:34px\">#${r.rank}</b><span style=\"flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\">${esc(r.name)}</span><span style=\"opacity:.7\">${r.correct}/${r.done}</span><b>${r.score}</b></div>`).join('');\n}\n"};
function file(res, name) { res.writeHead(200, { 'Content-Type': TYPES[path.extname(name)], 'Cache-Control': 'no-store' }); res.end(ASSETS[name]); }
const joinUrl = req => { let base = PUBLIC_URL; if (!base) { const host = String(req.headers.host || ''); const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(host); base = `${String(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${local ? lanIP() + ':' + PORT : host}`; } return `${base}/play?k=${G.token}`; };

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  const hostOk = !HOST_KEY || u.searchParams.get('key') === HOST_KEY;
  if (p === '/play') return file(res, 'play.html');
  if (p === '/shared.js') return file(res, 'shared.js');
  if (p === '/host') return hostOk ? file(res, 'host.html') : (res.writeHead(403), res.end('Forbidden: ต้องใส่ ?key=รหัสโฮสต์ ต่อท้าย URL'));
  if (p === '/api/join') {
    if (!hostOk) { res.writeHead(403); return res.end('Forbidden'); }
    const url = joinUrl(req);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ url }));
  }
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Pixel Quiz is running. เปิดหน้าโฮสต์ที่ /host');
});

server.on('upgrade', (req, sock, head) => {
  const key = req.headers['sec-websocket-key'];
  if (new URL(req.url, 'http://x').pathname !== '/ws' || !key) return sock.destroy();
  const acc = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + '\r\n\r\n');
  const ws = new WS(sock); wss.clients.add(ws); ws.on('close', () => wss.clients.delete(ws));
  wss.emit('connection', ws, req);
  if (head && head.length) { ws.buf = Buffer.from(head); ws._parse(); }
});
wss.on('connection', (ws, req) => {
  ws.isAlive = true; ws.on('pong', () => ws.isAlive = true);
  const u = new URL(req.url, 'http://x');
  if (u.searchParams.get('role') === 'host') {
    if (HOST_KEY && u.searchParams.get('key') !== HOST_KEY) return ws.close();
    hosts.add(ws); send(ws, hstate());
    ws.on('message', raw => { let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.t === 'start') startGame(); else if (m.t === 'reset') reset(); else if (m.t === 'end') endGame(); });
    ws.on('close', () => hosts.delete(ws));
    return;
  }
  ws.on('message', raw => { if (raw.length > 2000) return; let m; try { m = JSON.parse(raw); } catch { return; } playerMsg(ws, m); });
  ws.on('close', () => {
    const p = ws.p;
    if (p && p.ws === ws) { p.ws = null; if (G.phase === 'lobby') { G.players.delete(p.id); bcastRoster(); } else checkFinish(); }
  });
});

setInterval(() => { for (const ws of wss.clients) { if (ws.isAlive === false) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); } }, 25000);

setInterval(() => {            // ตำแหน่งผู้เล่น 10 ครั้ง/วินาที (ส่งเมื่อมีการเปลี่ยนแปลง)
  if (G.phase !== 'playing' || !G.dirty) return;
  G.dirty = false;
  bcast({ t: 'snap', p: [...G.players.values()].map(p => [p.n, Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100, p.d]) });
}, 100);

setInterval(() => {            // คะแนนทีม/ตารางอันดับสด ทุก 1 วินาที
  if (G.phase !== 'playing') return;
  if (left() === 0) return endGame();
  const ps = [...G.players.values()], t = [0, 0], c = [0, 0];
  ps.forEach(p => { t[p.team] += p.score; c[p.team]++; });
  const top = ps.slice().sort((a, b) => b.score - a.score).slice(0, 8).map(p => ({ name: p.name, score: p.score, team: p.team }));
  bcast({ t: 'tick', left: left(), avg: [0, 1].map(i => c[i] ? Math.round(t[i] / c[i]) : 0), top, fin: ps.filter(p => p.answered.size >= N).length, total: ps.length });
}, 1000);

server.listen(PORT, () => { const k = HOST_KEY ? '?key=' + HOST_KEY : ''; console.log(`\nPixel Quiz พร้อมแล้ว!\n  โฮสต์เปิด:  http://localhost:${PORT}/host${k}\n  (มือถือต้องอยู่ Wi-Fi เดียวกัน — QR จะชี้ไปที่ http://${lanIP()}:${PORT})\n`); });
