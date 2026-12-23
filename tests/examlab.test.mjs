import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { create_d1 } from './helpers/d1.mjs';

const root = process.cwd();
const learner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
let db, raw, handle;

before(async () => {
  db = create_d1(root);
  raw = db.raw;
  ({ handle } = await import('../src/app.ts'));
});
after(() => db?.raw?.close());

const json = (response) => response.json();
const post = (path, body, headers = {}) => handle(new Request(`https://examlab.test${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body)
}), { DB: db });

test('health reports the seeded exam and question bank', async () => {
  const response = await handle(new Request('https://examlab.test/api/health'), { DB: db });
  assert.equal(response.status, 200);
  const body = await json(response);
  assert.equal(body.ok, true);
  assert.ok(body.exams >= 16);
  assert.ok(body.questions >= 80);
});

test('catalog lists exams with question counts and category filters', async () => {
  const response = await handle(new Request('https://examlab.test/api/exams'), { DB: db });
  assert.equal(response.status, 200);
  const body = await json(response);
  assert.ok(body.exams.length >= 16);
  const sat = body.exams.find(exam => exam.id === 'sat-math');
  assert.equal(sat.questionCount, 5);
  assert.ok(body.categories.includes('Engineering'));
  const filtered = await json(await handle(new Request('https://examlab.test/api/exams?category=Medical'), { DB: db }));
  assert.ok(filtered.exams.length >= 2);
  assert.ok(filtered.exams.every(exam => exam.category === 'Medical'));
});

test('exam detail exposes questions without leaking answers', async () => {
  const response = await handle(new Request('https://examlab.test/api/exams/sat-math'), { DB: db });
  assert.equal(response.status, 200);
  const body = await json(response);
  assert.equal(body.exam.id, 'sat-math');
  assert.equal(body.questions.length, 5);
  for (const question of body.questions) {
    assert.equal(question.options.length, 4);
    assert.equal('answer' in question, false);
    assert.equal('explanation' in question, false);
  }
  assert.equal((await handle(new Request('https://examlab.test/api/exams/missing-exam'), { DB: db })).status, 404);
});

test('learner id validation rejects malformed identifiers', async () => {
  assert.equal((await handle(new Request('https://examlab.test/api/progress?learner=not-a-uuid'), { DB: db })).status, 400);
  assert.equal((await post('/api/attempts', { learner: 'nope', examId: 'sat-math' })).status, 400);
});

test('starting an attempt returns a hidden-answer question set and rejects bad counts', async () => {
  const response = await post('/api/attempts', { learner, examId: 'sat-math', count: 3 });
  assert.equal(response.status, 201);
  const body = await json(response);
  assert.equal(body.attempt.questions.length, 3);
  assert.equal(body.attempt.examId, 'sat-math');
  for (const question of body.attempt.questions) {
    assert.equal('answer' in question, false);
    assert.equal('explanation' in question, false);
  }
  assert.equal((await post('/api/attempts', { learner, examId: 'sat-math', count: 0 })).status, 400);
  assert.equal((await post('/api/attempts', { learner, examId: 'sat-math', count: 51 })).status, 400);
  assert.equal((await post('/api/attempts', { learner, examId: 'unknown' })).status, 404);
});

test('submitting grades against the preloaded bank and updates mastery', async () => {
  const started = await json(await post('/api/attempts', { learner, examId: 'sat-math', count: 3 }));
  const questions = started.attempt.questions;
  const first = raw.prepare('select answer from questions where id = ?').get(questions[0].id).answer;
  const second_wrong = (raw.prepare('select answer from questions where id = ?').get(questions[1].id).answer + 1) % 4;
  const response = await post(`/api/attempts/${started.attempt.id}/submit`, {
    learner,
    answers: [
      { questionId: questions[0].id, chosen: first },
      { questionId: questions[1].id, chosen: second_wrong }
    ]
  });
  assert.equal(response.status, 200);
  const result = await json(response);
  assert.equal(result.attempt.score, 1);
  assert.equal(result.attempt.total, 3);
  assert.equal(result.results.length, 3);
  assert.equal(result.results[0].correct, true);
  assert.equal(result.results[0].answer, first);
  assert.ok(result.results[0].explanation.length > 0);
  assert.equal(result.results[1].correct, false);
  assert.equal(result.results[1].chosen, second_wrong);
  assert.equal(result.results[2].chosen, null);
  assert.equal((await post(`/api/attempts/${started.attempt.id}/submit`, { learner, answers: [] })).status, 409);
  assert.equal((await post(`/api/attempts/${started.attempt.id}/submit`, { learner: other, answers: [] })).status, 404);

  const progress = await json(await handle(new Request(`https://examlab.test/api/progress?learner=${learner}`), { DB: db }));
  assert.equal(progress.attempts, 1);
  assert.ok(progress.mastery.length >= 1);
  assert.ok(progress.weakTopics.length >= 1);
  const topic_stat = progress.mastery.find(item => item.topic === questions[1].topic);
  assert.ok(topic_stat.total >= 1);
});

