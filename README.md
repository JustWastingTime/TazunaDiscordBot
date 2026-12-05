# TazunaBot

A Discord bot for looking up uma information such as skills, races and support cards.
Any questions? Join the discord [https://discord.gg/5BW4gSUVSz](https://discord.gg/5BW4gSUVSz)

The bot is currently hosted on a $15 per month server. Please consider donating to help keep it online.

[ko-fi](https://ko-fi.com/K3K5C7U3C)

## ⭐ Commands

Run `/help` in Discord, or open the **/help** page on the dashboard site. Both are
built from the bot's own command list, so they always match what Discord shows.
There is a guide for players and one for club staff.

### Adding or changing a command

1. Define it in `scripts/commands.js` (and add it to `ALL_COMMANDS`).
2. Explain it in `scripts/commandDocs.js`: who it is for, its category, a longer
   explanation and an example. `/help` and the web page pick it up from there.
3. `npm test` fails if a command or subcommand has no entry, so nothing ships undocumented.
4. `npm run register` to push the new command list to Discord.

## 🧪 Tests

Needs Node 22 or newer.

```sh
npm ci
npm test        # slash command handlers + the /api endpoints the dashboard uses
npm run check   # syntax-check every file in scripts/
```

The tests start the bot in-process on a random port with a throwaway data folder
(`TAZUNA_DATA_DIR`), local assets, a generated Discord signing key, and all outbound
network calls blocked, so they never touch your `.env`, `data/`, or real services.
GitHub Actions runs both on every push to `main` and on pull requests.
