import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const SUBJECT = 'Maruzensky (Nijinsky x Shill) | Sakura Sedan (Sedan x Swanswood Grove)';

let t;
let pedigree;
let storage;
let service;
before(async () => {
  t = await startTestServer();
  pedigree = await import('../scripts/quizPedigree.js');
  storage = await import('../scripts/quizStorage.js');
  service = await import('../scripts/quizService.js');
});
after(async () => { await t.close(); });

// The pedigree question was approved from Test into Keiba.
const pedigreeQuestions = () => storage.loadQuizCategory('keiba').questions.filter((q) => q.pedigree);

describe('pedigree subject', () => {
  test('reads sire and dam with their parents, and writes it back the same way', () => {
    const p = pedigree.parsePedigree(SUBJECT);
    assert.equal(p.sire.name, 'Maruzensky');
    assert.equal(p.sire.sire.name, 'Nijinsky');
    assert.equal(p.sire.dam.name, 'Shill');
    assert.equal(p.dam.name, 'Sakura Sedan');
    assert.equal(p.dam.dam.name, 'Swanswood Grove');
    assert.equal(pedigree.formatPedigree(p), SUBJECT);
  });

  test('names with dots and apostrophes are fine; a malformed subject is refused', () => {
    const p = pedigree.parsePedigree("Crafty Prospector (Mr. Prospector x Real Crafty Lady) | Chancey Squaw (Chief's Crown x Allicance)");
    assert.equal(p.sire.sire.name, 'Mr. Prospector');
    assert.equal(p.dam.sire.name, "Chief's Crown");
    assert.equal(pedigree.parsePedigree('Maruzensky | Sakura Sedan'), null);
    assert.equal(pedigree.parsePedigree('Maruzensky (Nijinsky x Shill)'), null);
    assert.equal(pedigree.parsePedigree(''), null);
  });

  test('the text version lists both sides', () => {
    const text = pedigree.pedigreeText(pedigree.parsePedigree(SUBJECT));
    assert.match(text, /Sire:\*\* Maruzensky/);
    assert.match(text, /Nijinsky x Shill/);
    assert.match(text, /Dam:\*\* Sakura Sedan/);
  });
});

describe('pedigree questions in the Keiba category', () => {
  test('every entry loads as a pedigree question that hides the uma', () => {
    const questions = pedigreeQuestions();
    assert.ok(questions.length >= 140, `only ${questions.length} pedigree questions`);
    for (const q of questions) {
      assert.equal(q.prompt, 'Whose pedigree is this?');
      assert.ok(q.pedigree.sire.name && q.pedigree.dam.dam.name, q.id);
      assert.ok(service.isImageQuestion(q));
    }
  });

  test('answers are unique, never an ancestor, and never a full sister with the same pedigree', () => {
    const questions = pedigreeQuestions();
    const pedigreeOf = new Map(questions.map((q) => [q.answers[0], pedigree.formatPedigree(q.pedigree)]));
    for (const q of questions) {
      const [correct, ...wrong] = q.answers;
      assert.equal(new Set(q.answers).size, q.answers.length, `${correct} has a repeated answer`);
      assert.ok(wrong.length >= 3, `${correct} needs 3 wrong answers`);
      const ancestors = new Set(pedigree.pedigreeNames(q.pedigree));
      for (const name of wrong) {
        assert.ok(!ancestors.has(name), `${name} is an ancestor of ${correct}`);
        assert.notEqual(pedigreeOf.get(name), pedigreeOf.get(correct), `${name} shares ${correct}'s pedigree`);
      }
    }
  });

  test('a question only carries portraits for its own ancestors', () => {
    const q = pedigreeQuestions().find((item) => item.answers[0] === 'Sakura Chiyono O');
    assert.deepEqual(q.portraits, { Maruzensky: '1004' });
  });
});

describe('pedigree question message', () => {
  const quizState = (allowPicture) => ({
    guildId: 'g1',
    allowPicture,
    roundSeconds: 10,
    round: { number: 1, shuffledAnswers: ['A', 'B', 'C', 'D'], endsAt: Date.now() + 15_000 },
  });

  test('sends the family tree as a PNG; unknown portraits fall back to horse icons', async () => {
    const q = pedigreeQuestions().find((item) => item.answers[0] === 'Sakura Chiyono O');
    const quiz = quizState(true);
    const media = await service.buildQuestionMediaFiles(q, quiz);
    assert.equal(media.files.length, 1);
    assert.equal(media.files[0].filename, 'pedigree.png');
    assert.deepEqual(media.files[0].buffer.subarray(0, 4), PNG_MAGIC);
    const payload = service.assembleQuestionPayload(q, quiz, media);
    assert.equal(payload.embeds[0].image.url, 'attachment://pedigree.png');
    assert.doesNotMatch(JSON.stringify(payload.embeds), /Sakura Chiyono O/);
  });

  test('with pictures off the tree is written in the question instead', async () => {
    const q = pedigreeQuestions().find((item) => item.answers[0] === 'Sakura Chiyono O');
    const quiz = quizState(false);
    const media = await service.buildQuestionMediaFiles(q, quiz);
    assert.equal(media.files.length, 0);
    const payload = service.assembleQuestionPayload(q, quiz, media);
    assert.equal(payload.embeds[0].image, undefined);
    assert.match(payload.embeds[0].description, /Whose pedigree is this\?/);
    assert.match(payload.embeds[0].description, /Sakura Sedan/);
    assert.match(payload.embeds[0].description, /Ends <t:/);
  });

  test('the image draws given portraits', () => {
    const svg = pedigree.buildPedigreeSvg(pedigree.parsePedigree(SUBJECT), { icons: { Maruzensky: 'data:image/png;base64,AAAA' } });
    assert.equal((svg.match(/<image /g) || []).length, 1);
    assert.match(svg, /Swanswood Grove/);
    assert.doesNotMatch(svg, /Sakura Chiyono/);
  });
});
