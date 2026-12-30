import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { create_d1 } from './helpers/d1.mjs';

const root = process.cwd();
const learner = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
let db, raw, handle;

before(async () => {
  db = create_d1(root);
  raw = db.raw;
  ({ handle } = await import('../src/app.ts'));
});
after(() => db?.raw?.close());

const request = (path, options = {}) => handle(new Request(`https://examlab.test${path}`, options), { DB: db });
const post = (path, body) => request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const del = (path) => request(path, { method: 'DELETE' });

test('bookmarks save notes per learner and expose the question review data', async () => {
  const question = raw.prepare("select * from questions where id = 'sat-math-1'").get();
  const created = await post('/api/bookmarks', { learner, questionId: question.id, note: 'Watch the sign flip' });
  assert.ok([200, 201].includes(created.status));
  const saved = await created.json();
  assert.equal(saved.bookmark.questionId, question.id);
  assert.equal(saved.bookmark.note, 'Watch the sign flip');

  const listed = await (await request(`/api/bookmarks?learner=${learner}`)).json();
  assert.equal(listed.bookmarks.length, 1);
  assert.equal(listed.bookmarks[0].prompt, question.prompt);
  assert.equal(listed.bookmarks[0].answer, question.answer);
  assert.equal(listed.bookmarks[0].explanation, question.explanation);
  assert.equal(listed.bookmarks[0].topic, question.topic);
  assert.equal(listed.bookmarks[0].examId, question.exam_id);

  const upserted = await (await post('/api/bookmarks', { learner, questionId: question.id, note: 'Updated note' })).json();
  assert.equal(upserted.bookmark.note, 'Updated note');
  assert.equal((await (await request(`/api/bookmarks?learner=${learner}`)).json()).bookmarks.length, 1);
  assert.equal((await (await request(`/api/bookmarks?learner=${other}`)).json()).bookmarks.length, 0);

  assert.equal((await post('/api/bookmarks', { learner, questionId: 'missing-question' })).status, 404);
  assert.equal((await post('/api/bookmarks', { learner: 'bad', questionId: question.id })).status, 400);
  assert.equal((await post('/api/bookmarks', { learner, questionId: question.id, note: 'x'.repeat(1001) })).status, 400);
  assert.equal((await del(`/api/bookmarks/${question.id}?learner=${other}`)).status, 200);
  assert.equal((await (await request(`/api/bookmarks?learner=${learner}`)).json()).bookmarks.length, 1);
  assert.equal((await del(`/api/bookmarks/${question.id}?learner=${learner}`)).status, 200);
  assert.equal((await (await request(`/api/bookmarks?learner=${learner}`)).json()).bookmarks.length, 0);
  const options = await request('/api/bookmarks', { method: 'OPTIONS' });
  assert.match(options.headers.get('access-control-allow-methods'), /DELETE/);
});

test('flagging a question starts a review-mode session from bookmarks only', async () => {
  assert.equal((await post('/api/attempts', { learner: other, mode: 'review' })).status, 409);
  const question = raw.prepare('select * from questions limit 1').get();
  await post('/api/bookmarks', { learner: other, questionId: question.id });
  const started = await post('/api/attempts', { learner: other, mode: 'review', count: 5 });
  assert.equal(started.status, 201);
  const body = await started.json();
  assert.equal(body.attempt.mode, 'review');
  assert.equal(body.attempt.examId, 'review');
  assert.equal(body.attempt.questions.length, 1);
  assert.equal(body.attempt.questions[0].id, question.id);
  assert.equal('answer' in body.attempt.questions[0], false);
  assert.equal((await post('/api/attempts', { learner: other, mode: 'review', count: 0 })).status, 400);
  assert.equal((await post('/api/attempts', { learner: other, examId: 'sat-math', mode: 'flashcards' })).status, 400);
});

