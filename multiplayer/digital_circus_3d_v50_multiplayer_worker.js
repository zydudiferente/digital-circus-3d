// Digital Circus 3D — multiplayer Worker (Cloudflare Durable Objects)
// Cada nome de sala possui um Durable Object independente. Limite real: 8 conexões.
const MAX_PLAYERS = 8;
const cleanRoom = value => String(value || 'circo').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'circo';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return Response.json({ online: true, service: 'Digital Circus 3D multiplayer', maxPlayers: MAX_PLAYERS, durableObjects: Boolean(env.ROOMS) });
    }
    if (url.pathname !== '/room') return new Response('Digital Circus 3D multiplayer online. Use /room?room=NOME', { status: 200 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('WebSocket upgrade required', { status: 426 });
    if (!env.ROOMS) return Response.json({ error: 'missing_binding', message: 'Configure o Durable Object binding ROOMS.' }, { status: 503 });
    const room = cleanRoom(url.searchParams.get('room'));
    const id = env.ROOMS.idFromName(room);
    return env.ROOMS.get(id).fetch(request);
  }
};

export class CircusRoom {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }

  async fetch(request) {
    const peers = this.ctx.getWebSockets().filter(ws => ws.readyState === 1);
    if (peers.length >= MAX_PLAYERS) {
      return Response.json({ error: 'room_full', code: 'room_full', message: 'Este servidor já tem 8 jogadores.', count: peers.length, maxPlayers: MAX_PLAYERS }, { status: 409 });
    }
    const usedSlots = new Set(peers.map(ws => (ws.deserializeAttachment() || {}).slot).filter(Number.isInteger));
    let slot = 0;
    while (usedSlots.has(slot) && slot < MAX_PLAYERS) slot++;
    if (slot >= MAX_PLAYERS) return Response.json({ error: 'room_full', code: 'room_full', message: 'Este servidor já tem 8 jogadores.', maxPlayers: MAX_PLAYERS }, { status: 409 });

    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    const player = { id: crypto.randomUUID(), slot, name: 'Participante', x: 0, z: 0, yaw: 0 };
    server.serializeAttachment(player);
    this.ctx.acceptWebSocket(server);
    const existing = peers.map(ws => ws.deserializeAttachment() || {}).filter(p => p.id);
    server.send(JSON.stringify({ type: 'welcome', room: new URL(request.url).searchParams.get('room') || 'circo', count: peers.length + 1, maxPlayers: MAX_PLAYERS, slot, playerId: player.id, players: existing }));
    this.broadcast({ type: 'count', count: peers.length + 1, maxPlayers: MAX_PLAYERS }, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, raw) {
    let data;
    try { data = JSON.parse(raw); } catch { return; }
    const a = ws.deserializeAttachment() || { id: crypto.randomUUID(), slot: 0, name: 'Participante' };
    if (data.type === 'join') {
      a.id = String(data.id || a.id).slice(0, 48);
      a.name = String(data.name || 'Participante').trim().slice(0, 24) || 'Participante';
      ws.serializeAttachment(a);
      this.broadcast({ type: 'system', text: a.name + ' entrou no circo.' }, ws);
      this.broadcast({ type: 'state', ...a, count: this.ctx.getWebSockets().length, maxPlayers: MAX_PLAYERS }, ws);
      return;
    }
    if (data.type === 'state') {
      a.name = String(data.name || a.name || 'Participante').trim().slice(0, 24) || 'Participante';
      a.x = Number.isFinite(Number(data.x)) ? Math.max(-40, Math.min(40, Number(data.x))) : 0;
      a.z = Number.isFinite(Number(data.z)) ? Math.max(-40, Math.min(40, Number(data.z))) : 0;
      a.yaw = Number.isFinite(Number(data.yaw)) ? Number(data.yaw) : 0;
      ws.serializeAttachment(a);
      this.broadcast({ type: 'state', ...a, count: this.ctx.getWebSockets().length, maxPlayers: MAX_PLAYERS }, ws);
      return;
    }
    if (data.type === 'chat') {
      const message = String(data.text || '').trim().slice(0, 180);
      if (message) this.broadcast({ type: 'chat', id: a.id, name: a.name || 'Participante', text: message });
    }
  }

  webSocketClose(ws) { this.remove(ws); }
  webSocketError(ws) { this.remove(ws); }
  remove(ws) {
    const a = ws.deserializeAttachment() || {};
    this.broadcast({ type: 'left', id: a.id, name: a.name || 'Participante' }, ws);
    this.broadcast({ type: 'count', count: Math.max(0, this.ctx.getWebSockets().length - 1), maxPlayers: MAX_PLAYERS }, ws);
  }
  broadcast(message, except = null) {
    const payload = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || ws.readyState !== 1) continue;
      try { ws.send(payload); } catch { /* conexão encerrada */ }
    }
  }
}
