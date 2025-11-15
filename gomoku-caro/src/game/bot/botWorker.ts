import { IntermediateBot } from './IntermediateBot';
import { CellState } from '../../types';
 
type Request = {
  id: number;
  board: number[]; // flat board array (row-major) with numeric codes: 0=EMPTY,1=X,2=O
  size: number;
  side: number; // numeric code
  options?: any;
  type: 'find';
};
 
type Response = {
  id: number;
  row: number;
  col: number;
  error?: string;
  type: 'result' | 'error';
};
 
// Simple worker: on 'find' requests, run IntermediateBot locally and post result
self.addEventListener('message', async (ev: MessageEvent<Request>) => {
  try {
    const req = ev.data;
    if (req.type !== 'find') return;
    try { console.debug(`[botWorker] received request id=${req.id} type=${req.type}`); } catch {};
 
    const bot = new IntermediateBot(req.size, req.options);
    // reconstruct Board-like object minimal for bot: bot only needs Board API used by findBestMove (place/unplace/getSize/getCell)
    // But to keep worker simple, we'll create a lightweight Board shim
    // Map numeric codes to CellState enum values
    const mapToCellState = (n: number) => n === 0 ? CellState.EMPTY : (n === 1 ? CellState.PLAYER_X : CellState.PLAYER_O);
 
    class SimpleBoard {
      size: number;
      grid: CellState[][];
      constructor(size: number, arr: number[]) {
        this.size = size;
        this.grid = Array.from({ length: size }, (_, r) =>
          arr.slice(r * size, (r + 1) * size).map(v => mapToCellState(v))
        );
      }
      getSize() { return this.size; }
      isValidPosition(row: number, col: number) { return row >= 0 && row < this.size && col >= 0 && col < this.size; }
      getCell(r: number, c: number) { return this.grid[r][c]; }
      isCellEmpty(r: number, c: number) { return this.grid[r][c] === CellState.EMPTY; }
      placeMove(r: number, c: number, mark: CellState | number) { if (!this.isCellEmpty(r,c)) return false; this.grid[r][c] = typeof mark === 'number' ? mapToCellState(mark) : mark; return true; }
      unplaceMove(r: number, c: number) { this.grid[r][c] = CellState.EMPTY; }
      getGrid() { return this.grid.map(row => [...row]); }
    }
 
    const board = new SimpleBoard(req.size, req.board);
    const side = req.side === 1 ? CellState.PLAYER_X : CellState.PLAYER_O;
    const mv = bot.findBestMove(board as any, side);
    const res: Response = { id: req.id, row: mv?.row ?? 0, col: mv?.col ?? 0, type: 'result' };
    try { console.debug(`[botWorker] posting result id=${req.id} row=${res.row} col=${res.col}`); } catch {};
    (self as any).postMessage(res);
  } catch (err: any) {
    const res: Response = { id: (ev.data as any)?.id ?? -1, row: 0, col: 0, error: String(err), type: 'error' };
    (self as any).postMessage(res);
  }
});
 
export {};