// /help: built from the live command list plus scripts/commandDocs.js, so it is
// always current. Buttons switch between the Players and Club staff guides, the
// dropdowns open a category or one command.
import { InteractionResponseFlags, InteractionResponseType } from 'discord-interactions';
import { AUDIENCES, CATEGORIES, GETTING_STARTED, findHelpEntry, listHelpEntries } from './commandDocs.js';

const HELP_PREFIX = 'help:';
const AUDIENCE_PREFIX = 'help:aud:';
const CATEGORY_BUTTON_PREFIX = 'help:cat:';
const CATEGORY_SELECT_ID = 'help:catsel';
const COMMAND_SELECT_ID = 'help:cmdsel';

const COLORS = { member: 0x13a10e, staff: 0x5865f2 };
const PREMIUM_MARK = '⭐';

/** The public guide page, when the dashboard has a public address. */
export function helpPageUrl(anchor) {
  const base = String(process.env.DASHBOARD_PUBLIC_URL || process.env.SITE_URL || '').trim().replace(/\/$/, '');
  if (!/^https?:\/\//.test(base)) return null;
  return `${base}/help${anchor ? `#${anchor}` : ''}`;
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function audienceOf(id) {
  return AUDIENCES.find((audience) => audience.id === id) || AUDIENCES[0];
}

function categoriesFor(audienceId, entries) {
  return CATEGORIES.filter((category) => category.audience === audienceId)
    .map((category) => ({ ...category, commands: entries.filter((entry) => entry.category === category.id) }))
    .filter((category) => category.commands.length > 0);
}

function guideButton(anchor, label = 'Full guide') {
  const url = helpPageUrl(anchor);
  return url ? [{ type: 2, style: 5, label, url, emoji: { name: '📖' } }] : [];
}

function audienceButtons(currentId) {
  return AUDIENCES.map((audience) => ({
    type: 2,
    style: audience.id === currentId ? 1 : 2,
    label: audience.label,
    emoji: { name: audience.emoji },
    custom_id: `${AUDIENCE_PREFIX}${audience.id}`,
  }));
}

function categorySelect(audienceId, categories, currentCategoryId = null) {
  return {
    type: 1,
    components: [
      {
        type: 3,
        custom_id: CATEGORY_SELECT_ID,
        placeholder: 'Open a category…',
        options: categories.map((category) => ({
          label: category.label,
          value: `${audienceId}:${category.id}`,
          emoji: { name: category.emoji },
          description: clip(category.commands.map((entry) => entry.name).join(' '), 100),
          default: category.id === currentCategoryId,
        })),
      },
    ],
  };
}

function commandSelect(commands, currentPath = null) {
  return {
    type: 1,
    components: [
      {
        type: 3,
        custom_id: COMMAND_SELECT_ID,
        placeholder: 'Explain one command…',
        options: commands.slice(0, 25).map((entry) => ({
          label: clip(entry.name, 100),
          value: entry.path,
          description: clip(entry.summary, 100),
          default: entry.path === currentPath,
        })),
      },
    ],
  };
}

function commandLine(entry) {
  return `\`${entry.name}\` ${entry.summary}${entry.premium ? ` ${PREMIUM_MARK}` : ''}`;
}

/** The front page for one audience: getting started, then every command by category. */
export function buildHelpOverview(audienceId = 'member') {
  const audience = audienceOf(audienceId);
  const entries = listHelpEntries();
  const categories = categoriesFor(audience.id, entries);
  const steps = GETTING_STARTED[audience.id] || [];

  const embed = {
    title: `${audience.emoji} Tazuna help: ${audience.label}`,
    description: clip(
      [
        audience.blurb,
        steps.length ? `\n**Getting started**\n${steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}` : '',
      ].join('\n'),
      4000,
    ),
    color: COLORS[audience.id],
    fields: categories.map((category) => ({
      name: `${category.emoji} ${category.label}`,
      value: clip(category.commands.map(commandLine).join('\n'), 1024),
    })),
    footer: { text: `${PREMIUM_MARK} = premium servers only. Open a category below for the details.` },
  };

  return {
    embeds: [embed],
    components: [
      categorySelect(audience.id, categories),
      { type: 1, components: [...audienceButtons(audience.id), ...guideButton()] },
    ],
  };
}

function exampleText(entry) {
  return entry.examples.length ? `\n${entry.examples.map((example) => `\`${example}\``).join('\n')}` : '';
}

/** Every command in one category, with the longer explanation and examples. */
export function buildHelpCategory(audienceId, categoryId) {
  const audience = audienceOf(audienceId);
  const entries = listHelpEntries();
  const categories = categoriesFor(audience.id, entries);
  const category = categories.find((item) => item.id === categoryId);
  if (!category) return buildHelpOverview(audience.id);

  const embed = {
    title: `${category.emoji} ${category.label}`,
    description: audience.id === 'staff' ? 'These need the **tazuna-admin-role** role.' : undefined,
    color: COLORS[audience.id],
    fields: category.commands.slice(0, 25).map((entry) => ({
      name: clip(`${entry.name}${entry.premium ? ` ${PREMIUM_MARK} premium` : ''}`, 256),
      value: clip(`${entry.details || entry.summary}${exampleText(entry)}`, 1024),
    })),
    footer: { text: `Tazuna help: ${audience.label}` },
  };

  return {
    embeds: [embed],
    components: [
      commandSelect(category.commands),
      categorySelect(audience.id, categories, category.id),
      { type: 1, components: [...audienceButtons(audience.id), ...guideButton(category.commands[0]?.anchor)] },
    ],
  };
}

function optionLine(option) {
  const bits = [`\`${option.name}\``, option.required ? '(required)' : '(optional)', option.description];
  let line = bits.join(' ');
  if (option.choices.length) line += `\nChoices: ${option.choices.join(', ')}`;
  return line;
}