test('adaptive mode prioritizes weak topics from the bank', async () => {
  const progress = await json(await handle(new Request(`https://examlab.test/api/progress?learner=${learner}`), { DB: db }));
  const weak = progress.weakTopics[0];
  assert.ok(weak);
  const response = await post('/api/attempts', { learner, examId: weak.examId, mode: 'adaptive', count: 1 });
  assert.equal(response.status, 201);
  const body = await json(response);
  assert.equal(body.attempt.mode, 'adaptive');
  assert.equal(body.attempt.questions[0].topic, weak.topic);
});

test('tutor explains a stored question with a deterministic bank fallback', async () => {
  const question = raw.prepare("select * from questions where id = 'sat-math-1'").get();
  const response = await post('/api/tutor/explain', { learner, questionId: question.id, message: 'Why is 6x + 5 equal to 35?' });
  assert.equal(response.status, 200);
  const body = await json(response);
  assert.equal(body.source, 'bank');
  assert.match(body.reply, /35|6x|3x/);
  assert.equal(body.question.answer, question.answer);
  assert.equal(body.question.explanation, question.explanation);
  assert.ok(Array.isArray(body.memory.facts));
  const history = await json(await handle(new Request(`https://examlab.test/api/tutor/history?learner=${learner}`), { DB: db }));
  assert.ok(history.messages.some(message => message.role === 'user' && message.content.includes('Why is 6x')));
  assert.ok(history.messages.some(message => message.role === 'assistant'));
  assert.equal((await post('/api/tutor/explain', { learner, questionId: 'missing', message: 'help' })).status, 404);
  assert.equal((await post('/api/tutor/explain', { learner, questionId: question.id, message: '' })).status, 400);
});

test('tutor uses an OpenAI-compatible model when configured and falls back on failure', async () => {
  const question = raw.prepare("select * from questions where id = 'sat-math-2'").get();
  const original_fetch = globalThis.fetch;
  let seen;
  try {
    globalThis.fetch = async (url, options) => {
      seen = { url: String(url), body: JSON.parse(options.body), auth: options.headers.authorization };
      return Response.json({ choices: [{ message: { content: 'Model explanation with steps.' } }] });
    };
    const env = { DB: db, AI_API_KEY: 'test-key', AI_BASE_URL: 'https://ai.example/v1', AI_MODEL: 'deepseek-v4.1-flash' };
    const response = await handle(new Request('https://examlab.test/api/tutor/explain', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ learner, questionId: question.id, message: 'Where did I go wrong?' }) }), env);
    assert.equal(response.status, 200);
    const body = await json(response);
    assert.equal(body.source, 'ai');
    assert.equal(body.reply, 'Model explanation with steps.');
    assert.equal(seen.url, 'https://ai.example/v1/chat/completions');
    assert.equal(seen.auth, 'Bearer test-key');
    assert.equal(seen.body.model, 'deepseek-v4.1-flash');
    const system = seen.body.messages[0].content;
    assert.match(system, /do not generate|never generate|question paper/i);
    assert.match(seen.body.messages[1].content, /2x \+ 1/);

    globalThis.fetch = async () => { throw new Error('offline'); };
    const fallback = await handle(new Request('https://examlab.test/api/tutor/explain', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ learner, questionId: question.id, message: 'Explain again' }) }), env);
    assert.equal(fallback.status, 200);
    assert.equal((await json(fallback)).source, 'bank');
  } finally { globalThis.fetch = original_fetch; }
});

