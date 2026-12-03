// Follow-ups to deferred slash commands ("Tazuna is thinking...").
//
// If Discord refuses a follow-up, nothing replaces the "thinking" message, so the command looks
// stuck forever. The usual cause is a channel where embeds or attachments are not allowed (Embed
// Links / Attach Files off for the bot or for @everyone): the embed or image is dropped and the
// now-empty message is rejected. In that case we post the same content again as plain text.

const MESSAGE_LIMIT = 2000;

const PERMISSION_NOTE =
  "-# I couldn't post the embed or image here. Ask an admin to allow **Embed Links** and **Attach Files** in this channel for Tazuna (and for @everyone).";

/** Statuses worth one plain-text retry: a payload Discord would not accept or a missing permission. */
export function shouldRetryAsText(status, payload) {
  if (status !== 400 && status !== 403) return false;
  return Boolean(payload?.embeds?.length || payload?.files?.length || payload?.attachments?.length);
}

/** Keep a code block balanced when the text is cut short. */
function clip(text, limit) {
  if (text.length <= limit) return text;
  let out = text.slice(0, Math.max(0, limit - 6)).replace(/\n[^\n]*$/, '');
  if ((out.match(/```/g) || []).length % 2 === 1) out += '\n```';
  return `${out}\n…`;
}

/** Title, description and fields of one embed as message text. */
export function embedToText(embed) {
  if (!embed) return '';
  const lines = [];
  if (embed.title) lines.push(`**${embed.title}**`);
  if (embed.description) lines.push(embed.description);
  for (const field of embed.fields || []) {
    if (!field?.name && !field?.value) continue;
    lines.push(`**${field.name}:** ${field.value}`);
  }
  return lines.join('\n').trim();
}

/**
 * Plain-text version of a follow-up payload, for when Discord refuses the original.
 * `textFallback` (an embed) lets callers that send only an image supply the text version.
 */
export function buildTextFallback(payload = {}) {
  const parts = [];
  if (payload.content) parts.push(payload.content);
  const embeds = payload.embeds?.length ? payload.embeds : payload.textFallback ? [payload.textFallback] : [];
  for (const embed of embeds) {
    const text = embedToText(embed);
    if (text) parts.push(text);
  }
  const body = parts.join('\n\n');
  const room = MESSAGE_LIMIT - PERMISSION_NOTE.length - 2;
  const message = {
    content: body ? `${clip(body, room)}\n${PERMISSION_NOTE}` : PERMISSION_NOTE,
    embeds: [],
    attachments: [],
    allowed_mentions: { parse: [] },
  };
  if (payload.components) message.components = payload.components;
  if (payload.flags != null) message.flags = payload.flags;
  return message;
}
