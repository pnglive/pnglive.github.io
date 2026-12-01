'use strict';
/*
  pnglive relay
  - WebSocket hub: overlays, the editor and the phone remote share a "room"
  - Short-link store for overlay configs
  - Discord bot: follows linked users into voice channels and reports who is speaking.
    This is what makes Discord work on mobile + desktop: nothing runs on the user's device.
  Run without DISCORD_TOKEN and it still works as hub + short links (mic mode).
*/
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 8787;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const TOKEN = process.env.DISCORD_TOKEN || '';
const CLIENT_ID = process.env.DISCORD_CLIENT_ID || '';
fs.mkdirSync(DATA, { recursive: true });

const ROOM_RE = /^[a-z0-9]{8,64}$/;
const ID_RE = /^[a-z0-9]{8,16}$/;
const MAX_BODY = 4 * 1024 * 1024;
const MAX_CONFIGS = 5000;

/* ---------------- rooms ---------------- */
const rooms = new Map();
function getRoom(r) {
  let x = rooms.get(r);
  if (!x) { x = { clients: new Set(), last: { speaking: false, muted: false } }; rooms.set(r, x); }
  return x;
}
function broadcast(r, m, except) {
  const x = rooms.get(r); if (!x) return;
  const s = JSON.stringify(m);
  for (const c of x.clients) if (c !== except && c.readyState === 1) c.send(s);
}

/* ---------------- discord links ---------------- */
const LINKS_FILE = path.join(DATA, 'links.json');
const links = new Map(); // room -> { userId, name }
try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(LINKS_FILE, 'utf8')))) links.set(k, v); } catch {}
const saveLinks = () => fs.writeFile(LINKS_FILE, JSON.stringify(Object.fromEntries(links)), () => {});
const ustate = new Map(); // userId -> { speaking, muted, voice }
const U = (id) => { let u = ustate.get(id); if (!u) { u = { speaking: false, muted: false, voice: false }; ustate.set(id, u); } return u; };
let bot = { ready: false, syncUser: () => {} };

function statusFor(room) {
  const l = links.get(room), u = l && ustate.get(l.userId);
  return { t: 'status', bot: bot.ready, linked: !!l, voice: !!(u && u.voice), name: l ? l.name : '' };
}
function pushStatus(room) { broadcast(room, statusFor(room)); }
function emitUser(userId) {
  const u = U(userId);
  for (const [room, l] of links) {
    if (l.userId !== userId) continue;
    const x = getRoom(room);
    x.last = { speaking: u.speaking && !u.muted, muted: u.muted };
    broadcast(room, { t: 'state', ...x.last });
    pushStatus(room);
  }
}

/* ---------------- http ---------------- */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
function send(res, code, obj, extra) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': typeof obj === 'string' ? 'text/html; charset=utf-8' : 'application/json', ...CORS, ...extra });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
const hits = new Map(); // ip -> [count, windowStart]
function limited(ip, max) {
  const now = Date.now(); let h = hits.get(ip);
  if (!h || now - h[1] > 3600e3) h = [0, now];
  h[0]++; hits.set(ip, h); return h[0] > max;
}
const INDEX = [path.join(__dirname, '..', 'index.html'), path.join(__dirname, 'public', 'index.html')].find((p) => fs.existsSync(p));

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
      if (!INDEX) return send(res, 404, 'index.html not found next to relay/');
      return send(res, 200, fs.readFileSync(INDEX, 'utf8'), { 'Cache-Control': 'no-cache' });
    }
    if (req.method === 'GET' && u.pathname === '/health') return send(res, 200, { ok: true });
    if (req.method === 'GET' && u.pathname === '/api/info') {
      return send(res, 200, {
        pnglive: true, discord: !!TOKEN, clientId: CLIENT_ID, botReady: bot.ready,
        invite: CLIENT_ID ? `https://discord.com/oauth2/authorize?client_id=${CLIENT_ID}&scope=bot&permissions=1049600` : '',
      });
    }
    if (req.method === 'POST' && u.pathname === '/api/config') {
      if (limited(ip, 60)) return send(res, 429, { error: 'slow down' });
      const cfg = await readBody(req);
      if (!cfg || typeof cfg !== 'object' || !cfg.images) return send(res, 400, { error: 'bad config' });
      if (fs.readdirSync(DATA).length > MAX_CONFIGS) return send(res, 507, { error: 'store full' });
      const id = crypto.randomBytes(6).toString('hex');
      fs.writeFileSync(path.join(DATA, `cfg-${id}.json`), JSON.stringify(cfg));
      return send(res, 200, { id });
    }
    let m;
    if (req.method === 'GET' && (m = u.pathname.match(/^\/api\/config\/([a-z0-9]+)$/)) && ID_RE.test(m[1])) {
      const f = path.join(DATA, `cfg-${m[1]}.json`);
      if (!fs.existsSync(f)) return send(res, 404, { error: 'not found' });
      return send(res, 200, fs.readFileSync(f, 'utf8'), { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    }
    if (req.method === 'POST' && u.pathname === '/api/link') {
      if (!TOKEN) return send(res, 503, { error: 'discord bot not configured' });
      if (limited(ip, 40)) return send(res, 429, { error: 'slow down' });
      const { room, token } = await readBody(req);
      if (!ROOM_RE.test(room || '') || !token) return send(res, 400, { error: 'bad request' });
      const r = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: 'Bearer ' + token } });
      if (!r.ok) return send(res, 401, { error: 'discord rejected the token' });
      const d = await r.json();
      const name = d.global_name || d.username;
      links.set(room, { userId: d.id, name }); saveLinks();
      bot.syncUser(d.id); emitUser(d.id);
      return send(res, 200, { ok: true, userId: d.id, name });
    }
    if (req.method === 'POST' && u.pathname === '/api/unlink') {
      const { room } = await readBody(req);
      if (ROOM_RE.test(room || '') && links.delete(room)) { saveLinks(); pushStatus(room); }
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error('[http]', e.message);
    if (!res.headersSent) send(res, 500, { error: 'server error' });
  }
});

