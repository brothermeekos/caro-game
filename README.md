# Gomoku / Caro — Multiplayer + Bot

This repository contains a web-based Gomoku/Caro game with:
- A frontend (client) built with Vite + TypeScript ([gomoku-caro](gomoku-caro/)).
- A Node.js + Socket.IO backend for multiplayer and matchmaking ([gomoku-caro-backend](gomoku-caro-backend/)).
- Local bot AI for single-player / practice ([`IntermediateBot`](gomoku-caro/src/game/bot/IntermediateBot.ts)).

Quick links:
- Frontend entry: [gomoku-caro/src/index.ts](gomoku-caro/src/index.ts)
- Frontend socket client: [`socketService`](gomoku-caro/src/services/SocketService.ts)
- Local UI: [`GameUI`](gomoku-caro/src/ui/GameUI.ts)
- Gameplay component: [`GameplayScreen`](gomoku-caro/src/components/GameplayScreen.ts)
- Backend server: [gomoku-caro-backend/src/server.ts](gomoku-caro-backend/src/server.ts)
- Backend game manager: [`GameManager`](gomoku-caro-backend/src/game/GameManager.ts)
- License: [LICENSE](LICENSE)

Prerequisites
- Node.js 18+ (or current LTS)
- npm or yarn

Local development

1. Start backend
   - Open a terminal, go to backend:
     cd gomoku-caro-backend
     npm install
     npm run dev   # or `npm start` if configured

   - Default backend URL: http://localhost:3002 (client expects this in [`socketService`](gomoku-caro/src/services/SocketService.ts)).

2. Start frontend
   - Open a terminal, go to frontend:
     cd gomoku-caro
     npm install
     npm run dev   # starts Vite dev server (default port 3000)

   - Open browser at http://localhost:3000

Notes
- Single-player / local bot:
  - Use the UI "Play vs Bot" button or open the app with `?mode=single`. Entry point: [gomoku-caro/src/index.ts](gomoku-caro/src/index.ts) and UI logic in [`GameUI`](gomoku-caro/src/ui/GameUI.ts).
- Multiplayer:
  - The client uses Socket.IO via [`socketService`](gomoku-caro/src/services/SocketService.ts).
  - Backend handles matchmaking, game rooms, and chess clock logic in [`GameManager`](gomoku-caro-backend/src/game/GameManager.ts).
- Bot:
  - The local bot runs in a web worker (see `gomoku-caro/src/game/bot/*`) and exposes move providers for local play.

Build for production
- Frontend:
  cd gomoku-caro
  npm run build
  # serve `gomoku-caro/dist` with any static server
- Backend:
  Build/start per backend package scripts (see [gomoku-caro-backend/src/server.ts](gomoku-caro-backend/src/server.ts)).

Contributing
- Follow existing code style.
- Add tests where applicable and open PRs describing changes.

License
- MIT — see [LICENSE](LICENSE).