// Player-facing documentation for every slash command.
//
// The command names, options and short descriptions come straight from
// scripts/commands.js (the same data Discord shows), so they never drift.
// This file adds what Discord can't hold: who the command is for, which
// category it sits in, a longer explanation, and examples.
//
// /help (scripts/helpHandlers.js) and the dashboard's /help page
// (GET /api/public/commands) both read buildHelpCatalog().
//
// Adding or changing a command? Add or update its entry below.
// test/commandDocs.test.js fails when a command or subcommand has no entry.
//
// Text uses Discord markdown: **bold**, `code` and line breaks. The dashboard
// renders the same three.

import { ALL_COMMANDS } from './commands.js';

export const AUDIENCES = [
  {
    id: 'member',
    label: 'Players',
    emoji: '👤',
    blurb: 'Look things up, link your trainer, see your club and play games. Anyone can use these.',
  },
  {
    id: 'staff',
    label: 'Club staff',
    emoji: '🛡️',
    blurb:
      'Set Tazuna up for your server and club. These need the **tazuna-admin-role** role, which Tazuna creates in your server the first time a staff command is used. Give it to your club officers.',
  },
];

export const CATEGORIES = [
  { id: 'lookups', audience: 'member', label: 'Game lookups', emoji: '🔎' },
  { id: 'trainer', audience: 'member', label: 'Trainer and club', emoji: '🏇' },
  { id: 'games', audience: 'member', label: 'Quiz and GambaCoins', emoji: '🎲' },
  { id: 'birthdays', audience: 'member', label: 'Birthdays', emoji: '🎂' },
  { id: 'mines', audience: 'member', label: 'Mine timers', emoji: '⛏️' },
  { id: 'bot', audience: 'member', label: 'About Tazuna', emoji: '💚' },
  { id: 'setup', audience: 'staff', label: 'Club setup', emoji: '🏁' },
  { id: 'channels', audience: 'staff', label: 'Channels and posts', emoji: '📌' },
  { id: 'moderation', audience: 'staff', label: 'Moderation', emoji: '🧹' },
];

// Short walkthroughs shown at the top of each audience.
export const GETTING_STARTED = {
  member: [
    'Type `/` in any channel and pick a Tazuna command. Most lookups also work in DMs if you add Tazuna to your account.',
    'Run `/register` with your trainer ID to link your account. Then `/profile` shows your fans and club.',
    'Not sure what a command does? Run `/help command:` and pick it from the list.',
  ],
  staff: [
    '`/club registerclub` with your club ID links the club to this server.',
    '`/club setleaderboardchannel` in the channel where the auto-updating leaderboard should live.',
    '`/club settings` to pick the daily fan target and the leaderboard columns.',
    'Optional: `/setapplicationchannel` for club applications. Premium servers can also use `/signup`, `/setminechannel`, `/setbirthdaychannel` and the club dashboard (`/club dashboard`).',
  ],
};

/**
 * One entry per command, or per subcommand ("club leaderboard").
 *
 * audience: 'member' | 'staff' | 'owner'. Owner commands are not shown anywhere.
 * category: an id from CATEGORIES (not needed for owner commands).
 * details:  the longer explanation.
 * examples: full commands as a player would type them.
 * premium:  true when the command only works on premium servers.
 * hiddenChoices: { option: [values] } left out of the guide (test-only choices).
 */
