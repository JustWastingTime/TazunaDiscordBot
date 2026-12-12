// Quiz pictures (gifs, pngs, ...) kept on Tazuna's own server instead of a free image host.
//
// Files live in data/quiz-media/ (on the server only, never in git) and are served at
// /assets/quiz-media/<file>. Discord fetches embed images through its own image proxy and
// caches them, so players never download from us directly; each file goes out now and then.
import crypto from 'crypto';
import dns from 'dns/promises';
import fs from 'fs/promises';
import net from 'net';
import path from 'path';
import { DATA_DIR } from './dataDir.js';

export const MEDIA_DIR = path.join(DATA_DIR, 'quiz-media');
export const MEDIA_ROUTE = '/assets/quiz-media';
/** Matches nginx's client_max_body_size in deploy/nginx-tazuna.conf. */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
/** Files copied from another host can be bigger (ImgBB allows 32 MB). */
const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20_000;
const FILE_RE = /^[a-z0-9][a-z0-9_-]{0,80}\.(gif|png|jpg|webp)$/;

/** Free image hosts whose links have died on us. Rescue copies these. */
const RESCUE_HOSTS = /(^|\.)ibb\.co(\.com)?$/i;

/** What the bytes are, from their first few bytes, never from the name someone gave the file. */
export function sniffImage(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer.subarray(0, 6).toString('latin1') === 'GIF87a' || buffer.subarray(0, 6).toString('latin1') === 'GIF89a') return 'gif';
  if (buffer[0] === 0x89 && buffer.subarray(1, 4).toString('latin1') === 'PNG') return 'png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

function slug(value) {
  return String(value || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'quiz';
}

/** Where links to our files point. QUIZ_MEDIA_BASE_URL wins, then the dashboard's public URL, then the request's own host. */
export function mediaBaseUrl(req) {
  const configured = String(process.env.QUIZ_MEDIA_BASE_URL || process.env.DASHBOARD_PUBLIC_URL || process.env.SITE_URL || '').trim().replace(/\/$/, '');
  if (configured) return configured;
  const protocol = req?.get?.('x-forwarded-proto') || req?.protocol || 'http';
  const host = req?.get?.('host');
  return host ? `${protocol}://${host}` : '';
}

export function mediaUrl(base, file) {
  return `${String(base || '').replace(/\/$/, '')}${MEDIA_ROUTE}/${file}`;
}

/** True for a link to a file we already host, on any of our hosts. */
export function isOwnMediaUrl(url) {
  try {
    return new URL(url).pathname.startsWith(`${MEDIA_ROUTE}/`);
  } catch {
    return false;
  }
}

/**
 * Save picture bytes and return the file name. The name carries a hash of the bytes,
 * so saving the same picture twice gives the same file, and a link never changes what it shows.
 */
export async function saveQuizMedia(buffer, name) {
  const kind = sniffImage(buffer);
  if (!kind) {
    const error = new Error('That file is not a GIF, PNG, JPEG, or WebP picture.');
    error.statusCode = 400;
    throw error;
  }
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 12);
  const file = `${slug(name)}-${hash}.${kind}`;
  await fs.mkdir(MEDIA_DIR, { recursive: true });
  const dest = path.join(MEDIA_DIR, file);
  try {
    await fs.access(dest);
  } catch {
    const tmp = `${dest}.${process.pid}.tmp`;
    await fs.writeFile(tmp, buffer);
    await fs.rename(tmp, dest);
  }
  return { file, kind, bytes: buffer.length, hash };
}

export function isMediaFileName(file) {
  return FILE_RE.test(String(file || ''));
}

// ---------------------------------------------------------------------------
// Rescue: copy pictures from a dying free host onto our server.

function imageUrlOf(entry) {
  if (Array.isArray(entry)) return typeof entry[0] === 'string' ? entry[0] : null;
  if (entry && typeof entry === 'object' && typeof entry.imageUrl === 'string') return entry.imageUrl;
  return null;
}

function withImageUrl(entry, url) {
  if (Array.isArray(entry)) return [url, ...entry.slice(1)];
  return { ...entry, imageUrl: url };
}

export function isRescueUrl(url) {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && RESCUE_HOSTS.test(parsed.hostname);
  } catch {
    return false;
  }
}

function correctAnswer(entry) {
  if (Array.isArray(entry)) return Array.isArray(entry[1]) ? String(entry[1][0] ?? '') : '';
  return Array.isArray(entry?.answers) ? String(entry.answers[0] ?? '') : '';
}

/** Every ImgBB picture used in the given categories ({ id: data }), with where it is used. */
export function findRescueImages(categories) {
  const byUrl = new Map();
  for (const [categoryId, data] of Object.entries(categories)) {
    (data?.questions || []).forEach((question, questionIndex) => {
      (Array.isArray(question?.entries) ? question.entries : []).forEach((entry, entryIndex) => {
        const url = imageUrlOf(entry);
        if (!url || !isRescueUrl(url)) return;
        if (!byUrl.has(url)) byUrl.set(url, { url, uses: [] });
        byUrl.get(url).uses.push({
          categoryId,
          categoryName: data?.name || categoryId,
          questionIndex,
          prompt: String(question.promptTemplate || question.prompt || ''),
          entryIndex,
          answer: correctAnswer(entry),
        });
      });
    });
  }
  return [...byUrl.values()];
}