test('submitted attempts can be reopened later by their owner', async () => {
  const started = await (await post('/api/attempts', { learner, examId: 'sat-math', count: 2 })).json();
  const attempt_id = started.attempt.id;
  const early = await request(`/api/attempts/${attempt_id}?learner=${learner}`);
  assert.equal(early.status, 409);

  const answers = started.attempt.questions.map((question, index) => ({ questionId: question.id, chosen: index }));
  const submitted = await (await post(`/api/attempts/${attempt_id}/submit`, { learner, answers })).json();
  const reopened = await request(`/api/attempts/${attempt_id}?learner=${learner}`);
  assert.equal(reopened.status, 200);
  const body = await reopened.json();
  assert.equal(body.attempt.id, attempt_id);
  assert.equal(body.attempt.score, submitted.attempt.score);
  assert.equal(body.results.length, 2);
  assert.deepEqual(body.results.map(item => item.questionId), submitted.results.map(item => item.questionId));
  assert.equal(body.results[0].answer, submitted.results[0].answer);
  assert.equal(body.results[0].explanation, submitted.results[0].explanation);
  assert.equal((await request(`/api/attempts/${attempt_id}?learner=${other}`)).status, 404);
  assert.equal((await request(`/api/attempts/${attempt_id}?learner=bad`)).status, 400);
});

test('daily goal settings drive the progress activity summary', async () => {
  const initial = await (await request(`/api/settings?learner=${learner}`)).json();
  assert.equal(initial.settings.dailyGoal, 10);
  assert.equal((await post('/api/settings', { learner, dailyGoal: 25 })).status, 200);
  assert.equal((await post('/api/settings', { learner, dailyGoal: 0 })).status, 400);
  assert.equal((await post('/api/settings', { learner, dailyGoal: 501 })).status, 400);
  assert.equal((await request('/api/settings?learner=bad')).status, 400);
  const updated = await (await request(`/api/settings?learner=${learner}`)).json();
  assert.equal(updated.settings.dailyGoal, 25);

  const progress = await (await request(`/api/progress?learner=${learner}`)).json();
  assert.equal(progress.dailyGoal, 25);
  assert.equal(progress.activity.goal, 25);
  assert.ok(progress.activity.today >= 2);
  assert.ok(progress.activity.streak >= 1);
  assert.ok(progress.activity.bestStreak >= 1);
  assert.equal(progress.activity.days.length, 14);
  assert.equal(progress.activity.days.at(-1).count, progress.activity.today);
  assert.match(raw.prepare("select text from learner_facts where learner = ? and kind = 'attempt' order by id desc limit 1").get(learner).text, /SAT Math/i);
});

test('PWA shell, offline cache, sync tools and form fixes are wired in the static app', () => {
  const html = readFileSync(join(root, 'public', 'index.html'), 'utf8');
  const app = readFileSync(join(root, 'public', 'app.js'), 'utf8');
  const css = readFileSync(join(root, 'public', 'styles.css'), 'utf8');
  assert.match(html, /rel="manifest"\s+href="\/manifest\.webmanifest"/);
  assert.match(html, /name="theme-color"/);
  assert.match(html, /rel="apple-touch-icon"/);
  assert.match(html, /id="installBtn"/);
  for (const file of ['manifest.webmanifest', 'sw.js', 'icon-192.png', 'icon-512.png']) {
    const path = join(root, 'public', file);
    assert.ok(existsSync(path), `${file} should exist`);
    assert.ok(statSync(path).size > 100, `${file} should not be empty`);
  }
  const manifest = JSON.parse(readFileSync(join(root, 'public', 'manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.icons.some(icon => icon.sizes === '192x192'));
  const sw = readFileSync(join(root, 'public', 'sw.js'), 'utf8');
  assert.match(sw, /caches\.open/);
  assert.match(sw, /\/api\/exams/);
  assert.match(app, /serviceWorker\.register\('\/sw\.js'\)/);
  assert.match(app, /beforeinstallprompt/);
  for (const needle of ['/api/bookmarks', '/api/settings', '/api/attempts/', '#/review', 'examlab-backup', 'render_grid', 'keydown']) {
    assert.ok(app.includes(needle), `app.js should include ${needle}`);
  }
  assert.doesNotMatch(app, /examSearch'\)\?\.addEventListener\('input',[^\n]*draw\(\)\)/);
  assert.match(css, /safe-area-inset/);
});
