import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { InstallGlobalCommands, InstallGuildCommands } from './utils.js';

// Every command is also documented in scripts/commandDocs.js, which /help and the
// dashboard's /help page read. test/commandDocs.test.js fails when one is missing.
const HELP_COMMAND = {
  name: 'help',
  description: 'How to use Tazuna: every command, for players and for club staff',
  options: [
    {
      type: 3,
      name: 'command',
      description: 'A command to explain, e.g. club leaderboard',
      required: false,
      autocomplete: true,
    },
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const SUPPORTER_COMMAND = {
  name: 'supporter',
  description: 'Lookup a supporter card',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Name of the card or character',
      required: true
    },
    {
      type: 4, // INTEGER
      name: "limitbreak",
      description: "Limit Break Level (0–4)",
      required: false,
      min_value: 0,
      max_value: 4,
    }
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const SKILL_COMMAND = {
  name: 'skill',
  description: 'Lookup a skill',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Name of the skill',
      required: true,
      autocomplete: true
    },
    {
      type: 3,
      name: 'map_override',
      description: 'Show the skill chart on a different course map',
      required: false,
      autocomplete: true,
    },
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const UMA_COMMAND = {
  name: 'uma',
  description: 'Lookup a horse',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Name of the horse',
      required: true
    },
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const GAMBA_EVENT_POST_SUBCOMMAND = {
  type: 1,
  name: 'post',
  description: 'Post a gamble event to subscribed servers (owner only)',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Event to post',
      required: true,
      autocomplete: true,
    },
  ],
};

const GAMBA_EVENT_REFRESH_SUBCOMMAND = {
  type: 1,
  name: 'refresh',
  description: 'Refresh posted event messages after JSON edits (owner only)',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Event to refresh',
      required: true,
      autocomplete: true,
    },
  ],
};

const GAMBA_EVENT_SETTLE_SUBCOMMAND = {
  type: 1,
  name: 'settle',
  description: 'Settle an event and pay out winners (owner only)',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Event to settle',
      required: true,
      autocomplete: true,
    },
    {
      type: 4,
      name: 'winner',
      description: 'Winning entry number',
      required: true,
      min_value: 1,
      max_value: 18,
    },
  ],
};

const GAMBA_EVENT_GROUP = {
  type: 2,
  name: 'event',
  description: 'Post, refresh, and settle gamble events',
  options: [
    GAMBA_EVENT_POST_SUBCOMMAND,
    GAMBA_EVENT_REFRESH_SUBCOMMAND,
    GAMBA_EVENT_SETTLE_SUBCOMMAND,
  ],
};

const GAMBA_OWNER_COMMAND = {
  name: 'gamba',
  description: 'Owner gamble event tools',
  type: 1,
  integration_types: [0],
  contexts: [0],
  options: [GAMBA_EVENT_GROUP],
};