export const COMMAND_DOCS = {
  // ── Game lookups ─────────────────────────────────────────────────────────
  uma: {
    audience: 'member',
    category: 'lookups',
    details:
      'Shows an uma\'s aptitudes, unique skill, skills and events. Common nicknames work, and you can add the outfit to get a variant, for example **McQueen Anime**. If more than one uma matches, pick the one you want from the dropdown.',
    examples: ['/uma name:Kitasan Black', '/uma name:mcqueen anime'],
  },
  skill: {
    audience: 'member',
    category: 'lookups',
    details:
      'Explains a skill in plain words: what it does, how strong it is and exactly when it can activate, with a course chart showing where it fires. Start typing and pick the skill from the list.\nThe map menus under the chart switch it to one of the current Champions Meets or the upcoming League of Heroes, or, while a tourney is running or coming up, to one of its maps.\n`map_override` draws the chart on another course instead of the current Champions Meet.',
    examples: ['/skill name:Groundwork', '/skill name:Corner Adept map_override:Tokyo 1600m'],
  },
  supporter: {
    audience: 'member',
    category: 'lookups',
    details:
      'Shows a support card\'s effects, skills and events. Add the rarity to narrow it down, for example **Kitasan SSR**. Set `limitbreak` (0 to 4) to see the card at that limit break.',
    examples: ['/supporter name:Kitasan SSR', '/supporter name:Fine Motion limitbreak:4'],
  },
  race: {
    audience: 'member',
    category: 'lookups',
    details:
      'Shows a race\'s grade, track, distance, surface, direction, season, sparks and which umas have it as a career objective. Leave `name` empty and use `grade` or `year` to list races, for example every Senior Year G1.',
    examples: ['/race name:Arima Kinen', '/race grade:G1 year:Senior Year'],
  },
  cm: {
    audience: 'member',
    category: 'lookups',
    details:
      'Shows a Champions Meet\'s date, racetrack, distance, surface, conditions, similar G1 races and the course map. Future ones that JP has already had are included too, with an estimated Global date. `name` takes the Champions Meet\'s name or its number.\n\nIt also shows a rough stamina estimate for the CM\'s course and ground, like `/map` does with its default stats (Speed 1500, Power 1300, Guts 800, Wit 1200, great mood, S distance, no recovery skills). Use `/map` to change those.',
    examples: ['/cm name:Gemini Cup', '/cm name:14', '/cm name:30'],
  },
  loh: {
    audience: 'member',
    category: 'lookups',
    details:
      'Shows a League of Heroes course map with its racetrack, distance, surface, season, stat thresholds and the green skills that always work there. Weather and ground are random, so those skills are left out. `number` is which League of Heroes, starting at 1. Start typing to pick from the list.\n\nIt also shows a rough stamina estimate with `/map`\'s default stats. Since the ground is random, the range covers every ground, with Firm/Good and Soft/Heavy shown apart.',
    examples: ['/loh number:1', '/loh number:5'],
  },
  map: {
    audience: 'member',
    category: 'lookups',
    details:
      'Draws a course map: straights, corners, slopes and the race phases, so you can plan where skills land. Start typing a track and pick it from the list.\n\nIt also shows a rough stamina estimate: the least Stamina needed to run the whole last spurt at full speed, as a range across the running styles (for example 710~760). It assumes Speed 1500, Power 1300, Guts 800, Wit 1200, great mood, S distance and no recovery skills; set `speed`, `guts`, `wit` or `ground` to change them, and `heal` to the total % your recovery skills heal (a gold is 5.5, a white 1.5). It\'s a guide for a clean race: getting rushed, pace changes, debuffs and luck are left out, so leave some margin.',
    examples: ['/map name:Tokyo 2400m', '/map name:Kyoto 3200m guts:900 ground:soft heal:11'],
  },
  tourney: {
    audience: 'member',
    category: 'lookups',
    details:
      "Shows a tourney: its stage dates in your own time zone, how many teams and players are in, and the podium once it's over, with buttons to join the hosting server, read the rules and open its Paddock bracket when it has one. Every map is in the dropdown with its conditions (season, weather, ground); pick one to see its course map and a rough stamina estimate for that race\'s ground. Tourney maps also show up in `/map`.\n\nTourneys are added by the Tazuna team. Everyone on a team gets a tourney badge on `/profile` when the tourney ends: a gold, silver or bronze rosette for the top 3 teams and a pin for taking part.",
    examples: ['/tourney name:Bunny Invitational 2'],
  },
  epithet: {
    audience: 'member',
    category: 'lookups',
    details:
      'Lists epithets and how to earn them. Leave `name` empty to see all of them, or filter by a word, for example **mile** or **dirt**. Add a scenario to narrow it further, for example **mant mile** for Trackblazer only.',
    examples: ['/epithet', '/epithet name:mile', '/epithet name:mant mile'],
  },
  guide: {
    audience: 'member',
    category: 'lookups',
    details:
      'Posts a picture guide on one topic, such as Trackblazer race bonus and hammer values, Grandmasters goddess effect levels and race rewards, or the URA/Grandmasters unique skill fan checks. Start typing and pick a guide from the list.',
    examples: ['/guide name:race bonus', '/guide name:race rewards'],
  },
  resource: {
    audience: 'member',
    category: 'lookups',
    details:
      'Links a community tool: the bible, friend finder, pull planner, rating optimizer, skill sheet, stamina calculator, timeline, Umalator and more.',
    examples: ['/resource mode:umalator', '/resource mode:stamina calculator'],
  },
  schedule: {
    audience: 'member',
    category: 'lookups',
    details:
      'Shows this month\'s in-game schedule with dates. Pick an event from the dropdown for details, or give `name` to jump straight to it.',
    examples: ['/schedule', '/schedule name:Champions Meet'],
  },

  // ── Trainer and club ─────────────────────────────────────────────────────
  register: {
    audience: 'member',
    category: 'trainer',
    details:
      'Links your Discord account to your trainer, using the ID from your in-game profile. After that, `/profile` and club leaderboards know who you are. Your first link also gives you **1,000 GambaCoins** to start with.',
    examples: ['/register id:123456789012'],
  },
  profile: {
    audience: 'member',
    category: 'trainer',
    details:
      'Shows a trainer\'s profile in two pages. **Fans** has their club, total and monthly fans, daily average and a fan chart. **Fun stuff** has their oshi, GambaCoins, betting win rate, quiz accuracy, open tickets, last results and badges: patches for 3, 6 and 9 months and every year spent in this server\'s clubs, and gold, silver and bronze for finishing top 3 in fans in a club for a month. Only the person who ran it can flip the pages. With no options it shows your own linked trainer. Pick a `user` to see theirs, or type a trainer `name` to find someone in this server\'s clubs.',
    examples: ['/profile', '/profile user:@friend', '/profile name:Tazuna'],
  },
  'club leaderboard': {
    audience: 'member',
    category: 'trainer',
    details:
      'Shows a club\'s fan leaderboard for this month, with each member\'s total and daily gains against the club\'s target. With no `clubname` it shows your linked club, or lets you pick from this server\'s clubs.',
    examples: ['/club leaderboard', '/club leaderboard clubname:Dust Bunny'],
  },

  // ── Quiz and GambaCoins ──────────────────────────────────────────────────
  'quiz start': {
    audience: 'member',
    category: 'games',
    details:
      'Starts a quiz in this channel. Everyone answers with the buttons, and the first to `scoregoal` points wins. With 3 or more players the winner earns GambaCoins.\nModes: **Umastan** mixes everything (default), **Gamer** is game data and umas, **Larper** is songs, real-life racing and trivia, **Umadol** is songs only, **Umaguesser** is guess the uma from a picture.\nYou can also set the seconds per round, the difficulty, and turn audio or picture questions off.',
    examples: ['/quiz start', '/quiz start mode:Gamer difficulty:Hard scoregoal:20'],
    hiddenChoices: { mode: ['testing'] },
  },
  'quiz notify': {
    audience: 'member',
    category: 'games',
    details: 'Gives you the **tazuna-quiz-role**, so you get pinged when a quiz starts. Run it again to remove the role.',
    examples: ['/quiz notify'],
  },
  'gambacoin give': {
    audience: 'member',
    category: 'games',
    details:
      'Sends some of your GambaCoins to another player. GambaCoins are the coins you bet with on races in the Paddock, and earn from quizzes, birthdays and premium club payouts.',
    examples: ['/gambacoin give player:@friend value:500'],
  },
  'gambacoin beg': {
    audience: 'member',
    category: 'games',
    details: 'Posts your begging message with donate buttons, so anyone can send you a few GambaCoins with one tap.',
    examples: ['/gambacoin beg message:one more bet, I promise'],
  },
  'gambacoin leaderboard': {
    audience: 'member',
    category: 'games',
    details: 'Ranks players by GambaCoin wallet, for this server or everyone.',
    examples: ['/gambacoin leaderboard', '/gambacoin leaderboard scope:Global'],
  },

  // ── Birthdays (premium) ──────────────────────────────────────────────────
  'birthday set': {
    audience: 'member',
    category: 'birthdays',
    premium: true,
    details:
      'Saves your birthday so Tazuna wishes you happy birthday in the server\'s birthday channel, with a gift of GambaCoins (500 with the day, 300 with only the month). The day is optional: if you share only the month, you get your own wish on the 1st of that month. Save it after your day (or the 1st) already passed this month and Tazuna still sends a belated wish. Your year is never asked. Days count in Japan time (UTC+9). Only members of one of this server\'s clubs can save a birthday here: link your trainer with `/register` first.',
    examples: ['/birthday set month:March day:14', '/birthday set month:March'],
  },
  'birthday list': {
    audience: 'member',
    category: 'birthdays',
    premium: true,
    details: 'Lists the birthdays in this server for this month (Japan time), or another `month`.',
    examples: ['/birthday list', '/birthday list month:December'],
  },
  'birthday privacy': {
    audience: 'member',
    category: 'birthdays',
    premium: true,
    details:
      'Set `hide` to True to leave your birthday off `/birthday list` and the channel\'s birthday list. Tazuna still wishes you on the day. Set it to False to show it again.',
    examples: ['/birthday privacy hide:True'],
  },
  oshi: {
    audience: 'member',
    category: 'birthdays',
    premium: true,
    details:
      'Picks your oshi uma, who says your birthday message and tells you when your mines are done (with one of her lines from the game). Start typing and pick her from the list. Leave `uma` empty to see your current oshi, or type **none** to clear it and have Tazuna say them.',
    examples: ['/oshi uma:Kitasan Black', '/oshi', '/oshi uma:none'],
  },

  // ── Mine timers (premium) ────────────────────────────────────────────────
  starttimer: {
    audience: 'member',
    category: 'mines',
    premium: true,
    details:
      'Starts your mine timer (50 minutes unless you set `minutes`). It shows on the server\'s mines board, and Tazuna pings you when it runs out (your oshi uma pings you instead if you picked one with `/oshi`). You can also use the buttons on the board.',
    examples: ['/starttimer', '/starttimer minutes:30'],
  },
  stoptimer: {
    audience: 'member',
    category: 'mines',
    premium: true,
    details: 'Cancels your running mine timer.',
    examples: ['/stoptimer'],
  },

  // ── About Tazuna ─────────────────────────────────────────────────────────
  help: {
    audience: 'member',
    category: 'bot',
    details: 'Shows this guide. Pick a command in `command` to see everything about it.',
    examples: ['/help', '/help command:club leaderboard'],
  },
  premium: {
    audience: 'member',
    category: 'bot',
    details:
      'Explains Tazuna Premium for this server: what it adds for clubs, the price, and how to get it. Server admins can start a free trial from here. Game lookups always stay free.',
    examples: ['/premium'],
  },
  donate: {
    audience: 'member',
    category: 'bot',
    details: 'Links the Ko-fi page that pays for Tazuna\'s server.',
    examples: ['/donate'],
  },
  bugreport: {
    audience: 'member',
    category: 'bot',
    details: 'Sends a bug report straight to the developer. Describe what happened and attach a screenshot if you can.',
    examples: ['/bugreport description:/uma shows the wrong skills for Gold Ship'],
  },

  // ── Club setup (staff) ───────────────────────────────────────────────────
  'club registerclub': {
    audience: 'staff',
    category: 'setup',
    details:
      'Links an in-game club to this server, using the club ID from the club page in game or on uma.moe. A server can link several clubs. Members then show up in `/club leaderboard` and `/profile`.',
    examples: ['/club registerclub id:883948934'],
  },
  'club unregisterclub': {
    audience: 'staff',
    category: 'setup',
    details: 'Removes a linked club from this server. Its leaderboard posts stop updating.',
    examples: ['/club unregisterclub id:883948934'],
  },
  'club registerforced': {
    audience: 'staff',
    category: 'setup',
    details: 'Links a member\'s Discord account to their trainer ID for them, the same as if they ran `/register`.',
    examples: ['/club registerforced user:@member id:123456789012'],
  },
  'club settings': {
    audience: 'staff',
    category: 'setup',
    details:
      'Opens the club settings panel: the daily fan target (follow a rank tier, or set your own number), which columns the leaderboard shows (Total, Avg, Today), and on premium servers the leaderboard style and the monthly report. Premium servers can change the same settings on the club dashboard.',
    examples: ['/club settings'],
  },
  'club dashboard': {
    audience: 'staff',
    category: 'setup',
    premium: true,
    details:
      'Gives the link to this server\'s club dashboard website, and its staff page. Staff sign in with Discord there to manage requirements, applications, the planner, birthdays and more.',
    examples: ['/club dashboard'],
  },

  // ── Channels and posts (staff) ───────────────────────────────────────────
  'club setleaderboardchannel': {
    audience: 'staff',
    category: 'channels',
    details:
      'Posts the club leaderboard in this channel and keeps it updated: every 30 minutes, or every 5 minutes as an image on premium servers. Run it in the channel you want, one channel per club.',
    examples: ['/club setleaderboardchannel clubname:Dust Bunny'],
  },
  setapplicationchannel: {
    audience: 'staff',
    category: 'channels',
    details:
      'Posts an **Apply** button in this channel. Applicants fill in a short form, and staff approve, reject or waitlist each application from the buttons. Register a club first.',
    examples: ['/setapplicationchannel'],
  },
  signup: {
    audience: 'staff',
    category: 'channels',
    premium: true,
    details:
      'Posts a signup message with a button in the channel you pick, for an event or tournament. Members tap the button to sign up. It stays open for `hours` (up to 31 days), then closes by itself.',
    examples: ['/signup name:Club tournament at:#events hours:48'],
  },
  setminechannel: {
    audience: 'staff',
    category: 'channels',
    premium: true,
    details:
      'Posts a mines board in this channel that shows everyone\'s mine timers, with start and stop buttons. You can have more than one board. Tazuna needs View Channel, Send Messages and Manage Messages there. With **Manage Webhooks** too, members who picked an oshi uma with `/oshi` get their done ping from the uma (its name and portrait), Restart button included.',
    examples: ['/setminechannel'],
  },
  setbirthdaychannel: {
    audience: 'staff',
    category: 'channels',
    premium: true,
    details:
      'Makes this channel the birthday channel. Tazuna keeps this month\'s birthday list at the top and posts the wishes below it. Members with an oshi uma get their wish from the uma itself (its name and portrait), which needs Tazuna to have **Manage Webhooks** in the channel; without it Tazuna posts the wish. On the 1st (Japan time) last month\'s posts are cleared and a new list goes up. Turn wishes on or off and send a test wish in dashboard **Settings → Birthdays**; staff can view and edit birthdays from the **Birthdays** card on the staff Overview.',
    examples: ['/setbirthdaychannel'],
  },
  'gambacoin seteventchannel': {
    audience: 'staff',
    category: 'channels',
    details: 'Makes this channel receive GambaCoin race events, so members can place bets from Discord.',
    examples: ['/gambacoin seteventchannel'],
  },

  // ── Moderation (staff) ───────────────────────────────────────────────────
  'quiz stop': {
    audience: 'staff',
    category: 'moderation',
    details: 'Stops the quiz running in this channel.',
    examples: ['/quiz stop'],
  },

  // ── Owner only (never shown) ─────────────────────────────────────────────
  'club setpremium': { audience: 'owner' },
  refreshcache: { audience: 'owner' },
  announce: { audience: 'owner' },
};