/* ---------------- websocket ---------------- */
const wss = new WebSocketServer({ noServer: true, maxPayload: 8192 });
server.on('upgrade', (req, sock, head) => {
  const u = new URL(req.url, 'http://x');
  const room = u.searchParams.get('room') || '';
  if (u.pathname !== '/ws' || !ROOM_RE.test(room)) { sock.destroy(); return; }
  wss.handleUpgrade(req, sock, head, (ws) => onConn(ws, room));
});
function onConn(ws, room) {
  const x = getRoom(room);
  x.clients.add(ws); ws.isAlive = true; ws.budget = 60;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.send(JSON.stringify({ t: 'state', ...x.last }));
  ws.send(JSON.stringify(statusFor(room)));
  ws.on('message', (raw) => {
    if (--ws.budget < 0) return;
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.t === 'state') {
      x.last = { speaking: !!m.speaking, muted: !!m.muted };
      broadcast(room, { t: 'state', ...x.last }, ws);
    } else if (m.t === 'ctl') {
      const out = { t: 'ctl' };
      if (typeof m.muted === 'boolean') out.muted = m.muted;
      if (typeof m.expr === 'string') out.expr = m.expr.slice(0, 32);
      broadcast(room, out, ws);
    }
  });
  ws.on('close', () => { x.clients.delete(ws); if (!x.clients.size && !links.has(room)) rooms.delete(room); });
}
setInterval(() => {
  for (const c of wss.clients) { c.budget = 60; if (!c.isAlive) { c.terminate(); continue; } c.isAlive = false; c.ping(); }
}, 1000 * 25);
setInterval(() => { for (const c of wss.clients) c.budget = 60; }, 1000);

/* ---------------- discord bot ---------------- */
function startBot() {
  if (!TOKEN) { console.log('[bot] DISCORD_TOKEN not set — running as hub + short links only'); return; }
  let Discord, V;
  try { Discord = require('discord.js'); V = require('@discordjs/voice'); }
  catch { console.log('[bot] discord.js not installed — run npm install'); return; }

  const client = new Discord.Client({ intents: [Discord.GatewayIntentBits.Guilds, Discord.GatewayIntentBits.GuildVoiceStates] });
  const attached = new WeakSet();
  const isLinked = (id) => { for (const l of links.values()) if (l.userId === id) return true; return false; };

  function setSpeaking(id, v) { if (!isLinked(id)) return; const u = U(id); u.speaking = v; emitUser(id); }

  function ensureConnection(guild, channelId) {
    let conn = V.getVoiceConnection(guild.id);
    if (conn && conn.joinConfig.channelId === channelId) return conn;
    // selfDeaf must be false or Discord won't send us speaking data
    conn = V.joinVoiceChannel({ channelId, guildId: guild.id, adapterCreator: guild.voiceAdapterCreator, selfDeaf: false, selfMute: true });
    if (!attached.has(conn)) {
      attached.add(conn);
      conn.receiver.speaking.on('start', (id) => setSpeaking(id, true));
      conn.receiver.speaking.on('end', (id) => setSpeaking(id, false));
    }
    return conn;
  }
  function maybeLeave(guild, channelId) {
    if (!channelId) return;
    const ch = guild.channels.cache.get(channelId); if (!ch) return;
    if (ch.members.some((m) => isLinked(m.id))) return;
    const c = V.getVoiceConnection(guild.id);
    if (c && c.joinConfig.channelId === channelId) c.destroy();
  }
  function applyVoiceState(vs) {
    const u = U(vs.id);
    u.muted = !!(vs.selfMute || vs.selfDeaf || vs.serverMute || vs.serverDeaf);
    u.voice = !!vs.channelId;
    if (vs.channelId) { try { ensureConnection(vs.guild, vs.channelId); } catch (e) { console.error('[bot] join failed:', e.message); } }
    else u.speaking = false;
    emitUser(vs.id);
  }

  client.on('voiceStateUpdate', (oldS, newS) => {
    if (!isLinked(newS.id)) return;
    applyVoiceState(newS);
    if (!newS.channelId && oldS.channelId) maybeLeave(oldS.guild, oldS.channelId);
    else if (oldS.channelId && oldS.channelId !== newS.channelId) maybeLeave(oldS.guild, oldS.channelId);
  });

  bot.syncUser = (id) => {
    for (const g of client.guilds.cache.values()) { const vs = g.voiceStates.cache.get(id); if (vs && vs.channelId) applyVoiceState(vs); }
  };
  client.once('clientReady', () => {
    bot.ready = true; console.log('[bot] logged in as', client.user.tag);
    for (const g of client.guilds.cache.values()) for (const vs of g.voiceStates.cache.values()) if (isLinked(vs.id)) applyVoiceState(vs);
    for (const r of links.keys()) pushStatus(r);
  });
  client.on('error', (e) => console.error('[bot]', e.message));
  client.login(TOKEN).catch((e) => console.error('[bot] login failed:', e.message));
}

server.listen(PORT, () => {
  console.log(`[pnglive] relay on http://localhost:${PORT}${INDEX ? '  (serving ' + path.basename(path.dirname(INDEX)) + '/index.html at /)' : ''}`);
  startBot();
});
