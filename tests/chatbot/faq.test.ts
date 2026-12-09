import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCanned, expandCanned, listCanned } from '@/modules/chatbot/canned';
import {
  createFaq,
  faqVariants,
  listFaqs,
  matchFaq,
  normalizeQuestion,
  testFaq,
  updateFaq,
} from '@/modules/chatbot/faq';
import { createTestDb } from '../helpers/db';

const CORE_DIR = join(import.meta.dirname, '../../drizzle/core');
const CHATBOT_DIR = join(import.meta.dirname, '../../drizzle/chatbot');
const TS = new Date('2026-12-10T00:00:00.000Z');

function fixture() {
  return createTestDb({
    roots: [
      { module: 'core', dir: CORE_DIR },
      { module: 'chatbot', dir: CHATBOT_DIR },
    ],
  });
}

test('slang and punctuation normalize before matching', () => {
  assert.equal(normalizeQuestion('Jam buka, gimana?'), 'jam buka bagaimana');
  assert.equal(normalizeQuestion('Harganya brp ya?'), 'harganya berapa');
  assert.equal(normalizeQuestion('  '), '');
});

test('an exact pattern or variant beats a fuzzy candidate', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const fuzzy = createFaq(
      sqlite,
      { questionPattern: 'kapan toko buka', answerText: 'Toko buka setiap hari', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(fuzzy.ok, true);
    const exact = createFaq(
      sqlite,
      {
        questionPattern: 'jam kerja',
        answerText: 'Jam kerja 09.00 sampai 17.00',
        variants: ['jam buka', 'buka jam berapa'],
        actorUserId: 'owner-1',
      },
      TS,
    );
    assert.equal(exact.ok, true, exact.ok ? '' : exact.message);
    if (!exact.ok) return;
    assert.deepEqual(faqVariants(sqlite, exact.data.faq.id), ['buka jam berapa', 'jam buka']);

    const match = matchFaq(sqlite, 'Jam buka?');
    assert.ok(match);
    assert.equal(match?.faq.id, exact.data.faq.id);
    assert.equal(match?.exact, true);
    assert.equal(match?.score, 1);
    assert.equal(match?.matchedPattern, 'jam buka');
  } finally {
    cleanup();
  }
});

test('a fuzzy match above the threshold wins and a weak one does not', () => {
  const { sqlite, cleanup } = fixture();
  try {
    createFaq(
      sqlite,
      { questionPattern: 'jam buka toko', answerText: 'Buka 09.00', actorUserId: 'owner-1' },
      TS,
    );
    const match = matchFaq(sqlite, 'jam operasional toko');
    assert.ok(match);
    assert.equal(match?.exact, false);
    assert.ok((match?.score ?? 0) >= 0.6);
    assert.equal(match?.faq.answer_text, 'Buka 09.00');

    assert.equal(matchFaq(sqlite, 'apakah kirim ke luar kota'), null);
    assert.equal(matchFaq(sqlite, '   '), null);
    assert.equal(matchFaq(sqlite, 'toko'), null);
  } finally {
    cleanup();
  }
});

test('an inactive FAQ is skipped and the admin test reports the match', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const created = createFaq(
      sqlite,
      { questionPattern: 'alamat toko', answerText: 'Jl. Merdeka 1', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;

    const before = testFaq(sqlite, 'alamat toko');
    assert.deepEqual(
      [before.matched, before.answer, before.exact],
      [true, 'Jl. Merdeka 1', true],
    );

    const off = updateFaq(
      sqlite,
      { faqId: created.data.faq.id, active: false, reason: 'sedang berubah', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(off.ok, true, off.ok ? '' : off.message);
    assert.equal(matchFaq(sqlite, 'alamat toko'), null);
    assert.equal(testFaq(sqlite, 'alamat toko').matched, false);
    assert.equal(listFaqs(sqlite, { activeOnly: true }).length, 0);
    assert.equal(listFaqs(sqlite).length, 1);

    const noReason = updateFaq(
      sqlite,
      { faqId: created.data.faq.id, active: true, reason: '  ', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(noReason.ok, false);
  } finally {
    cleanup();
  }
});

test('a canned shortcut expands and rejects duplicates', () => {
  const { sqlite, cleanup } = fixture();
  try {
    const created = createCanned(
      sqlite,
      { shortcut: '/jam', body: 'Kami buka 09.00 sampai 17.00.', tags: 'Buka, Jam', actorUserId: 'owner-1' },
      TS,
    );
    assert.equal(created.ok, true, created.ok ? '' : created.message);
    if (!created.ok) return;
    assert.equal(created.data.canned.shortcut, 'jam');
    assert.equal(created.data.canned.tags, 'buka,jam');

    const expanded = expandCanned(sqlite, 'JAM');
    assert.equal(expanded.ok, true);
    if (expanded.ok) {
      assert.equal(expanded.data.body, 'Kami buka 09.00 sampai 17.00.');
      assert.equal(expanded.data.shortcut, 'jam');
    }
    assert.equal(expandCanned(sqlite, 'nope').ok, false);
    assert.equal(listCanned(sqlite).length, 1);

    const duplicate = createCanned(sqlite, { shortcut: 'jam', body: 'Lain', actorUserId: 'owner-1' }, TS);
    assert.equal(duplicate.ok, false);
    const blank = createCanned(sqlite, { shortcut: '  ', body: 'x', actorUserId: 'owner-1' }, TS);
    assert.equal(blank.ok, false);
    const bad = createCanned(sqlite, { shortcut: 'jam buka', body: 'x', actorUserId: 'owner-1' }, TS);
    assert.equal(bad.ok, false);
  } finally {
    cleanup();
  }
});
