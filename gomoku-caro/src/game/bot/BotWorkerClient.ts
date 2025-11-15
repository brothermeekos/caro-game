export class BotWorkerClient {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v:any)=>void, reject: (e:any)=>void }>();
 
  constructor() {
    // Vite expects worker to be created with URL(import.meta.url). Suppress TS module check.
    // @ts-ignore: import.meta usage is allowed at runtime under bundlers (Vite)
    this.worker = new Worker(new URL('./botWorker.ts', import.meta.url), { type: 'module' });
    this.worker.addEventListener('message', (ev) => this.onMessage(ev.data));
  }
 
  private onMessage(msg: any) {
    const id = msg.id;
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    try { console.debug(`[BotWorkerClient] received message id=${id} type=${msg.type}`); } catch {};
    if (msg.type === 'result') {
      p.resolve({ row: msg.row, col: msg.col });
    } else {
      p.reject(new Error(msg.error || 'worker error'));
    }
  }
 
  findMove(boardArr: number[], size: number, side: number, options?: any, timeoutMs: number = 5000) {
    const id = this.nextId++;
    return new Promise<{ row:number, col:number }>((resolve, reject) => {
      let timer: any = null;
      const wrappedResolve = (v: any) => {
        try { if (timer) clearTimeout(timer); } catch {};
        try { resolve(v); } catch {};
      };
      const wrappedReject = (e: any) => {
        try { if (timer) clearTimeout(timer); } catch {};
        try { reject(e); } catch {};
      };

      this.pending.set(id, { resolve: wrappedResolve, reject: wrappedReject });
      try { console.debug(`[BotWorkerClient] sending find request id=${id}`); } catch {};
      this.worker.postMessage({ id, board: boardArr, size, side, options, type: 'find' });
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (this.pending.has(id)) {
            this.pending.delete(id);
            try { wrappedReject(new Error('bot timeout')); } catch {};
          }
        }, timeoutMs);
      }
    });
  }
 
  terminate() {
    try { this.worker.terminate(); } catch (e) { /* ignore */ }
    for (const [id, p] of this.pending.entries()) {
      try { p.reject(new Error('worker terminated')); } catch {};
      this.pending.delete(id);
    }
  }
}
 
export function createBotWorkerClient() {
  return new BotWorkerClient();
}