const RACE_COMMAND = {
  name: 'race',
  description: 'Lookup a race',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Name of the race',
      required: false
    },
    {
      type: 3, // STRING
      name: 'grade',
      description: 'Filter by race grade (G1, G2, G3, EX)',
      required: false,
      choices: [
        { name: 'G1', value: 'G1' },
        { name: 'G2', value: 'G2' },
        { name: 'G3', value: 'G3' },
        { name: 'EX', value: 'EX' }
      ]
    },
    {
      type: 3, // STRING
      name: 'year',
      description: 'Filter by training year (Junior, Classic, Senior)',
      required: false,
      choices: [
        { name: 'Junior Year', value: 'Junior Year' },
        { name: 'Classic Year', value: 'Classic Year' },
        { name: 'Senior Year', value: 'Senior Year' }
      ]
    }
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const CM_COMMAND = {
  name: 'cm',
  description: 'Lookup a champion\'s meet',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Name of the champion\'s meet',
      required: true
    },
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const LOH_COMMAND = {
  name: 'loh',
  description: 'Show a League of Heroes course map',
  options: [
    {
      type: 4,
      name: 'number',
      description: 'Which League of Heroes (1, 2, 3...)',
      required: true,
      min_value: 1,
      autocomplete: true,
    },
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const TOURNEY_COMMAND = {
  name: 'tourney',
  description: "A tourney's schedule, race tracks and conditions, and results",
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Name of the tourney',
      required: true,
      autocomplete: true,
    },
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const MAP_COMMAND = {
  name: 'map',
  description: 'Lookup a course map',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Name of the course map',
      required: true,
      autocomplete: true,
    },
    {
      type: 4,
      name: 'speed',
      description: 'Speed for the stamina estimate (default 1500)',
      required: false,
      min_value: 1,
      max_value: 2000,
    },
    {
      type: 4,
      name: 'guts',
      description: 'Guts for the stamina estimate (default 800)',
      required: false,
      min_value: 1,
      max_value: 2000,
    },
    {
      type: 4,
      name: 'wit',
      description: 'Wit for the stamina estimate (default 1200)',
      required: false,
      min_value: 1,
      max_value: 2000,
    },
    {
      type: 3,
      name: 'ground',
      description: 'Ground condition for the stamina estimate (default Firm)',
      required: false,
      choices: ['Firm', 'Good', 'Soft', 'Heavy'].map((g) => ({ name: g, value: g.toLowerCase() })),
    },
    {
      type: 10,
      name: 'heal',
      description: 'Total heal % from your recovery skills (gold 5.5, white 1.5)',
      required: false,
      min_value: 0,
      max_value: 100,
    },
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
}; 

const REGISTER_COMMAND = {
  name: 'register',
  description: 'Link your Discord account to your Umamusume trainer ID',
  options: [
    {
      type: 3,
      name: 'id',
      description: 'Your Umamusume Global ID',
      required: true,
    },
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const PROFILE_COMMAND = {
  name: 'profile',
  description: 'Show your linked trainer profile, or look up a trainer on this server',
  options: [
    {
      type: 6,
      name: 'user',
      description: 'Discord user to look up (uses their linked trainer)',
      required: false,
    },
    {
      type: 3,
      name: 'name',
      description: 'Trainer name to look up (server clubs only)',
      required: false,
    },
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const CLUB_COMMAND = {
  name: 'club',
  description: 'Club leaderboards and server configuration',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
  options: [
    {
      type: 1,
      name: 'registerclub',
      description: 'Link this server to an Umamusume club (admin or bot owner)',
      options: [
        {
          type: 4,
          name: 'id',
          description: 'Club ID from Umamusume / uma.moe (e.g. 883948934)',
          required: true,
          min_value: 1,
        },
      ],
    },
    {
      type: 1,
      name: 'unregisterclub',
      description: 'Remove a club link from this server (admin only)',
      options: [
        {
          type: 4,
          name: 'id',
          description: 'Club ID to unregister',
          required: true,
          min_value: 1,
        },
      ],
    },
    {
      type: 1,
      name: 'registerforced',
      description: 'Force-link a user to a trainer ID (admin only)',
      options: [
        {
          type: 6,
          name: 'user',
          description: 'Discord user to link',
          required: true,
        },
        {
          type: 3,
          name: 'id',
          description: 'Umamusume Global ID',
          required: true,
        },
      ],
    },
    {
      type: 1,
      name: 'leaderboard',
      description: 'Show a club monthly fans leaderboard',
      options: [
        {
          type: 3,
          name: 'clubname',
          description: 'Club name to show (defaults to your linked club)',
          required: false,
          autocomplete: true,
        },
      ],
    },
    {
      type: 1,
      name: 'setleaderboardchannel',
      description: 'Post an auto-updating club leaderboard in this channel (admin only)',
      options: [
        {
          type: 3,
          name: 'clubname',
          description: 'Registered club name for this server',
          required: true,
          autocomplete: true,
        },
      ],
    },
    {
      type: 1,
      name: 'settings',
      description: 'Configure club targets and leaderboard columns (admin or bot owner)',
    },
    {
      type: 1,
      name: 'setpremium',
      description: 'Enable or disable premium (owner only)',
      options: [
        {
          type: 5,
          name: 'enabled',
          description: 'Grant premium (5-minute top-100, mines, club dashboard)?',
          required: true,
        },
      ],
    },
    {
      type: 1,
      name: 'dashboard',
      description: 'Show this server’s premium club dashboard URL (admin)',
    },
  ],
};

const QUIZ_COMMAND = {
  name: 'quiz',
  description: 'Umamusume quiz games',
  type: 1,
  integration_types: [0],
  contexts: [0],
  options: [
    {
      type: 1,
      name: 'start',
      description: 'Start a quiz in this channel',
      options: [
        {
          type: 3,
          name: 'mode',
          description: 'Quiz mode',
          required: false,
          choices: [
            { name: 'Umastan', value: 'umastan' },
            { name: 'Gamer', value: 'gamer' },
            { name: 'Larper', value: 'larper' },
            { name: 'Umadol', value: 'umadol' },
            { name: 'Umaguesser', value: 'umaguesser' },
            { name: 'TESTING - IGNORE THIS', value: 'testing' },
          ],
        },
        {
          type: 4,
          name: 'timer',
          description: 'Seconds per round (10–30)',
          required: false,
          min_value: 10,
          max_value: 30,
        },
        {
          type: 3,
          name: 'difficulty',
          description: 'Question difficulty',
          required: false,
          choices: [
            { name: 'Easy', value: 'easy' },
            { name: 'Medium', value: 'medium' },
            { name: 'Hard', value: 'hard' },
            { name: 'Expert', value: 'expert' },
          ],
        },
        {
          type: 4,
          name: 'scoregoal',
          description: 'Points needed to win (10–50)',
          required: false,
          min_value: 10,
          max_value: 50,
        },
        {
          type: 3,
          name: 'audio',
          description: 'Include audio questions?',
          required: false,
          choices: [
            { name: 'Yes', value: 'yes' },
            { name: 'No', value: 'no' },
          ],
        },
        {
          type: 3,
          name: 'picture',
          description: 'Include picture questions?',
          required: false,
          choices: [
            { name: 'Yes', value: 'yes' },
            { name: 'No', value: 'no' },
          ],
        },
      ],
    },
    {
      type: 1,
      name: 'stop',
      description: 'Stop the active quiz (admin only)',
    },
    {
      type: 1,
      name: 'notify',
      description: 'Toggle quiz ping role (tazuna-quiz-role)',
    },
  ],
};

const SCHEDULE_COMMAND = {
  name: "schedule",
  description: "See the current month's schedule",
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Optional event name to jump to',
      required: false,
      autocomplete: true,
    },
  ],
  type: 1,
  integration_types: [0, 1], 
  contexts: [0, 1, 2],
};

const RESOURCE_COMMAND = {
  name: 'resource',
  description: 'Get the link to a specific resource',
  options: [
    {
      type: 3,
      name: 'mode',
      description: 'Resource options',
      required: true,
      choices: [
        { "name": "bible", "value": "bible" },
        { "name": "friend finder", "value": "friend_finder" },
        { "name": "pull planner", "value": "pull_planner" },
        { "name": "rating optimizer", "value": "rating_optimizer" },
        { "name": "screenshot combiner", "value": "screenshot_combiner" },
        { "name": "skill sheet", "value": "skill_sheet" },
        { "name": "stamina calculator", "value": "stamina_calculator" },
        { "name": "technical document", "value": "technical_document" },
        { "name": "timeline", "value": "timeline" },
        { "name": "trophy hunter", "value": "trophy_hunter" },
        { "name": "umalator", "value": "umalator" }
      ]
    }
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const EPITHET_COMMAND = {
  name: 'epithet',
  description: 'Look up epithets: list all, filter by keyword, or view one.',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Filter by epithet name/alias (e.g. "dirt"). Leave empty to list all.',
      required: false
    }
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const GUIDE_COMMAND = {
  name: 'guide',
  description: 'Show a picture guide',
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Which guide to show',
      required: true,
      autocomplete: true,
    },
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const DONATE_COMMAND = {
  name: 'donate',
  description: 'Support the bot — hosting isn\'t free!',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const PREMIUM_COMMAND = {
  name: 'premium',
  description: 'See what Tazuna Premium includes, how to get it, and start a free trial',
  type: 1,
  integration_types: [0],
  contexts: [0],
};

const BUGREPORT_COMMAND = {
  name: 'bugreport',
  description: 'Report a bug or issue to the developer',
  options: [
    {
      type: 3, // STRING
      name: 'description',
      description: 'Describe the bug or issue you encountered',
      required: true,
    },
    {
      type: 11, // ATTACHMENT
      name: 'image',
      description: 'Optional screenshot illustrating the issue',
      required: false,
    }
  ],
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

const REFRESHCACHE_COMMAND = {
  name: 'refreshcache',
  description: 'Refresh bot cache from GitHub (owner only)',
  type: 1,
  integration_types: [0, 1],
  contexts: [0, 1, 2],
};

function getChampionsMeetNumberBounds() {
  try {
    const champsmeets = JSON.parse(
      fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'champsmeet.json'), 'utf8'),
    );
    const numbers = champsmeets
      .map((cm) => Number(cm?.number))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (numbers.length === 0) return { min: 1, max: 99 };
    return { min: Math.min(...numbers), max: Math.max(...numbers) };
  } catch {
    return { min: 1, max: 99 };
  }
}

const CM_NUMBER_BOUNDS = getChampionsMeetNumberBounds();

const ANNOUNCE_COMMAND = {
  name: 'announce',
  description: 'Review the bot update announcement, edit it, then post it (owner only)',
  type: 1,
  integration_types: [0],
  contexts: [0],
};

const SETCM_COMMAND = {
  name: 'setcm',
  description: 'Set the default Champions Meet range shown on /skill (owner only)',
  type: 1,
  integration_types: [0],
  contexts: [0],
  options: [
    {
      type: 4,
      name: 'start',
      description: 'First CM number to show (must exist in champsmeet.json)',
      required: true,
      min_value: CM_NUMBER_BOUNDS.min,
      max_value: CM_NUMBER_BOUNDS.max,
    },
    {
      type: 4,
      name: 'end',
      description: 'Last CM number to show (must exist in champsmeet.json)',
      required: true,
      min_value: CM_NUMBER_BOUNDS.min,
      max_value: CM_NUMBER_BOUNDS.max,
    },
  ],
};

const GAMBACOIN_GIVE_SUBCOMMAND = {
  type: 1,
  name: 'give',
  description: 'Give GambaCoins to another player',
  options: [
    {
      type: 6,
      name: 'player',
      description: 'Player to give coins to',
      required: true,
    },
    {
      type: 4,
      name: 'value',
      description: 'Coins to give',
      required: true,
      min_value: 1,
    },
  ],
};

const GAMBACOIN_BEG_SUBCOMMAND = {
  type: 1,
  name: 'beg',
  description: 'Beg for GambaCoin donations from other players',
  options: [
    {
      type: 3,
      name: 'message',
      description: 'Your begging message',
      required: true,
      max_length: 500,
    },
  ],
};

const GAMBACOIN_LEADERBOARD_SUBCOMMAND = {
  type: 1,
  name: 'leaderboard',
  description: 'Leaderboard ranked by GambaCoin wallet',
  options: [
    {
      type: 3,
      name: 'scope',
      description: 'Server wallets or global wallets',
      required: false,
      choices: [
        { name: 'This server', value: 'server' },
        { name: 'Global', value: 'global' },
      ],
    },
  ],
};

const GAMBACOIN_SETEVENTCHANNEL_SUBCOMMAND = {
  type: 1,
  name: 'seteventchannel',
  description: 'Receive gamble event posts in this channel (admin only)',
};

const GAMBACOIN_AWARD_SUBCOMMAND = {
  type: 1,
  name: 'award',
  description: 'Grant GambaCoins to a player (owner only, minted)',
  options: [
    {
      type: 6,
      name: 'user',
      description: 'User to award coins to',
      required: true,
    },
    {
      type: 4,
      name: 'amount',
      description: 'Coins to award',
      required: true,
      min_value: 1,
    },
  ],
};

const GAMBACOIN_COMMAND = {
  name: 'gambacoin',
  description: 'GambaCoins — give, beg, and leaderboards',
  type: 1,
  integration_types: [0],
  contexts: [0],
  options: [
    GAMBACOIN_GIVE_SUBCOMMAND,
    GAMBACOIN_BEG_SUBCOMMAND,
    GAMBACOIN_LEADERBOARD_SUBCOMMAND,
    GAMBACOIN_SETEVENTCHANNEL_SUBCOMMAND,
  ],
};

const GAMBACOIN_OWNER_COMMAND = {
  name: 'gambacoin',
  description: 'Grant GambaCoins to a player (owner only)',
  type: 1,
  integration_types: [0],
  contexts: [0],
  options: [GAMBACOIN_AWARD_SUBCOMMAND],
};

const SIGNUP_COMMAND = {
  name: 'signup',
  description: 'Post a timed signup message in a channel (admin, premium servers)',
  type: 1,
  integration_types: [0],
  contexts: [0],
  options: [
    {
      type: 3,
      name: 'name',
      description: 'Name of the signup / event',
      required: true,
      max_length: 100,
    },
    {
      type: 7,
      name: 'at',
      description: 'Channel to post the signup in',
      required: true,
      channel_types: [0, 5],
    },
    {
      type: 4,
      name: 'hours',
      description: 'How many hours the signup button stays open (max 744 = 31 days)',
      required: true,
      min_value: 1,
      max_value: 744,
    },
  ],
};

const SET_MINE_CHANNEL_COMMAND = {
  name: 'setminechannel',
  description: 'Post a mines board in this channel (admin, premium; multiple allowed)',
  type: 1,
  integration_types: [0],
  contexts: [0],
};

const START_TIMER_COMMAND = {
  name: 'starttimer',
  description: 'Start a mine timer (default 50 minutes, premium servers)',
  type: 1,
  integration_types: [0],
  contexts: [0],
  options: [
    {
      type: 4,
      name: 'minutes',
      description: 'Timer length in minutes (default 50, max 50)',
      required: false,
      min_value: 1,
      max_value: 50,
    },
  ],
};

const STOP_TIMER_COMMAND = {
  name: 'stoptimer',
  description: 'Cancel your active mine timer (premium servers)',
  type: 1,
  integration_types: [0],
  contexts: [0],
};

const SET_APPLICATION_CHANNEL_COMMAND = {
  name: 'setapplicationchannel',
  description: 'Set this channel as the club application channel (admin only; uses registered clubs)',
  type: 1,
  integration_types: [0],
  contexts: [0],
};

const MONTH_CHOICES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
].map((name, i) => ({ name, value: i + 1 }));

const BIRTHDAY_COMMAND = {
  name: 'birthday',
  description: 'Birthday wishes and GambaCoins from Tazuna (premium servers)',
  type: 1,
  integration_types: [0],
  contexts: [0],
  options: [
    {
      type: 1,
      name: 'set',
      description: 'Save your birthday (month only is fine; the year is never asked)',
      options: [
        { type: 4, name: 'month', description: 'Your birth month', required: true, choices: MONTH_CHOICES },
        { type: 4, name: 'day', description: 'Day of the month (leave empty to share only the month)', required: false, min_value: 1, max_value: 31 },
      ],
    },
    {
      type: 1,
      name: 'list',
      description: 'Birthdays in this server for a month',
      options: [
        { type: 4, name: 'month', description: 'Which month (default: this month)', required: false, choices: MONTH_CHOICES },
      ],
    },
    {
      type: 1,
      name: 'privacy',
      description: 'Hide your birthday from the list',
      options: [
        { type: 5, name: 'hide', description: 'True to hide, False to show again', required: true },
      ],
    },
  ],
};

const OSHI_COMMAND = {
  name: 'oshi',
  description: 'Pick your oshi uma (she wishes you happy birthday and calls you back from the mines)',
  type: 1,
  integration_types: [0],
  contexts: [0],
  options: [
    { type: 3, name: 'uma', description: 'Uma name (type none to clear; leave empty to see yours)', required: false, autocomplete: true },
  ],
};

const SET_BIRTHDAY_CHANNEL_COMMAND = {
  name: 'setbirthdaychannel',
  description: 'Use this channel for birthday wishes and the monthly birthday list (admin, premium)',
  type: 1,
  integration_types: [0],
  contexts: [0],
};

const ALL_COMMANDS = [
  SUPPORTER_COMMAND,
  SKILL_COMMAND,
  UMA_COMMAND,
  HELP_COMMAND,
  RACE_COMMAND,
  CM_COMMAND,
  LOH_COMMAND,
  MAP_COMMAND,
  TOURNEY_COMMAND,
  REGISTER_COMMAND,
  PROFILE_COMMAND,
  CLUB_COMMAND,
  QUIZ_COMMAND,
  GAMBACOIN_COMMAND,
  SCHEDULE_COMMAND,
  RESOURCE_COMMAND,
  EPITHET_COMMAND,
  GUIDE_COMMAND,
  DONATE_COMMAND,
  PREMIUM_COMMAND,
  BUGREPORT_COMMAND,
  REFRESHCACHE_COMMAND,
  SET_MINE_CHANNEL_COMMAND,
  START_TIMER_COMMAND,
  STOP_TIMER_COMMAND,
  SET_APPLICATION_CHANNEL_COMMAND,
  SIGNUP_COMMAND,
  BIRTHDAY_COMMAND,
  OSHI_COMMAND,
  SET_BIRTHDAY_CHANNEL_COMMAND,
];

export { ALL_COMMANDS };

// Owner-only commands, registered on the owner's server only. Not shown in /help.
export const OWNER_GUILD_COMMANDS = [
  GAMBACOIN_OWNER_COMMAND,
  GAMBA_OWNER_COMMAND,
  SETCM_COMMAND,
  ANNOUNCE_COMMAND,
];

function registerCommands() {
  InstallGlobalCommands(process.env.APP_ID, ALL_COMMANDS);

  const ownerGuildId = String(process.env.BOT_OWNER_GUILD_ID || '').trim();
  if (ownerGuildId) {
    InstallGuildCommands(process.env.APP_ID, ownerGuildId, OWNER_GUILD_COMMANDS);
  } else {
    console.warn(
      'BOT_OWNER_GUILD_ID is not set — owner-only /gambacoin award, /gamba event post|refresh|settle, /setcm and /announce will not register.',
    );
  }
}

// `npm run register` runs this file; importing it (for /help) must not register anything.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  registerCommands();
}