test('tutor recalls from a configured LongMemory server and ingests the exchange', async () => {
  const question = raw.prepare("select * from questions where id = 'sat-math-4'").get();
  const original_fetch = globalThis.fetch;
  const calls = [];
  try {
    globalThis.fetch = async (url, options) => {
      calls.push({ url: String(url), body: JSON.parse(options.body), auth: options.headers.authorization });
      if (String(url).endsWith('/v1/recall')) return Response.json({ context: 'Prefers step-by-step worked examples' });
      return Response.json({ ok: true });
    };
    const env = { DB: db, LONGMEMORY_URL: 'https://memory.example', LONGMEMORY_TOKEN: 'memory-token' };
    const response = await handle(new Request('https://examlab.test/api/tutor/explain', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ learner, questionId: question.id, message: 'How do I remember the area formula?' }) }), env);
    assert.equal(response.status, 200);
    const body = await json(response);
    assert.equal(body.source, 'bank');
    assert.match(body.memory.remote, /step-by-step/);
    assert.ok(calls.some(call => call.url === 'https://memory.example/v1/recall'));
    assert.ok(calls.some(call => call.url === 'https://memory.example/v1/ingest'));
    assert.ok(calls.every(call => call.auth === 'Bearer memory-token' || call.body.user_id === learner || call.body.userId === learner));
  } finally { globalThis.fetch = original_fetch; }
});

test('progress includes recommendations for weak areas and the learned facts feed the memory', async () => {
  const progress = await json(await handle(new Request(`https://examlab.test/api/progress?learner=${learner}`), { DB: db }));
  assert.ok(progress.recommendations.length >= 1);
  assert.ok(Array.isArray(progress.recentFacts));
  assert.equal((await handle(new Request(`https://examlab.test/api/attempts?learner=${other}`), { DB: db })).status, 200);
  const attempts = await json(await handle(new Request(`https://examlab.test/api/attempts?learner=${learner}`), { DB: db }));
  assert.ok(attempts.attempts.length >= 1);
});

test('static app shell and Cloudflare config are present', () => {
  for (const name of ['index.html', 'styles.css', 'app.js']) {
    const content = readFileSync(join(root, 'public', name), 'utf8');
    assert.ok(content.length > 200, `${name} should contain the app shell`);
  }
  const wrangler = readFileSync(join(root, 'wrangler.toml'), 'utf8');
  assert.match(wrangler, /\[assets\]/);
  assert.match(wrangler, /not_found_handling\s*=\s*"single-page-application"/);
  assert.match(wrangler, /\[\[d1_databases\]\]/);
  const app = readFileSync(join(root, 'public', 'app.js'), 'utf8');
  assert.match(app, /\/api\/exams/);
  assert.match(app, /\/api\/tutor\/explain/);
  assert.match(app, /\/api\/progress/);
});

test('dataset integrity: every exam has questions with four options and valid answers', async () => {
  const catalog = JSON.parse(readFileSync(join(root, 'seed', 'catalog.json'), 'utf8'));
  assert.ok(catalog.exams.length >= 16);
  assert.ok(catalog.questions.length >= 80);
  const counts = new Map();
  for (const question of catalog.questions) {
    counts.set(question.examId, (counts.get(question.examId) || 0) + 1);
    assert.equal(question.options.length, 4);
    assert.ok(question.answer >= 0 && question.answer < 4);
    assert.ok(question.explanation.length > 10);
    assert.ok(question.hint.length > 3);
  }
  for (const exam of catalog.exams) assert.ok((counts.get(exam.id) || 0) >= 5, `${exam.id} should have at least 5 questions`);
});