/** Everything about one command. */
export function buildHelpCommand(entry) {
  const audience = audienceOf(entry.audience);
  const categories = categoriesFor(audience.id, listHelpEntries());
  const category = categories.find((item) => item.id === entry.category);

  const fields = [];
  if (entry.options.length) {
    fields.push({ name: 'Options', value: clip(entry.options.map(optionLine).join('\n'), 1024) });
  }
  if (entry.examples.length) {
    fields.push({ name: 'Examples', value: clip(entry.examples.map((example) => `\`${example}\``).join('\n'), 1024) });
  }
  fields.push({
    name: 'Who can use it',
    value: entry.staff ? 'Staff with the **tazuna-admin-role** role' : 'Everyone',
    inline: true,
  });
  fields.push({ name: 'Where', value: entry.where, inline: true });
  if (entry.premium) {
    fields.push({ name: 'Premium', value: `${PREMIUM_MARK} Premium servers only. See \`/premium\`.`, inline: true });
  }

  const embed = {
    title: entry.name,
    description: clip(`${entry.summary}\n\n${entry.details}`.trim(), 4000),
    color: COLORS[audience.id],
    fields,
    footer: { text: `${category ? `${category.emoji} ${category.label} · ` : ''}Tazuna help: ${audience.label}` },
  };

  return {
    embeds: [embed],
    components: [
      ...(category ? [commandSelect(category.commands, entry.path)] : []),
      categorySelect(audience.id, categories, category?.id),
      { type: 1, components: [...audienceButtons(audience.id), ...guideButton(entry.anchor, 'Open on the web')] },
    ],
  };
}

function ephemeralReply(data) {
  return {
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: InteractionResponseFlags.EPHEMERAL, allowed_mentions: { parse: [] }, ...data },
  };
}

function updateReply(data) {
  return { type: InteractionResponseType.UPDATE_MESSAGE, data };
}

export function isHelpCommand(name) {
  return name === 'help';
}

export function handleHelpCommand(req) {
  const query = req.body.data?.options?.find((opt) => opt.name === 'command')?.value;
  if (!query) return ephemeralReply(buildHelpOverview('member'));
  const entry = findHelpEntry(query);
  if (entry) return ephemeralReply(buildHelpCommand(entry));
  const overview = buildHelpOverview('member');
  return ephemeralReply({
    ...overview,
    content: `I don't know a command called \`${clip(String(query), 80)}\`. Here is everything Tazuna can do:`,
  });
}

/** Autocomplete for /help command: matches names first, then descriptions. */
export function helpAutocompleteChoices(value) {
  const query = String(value || '').trim().toLowerCase().replace(/^\//, '');
  const entries = listHelpEntries();
  const scored = entries
    .map((entry) => {
      let score = -1;
      if (!query) score = 0;
      else if (entry.path.startsWith(query)) score = 3;
      else if (entry.path.split(' ').some((word) => word.startsWith(query))) score = 2;
      else if (entry.path.includes(query)) score = 1;
      else if (entry.summary.toLowerCase().includes(query)) score = 0;
      return { entry, score };
    })
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, 25).map(({ entry }) => ({
    name: clip(`${entry.name} — ${entry.summary}`, 100),
    value: entry.path,
  }));
}

export function isHelpComponent(customId) {
  return typeof customId === 'string' && customId.startsWith(HELP_PREFIX);
}

export function handleHelpComponent(customId, values = []) {
  if (customId.startsWith(AUDIENCE_PREFIX)) {
    return updateReply(buildHelpOverview(customId.slice(AUDIENCE_PREFIX.length)));
  }
  if (customId === CATEGORY_SELECT_ID) {
    const [audienceId, categoryId] = String(values?.[0] || '').split(':');
    return updateReply(buildHelpCategory(audienceId, categoryId));
  }
  if (customId.startsWith(CATEGORY_BUTTON_PREFIX)) {
    const [audienceId, categoryId] = customId.slice(CATEGORY_BUTTON_PREFIX.length).split(':');
    return updateReply(buildHelpCategory(audienceId, categoryId));
  }
  if (customId === COMMAND_SELECT_ID) {
    const entry = findHelpEntry(values?.[0]);
    return updateReply(entry ? buildHelpCommand(entry) : buildHelpOverview('member'));
  }
  return updateReply(buildHelpOverview('member'));
}
