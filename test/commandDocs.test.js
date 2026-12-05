import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { autocomplete, slashCommand, startTestServer } from './helpers.js';
import { ALL_COMMANDS, OWNER_GUILD_COMMANDS } from '../scripts/commands.js';
import { AUDIENCES, CATEGORIES, COMMAND_DOCS, buildHelpCatalog, listCommandPaths } from '../scripts/commandDocs.js';

const CHANNEL_MESSAGE = 4;
const UPDATE_MESSAGE = 7;
const AUTOCOMPLETE_RESULT = 8;
const EPHEMERAL = 64;

// Every command must explain itself, so /help and the /help web page never go stale.
describe('command docs stay complete', () => {
  const paths = listCommandPaths(ALL_COMMANDS);

  test('every command and subcommand has an entry in scripts/commandDocs.js', () => {
    const missing = paths.map((p) => p.path).filter((path) => !COMMAND_DOCS[path]);
    assert.deepEqual(missing, [], `Add these to COMMAND_DOCS in scripts/commandDocs.js: ${missing.join(', ')}`);
  });

  test('every entry has a known audience and category, and players and staff get a real explanation', () => {
    const audiences = new Set([...AUDIENCES.map((a) => a.id), 'owner']);
    for (const { path } of paths) {
      const docs = COMMAND_DOCS[path];
      if (!docs) continue;
      assert.ok(audiences.has(docs.audience), `/${path}: unknown audience "${docs.audience}"`);
      if (docs.audience === 'owner') continue;
      const category = CATEGORIES.find((c) => c.id === docs.category);
      assert.ok(category, `/${path}: unknown category "${docs.category}"`);
      assert.equal(category.audience, docs.audience, `/${path}: category "${category.id}" is for ${category.audience}`);
      assert.ok(String(docs.details || '').length >= 20, `/${path}: write a details explanation`);
      assert.ok(String(docs.details).length <= 900, `/${path}: details must fit a Discord embed field`);
      assert.ok(Array.isArray(docs.examples) && docs.examples.length > 0, `/${path}: add at least one example`);
      for (const example of docs.examples) {
        assert.ok(example.startsWith(`/${path}`), `/${path}: example "${example}" should start with /${path}`);
      }
    }
  });

  test('every command, subcommand and option has a Discord description', () => {
    const check = (label, item) => {
      assert.ok(String(item.description || '').trim(), `${label} has no description`);
      assert.ok(item.description.length <= 100, `${label} description is over Discord's 100 characters`);
    };
    for (const command of [...ALL_COMMANDS, ...OWNER_GUILD_COMMANDS]) {
      check(`/${command.name}`, command);
      const walk = (options, prefix) => {
        for (const option of options || []) {
          check(`${prefix} ${option.name}`, option);
          walk(option.options, `${prefix} ${option.name}`);
        }
      };
      walk(command.options, `/${command.name}`);
    }
  });

  test('the guide leaves owner-only commands out', () => {
    const shown = buildHelpCatalog().audiences.flatMap((a) => a.categories.flatMap((c) => c.commands.map((e) => e.path)));
    assert.ok(shown.includes('club leaderboard'));
    assert.ok(shown.includes('club registerclub'));
    assert.ok(!shown.includes('club setpremium'));
    assert.ok(!shown.includes('refreshcache'));
  });
});

let t;
before(async () => { t = await startTestServer(); });
after(async () => { await t.close(); });

async function send(body) {
  const res = await t.interact(body);
  assert.equal(res.status, 200);
  return res.json();
}

