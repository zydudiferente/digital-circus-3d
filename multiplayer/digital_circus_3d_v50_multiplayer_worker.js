export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ online: true, service: "Digital Circus Multiplayer" });
    }

    if (url.pathname !== "/room") {
      return new Response("Digital Circus Multiplayer online");
    }

    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket required", { status: 426 });
    }

    const room = (url.searchParams.get("room") || "circo")
      .replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "circo";

    const id = env.ROOMS.idFromName(room);
    return env.ROOMS.get(id).fetch(request);
  }
};

export class CircusRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const peers = this.ctx.getWebSockets();

    if (peers.length >= 8) {
      return Response.json(
        { error: "Servidor cheio", maxPlayers: 8 },
        { status: 409 }
      );
    }

    const occupied = peers.map(ws =>
      (ws.deserializeAttachment() || {}).slot
    );

    let slot = 0;
    while (occupied.includes(slot) && slot < 8) slot++;

    if (slot >= 8) {
      return Response.json({ error: "Servidor cheio" }, { status: 409 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const player = {
      id: crypto.randomUUID(),
      name: "Participante",
      slot,
      x: 0,
      z: 0,
      yaw: 0
    };

    server.serializeAttachment(player);
    this.ctx.acceptWebSocket(server);

    server.send(JSON.stringify({
      type: "welcome",
      slot,
      maxPlayers: 8,
      count: peers.length + 1,
      players: peers.map(ws => ws.deserializeAttachment())
    }));

    this.broadcast({
      type: "system",
      text: "Um participante entrou no circo.",
      count: peers.length
    }, server);

    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, raw) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }

    const player = ws.deserializeAttachment() || {};

    if (data.type === "join") {
      player.name = String(data.name || "Participante").slice(0, 24);
      ws.serializeAttachment(player);

      this.broadcast({
        type: "state",
        ...player,
        count: this.ctx.getWebSockets().length
      });
      return;
    }

    if (data.type === "state") {
      player.x = Math.max(-100, Math.min(100, Number(data.x) || 0));
      player.z = Math.max(-100, Math.min(100, Number(data.z) || 0));
      player.yaw = Number(data.yaw) || 0;
      ws.serializeAttachment(player);

      this.broadcast({ type: "state", ...player }, ws);
      return;
    }

    if (data.type === "chat") {
      const message = String(data.text || "").trim().slice(0, 180);
      if (!message) return;

      this.broadcast({
        type: "chat",
        id: player.id,
        name: player.name,
        text: message
      });
    }
  }

  webSocketClose(ws) {
    this.remove(ws);
  }

  webSocketError(ws) {
    this.remove(ws);
  }

  remove(ws) {
    const player = ws.deserializeAttachment() || {};
    this.broadcast({
      type: "left",
      id: player.id,
      slot: player.slot,
      count: Math.max(0, this.ctx.getWebSockets().length - 1)
    }, ws);
  }

  broadcast(message, except = null) {
    const payload = JSON.stringify(message);

    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(payload);
      } catch {}
    }
  }
}
