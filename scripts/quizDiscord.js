import 'dotenv/config';

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 4;
const REQUEST_TIMEOUT_MS = 25_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(res) {
  const header = res.headers.get('retry-after');
  if (!header) return null;
  const seconds = Number.parseFloat(header);
  if (!Number.isFinite(seconds)) return null;
  return Math.max(0, Math.ceil(seconds * 1000));
}

export function isTransientDiscordError(err) {
  const status = err?.status;
  if (status && RETRYABLE_STATUSES.has(status)) return true;

  const message = String(err?.message || err || '');
  if (/gateway time-out/i.test(message)) return true;
  if (/"code":\s*(429|500|502|503|504)\b/.test(message)) return true;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return true;
  return false;
}

/**
 * 30046: Discord caps how often messages older than an hour can be edited. The message is still
 * there and fine, so callers should leave it and try the edit again later.
 */
export function isOldMessageEditLimitError(err) {
  return /"code":\s*30046\b/.test(String(err?.message || err || ''));
}

export function summarizeDiscordError(err) {
  const status = err?.status;
  if (status === 504 || /gateway time-out/i.test(String(err?.message || ''))) {
    return 'Discord gateway timeout (504)';
  }
  const message = String(err?.message || err || 'Unknown Discord error');
  if (message.startsWith('<!DOCTYPE html>') || message.includes('cf-error-details')) {
    return status ? `Discord HTTP ${status}` : 'Discord gateway error';
  }
  return message.length > 240 ? `${message.slice(0, 240)}…` : message;
}

async function discordFetch(endpoint, options = {}) {
  const url = `https://discord.com/api/v10/${endpoint}`;
  const headers = {
    Authorization: `Bot ${process.env.DISCORD_TOKEN}`,
    ...options.headers,
  };
  if (options.body && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json; charset=UTF-8';
  }

  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const res = await fetch(url, {
        ...options,
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!res.ok) {
        let detail = await res.text();
        try {
          detail = JSON.stringify(JSON.parse(detail));
        } catch {
          // keep text
        }
        const error = new Error(detail || `Discord API ${res.status}`);
        error.status = res.status;
        lastError = error;

        if (!RETRYABLE_STATUSES.has(res.status) || attempt === MAX_ATTEMPTS) {
          throw error;
        }

        const delay = parseRetryAfterMs(res) ?? 1000 * attempt;
        console.warn(
          `Discord ${res.status} on ${endpoint} — retry ${attempt}/${MAX_ATTEMPTS} in ${delay}ms`,
        );
        await sleep(delay);
        continue;
      }

      if (res.status === 204) return null;
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    } catch (err) {
      lastError = err;
      const transient = isTransientDiscordError(err);
      if (!transient || attempt === MAX_ATTEMPTS) {
        throw err;
      }

      const delay = 1000 * attempt;
      console.warn(
        `Discord request failed on ${endpoint} — retry ${attempt}/${MAX_ATTEMPTS} in ${delay}ms (${summarizeDiscordError(err)})`,
      );
      await sleep(delay);
    }
  }

  throw lastError || new Error(`Discord request failed: ${endpoint}`);
}

function buildMessageBody(payload) {
  const { files, ...json } = payload;
  return { json, files: files || [] };
}

/** A guild member, or throws (status 404 when they are not in the server). */
export async function fetchGuildMember(guildId, userId) {
  return discordFetch(`guilds/${guildId}/members/${userId}`, { method: 'GET' });
}

