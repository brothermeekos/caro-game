import express from 'express';
import { createServer } from 'http';
import { Server, Socket } from 'socket.io';
import cors from 'cors';
import { GameManager } from './game/GameManager.js';
import { CreateGameRequest, JoinGameRequest } from './types.js';
import { playerService } from './database/PlayerService.js';

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
    cors: { origin: '*', methods: ['GET', 'POST'] }
});

const gameManager = new GameManager();
const socketToPlayer = new Map<string, string>();
const onlinePlayers = new Map<string, { playerDbId?: string; username?: string; inGame: boolean; verified?: boolean }>();
// pendingChallenges: Map<targetSocketId, Map<requesterSocketId, timestamp>>
const pendingChallenges = new Map<string, Map<string, number>>();
const MAX_PENDING_CHALLENGES_PER_TARGET = 5;
const CHALLENGE_TTL_MS = 30 * 1000; // 30 seconds

// Periodically clean up expired pending challenges and notify requesters of timeout
setInterval(() => {
    const now = Date.now();
    for (const [target, reqMap] of pendingChallenges.entries()) {
        for (const [requester, ts] of Array.from(reqMap.entries())) {
            if (now - ts > CHALLENGE_TTL_MS) {
                // notify requester that their challenge timed out
                const requesterSock = io.sockets.sockets.get(requester);
                try { if (requesterSock) requesterSock.emit('challenge-declined', { reason: 'timeout', targetSocketId: target }); } catch (e) { }
                reqMap.delete(requester);
            }
        }
        if (reqMap.size === 0) pendingChallenges.delete(target);
    }
}, Math.max(5000, Math.floor(CHALLENGE_TTL_MS / 6)));

// Chess clock timeout handler (forfeits)
gameManager.setChessClockTimeoutCallback(async (gameId: string, timedOutPlayer: 'PLAYER_1' | 'PLAYER_2') => {
    console.log(`Chess clock timeout for ${timedOutPlayer} in game ${gameId}`);
    const game = gameManager.getGame(gameId);
    if (!game) return;

    const winnerIndex = timedOutPlayer === 'PLAYER_1' ? 1 : 0;
    const winnerPlayer = game.players[winnerIndex];
    if (!winnerPlayer) return;

    const result = gameManager.endGame(gameId, winnerPlayer.socketId);
    if (!result) return;

    try {
        const p1 = await playerService.getPlayerByUsername(result.player1Name);
        const p2 = await playerService.getPlayerByUsername(result.player2Name);
        if (!p1 || !p2) {
            io.to(gameId).emit('game-ended', { gameId, winnerId: winnerPlayer.socketId, reason: 'timeout', player1EloChange: 0, player2EloChange: 0 });
            return;
        }

        // determine results
        const player1Result = winnerPlayer.socketId === result.player1Id ? 'win' : 'loss';
        const player2Result = winnerPlayer.socketId === result.player1Id ? 'loss' : 'win';

        const p1Entry = onlinePlayers.get(result.player1Id);
        const p2Entry = onlinePlayers.get(result.player2Id);
        // Consider a match ranked when both players are logged-in accounts (have playerDbId).
        // Device token "verified" was originally used for extra verification; for most flows
        // we want registered accounts to be eligible for ELO changes even without a device token.
        const bothRanked = !!(p1Entry && p1Entry.playerDbId && p2Entry && p2Entry.playerDbId);

        let player1EloChange = 0;
        let player2EloChange = 0;

        if (bothRanked) {
            // Calculate one side and negate for the other to ensure zero-sum updates
            player1EloChange = playerService.calculateEloChange(p1.elo, p2.elo, player1Result as any);
            player2EloChange = -player1EloChange;
            // In rare cases rounding may make exact zero-sum slightly off; ensure integer symmetry
            if (player1EloChange + player2EloChange !== 0) {
                player2EloChange = -player1EloChange;
            }
            await playerService.updatePlayerStats(p1.id, player1Result as any, player1EloChange);
            await playerService.updatePlayerStats(p2.id, player2Result as any, player2EloChange);
        } else {
            await playerService.incrementGamesPlayed(p1.id);
            await playerService.incrementGamesPlayed(p2.id);
        }

        let winnerDbId: string | null = null;
        if (result.winnerId === result.player1Id) winnerDbId = p1.id;
        else if (result.winnerId === result.player2Id) winnerDbId = p2.id;

        await playerService.recordMatch({
            player1Id: p1.id,
            player2Id: p2.id,
            winnerId: winnerDbId,
            player1Name: result.player1Name,
            player2Name: result.player2Name,
            boardSize: game.boardSize,
            moveCount: result.moveCount,
            duration: result.duration,
            timestamp: Date.now(),
            player1EloChange,
            player2EloChange
        });

        io.to(gameId).emit('game-ended', { gameId, winnerId: winnerPlayer.socketId, winnerDbId, reason: 'timeout', player1EloChange, player2EloChange, ranked: bothRanked });
    } catch (err) {
        console.error('Error handling chess timeout endgame', err);
    }
});
gameManager.setChessClockTickCallback((gameId: string, p1: number, p2: number, currentPlayer) => {
    io.to(gameId).emit('chess-clock-update', { gameId, player1Time: p1, player2Time: p2, currentPlayer });
});