const OPTION_TYPES = {
  3: 'text',
  4: 'number',
  5: 'true/false',
  6: 'user',
  7: 'channel',
  8: 'role',
  9: 'user or role',
  10: 'number',
  11: 'attachment',
};

/** Every runnable command path: "uma", "club leaderboard", "gamba event post". */
export function listCommandPaths(commands = ALL_COMMANDS) {
  const out = [];
  for (const command of commands) {
    const subs = (command.options || []).filter((opt) => opt.type === 1 || opt.type === 2);
    if (subs.length === 0) {
      out.push({ path: command.name, command, leaf: command });
      continue;
    }
    for (const sub of subs) {
      if (sub.type === 1) {
        out.push({ path: `${command.name} ${sub.name}`, command, leaf: sub });
      } else {
        for (const leaf of sub.options || []) {
          out.push({ path: `${command.name} ${sub.name} ${leaf.name}`, command, leaf });
        }
      }
    }
  }
  return out;
}

function placeholderFor(option) {
  if (option.choices?.length) return option.choices[0].name;
  return option.name;
}

function usageFor(path, options) {
  const parts = [`/${path}`];
  for (const option of options) {
    const slot = `${option.name}:<${OPTION_TYPES[option.type] || 'value'}>`;
    parts.push(option.required ? slot : `[${slot}]`);
  }
  return parts.join(' ');
}

