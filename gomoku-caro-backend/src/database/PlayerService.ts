import Loki from 'lokijs';
import LokiFsStructuredAdapter from 'lokijs/src/loki-fs-structured-adapter.js';
import { v4 as uuidv4 } from 'uuid';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import { PlayerStats, MatchHistory } from './schema';
 
const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Use a dedicated Loki DB file for persistent storage managed by PlayerService
const DB_FILE = path.join(__dirname, '../../data/loki.db.json');
 
const adapter = new LokiFsStructuredAdapter();
 
export class PlayerService {
  private db: any;
  private players: any;
  private matches: any;
  private initialized = false;
 
  constructor() {
    this.db = new Loki(DB_FILE, {
      adapter,
      autosave: true,
      autosaveInterval: 4000,
      autoload: true,
      autoloadCallback: () => { /* will initialize on load */ }
    });
  }
 
  async initialize() {
    if (this.initialized) return;
    await new Promise<void>((resolve) => {
      this.db.loadDatabase({}, () => {
        this.players = this.db.getCollection('players') || this.db.addCollection('players', { unique: ['id', 'username'] });
        this.matches = this.db.getCollection('matchHistory') || this.db.addCollection('matchHistory');
        this.initialized = true;
 
        try {
          const count = this.players.count();
          console.info(`[PlayerService] Loaded ${count} players from ${DB_FILE}`);
        } catch (e) {
          console.info('[PlayerService] Database initialized');
        }
 
        resolve();
      });
    });
  }
 
  async registerPlayer(username: string): Promise<PlayerStats | null> {
    await this.initialize();
    // Simplified registration: only require unique username (gametag)
    const existing = this.players.findOne({ username: { '$aeq': username } });
    if (existing) return null;
 
    const id = uuidv4();
    const now = Date.now();
    // Generate a secure random token for device verification and store a hash
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(token);
 
    const player: any = { id, username, wins: 0, losses: 0, draws: 0, elo: 1200, gamesPlayed: 0, createdAt: now, lastLogin: now, tokenHash };
    this.players.insert(player);
    this.db.saveDatabase();
    // Return the plaintext token to caller so it can be stored client-side once (server does not keep plaintext)
    return { ...player, __deviceToken: token } as unknown as PlayerStats & { __deviceToken?: string };
  }
 
  private hashToken(token: string): string {
    // Use HMAC with a server-side secret for hashing tokens; fallback to SHA256
    try {
      const secret = process.env.TOKEN_SECRET || 'local-dev-secret';
      return crypto.createHmac('sha256', secret).update(token).digest('hex');
    } catch (err) {
      return crypto.createHash('sha256').update(token).digest('hex');
    }
  }
 
  async validateToken(playerId: string, token: string): Promise<boolean> {
    await this.initialize();
    const player: any = this.players.findOne({ id: playerId });
    if (!player) return false;
    const tokenHash = this.hashToken(token);
    return !!player.tokenHash && player.tokenHash === tokenHash;
  }
 
  async loginPlayer(username: string): Promise<PlayerStats | null> {
    await this.initialize();
    const playerRow: any = this.players.findOne({ username: { '$aeq': username } });
    if (!playerRow) return null;
    playerRow.lastLogin = Date.now(); this.players.update(playerRow); this.db.saveDatabase();
    return { ...playerRow } as PlayerStats;
  }
 
  async getPlayer(playerId: string): Promise<PlayerStats | undefined> {
    await this.initialize();
    const row = this.players.findOne({ id: playerId });
    if (!row) return undefined;
    return { ...row } as PlayerStats;
  }
 
  async getPlayerByUsername(username: string): Promise<PlayerStats | undefined> {
    await this.initialize();
    const row = this.players.findOne({ username: { '$aeq': username } });
    if (!row) return undefined;
    return { ...row } as PlayerStats;
  }
 
  async updatePlayerStats(playerId: string, result: 'win' | 'loss' | 'draw', eloChange: number): Promise<void> {
    await this.initialize();
    const player: any = this.players.findOne({ id: playerId });
    if (!player) return;
    player.gamesPlayed = (player.gamesPlayed || 0) + 1;
    player.elo = (player.elo || 1200) + eloChange;
    if (result === 'win') player.wins = (player.wins || 0) + 1;
    if (result === 'loss') player.losses = (player.losses || 0) + 1;
    if (result === 'draw') player.draws = (player.draws || 0) + 1;
    this.players.update(player); this.db.saveDatabase();
  }
 
  // Increment gamesPlayed only (used for unranked matches where we don't want to alter W/L/ELO)
  async incrementGamesPlayed(playerId: string): Promise<void> {
    await this.initialize();
    const player: any = this.players.findOne({ id: playerId });
    if (!player) return;
    player.gamesPlayed = (player.gamesPlayed || 0) + 1;
    this.players.update(player); this.db.saveDatabase();
  }
 
  calculateEloChange(playerElo: number, opponentElo: number, result: 'win' | 'loss' | 'draw'): number {
    const K = 32; const expectedScore = 1 / (1 + Math.pow(10, (opponentElo - playerElo) / 400));
    let actualScore = 0.5; if (result === 'win') actualScore = 1; if (result === 'loss') actualScore = 0;
    return Math.round(K * (actualScore - expectedScore));
  }
 
  async recordMatch(match: Omit<MatchHistory, 'id'>): Promise<void> {
    await this.initialize(); const id = uuidv4(); const record: any = { id, ...match }; this.matches.insert(record); this.db.saveDatabase();
  }
 
  async getLeaderboard(limit: number = 100): Promise<PlayerStats[]> {
    await this.initialize(); const rows = this.players.chain().simplesort('elo', true).limit(limit).data(); return rows.map((r: any) => ({ ...r } as PlayerStats));
  }
 
  async getPlayerMatchHistory(playerId: string, limit: number = 20): Promise<MatchHistory[]> {
    await this.initialize(); const rows = this.matches.find({ '$or': [{ player1Id: playerId }, { player2Id: playerId }] }); const sorted = rows.sort((a: any, b: any) => b.timestamp - a.timestamp).slice(0, limit); return sorted as MatchHistory[];
  }
 
  async getLastMatchBetween(playerAId: string, playerBId: string): Promise<MatchHistory | undefined> {
    await this.initialize(); const rows = this.matches.find({ '$or': [ { '$and': [{ player1Id: playerAId }, { player2Id: playerBId }] }, { '$and': [{ player1Id: playerBId }, { player2Id: playerAId }] } ] }); if (!rows || rows.length === 0) return undefined; const sorted = rows.sort((a: any, b: any) => b.timestamp - a.timestamp); return sorted[0] as MatchHistory;
  }
 
  async getPlayerWithRank(playerId: string): Promise<(PlayerStats & { rank: number }) | null> {
    await this.initialize(); const rows = this.players.chain().simplesort('elo', true).data(); const rank = rows.findIndex((r: any) => r.id === playerId) + 1; const player = rows.find((r: any) => r.id === playerId); if (!player) return null; return { ...player, rank };
  }
}
 
export const playerService = new PlayerService();
 