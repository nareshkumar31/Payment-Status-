const express = require('express');
const http = require('http');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.json());

const ADMIN_USER = process.env.ADMIN_USER || 'RajuYadav';
const ADMIN_PASS = process.env.ADMIN_PASS || 'Raju-*0025';

const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const activeSessions = new Map(); // token -> expiresAt

const ROOM_TTL_MS = 15 * 60 * 1000; // 15 minutes
const activeRooms = new Map(); // roomId -> { expiresAt, timer }

function getCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function isAuthenticated(req) {
  const token = getCookie(req, 'admin_session');
  if (!token) return false;
  const expiresAt = activeSessions.get(token);
  if (!expiresAt || Date.now() >= expiresAt) {
    activeSessions.delete(token);
    return false;
  }
  return true;
}

function requireAdminPage(req, res, next) {
  if (isAuthenticated(req)) return next();
  return res.redirect('/login.html');
}

function requireAdminApi(req, res, next) {
  if (isAuthenticated(req)) return next();
  return res.status(401).json({ error: 'Unauthorized' });
}

// Login & Logout endpoints
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};

  if (username === ADMIN_USER && password === ADMIN_PASS) {
    const token = crypto.randomBytes(24).toString('hex');
    activeSessions.set(token, Date.now() + SESSION_TTL_MS);

    res.setHeader(
      'Set-Cookie',
      `admin_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}`
    );
    return res.json({ ok: true });
  }

  return res.status(401).json({ error: 'Invalid username or password.' });
});

app.post('/api/logout', (req, res) => {
  const token = getCookie(req, 'admin_session');
  if (token) activeSessions.delete(token);
  res.setHeader('Set-Cookie', 'admin_session=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});

// Protect dashboard routes BEFORE serving static files
app.get('/', requireAdminPage, (req, res) => {
  res.redirect('/viewer.html');
});

app.get('/viewer.html', requireAdminPage, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'viewer.html'));
});

app.post('/api/rooms', requireAdminApi, (req, res) => {
  const roomId = crypto.randomBytes(4).toString('hex');
  const expiresAt = Date.now() + ROOM_TTL_MS;

  const timer = setTimeout(() => {
    expireRoom(roomId);
  }, ROOM_TTL_MS);

  activeRooms.set(roomId, { expiresAt, timer });
  res.json({ roomId, expiresAt });
});

// Serve public files (/login.html and /sender.html remain accessible)
app.use(express.static(path.join(__dirname, 'public')));

function expireRoom(roomId) {
  if (!activeRooms.has(roomId)) return;
  activeRooms.delete(roomId);

  for (const client of wss.clients) {
    if (client.room === roomId && client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ type: 'room_expired' }));
      client.close(4001, 'Room expired');
    }
  }
}

function broadcastToRoom(room, payload, excludeSocket = null) {
  const message = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (
      client !== excludeSocket &&
      client.readyState === WebSocket.OPEN &&
      client.room === room
    ) {
      client.send(message);
    }
  }
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const room = url.searchParams.get('room');

  const roomData = activeRooms.get(room);
  if (!roomData || Date.now() >= roomData.expiresAt) {
    ws.send(JSON.stringify({ type: 'room_expired' }));
    ws.close(4001, 'Room expired or invalid');
    return;
  }

  const clientId = crypto.randomUUID().slice(0, 8);
  ws.clientId = clientId;
  ws.room = room;
  ws.isSender = false;

  ws.on('message', (rawData) => {
    let data;
    try {
      data = JSON.parse(rawData);
    } catch {
      return;
    }

    if (data.type === 'location_update') {
      const { lat, lng, accuracy } = data;
      if (
        typeof lat !== 'number' || lat < -90 || lat > 90 ||
        typeof lng !== 'number' || lng < -180 || lng > 180
      ) {
        return;
      }

      ws.isSender = true;

      broadcastToRoom(ws.room, {
        type: 'peer_location',
        id: clientId,
        lat,
        lng,
        accuracy: typeof accuracy === 'number' ? accuracy : null,
        timestamp: Date.now()
      }, ws);
    }

    if (data.type === 'stop_sharing' && ws.isSender) {
      ws.isSender = false;
      broadcastToRoom(ws.room, { type: 'peer_disconnected', id: clientId }, ws);
    }
  });

  ws.on('close', () => {
    if (ws.isSender) {
      broadcastToRoom(ws.room, { type: 'peer_disconnected', id: clientId });
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});