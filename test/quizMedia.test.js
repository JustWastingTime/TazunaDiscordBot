// Quiz pictures hosted on Tazuna's server: upload, serving, and the ImgBB rescue.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNER_ID, USER_ID, sessionCookie, startTestServer } from './helpers.js';

let t;
let media;
before(async () => {
  t = await startTestServer();
  media = await import('../scripts/quizMedia.js');
});
after(async () => { await t.close(); });

const owner = { cookie: sessionCookie({ discordId: OWNER_ID, username: 'owner' }) };
const member = { cookie: sessionCookie({ discordId: USER_ID, username: 'member' }) };

/** A tiny but real GIF / PNG (only the header matters to the sniffer). */
function gif(tag = 'a') {
  return Buffer.concat([Buffer.from('GIF89a'), Buffer.from([1, 0, 1, 0, 0, 0, 0]), Buffer.from(tag)]);
}
function png(tag = 'a') {
  return Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.from('0000IHDR'), Buffer.from(tag)]);
}

function upload(body, { headers = owner, type = 'image/gif', name = 'ines.gif' } = {}) {
  return t.request(`/api/admin/quiz/media?name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { ...headers, 'content-type': type, 'x-tazuna-admin': '1' },
    body,
  });
}

describe('sniffImage', () => {
  test('reads the kind from the bytes', () => {
    assert.equal(media.sniffImage(gif()), 'gif');
    assert.equal(media.sniffImage(png()), 'png');
    assert.equal(media.sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'jpg');
    assert.equal(media.sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'webp');
    assert.equal(media.sniffImage(Buffer.from('<html>not a picture</html>')), null);
  });
});

describe('POST /api/admin/quiz/media', () => {
  test('needs a signed-in quiz editor', async () => {
    assert.equal((await upload(gif(), { headers: {} })).status, 401);
    assert.equal((await upload(gif(), { headers: member })).status, 403);
  });

  test('saves the picture and serves it from our own server, cached for good', async () => {
    const res = await upload(gif('ines'));
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.match(body.file, /^ines-[0-9a-f]{12}\.gif$/);
    assert.equal(body.url, `${t.baseUrl}/assets/quiz-media/${body.file}`);

    const served = await t.request(`/assets/quiz-media/${body.file}`);
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/gif');
    assert.match(served.headers.get('cache-control'), /immutable/);
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), gif('ines'));

    // Same bytes, same file.
    const again = await (await upload(gif('ines'), { name: 'other name.gif' })).json();
    assert.notEqual(again.file, body.file);
    assert.equal(again.file.split('-').pop(), body.file.split('-').pop());
  });

  test('refuses files that are not pictures, whatever their type says', async () => {
    const res = await upload(Buffer.from('<script>alert(1)</script>'));
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /not a GIF/);
  });

  test('refuses pictures over the size limit with a clear message', async () => {
    const big = Buffer.concat([gif(), Buffer.alloc(media.MAX_UPLOAD_BYTES + 1)]);
    const res = await upload(big);
    assert.equal(res.status, 413);
    assert.match((await res.json()).error, /over 8 MB/);
  });

  test('missing files 404 instead of falling into the dashboard page', async () => {
    assert.equal((await t.request('/assets/quiz-media/nope-000000000000.gif')).status, 404);
  });
});

describe('ImgBB rescue', () => {
  const categories = {
    umaguesser: {
      name: 'Umaguesser',
      questions: [
        { promptTemplate: 'Whose winning pose is this?', entries: [
          ['https://i.ibb.co.com/AAA/ines.gif', ['Ines Fujin', '$uma']],
          ['https://i.ibb.co.com/BBB/mambo.gif', ['Matikanetannhauser', '$uma']],
          ['https://cdn.example.com/stand.png', ['Special Week', '$uma']],
        ] },
      ],
    },
    testquestions: {
      name: 'Test',
      questions: [
        { promptTemplate: 'Whose winning pose is this?', entries: [
          ['https://i.ibb.co.com/BBB/mambo.gif', ['Matikanetannhauser', '$uma']],
          ['https://i.ibb.co/CCC/goldship.gif', ['Gold Ship', '$uma']],
          ['https://i.ibb.co.com/DDD/hishiama.gif', ['Hishi Amazon', '$uma']],
          ['https://i.ibb.co.com/EEE/teio.gif', ['Tokai Teio', '$uma']],
          ['https://i.ibb.co.com/FFF/oguri.gif', ['Oguri Cap', '$uma']],
        ] },
      ],
    },
  };

  test('finds each ImgBB link once, with every place it is used', () => {
    const found = media.findRescueImages(categories);
    assert.deepEqual(found.map((image) => image.url), [
      'https://i.ibb.co.com/AAA/ines.gif',
      'https://i.ibb.co.com/BBB/mambo.gif',
      'https://i.ibb.co/CCC/goldship.gif',
      'https://i.ibb.co.com/DDD/hishiama.gif',
      'https://i.ibb.co.com/EEE/teio.gif',
      'https://i.ibb.co.com/FFF/oguri.gif',
    ]);
    const mambo = found[1];
    assert.deepEqual(mambo.uses.map((use) => [use.categoryId, use.questionIndex, use.entryIndex, use.answer]), [
      ['umaguesser', 0, 1, 'Matikanetannhauser'],
      ['testquestions', 0, 0, 'Matikanetannhauser'],
    ]);
  });

  test('keeps pictures that load, flags removed ones, and swaps links', async () => {
    const placeholder = gif('removed');
    const responses = {
      'https://i.ibb.co.com/AAA/ines.gif': () => new Response(png('placeholder')), // wrong kind: removed
      'https://i.ibb.co.com/BBB/mambo.gif': () => new Response(gif('mambo')),
      'https://i.ibb.co/CCC/goldship.gif': () => new Response('gone', { status: 404 }),
      'https://i.ibb.co.com/DDD/hishiama.gif': () => new Response(placeholder), // same bytes as teio: placeholder
      'https://i.ibb.co.com/EEE/teio.gif': () => new Response(placeholder),
      'https://i.ibb.co.com/FFF/oguri.gif': () => { throw Object.assign(new Error('slow'), { name: 'TimeoutError' }); },
    };
    const fetchImpl = async (url) => responses[url]();
    const { saved, broken } = await media.copyRescueImages(media.findRescueImages(categories), { fetchImpl });

    assert.deepEqual([...saved.keys()], ['https://i.ibb.co.com/BBB/mambo.gif']);
    assert.match(saved.get('https://i.ibb.co.com/BBB/mambo.gif'), /^mambo-[0-9a-f]{12}\.gif$/);
    assert.deepEqual(Object.fromEntries(broken.map((b) => [b.uses[0].answer, b.reason.split(' ')[0]])), {
      'Ines Fujin': 'got',
      'Gold Ship': 'HTTP',
      'Hishi Amazon': 'same',
      'Tokai Teio': 'same',
      'Oguri Cap': 'timed',
    });

    const urlMap = new Map([['https://i.ibb.co.com/BBB/mambo.gif', 'https://bot.example.com/assets/quiz-media/mambo.gif']]);
    const { data, changed } = media.swapImageUrls(categories.umaguesser, urlMap);
    assert.equal(changed, 1);
    assert.equal(data.questions[0].entries[1][0], 'https://bot.example.com/assets/quiz-media/mambo.gif');
    assert.deepEqual(data.questions[0].entries[1][1], ['Matikanetannhauser', '$uma']);
    assert.equal(data.questions[0].entries[0][0], 'https://i.ibb.co.com/AAA/ines.gif');
    assert.equal(categories.umaguesser.questions[0].entries[1][0], 'https://i.ibb.co.com/BBB/mambo.gif', 'input left untouched');
  });

  test('owner-only check runs in the background and reports broken links without changing files', async () => {
    const start = (headers, apply = false) => t.request('/api/admin/quiz/media/rescue', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', 'x-tazuna-admin': '1' },
      body: JSON.stringify({ apply }),
    });
    assert.equal((await start(member)).status, 403);
    const started = await start(owner);
    assert.equal(started.status, 202);
    assert.equal((await started.json()).state, 'running');

    let view;
    for (let i = 0; i < 200; i += 1) {
      view = await (await t.request('/api/admin/quiz/media/rescue', { headers: owner })).json();
      if (view.state !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(view.state, 'done');
    // Tests have no network, so every ImgBB picture in the real quiz files shows as broken.
    assert.ok(view.result.found > 40, `found ${view.result.found}`);
    assert.equal(view.result.broken.length, view.result.found);
    assert.equal(view.result.working.length, 0);
    assert.deepEqual(view.result.moved, []);
  });
});

describe('cropper source pictures', () => {
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

  test('knows which addresses are private', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', 'nonsense']) {
      assert.equal(media.isPrivateAddress(ip), true, ip);
    }
    for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700::1111']) assert.equal(media.isPrivateAddress(ip), false, ip);
  });

  test('downloads a public picture, following a redirect', async () => {
    const seen = [];
    const fetchImpl = async (url) => {
      seen.push(url);
      if (url === 'https://cdn.example.com/a.png') return new Response(null, { status: 302, headers: { location: '/b.png' } });
      return new Response(png('stand'), { status: 200 });
    };
    const { buffer, kind } = await media.fetchSourceImage('https://cdn.example.com/a.png', { fetchImpl, lookup: publicLookup });
    assert.equal(kind, 'png');
    assert.deepEqual(buffer, png('stand'));
    assert.deepEqual(seen, ['https://cdn.example.com/a.png', 'https://cdn.example.com/b.png']);
  });

  test('refuses private addresses, also behind a redirect or a DNS name', async () => {
    const never = async () => { throw new Error('should not fetch'); };
    await assert.rejects(media.fetchSourceImage('http://127.0.0.1:3000/x.png', { fetchImpl: never }), /private network/);
    await assert.rejects(media.fetchSourceImage('http://[::1]/x.png', { fetchImpl: never }), /private network/);
    await assert.rejects(media.fetchSourceImage('http://inside.example/x.png', { fetchImpl: never, lookup: async () => [{ address: '10.0.0.5', family: 4 }] }), /private network/);
    const redirectInside = async () => new Response(null, { status: 301, headers: { location: 'http://169.254.169.254/latest' } });
    await assert.rejects(media.fetchSourceImage('https://cdn.example.com/a.png', { fetchImpl: redirectInside, lookup: publicLookup }), /private network/);
    await assert.rejects(media.fetchSourceImage('file:///etc/passwd'), /http or https/);
  });

  test('refuses things that are not pictures', async () => {
    const html = async () => new Response('<html>hi</html>', { status: 200 });
    await assert.rejects(media.fetchSourceImage('https://cdn.example.com/a.png', { fetchImpl: html, lookup: publicLookup }), /not a GIF, PNG/);
    const gone = async () => new Response('', { status: 404 });
    await assert.rejects(media.fetchSourceImage('https://cdn.example.com/a.png', { fetchImpl: gone, lookup: publicLookup }), /HTTP 404/);
  });

  test('GET /media/source needs quiz access and reads our own pictures from disk', async () => {
    const saved = await (await upload(png('own'), { type: 'image/png', name: 'own.png' })).json();
    const source = (url, headers = owner) => t.request(`/api/admin/quiz/media/source?url=${encodeURIComponent(url)}`, { headers });
    assert.equal((await source(saved.url, {})).status, 401);
    assert.equal((await source(saved.url, member)).status, 403);
    // Any host: the file name is what counts, and it is read locally (tests have no network).
    const res = await source(`https://tazuna.example${new URL(saved.url).pathname}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), png('own'));
    const inside = await source('http://127.0.0.1:1/x.png');
    assert.equal(inside.status, 400);
    assert.match((await inside.json()).error, /private network/);
  });
});
