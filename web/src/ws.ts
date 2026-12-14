type Handler = (msg: any) => void;

class WSClient {
  private ws: WebSocket | null = null;
  private handlers = new Set<Handler>();
  private queue: string[] = [];
  private retry = 0;
  private wanted = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  connect(): void {
    this.wanted = true;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/api/ws`);
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws || !this.wanted) return;
      this.retry = 0;
      for (const m of this.queue.splice(0)) ws.send(m);
      this.emit({ type: '_ws.open' });
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws || !this.wanted) return;
      try {
        this.emit(JSON.parse(ev.data));
      } catch {}
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.emit({ type: '_ws.close' });
      if (this.wanted) this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (this.wanted) this.connect();
      }, Math.min(1000 * 2 ** this.retry++, 15000));
    };
  }

  disconnect(): void {
    this.wanted = false;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.queue = [];
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  send(obj: Record<string, unknown>): void {
    const s = JSON.stringify(obj);
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(s);
    else this.queue.push(s);
  }

  on(h: Handler): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }

  private emit(msg: any): void {
    for (const h of this.handlers) h(msg);
  }
}

export const wsc = new WSClient();
