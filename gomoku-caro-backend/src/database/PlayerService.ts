/**
 * Database schema definitions
 */
 
export interface PlayerStats {
  id: string;
  username: string;
  // Simplified auth: only gametag (username) is required. Email/password/IP removed for simplicity.
  email?: string;
  passwordHash?: string;
  registeredIP?: string; // optional, not enforced in simplified mode
  tokenHash?: string; // hash of device token used to verify ownership for ranked play
  wins: number;
  losses: number;
  draws: number;
  elo: number;
  gamesPlayed: number;
  createdAt: number;
  lastLogin: number;
}
 
export interface MatchHistory {
  id: string;
  player1Id: string;
  player2Id: string;
  winnerId: string | null; // null for draw
  player1Name: string;
  player2Name: string;
  boardSize: number;
  moveCount: number;
  duration: number; // milliseconds
  timestamp: number;
  player1EloChange: number;
  player2EloChange: number;
}
 
export interface DatabaseSchema {
  players: PlayerStats[];
  matchHistory: MatchHistory[];
}
 
export const defaultData: DatabaseSchema = {
  players: [],
  matchHistory: []
};
 
 
 