await playerService.initialize();

app.use(cors());
app.use(express.json());

app.get('/health', (req, res) => res.json({ status: 'ok', timestamp: Date.now() }));

app.get('/games', (req, res) => res.json({ games: gameManager.getWaitingGames() }));

app.get('/debug/players', async (req, res) => {
    try { const players = await playerService.getLeaderboard(1000); res.json({ players }); }
    catch (err) { res.status(500).json({ error: 'failed' }); }
});

app.get('/leaderboard', async (req, res) => {
    try { const limit = parseInt(req.query.limit as string) || 100; const leaderboard = await playerService.getLeaderboard(limit); res.json({ leaderboard }); }
    catch (err) { res.status(500).json({ error: 'Failed to fetch leaderboard' }); }
});

io.on('connection', (socket: Socket) => {
    console.info(`Client connected: ${socket.id}`);

    socket.on('register', async (data: { username: string }) => {
        try {
            const clientIP = socket.handshake.address;
            const ipv4 = clientIP?.includes('::ffff:') ? clientIP.split('::ffff:')[1] : clientIP;
            const isLocalhost = ipv4 === '::1' || ipv4 === '127.0.0.1' || clientIP === '::1';
            const isAuthorizedNetwork = ipv4?.startsWith('10.16.50');
            if (!isAuthorizedNetwork && !isLocalhost) { socket.emit('register-error', { message: 'Registration is restricted to authorized network only' }); return; }

            const { username } = data;
            if (!username) { socket.emit('register-error', { message: 'Gametag is required' }); return; }

            const player = await playerService.registerPlayer(username);
            if (!player) { socket.emit('register-error', { message: 'Gametag already exists' }); return; }

            socketToPlayer.set(socket.id, player.id);
            const deviceToken = (player as any).__deviceToken as string | undefined;
            onlinePlayers.set(socket.id, { playerDbId: player.id, username: player.username, inGame: false, verified: true });
            io.emit('online-players', { players: Array.from(onlinePlayers.entries()).map(([sock, info]: [string, any]) => ({ socketId: sock, playerId: info.playerDbId, username: info.username, inGame: info.inGame })) });

            socket.emit('register-success', { player: { id: player.id, username: player.username, email: player.email, wins: player.wins, losses: player.losses, draws: player.draws, elo: player.elo, gamesPlayed: player.gamesPlayed }, deviceToken });
            console.info(`New player registered: ${username}`);
        } catch (err) {
            socket.emit('register-error', { message: err instanceof Error ? err.message : 'Registration failed' });
        }
    });

    socket.on('login', async (data: { username: string; deviceToken?: string }) => {
        try {
            const clientIP = socket.handshake.address;
            const { username, deviceToken } = data;
            if (!username) { socket.emit('login-error', { message: 'Gametag is required' }); return; }
            const player = await playerService.loginPlayer(username);
            if (!player) { socket.emit('login-error', { message: 'Gametag not found' }); console.info(`Login failed for ${username}`); return; }

            const playerWithRank = await playerService.getPlayerWithRank(player.id);
            socketToPlayer.set(socket.id, player.id);

            // Enforce device-token ownership: if a player record contains a tokenHash
            // then require a matching deviceToken to successfully log in. This prevents
            // other devices from impersonating the gametag.
            let verified = false;
            const hasTokenOnRecord = !!(player as any).tokenHash;

            if (hasTokenOnRecord) {
                // A device token must be provided and validate against the stored hash
                if (!deviceToken) {
                    socket.emit('login-error', { message: 'Device token required for this gametag' });
                    console.info(`Login rejected for ${username}: missing device token`);
                    return;
                }
                try {
                    verified = await playerService.validateToken(player.id, deviceToken);
                } catch (e) { verified = false; }
                if (!verified) {
                    socket.emit('login-error', { message: 'Invalid device token' });
                    console.info(`Login rejected for ${username}: invalid device token`);
                    return;
                }
            } else if (deviceToken) {
                // If there's no token on the record but client provided one, attempt validation
                try { verified = await playerService.validateToken(player.id, deviceToken); } catch (e) { verified = false; }
            }

            // At this point the login is accepted and 'verified' indicates device ownership
            onlinePlayers.set(socket.id, { playerDbId: player.id, username: player.username, inGame: false, verified });
            socket.emit('login-success', { player: playerWithRank, verified });
            io.emit('online-players', { players: Array.from(onlinePlayers.entries()).map(([sock, info]: [string, any]) => ({ socketId: sock, playerId: info.playerDbId, username: info.username, inGame: info.inGame })) });
            console.info(`Player logged in: ${player.username} (verified=${verified})`);
        } catch (err) { socket.emit('login-error', { message: err instanceof Error ? err.message : 'Login failed' }); }
    });

    socket.on('get-online-players', () => {
        const players = Array.from(onlinePlayers.entries()).map(([sock, info]: [string, any]) => ({ socketId: sock, playerId: info.playerDbId, username: info.username, inGame: info.inGame }));
        socket.emit('online-players', { players });
    });

    socket.on('get-leaderboard', async (data: { limit?: number }) => {
        try { const limit = data?.limit || 100; const leaderboard = await playerService.getLeaderboard(limit); socket.emit('leaderboard', { leaderboard }); }
        catch (err) { socket.emit('error', { message: 'Failed to fetch leaderboard' }); }
    });

    socket.on('get-player-stats', async (data: { playerId: string }) => {
        try { const { playerId } = data; const player = await playerService.getPlayerWithRank(playerId); const matchHistory = await playerService.getPlayerMatchHistory(playerId, 20); socket.emit('player-stats', { player, matchHistory }); }
        catch (err) { socket.emit('error', { message: 'Failed to fetch player stats' }); }
    });

    socket.on('create-game', (data: CreateGameRequest) => {
        try {
            const { playerName, gameName, boardSize } = data;
            const playerId = socketToPlayer.get(socket.id);
            if (!playerId) { socket.emit('error', { message: 'You must be logged in to create a game' }); return; }
            const MAX_WAITING_GAMES_PER_PLAYER = 3;
            const waitingGames = gameManager.getWaitingGames().filter(g => g.hostId === playerId);
            if (waitingGames.length >= MAX_WAITING_GAMES_PER_PLAYER) { socket.emit('create-game-error', { message: `You may only have up to ${MAX_WAITING_GAMES_PER_PLAYER} open games.` }); return; }

            const game = gameManager.createGame(playerId, socket.id, gameName, playerName, boardSize || 30, true);
            socket.join(game.id);
            const hostEntry = onlinePlayers.get(socket.id); if (hostEntry) hostEntry.inGame = true;
            socket.emit('game-created', { success: true, game });
            io.emit('game-list', { games: gameManager.getWaitingGames() });
            console.info(`Game created: ${game.id} by ${playerName}`);
        } catch (err) { socket.emit('error', { message: err instanceof Error ? err.message : 'Failed to create game' }); }
    });

    socket.on('join-game', (data: JoinGameRequest) => {
        try {
            const { gameId, playerName } = data;
            const playerId = socketToPlayer.get(socket.id);
            if (!playerId) { socket.emit('error', { message: 'You must be logged in to join a game' }); return; }
            const game = gameManager.joinGame(gameId, playerId, socket.id, playerName);
            if (!game) { socket.emit('error', { message: 'Game not found' }); return; }
            socket.join(gameId);
            const joinEntry = onlinePlayers.get(socket.id); if (joinEntry) joinEntry.inGame = true;
            socket.emit('game-joined', { success: true, game });
            socket.to(gameId).emit('player-joined', { game, player: game.players[1] });
            io.to(gameId).emit('game-started', { game });
            gameManager.startChessClock(gameId);
            io.emit('online-players', { players: Array.from(onlinePlayers.entries()).map(([sock, info]: [string, any]) => ({ socketId: sock, playerId: info.playerDbId, username: info.username, inGame: info.inGame })) });
            io.emit('game-list', { games: gameManager.getWaitingGames() });
            console.log(`Player ${playerName} joined game ${gameId}`);
        } catch (err) { socket.emit('error', { message: err instanceof Error ? err.message : 'Failed to join game' }); }
    });

    socket.on('make-move', (data: { gameId: string; row: number; col: number }) => {
        try {
            const { gameId, row, col } = data;
            const playerId = socket.id;
            const move = gameManager.addMove(gameId, playerId, row, col);
            if (!move) { socket.emit('error', { message: 'Failed to make move' }); return; }
            io.to(gameId).emit('move-made', { gameId, move, playerId });
            console.debug && console.debug(`Move in ${gameId}: (${row}, ${col}) by ${playerId}`);
        } catch (err) { socket.emit('error', { message: err instanceof Error ? err.message : 'Failed to make move' }); }
    });

    socket.on('end-game', async (data: { gameId: string; winnerId?: string }) => {
        try {
            const { gameId, winnerId } = data;
            gameManager.stopChessClock(gameId);
            const result = gameManager.endGame(gameId, winnerId);
            if (!result) { socket.emit('error', { message: 'Game not found or incomplete' }); return; }

            const p1 = await playerService.getPlayerByUsername(result.player1Name);
            const p2 = await playerService.getPlayerByUsername(result.player2Name);
            if (!p1 || !p2) { io.to(gameId).emit('game-ended', { gameId, winnerId, player1EloChange: 0, player2EloChange: 0 }); return; }

            let player1Result: 'win' | 'loss' | 'draw';
            let player2Result: 'win' | 'loss' | 'draw';
            if (winnerId === result.player1Id) { player1Result = 'win'; player2Result = 'loss'; }
            else if (winnerId === result.player2Id) { player1Result = 'loss'; player2Result = 'win'; }
            else { player1Result = 'draw'; player2Result = 'draw'; }

            const p1Entry = onlinePlayers.get(result.player1Id);
            const p2Entry = onlinePlayers.get(result.player2Id);
            const bothRanked = !!(p1Entry && p1Entry.playerDbId && p2Entry && p2Entry.playerDbId);

            let player1EloChange = 0;
            let player2EloChange = 0;

            if (bothRanked) {
                player1EloChange = playerService.calculateEloChange(p1.elo, p2.elo, player1Result);
                player2EloChange = -player1EloChange;
                if (player1EloChange + player2EloChange !== 0) player2EloChange = -player1EloChange;
                await playerService.updatePlayerStats(p1.id, player1Result, player1EloChange);
                await playerService.updatePlayerStats(p2.id, player2Result, player2EloChange);
            } else {
                await playerService.incrementGamesPlayed(p1.id);
                await playerService.incrementGamesPlayed(p2.id);
            }

            let winnerDbId: string | null = null;
            if (result.winnerId === result.player1Id) winnerDbId = p1.id;
            else if (result.winnerId === result.player2Id) winnerDbId = p2.id;


            await playerService.recordMatch({ player1Id: p1.id, player2Id: p2.id, winnerId: winnerDbId, player1Name: result.player1Name, player2Name: result.player2Name, boardSize: 30, moveCount: result.moveCount, duration: result.duration, timestamp: Date.now(), player1EloChange, player2EloChange });

            io.to(gameId).emit('game-ended', { gameId, winnerId, winnerDbId, player1EloChange, player2EloChange, ranked: bothRanked });

            const endedGame = gameManager.getGame(gameId);
            if (endedGame) endedGame.players.forEach((p: any) => { const entry = onlinePlayers.get(p.socketId); if (entry) entry.inGame = false; });
            io.emit('online-players', { players: Array.from(onlinePlayers.entries()).map(([sock, info]: [string, any]) => ({ socketId: sock, playerId: info.playerDbId, username: info.username, inGame: info.inGame })) });
            console.info(`Game ${gameId} ended. Winner: ${winnerId || 'draw'}`);
        } catch (err) { socket.emit('error', { message: err instanceof Error ? err.message : 'Failed to end game' }); }
    });

    socket.on('exit-to-lobby', async (data: { gameId: string }) => {
        const { gameId } = data;
        // Notify opponent immediately so UI can respond
        socket.to(gameId).emit('opponent-exited-lobby', { gameId });

        try {
            const game = gameManager.getGame(gameId);
            if (!game) return;

            // If game already finished or not started, nothing further to do
            if (game.status !== 'IN_PROGRESS' || game.players.length < 2) return;

            // Determine opponent socket id and treat this exit as a forfeit
            const exitingSocketId = socket.id;
            const opponent = game.players.find(p => p.socketId !== exitingSocketId);
            const opponentId = opponent?.socketId;

            // End game awarding opponent the win
            const result = gameManager.endGame(gameId, opponentId);
            if (!result) return;

            // Try to resolve DB players by username for stat updates
            const p1 = await playerService.getPlayerByUsername(result.player1Name);
            const p2 = await playerService.getPlayerByUsername(result.player2Name);
            if (!p1 || !p2) {
                // Emit game-ended so clients can handle local UX (no DB updates possible)
                io.to(gameId).emit('game-ended', { gameId: gameId, winnerId: opponentId, player1EloChange: 0, player2EloChange: 0 });
                // mark players as not in game
                const endedGame = gameManager.getGame(gameId);
                if (endedGame) endedGame.players.forEach((p: any) => { const entry = onlinePlayers.get(p.socketId); if (entry) entry.inGame = false; });
                io.emit('online-players', { players: Array.from(onlinePlayers.entries()).map(([sock, info]: [string, any]) => ({ socketId: sock, playerId: info.playerDbId, username: info.username, inGame: info.inGame })) });
                io.emit('game-list', { games: gameManager.getWaitingGames() });
                return;
            }

            // Determine results
            let player1Result: 'win' | 'loss' | 'draw';
            let player2Result: 'win' | 'loss' | 'draw';
            if (result.winnerId === result.player1Id) { player1Result = 'win'; player2Result = 'loss'; }
            else if (result.winnerId === result.player2Id) { player1Result = 'loss'; player2Result = 'win'; }
            else { player1Result = 'draw'; player2Result = 'draw'; }

            const p1Entry = onlinePlayers.get(result.player1Id);
            const p2Entry = onlinePlayers.get(result.player2Id);
            const bothRanked = !!(p1Entry && p1Entry.playerDbId && p2Entry && p2Entry.playerDbId);

            let player1EloChange = 0;
            let player2EloChange = 0;

            if (bothRanked) {
                player1EloChange = playerService.calculateEloChange(p1.elo, p2.elo, player1Result);
                player2EloChange = -player1EloChange;
                if (player1EloChange + player2EloChange !== 0) player2EloChange = -player1EloChange;
                await playerService.updatePlayerStats(p1.id, player1Result, player1EloChange);
                await playerService.updatePlayerStats(p2.id, player2Result, player2EloChange);
            } else {
                await playerService.incrementGamesPlayed(p1.id);
                await playerService.incrementGamesPlayed(p2.id);
            }

            let winnerDbId: string | null = null;
            if (result.winnerId === result.player1Id) winnerDbId = p1.id;
            else if (result.winnerId === result.player2Id) winnerDbId = p2.id;

            await playerService.recordMatch({ player1Id: p1.id, player2Id: p2.id, winnerId: winnerDbId, player1Name: result.player1Name, player2Name: result.player2Name, boardSize: game.boardSize, moveCount: result.moveCount, duration: result.duration, timestamp: Date.now(), player1EloChange, player2EloChange });

            io.to(gameId).emit('game-ended', { gameId: gameId, winnerId: opponentId, winnerDbId, player1EloChange, player2EloChange, ranked: bothRanked });

            // mark players as not in game
            const ended = gameManager.getGame(gameId);
            if (ended) ended.players.forEach((p: any) => { const entry = onlinePlayers.get(p.socketId); if (entry) entry.inGame = false; });
            io.emit('online-players', { players: Array.from(onlinePlayers.entries()).map(([sock, info]: [string, any]) => ({ socketId: sock, playerId: info.playerDbId, username: info.username, inGame: info.inGame })) });
            io.emit('game-list', { games: gameManager.getWaitingGames() });
        } catch (err) {
            console.error('Error handling exit-to-lobby for forfeit', err);
        }
    });


    socket.on('get-games', () => { socket.emit('game-list', { games: gameManager.getWaitingGames() }); });

    // Lightweight poke relay: client emits 'poke' with { toSocketId, emoji?, message? }
    // Server validates target and enforces a per-sender->target cooldown.
    const pokeCooldown = new Map<string, number>(); // key: `${from}->${to}` -> lastTimestamp
    const POKE_COOLDOWN_MS = 10000; // 10 seconds

    socket.on('poke', (data: { toSocketId?: string; emoji?: string; message?: string }) => {
        try {
            const from = socket.id;
            const to = data?.toSocketId;
            if (!to) { socket.emit('poke-error', { message: 'Missing target' }); return; }

            // Ensure target socket exists and is in the same game/room as the sender
            const targetSock = io.sockets.sockets.get(to as string);
            if (!targetSock) {
                socket.emit('poke-error', { message: 'Target not online' });
                return;
            }
            const senderRooms = Array.from(socket.rooms).filter(r => r !== socket.id);
            const targetRooms = Array.from((targetSock as any).rooms).filter((r: string) => r !== (targetSock as any).id);
            const commonRoom = senderRooms.find(r => targetRooms.includes(r));
            if (!commonRoom) {
                socket.emit('poke-error', { message: 'Target not in same game' });
                return;
            }

            const key = `${from}->${to}`;
            const now = Date.now();
            const last = pokeCooldown.get(key) || 0;
            if (now - last < POKE_COOLDOWN_MS) {
                socket.emit('poke-error', { message: 'Rate limited' });
                return;
            }
            pokeCooldown.set(key, now);

            const safeEmoji = typeof data.emoji === 'string' ? data.emoji.slice(0, 8) : undefined;
            const safeMessage = typeof data.message === 'string' ? data.message.slice(0, 64) : undefined;

            const out = { fromSocketId: from, toSocketId: to, emoji: safeEmoji, message: safeMessage, timestamp: now };
            // Log delivery for debugging
            try { console.info(`[poke] ${from} -> ${to} room=${commonRoom} payload=${JSON.stringify(out)}`); } catch (e) { }
            // Emit directly to the target socket
            try { (targetSock as any).emit('poke', out); } catch (e) { socket.emit('poke-error', { message: 'Failed to deliver poke' }); return; }
            socket.emit('poke-sent', { success: true });
        } catch (err) {
            socket.emit('poke-error', { message: err instanceof Error ? err.message : 'Failed to send poke' });
        }
    });

    socket.on('challenge-player', (data: { targetSocketId: string }) => {
        const { targetSocketId } = data;
        const requesterSocketId = socket.id;
        console.debug && console.debug(`challenge-player from ${requesterSocketId} -> target ${targetSocketId}`);

        const target = onlinePlayers.get(targetSocketId);
        if (!target) { socket.emit('error', { message: 'Target player not online' }); return; }
        if (target.inGame) { socket.emit('error', { message: 'Target player is currently in a game' }); return; }

        const requester = onlinePlayers.get(requesterSocketId);
        const requesterName = requester?.username || 'Unknown';

        // Ensure the target socket is actually connected
        const targetSock = io.sockets.sockets.get(targetSocketId);
        if (!targetSock) {
            if (onlinePlayers.has(targetSocketId)) {
                onlinePlayers.delete(targetSocketId);
                io.emit('online-players', { players: Array.from(onlinePlayers.entries()).map(([sock, info]: [string, any]) => ({ socketId: sock, playerId: info.playerDbId, username: info.username, inGame: info.inGame })) });
            }
            socket.emit('error', { message: 'Target player is not connected' });
            return;
        }

        // Add to pending challenges for target with TTL
        const now = Date.now();
        let reqMap = pendingChallenges.get(targetSocketId);
        if (!reqMap) {
            reqMap = new Map<string, number>();
            pendingChallenges.set(targetSocketId, reqMap);
        }

        if (reqMap.has(requesterSocketId)) {
            // Already requested
            socket.emit('error', { message: 'You have already challenged this player' });
            return;
        }

        if (reqMap.size >= MAX_PENDING_CHALLENGES_PER_TARGET) {
            socket.emit('error', { message: 'Target is overloaded with challenges. Try again later.' });
            return;
        }

        reqMap.set(requesterSocketId, now);
        // Notify target and acknowledge requester
        io.to(targetSocketId).emit('incoming-challenge', { requesterSocketId, requesterDbId: requester?.playerDbId, requesterName });
        socket.emit('challenge-sent', { targetSocketId });
    });

    socket.on('accept-challenge', async (data: { requesterSocketId: string }) => {
        const { requesterSocketId } = data;
        const accepterSocketId = socket.id;
        console.info(`accept-challenge: ${accepterSocketId} accepted challenge from ${requesterSocketId}`);

        // Ensure the requester was actually pending for this accepter
        const reqMap = pendingChallenges.get(accepterSocketId);
        if (!reqMap || !reqMap.has(requesterSocketId)) {
            socket.emit('error', { message: 'No pending challenge from that requester' });
            return;
        }

        const requesterEntry = onlinePlayers.get(requesterSocketId);
        const accepterEntry = onlinePlayers.get(accepterSocketId);
        if (!requesterEntry || !accepterEntry) { socket.emit('error', { message: 'Players not available' }); return; }
        if (requesterEntry.inGame || accepterEntry.inGame) { socket.emit('error', { message: 'One of the players is already in a game' }); return; }

        const requesterDbId = requesterEntry.playerDbId || requesterSocketId;
        const accepterDbId = accepterEntry.playerDbId || accepterSocketId;
        const requesterName = requesterEntry.username || 'Player';
        const accepterName = accepterEntry.username || 'Player';

        // Clear pending challenges for the accepter and notify other requesters
        try {
            for (const otherRequester of reqMap.keys()) {
                if (otherRequester === requesterSocketId) continue;
                const otherSock = io.sockets.sockets.get(otherRequester);
                try { if (otherSock) otherSock.emit('challenge-declined', { reason: 'accepted-by-target', targetSocketId: accepterSocketId }); } catch (e) { }
            }
        } finally {
            pendingChallenges.delete(accepterSocketId);
        }

        const game = gameManager.createGame(accepterDbId, accepterSocketId, `${accepterName} vs ${requesterName}`, accepterName, 30, true);
        const updated = gameManager.joinGame(game.id, requesterDbId, requesterSocketId, requesterName);
        const requesterSock = io.sockets.sockets.get(requesterSocketId);
        const accepterSock = io.sockets.sockets.get(accepterSocketId);
        if (requesterSock) requesterSock.join(game.id);
        if (accepterSock) accepterSock.join(game.id);
        console.info(`game created ${game.id} - ${accepterName} vs ${requesterName}`);
        requesterEntry.inGame = true;
        accepterEntry.inGame = true;
        io.to(accepterSocketId).emit('challenge-accepted', { game: updated });
        io.to(requesterSocketId).emit('challenge-accepted', { game: updated });
        io.emit('online-players', { players: Array.from(onlinePlayers.entries()).map(([sock, info]: [string, any]) => ({ socketId: sock, playerId: info.playerDbId, username: info.username, inGame: info.inGame })) });
        io.to(game.id).emit('game-started', { game: updated });
        gameManager.startChessClock(game.id);
    });

    socket.on('decline-challenge', (data: { requesterSocketId: string }) => { const { requesterSocketId } = data; io.to(requesterSocketId).emit('challenge-declined', { requesterSocketId }); });

    socket.on('request-rematch', (data: { opponentId: string }) => { const { opponentId } = data; const requesterSocketId = socket.id; const requesterPlayerId = socketToPlayer.get(socket.id); if (!requesterPlayerId) { socket.emit('error', { message: 'You must be logged in to request rematch' }); return; } playerService.getPlayer(requesterPlayerId).then(player => { if (player) { io.to(opponentId).emit('rematch-requested', { requesterId: requesterSocketId, requesterName: player.username }); } }); });

    socket.on('accept-rematch', async (data: { requesterId: string; lastGameResult?: string }) => {
        const { requesterId, lastGameResult } = data; const accepterSocketId = socket.id; const requesterPlayerId = socketToPlayer.get(requesterId); const accepterPlayerId = socketToPlayer.get(accepterSocketId);
        if (!requesterPlayerId || !accepterPlayerId) { socket.emit('error', { message: 'Players not found or not logged in' }); return; }
        try {
            const requester = await playerService.getPlayer(requesterPlayerId); const accepter = await playerService.getPlayer(accepterPlayerId);
            if (!requester || !accepter) { socket.emit('error', { message: 'Players not found' }); return; }
            let player1: any, player1SocketId: string | undefined, player2: any, player2SocketId: string | undefined;
            try {
                const recentMatch = await playerService.getLastMatchBetween(requester.id, accepter.id);
                if (recentMatch && recentMatch.winnerId) {
                    if (recentMatch.winnerId === requester.id || recentMatch.winnerId === accepter.id) {
                        const loserId = recentMatch.winnerId === requester.id ? accepter.id : requester.id;
                        if (loserId === accepter.id) { player1 = accepter; player1SocketId = accepterSocketId; player2 = requester; player2SocketId = requesterId; }
                        else { player1 = requester; player1SocketId = requesterId; player2 = accepter; player2SocketId = accepterSocketId; }
                    } else { player1 = null; }
                }
                if (!player1 || !player2) {
                    if (lastGameResult === 'lost') { player1 = accepter; player1SocketId = accepterSocketId; player2 = requester; player2SocketId = requesterId; }
                    else if (lastGameResult === 'won') { player1 = requester; player1SocketId = requesterId; player2 = accepter; player2SocketId = accepterSocketId; }
                    else { const random = Math.random() < 0.5; if (random) { player1 = requester; player1SocketId = requesterId; player2 = accepter; player2SocketId = accepterSocketId; } else { player1 = accepter; player1SocketId = accepterSocketId; player2 = requester; player2SocketId = requesterId; } }
                }
            } catch (err) { if (lastGameResult === 'lost') { player1 = accepter; player1SocketId = accepterSocketId; player2 = requester; player2SocketId = requesterId; } else if (lastGameResult === 'won') { player1 = requester; player1SocketId = requesterId; player2 = accepter; player2SocketId = accepterSocketId; } else { const random = Math.random() < 0.5; if (random) { player1 = requester; player1SocketId = requesterId; player2 = accepter; player2SocketId = accepterSocketId; } else { player1 = accepter; player1SocketId = accepterSocketId; player2 = requester; player2SocketId = requesterId; } } }
            if (!player1SocketId || !player2SocketId) { socket.emit('error', { message: 'Rematch failed: player sockets not available' }); return; }
            const game = gameManager.createGame(player1.id, player1SocketId, `${player1.username} vs ${player2.username} (Rematch)`, player1.username, 30, true);
            const updatedGame = gameManager.joinGame(game.id, player2.id, player2SocketId, player2.username);
            if (updatedGame) { const p1Sock = io.sockets.sockets.get(player1SocketId); const p2Sock = io.sockets.sockets.get(player2SocketId); if (p1Sock) p1Sock.join(game.id); if (p2Sock) p2Sock.join(game.id); io.to(player1SocketId).emit('rematch-accepted', { game: updatedGame }); io.to(player2SocketId).emit('rematch-accepted', { game: updatedGame }); io.to(game.id).emit('game-started', { game: updatedGame }); gameManager.startChessClock(game.id); console.log(`Rematch accepted. New game created: ${game.id}. ${player1.username} (PLAYER_1/O) goes first`); }
        } catch (err) { socket.emit('error', { message: 'Failed to create rematch' }); }
    });

    socket.on('decline-rematch', (data: { requesterId: string }) => { const { requesterId } = data; io.to(requesterId).emit('rematch-declined'); });

    socket.on('disconnect', async () => {
        console.log(`Client disconnected: ${socket.id}`);
        socketToPlayer.delete(socket.id);
        onlinePlayers.delete(socket.id);

        // Remove pending challenges where the disconnected socket is target
        if (pendingChallenges.has(socket.id)) {
            const reqMap = pendingChallenges.get(socket.id)!;
            for (const requester of reqMap.keys()) {
                const requesterSock = io.sockets.sockets.get(requester);
                try { if (requesterSock) requesterSock.emit('challenge-declined', { reason: 'target-disconnected', targetSocketId: socket.id }); } catch (e) { }
            }
            pendingChallenges.delete(socket.id);
        }

        // Remove pending challenges where the disconnected socket was a requester
        for (const [target, reqMap] of pendingChallenges.entries()) {
            if (reqMap.has(socket.id)) {
                reqMap.delete(socket.id);
                const targetSock = io.sockets.sockets.get(target);
                try { if (targetSock) targetSock.emit('challenge-cancelled', { requesterSocketId: socket.id }); } catch (e) { }
                if (reqMap.size === 0) pendingChallenges.delete(target);
            }
        }

        const game = gameManager.getPlayerGame(socket.id);
        if (game) {
            if (game.status === 'IN_PROGRESS' && game.players.length === 2) {
                const disconnectedPlayerId = socket.id;
                const opponentId = game.players.find(p => p.socketId !== disconnectedPlayerId)?.socketId;
                const result = gameManager.endGame(game.id, opponentId);
                if (result) {
                    const p1 = await playerService.getPlayerByUsername(result.player1Name);
                    const p2 = await playerService.getPlayerByUsername(result.player2Name);
                    if (p1 && p2) {
                        const player1Result = opponentId === result.player1Id ? 'win' : 'loss';
                        const player2Result = opponentId === result.player1Id ? 'loss' : 'win';
                        const p1Entry = onlinePlayers.get(result.player1Id);
                        const p2Entry = onlinePlayers.get(result.player2Id);
                        const bothRanked = !!(p1Entry && p1Entry.playerDbId && p2Entry && p2Entry.playerDbId);
                        let player1EloChange = 0; let player2EloChange = 0;
                        if (bothRanked) {
                            player1EloChange = playerService.calculateEloChange(p1.elo, p2.elo, player1Result as any);
                            player2EloChange = -player1EloChange;
                            if (player1EloChange + player2EloChange !== 0) player2EloChange = -player1EloChange;
                            await playerService.updatePlayerStats(p1.id, player1Result as any, player1EloChange);
                            await playerService.updatePlayerStats(p2.id, player2Result as any, player2EloChange);
                        } else { await playerService.incrementGamesPlayed(p1.id); await playerService.incrementGamesPlayed(p2.id); }
                        let winnerDbId: string | null = null; if (opponentId === result.player1Id) winnerDbId = p1.id; else if (opponentId === result.player2Id) winnerDbId = p2.id;
                        await playerService.recordMatch({ player1Id: p1.id, player2Id: p2.id, winnerId: winnerDbId, player1Name: result.player1Name, player2Name: result.player2Name, boardSize: 30, moveCount: result.moveCount, duration: result.duration, timestamp: Date.now(), player1EloChange, player2EloChange });
                        io.to(game.id).emit('game-ended', { gameId: game.id, winnerId: opponentId, winnerDbId, player1EloChange, player2EloChange, ranked: bothRanked });
                    }
                }
            }
            socket.to(game.id).emit('player-left', { gameId: game.id, playerId: socket.id });
            gameManager.removePlayer(game.id, socket.id);
            io.emit('game-list', { games: gameManager.getWaitingGames() });
            io.emit('online-players', { players: Array.from(onlinePlayers.entries()).map(([sock, info]: [string, any]) => ({ socketId: sock, playerId: info.playerDbId, username: info.username, inGame: info.inGame })) });
        }
    });
});

// server will be started at the end of this file

// Start server
const PORT = process.env.PORT || 3002;
const HOST = '0.0.0.0'; // Listen on all network interfaces

httpServer.listen(PORT as number, HOST, () => {
    console.log(`🎮 Gomoku Caro Backend Server running on port ${PORT}`);
    console.log(`WebSocket: ws://${HOST}:${PORT}`);
    console.log(`Health check: http://localhost:${PORT}/health`);
});

export { io, gameManager };