async function download(url, fetchImpl) {
  const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) return { error: `HTTP ${response.status}` };
  const length = Number(response.headers.get('content-length') || 0);
  if (length > MAX_DOWNLOAD_BYTES) return { error: 'too big' };
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_DOWNLOAD_BYTES) return { error: 'too big' };
  const kind = sniffImage(buffer);
  if (!kind) return { error: 'not a picture' };
  const asked = (new URL(url).pathname.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase().replace('jpeg', 'jpg');
  // A removed ImgBB picture comes back as their placeholder, which is never the kind of file the link names.
  if (asked && asked !== kind) return { error: `got a ${kind.toUpperCase()} instead of a ${asked.toUpperCase()} (removed by the host)` };
  return { buffer, kind };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * Download each picture and keep the ones that still load. A file that several different
 * links all return is the host's "removed" placeholder, so those count as broken.
 * Returns { saved: Map(url -> file), broken: [{ url, reason, uses }] }.
 */
export async function copyRescueImages(images, { fetchImpl = globalThis.fetch, onProgress } = {}) {
  let done = 0;
  const results = await mapLimit(images, 4, async (image) => {
    let result;
    try {
      result = await download(image.url, fetchImpl);
    } catch (error) {
      result = { error: error?.name === 'TimeoutError' ? 'timed out' : (error?.message || 'download failed') };
    }
    done += 1;
    onProgress?.(done, images.length);
    return result;
  });

  const hashCount = new Map();
  const hashes = results.map((result) => {
    if (!result.buffer) return null;
    const hash = crypto.createHash('sha256').update(result.buffer).digest('hex');
    hashCount.set(hash, (hashCount.get(hash) || 0) + 1);
    return hash;
  });

  const saved = new Map();
  const broken = [];
  for (let i = 0; i < images.length; i += 1) {
    const image = images[i];
    const result = results[i];
    if (!result.buffer) {
      broken.push({ url: image.url, reason: result.error, uses: image.uses });
    } else if (hashCount.get(hashes[i]) > 1) {
      broken.push({ url: image.url, reason: 'same picture as other links (the host\'s "removed" placeholder)', uses: image.uses });
    } else {
      const name = decodeURIComponent(new URL(image.url).pathname.split('/').pop() || '');
      const { file } = await saveQuizMedia(result.buffer, name);
      saved.set(image.url, file);
    }
  }
  return { saved, broken };
}

/** Swap rescued links for our own in one category. Returns the new data and how many entries changed. */
export function swapImageUrls(data, urlMap) {
  let changed = 0;
  const questions = (data?.questions || []).map((question) => {
    if (!Array.isArray(question?.entries)) return question;
    let touched = false;
    const entries = question.entries.map((entry) => {
      const url = imageUrlOf(entry);
      if (!url || !urlMap.has(url)) return entry;
      touched = true;
      changed += 1;
      return withImageUrl(entry, urlMap.get(url));
    });
    return touched ? { ...question, entries } : question;
  });
  return { data: { ...data, questions }, changed };
}

// ---------------------------------------------------------------------------
// Source pictures for the quiz cropper. The browser can only cut up a picture from
// another site if that site allows it, so the cropper asks us to fetch it instead.

/** Big enough for a full-size stand or a phone screenshot. */
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_REDIRECTS = 3;

/** Addresses on our own machine or network. The fetcher refuses these so a link can't reach inside. */
const PRIVATE = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
]) PRIVATE.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE.addSubnet(address, prefix, 'ipv6');

export function isPrivateAddress(address) {
  const value = String(address || '').replace(/^\[|\]$/g, '');
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return PRIVATE.check(mapped[1], 'ipv4');
  const kind = net.isIP(value);
  if (!kind) return true;
  return PRIVATE.check(value, kind === 4 ? 'ipv4' : 'ipv6');
}

function sourceError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function assertPublicHost(url, lookup) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addresses.length) throw sourceError(400, `Couldn't find ${host}. Check the link.`);
  if (addresses.some((entry) => isPrivateAddress(entry.address))) throw sourceError(400, 'That link points inside a private network.');
}

/**
 * Get the bytes of a picture for the cropper. Links to our own quiz pictures are read
 * from disk; anything else is downloaded from a public web address.
 * Returns { buffer, kind }.
 */
export async function fetchSourceImage(link, { fetchImpl = globalThis.fetch, lookup = dns.lookup } = {}) {
  let url;
  try {
    url = new URL(String(link || '').trim());
  } catch {
    throw sourceError(400, 'That is not a link.');
  }
  if (!/^https?:$/.test(url.protocol)) throw sourceError(400, 'Use an http or https link.');

  if (isOwnMediaUrl(url.href)) {
    const file = decodeURIComponent(url.pathname.slice(MEDIA_ROUTE.length + 1));
    if (isMediaFileName(file)) {
      const buffer = await fs.readFile(path.join(MEDIA_DIR, file)).catch(() => null);
      if (buffer) return { buffer, kind: sniffImage(buffer) };
    }
  }

  for (let hop = 0; ; hop += 1) {
    await assertPublicHost(url, lookup);
    let response;
    try {
      response = await fetchImpl(url.href, { redirect: 'manual', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    } catch (error) {
      throw sourceError(502, error?.name === 'TimeoutError' ? 'That site took too long to answer.' : 'Couldn\'t reach that site.');
    }
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      if (hop >= MAX_REDIRECTS) throw sourceError(502, 'That link redirects too many times.');
      url = new URL(location, url);
      if (!/^https?:$/.test(url.protocol)) throw sourceError(400, 'That link redirects somewhere that is not a web page.');
      continue;
    }
    if (!response.ok) throw sourceError(502, `That site answered HTTP ${response.status}.`);
    if (Number(response.headers.get('content-length') || 0) > MAX_SOURCE_BYTES) throw sourceError(413, 'That picture is over 16 MB.');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_SOURCE_BYTES) throw sourceError(413, 'That picture is over 16 MB.');
    const kind = sniffImage(buffer);
    if (!kind) throw sourceError(400, 'That link is not a GIF, PNG, JPEG, or WebP picture.');
    return { buffer, kind };
  }
}
