import { Position } from '../../types';
 
type Flag = 'EXACT' | 'LOWER' | 'UPPER';
 
interface TTEntry {
  key: bigint;
  depth: number;
  score: number;
  flag: Flag;
  bestMove?: Position;
  generation: number;
}
 
export class TranspositionTable {
  private table: Map<bigint, TTEntry>;
  private generation: number;
 
  constructor() {
    this.table = new Map();
    this.generation = 0;
  }
 
  clear() {
    this.table.clear();
    this.generation = 0;
  }
 
  newSearch() {
    this.generation++;
  }
 
  put(entry: TTEntry) {
    const existing = this.table.get(entry.key);
    if (!existing || entry.depth >= existing.depth || existing.generation !== this.generation) {
      entry.generation = this.generation;
      this.table.set(entry.key, entry);
    }
  }
 
  get(key: bigint): TTEntry | undefined {
    return this.table.get(key);
  }
}