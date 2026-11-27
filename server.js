const express = require('express');
const http = require('http');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.static(path.join(__dirname, 'public')));

// Redirect root URL "/" to the viewer dashboard
app.get('/', (req, res) => {
  res.redirect('/viewer.html');
});

// Broadcast only to clients connected to the same room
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
  const room = url.searchParams.get('room') || 'default';

  const clientId = crypto.randomUUID().slice(0, 8);
  ws.clientId = clientId;
  ws.room = room;
  ws.isSender = false;

  ws.on('message', (rawData) => {
    let data;
    try {
      data = JSON.parse(rawData);
    } catch {
      return; // Ignore malformed JSON
    }

    if (data.type === 'location_update') {
      const { lat, lng, accuracy } = data;

      // Validate coordinate bounds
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