export async function sendChannelMessage(channelId, payload) {
  const { json, files } = buildMessageBody(payload);

  if (files.length) {
    const form = new FormData();
    form.append('payload_json', JSON.stringify(json));
    files.forEach((file, index) => {
      form.append(
        `files[${index}]`,
        new Blob([file.buffer], { type: file.mime || 'application/octet-stream' }),
        file.filename,
      );
    });
    return discordFetch(`channels/${channelId}/messages`, { method: 'POST', body: form });
  }

  return discordFetch(`channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify(json),
  });
}

/** Publish a message in an Announcement channel to the servers that follow it. */
export async function crosspostMessage(channelId, messageId) {
  return discordFetch(`channels/${channelId}/messages/${messageId}/crosspost`, { method: 'POST' });
}

export async function editChannelMessage(channelId, messageId, payload) {
  const { json, files } = buildMessageBody(payload);

  if (files.length) {
    const form = new FormData();
    form.append('payload_json', JSON.stringify(json));
    files.forEach((file, index) => {
      form.append(
        `files[${index}]`,
        new Blob([file.buffer], { type: file.mime || 'application/octet-stream' }),
        file.filename,
      );
    });
    return discordFetch(`channels/${channelId}/messages/${messageId}`, { method: 'PATCH', body: form });
  }

  return discordFetch(`channels/${channelId}/messages/${messageId}`, {
    method: 'PATCH',
    body: JSON.stringify(json),
  });
}

export async function deleteChannelMessage(channelId, messageId) {
  try {
    await discordFetch(`channels/${channelId}/messages/${messageId}`, { method: 'DELETE' });
  } catch {
    // Ignore delete failures.
  }
}

export async function getGuildRoles(guildId) {
  return discordFetch(`guilds/${guildId}/roles`, { method: 'GET' });
}

export async function createGuildRole(guildId, name, reason = 'Tazuna bot') {
  return discordFetch(`guilds/${guildId}/roles`, {
    method: 'POST',
    body: JSON.stringify({
      name,
      mentionable: true,
      reason,
    }),
  });
}

export async function addMemberRole(guildId, userId, roleId) {
  await discordFetch(`guilds/${guildId}/members/${userId}/roles/${roleId}`, {
    method: 'PUT',
    body: null,
  });
}

export async function removeMemberRole(guildId, userId, roleId) {
  await discordFetch(`guilds/${guildId}/members/${userId}/roles/${roleId}`, {
    method: 'DELETE',
  });
}

// ── Channel webhooks (post as someone else, e.g. an uma) ─────────────────────
// One webhook per channel, created by Tazuna and reused for every post; the name
// and avatar are set per message. Needs Manage Webhooks in the channel.

const PERSONA_WEBHOOK_NAME = 'Tazuna';
const webhookCache = new Map(); // channelId -> { id, token } | { deniedUntil }
const DENIED_RETRY_MS = 60 * 60 * 1000;

function isMissingAccess(err) {
  return err?.status === 403 || /"code":\s*(50013|50001)/.test(String(err?.message || ''));
}

/** The channel's Tazuna webhook ({ id, token }), created if needed. Throws when Tazuna can't manage webhooks there. */
export async function getChannelWebhook(channelId, { create = true } = {}) {
  const cached = webhookCache.get(String(channelId));
  if (cached?.token) return cached;
  if (cached?.deniedUntil && cached.deniedUntil > Date.now()) {
    const error = new Error('Missing Manage Webhooks (cached)');
    error.status = 403;
    throw error;
  }
  try {
    const hooks = await discordFetch(`channels/${channelId}/webhooks`, { method: 'GET' });
    const appId = String(process.env.APP_ID || '');
    let hook = (hooks || []).find((h) => h.token && (!appId || String(h.application_id || '') === appId) && h.name === PERSONA_WEBHOOK_NAME)
      || (hooks || []).find((h) => h.token && appId && String(h.application_id || '') === appId);
    if (!hook && create) {
      hook = await discordFetch(`channels/${channelId}/webhooks`, {
        method: 'POST',
        body: JSON.stringify({ name: PERSONA_WEBHOOK_NAME }),
      });
    }
    if (!hook?.token) throw new Error('No usable webhook');
    const entry = { id: String(hook.id), token: String(hook.token) };
    webhookCache.set(String(channelId), entry);
    return entry;
  } catch (err) {
    if (isMissingAccess(err)) webhookCache.set(String(channelId), { deniedUntil: Date.now() + DENIED_RETRY_MS });
    throw err;
  }
}

async function webhookFetch(hook, suffix, options) {
  const res = await fetch(`https://discord.com/api/v10/webhooks/${hook.id}/${hook.token}${suffix}`, {
    ...options,
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    const error = new Error((await res.text()) || `Discord webhook ${res.status}`);
    error.status = res.status;
    throw error;
  }
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

/** Post in the channel under another name and avatar. Returns the message ({ id }). */
export async function sendAsPersona(channelId, payload, { username, avatarUrl } = {}) {
  const hook = await getChannelWebhook(channelId);
  const { json } = buildMessageBody(payload);
  const body = {
    ...json,
    ...(username ? { username: String(username).slice(0, 80) } : {}),
    ...(avatarUrl ? { avatar_url: avatarUrl } : {}),
  };
  try {
    return await webhookFetch(hook, '?wait=true', { method: 'POST', body: JSON.stringify(body) });
  } catch (err) {
    // Someone deleted the webhook: forget it so the next post makes a new one.
    if (err.status === 404 || err.status === 401) webhookCache.delete(String(channelId));
    throw err;
  }
}

/** Delete a message posted with sendAsPersona. Needs no Manage Messages. */
export async function deletePersonaMessage(channelId, messageId) {
  try {
    const hook = await getChannelWebhook(channelId, { create: false });
    await webhookFetch(hook, `/messages/${messageId}`, { method: 'DELETE' });
  } catch {
    await deleteChannelMessage(channelId, messageId);
  }
}