function whereFor(command) {
  const contexts = command.contexts || [0, 1, 2];
  const integrations = command.integration_types || [0];
  if (contexts.length === 1 && contexts[0] === 0) return 'Servers only';
  if (integrations.includes(1)) return 'Servers, DMs and anywhere you add Tazuna to your account';
  return 'Servers and DMs';
}

export function anchorFor(path) {
  return path.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** One command, ready to show: Discord's own description plus the docs above. */
function buildEntry({ path, command, leaf }) {
  const docs = COMMAND_DOCS[path];
  if (!docs || docs.audience === 'owner') return null;
  const options = (leaf.options || [])
    .filter((opt) => opt.type !== 1 && opt.type !== 2)
    .map((opt) => ({
      name: opt.name,
      description: opt.description,
      required: Boolean(opt.required),
      type: OPTION_TYPES[opt.type] || 'value',
      choices: (opt.choices || [])
        .filter((choice) => !docs.hiddenChoices?.[opt.name]?.includes(choice.value))
        .map((choice) => choice.name),
      ...(opt.min_value !== undefined ? { min: opt.min_value } : {}),
      ...(opt.max_value !== undefined ? { max: opt.max_value } : {}),
    }));
  return {
    path,
    anchor: anchorFor(path),
    name: `/${path}`,
    summary: leaf.description,
    usage: usageFor(path, leaf.options?.filter((opt) => opt.type !== 1 && opt.type !== 2) || []),
    details: docs.details || '',
    examples: docs.examples || [],
    premium: Boolean(docs.premium),
    staff: docs.audience === 'staff',
    where: whereFor(command),
    audience: docs.audience,
    category: docs.category,
    options,
  };
}

const DOCS_ORDER = new Map(Object.keys(COMMAND_DOCS).map((path, i) => [path, i]));

/** Shown commands in the order COMMAND_DOCS lists them. */
function shownEntries(commands) {
  return listCommandPaths(commands)
    .map(buildEntry)
    .filter(Boolean)
    .sort((a, b) => DOCS_ORDER.get(a.path) - DOCS_ORDER.get(b.path));
}

/** Every documented command for players and staff, grouped for display. */
export function buildHelpCatalog(commands = ALL_COMMANDS) {
  const entries = shownEntries(commands);
  return {
    audiences: AUDIENCES.map((audience) => ({
      ...audience,
      gettingStarted: GETTING_STARTED[audience.id] || [],
      categories: CATEGORIES.filter((category) => category.audience === audience.id)
        .map((category) => ({
          id: category.id,
          label: category.label,
          emoji: category.emoji,
          commands: entries.filter((entry) => entry.category === category.id),
        }))
        .filter((category) => category.commands.length > 0),
    })),
  };
}

/** Flat list of shown commands, for search and autocomplete. */
export function listHelpEntries(commands = ALL_COMMANDS) {
  return shownEntries(commands);
}

/** Finds a command from what a player typed: "/club leaderboard", "club leaderboard", "leaderboard". */
export function findHelpEntry(query, commands = ALL_COMMANDS) {
  const wanted = String(query || '').trim().toLowerCase().replace(/^\//, '').replace(/\s+/g, ' ');
  if (!wanted) return null;
  const entries = listHelpEntries(commands);
  return (
    entries.find((entry) => entry.path === wanted)
    || entries.find((entry) => entry.path.endsWith(` ${wanted}`))
    || entries.find((entry) => entry.path.startsWith(`${wanted} `))
    || null
  );
}
