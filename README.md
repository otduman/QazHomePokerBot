# Home Poker Bot

A Telegram bot for tracking home poker games. It records /results with fuzzy name matching, keeps Elo ratings, manages balances/points, mints winner badges as NFTs, and formats every response in HTML for easy reading in chat. The project is written in TypeScript (Telegraf + better-sqlite3) with Docker support for easy deployment.

## Getting Started
1. Copy `.env.example` to `.env` and fill in your Telegram token, Solana keys, Pinata credentials, etc.
2. Install dependencies: `npm install`.
3. Run locally: `npm run dev` (requires a local `poker.sqlite` DB; it will be created automatically).
4. Or use Docker: `docker compose up --build` to run the bot + SQLite volumes.

## Commands
The bot registers `/results`, `/balances`, `/leaderboard`, `/history`, `/ratings`, `/link`, `/help`, `/bank`, `/elo`, and `/profile`. Only the owner can run admin commands like `/results`; everyone can check `/elo` and `/help`.