describe('/help', () => {
  test('shows the players guide with every category', async () => {
    const body = await send(slashCommand('help'));
    assert.equal(body.type, CHANNEL_MESSAGE);
    assert.equal(body.data.flags, EPHEMERAL);
    const [embed] = body.data.embeds;
    assert.match(embed.title, /Players/);
    assert.ok(embed.fields.some((f) => f.value.includes('`/uma`')));
    assert.ok(!embed.fields.some((f) => f.value.includes('/club registerclub')), 'staff commands live in the staff guide');
    assert.ok(body.data.components.length <= 5);
  });

  test('the Club staff button switches to the staff guide', async () => {
    const body = await send({ ...slashCommand('help'), type: 3, data: { custom_id: 'help:aud:staff', component_type: 2 } });
    assert.equal(body.type, UPDATE_MESSAGE);
    const [embed] = body.data.embeds;
    assert.match(embed.title, /Club staff/);
    assert.ok(embed.fields.some((f) => f.value.includes('/club registerclub')));
  });

  test('picking a category shows each command with its explanation', async () => {
    const body = await send({
      ...slashCommand('help'),
      type: 3,
      data: { custom_id: 'help:catsel', component_type: 3, values: ['member:lookups'] },
    });
    assert.equal(body.type, UPDATE_MESSAGE);
    const [embed] = body.data.embeds;
    assert.ok(embed.fields.some((f) => f.name === '/cm' && f.value.includes('number')));
  });

  test('/help command: explains one command, options included', async () => {
    const body = await send(slashCommand('help', [{ name: 'command', type: 3, value: '/club leaderboard' }]));
    const [embed] = body.data.embeds;
    assert.equal(embed.title, '/club leaderboard');
    assert.ok(embed.fields.some((f) => f.name === 'Options' && f.value.includes('clubname')));
  });

  test('/help command: with an unknown name falls back to the overview', async () => {
    const body = await send(slashCommand('help', [{ name: 'command', type: 3, value: 'nope' }]));
    assert.match(body.data.content, /don't know a command/);
    assert.ok(body.data.embeds[0].fields.length > 0);
  });

  test('autocomplete suggests matching commands', async () => {
    const body = await send(autocomplete('help', 'command', 'leader'));
    assert.equal(body.type, AUTOCOMPLETE_RESULT);
    const values = body.data.choices.map((c) => c.value);
    assert.ok(values.includes('club leaderboard'));
    assert.ok(values.includes('gambacoin leaderboard'));
    for (const choice of body.data.choices) assert.ok(choice.name.length <= 100);
  });

  test('every embed and menu stays inside Discord limits', async () => {
    const { buildHelpOverview, buildHelpCategory, buildHelpCommand } = await import('../scripts/helpHandlers.js');
    const { listHelpEntries } = await import('../scripts/commandDocs.js');
    const payloads = [buildHelpOverview('member'), buildHelpOverview('staff')];
    for (const category of CATEGORIES) payloads.push(buildHelpCategory(category.audience, category.id));
    for (const entry of listHelpEntries()) payloads.push(buildHelpCommand(entry));
    for (const payload of payloads) {
      const [embed] = payload.embeds;
      const size = JSON.stringify(embed).length;
      assert.ok(size < 6000, `${embed.title} is ${size} characters`);
      assert.ok(embed.fields.length <= 25);
      for (const field of embed.fields) assert.ok(field.value.length <= 1024 && field.name.length <= 256);
      assert.ok(payload.components.length <= 5);
      for (const row of payload.components) {
        assert.ok(row.components.length <= 5);
        for (const item of row.components) {
          if (item.type === 3) {
            assert.ok(item.options.length >= 1 && item.options.length <= 25);
            for (const option of item.options) {
              assert.ok(option.label.length <= 100 && (option.description || '').length <= 100);
            }
          }
        }
      }
    }
  });
});

describe('GET /api/public/commands', () => {
  test('serves the same guide to the dashboard', async () => {
    const res = await t.request('/api/public/commands');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.audiences.map((a) => a.id), ['member', 'staff']);
    const cm = body.audiences[0].categories.flatMap((c) => c.commands).find((e) => e.path === 'cm');
    assert.equal(cm.anchor, 'cm');
    assert.equal(cm.usage, '/cm name:<text>');
    assert.ok(cm.details.length > 0);
    const quiz = body.audiences[0].categories.flatMap((c) => c.commands).find((e) => e.path === 'quiz start');
    const mode = quiz.options.find((o) => o.name === 'mode');
    assert.ok(mode.choices.includes('Umastan'));
    assert.ok(!mode.choices.some((c) => /testing/i.test(c)), 'test-only choices stay out of the guide');
  });
});
