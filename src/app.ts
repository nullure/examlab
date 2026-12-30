type QueryResult = { results?: Record<string, unknown>[] };
type Statement = {
  bind(...values: unknown[]): Statement;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta?: { changes?: number; last_row_id?: number } }>;
};
type Database = {
  prepare(sql: string): Statement;
  batch(statements: Statement[]): Promise<unknown[]>;
};
export type Env = {
  DB: Database;
  AI_API_KEY?: string;
  AI_BASE_URL?: string;
  AI_MODEL?: string;
  LONGMEMORY_URL?: string;
  LONGMEMORY_TOKEN?: string;
};

type QuestionRow = {
  id: string;
  exam_id: string;
  topic: string;
  difficulty: number;
  prompt: string;
  options: string;
  answer: number;
  explanation: string;
  hint: string;
  tags: string;
};

type PublicQuestion = {
  id: string;
  examId: string;
  topic: string;
  difficulty: number;
  prompt: string;
  options: string[];
  hint: string;
  tags: string[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const response_headers = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff'
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: response_headers });
const fail = (error: string, status: number) => json({ error }, status);

const rows = async <T>(db: Database, sql: string, ...params: unknown[]): Promise<T[]> => {
  const result = await db.prepare(sql).bind(...params).all<T>();
  return result.results || [];
};
const row = async <T>(db: Database, sql: string, ...params: unknown[]): Promise<T | null> => {
  return await db.prepare(sql).bind(...params).first<T>();
};
const execute = async (db: Database, sql: string, ...params: unknown[]) => {
  return await db.prepare(sql).bind(...params).run();
};

const read_body = async (request: Request): Promise<Record<string, unknown> | null> => {
  const text = await request.text();
  if (text.length > 100_000) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
};

const valid_learner = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const parse_json_array = (value: string): string[] => {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(item => String(item)) : [];
  } catch {
    return [];
  }
};
const public_question = (item: QuestionRow): PublicQuestion => ({
  id: item.id,
  examId: item.exam_id,
  topic: item.topic,
  difficulty: item.difficulty,
  prompt: item.prompt,
  options: parse_json_array(item.options),
  hint: item.hint,
  tags: parse_json_array(item.tags)
});

const DAY = 86_400_000;
const day_key = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const activity_summary = (
  attempts: { submitted_at: number | null; total: number | null }[],
  goal: number,
  now = Date.now()
) => {
  const counts = new Map<string, number>();
  for (const item of attempts) {
    if (item.submitted_at === null || item.submitted_at === undefined) continue;
    const day = day_key(Number(item.submitted_at));
    const points = Math.max(1, Number(item.total) || 0);
    counts.set(day, (counts.get(day) || 0) + points);
  }
  const today = day_key(now);
  let offset = counts.has(today) ? 0 : 1;
  let streak = 0;
  while (counts.has(day_key(now - offset * DAY))) { streak++; offset++; }
  let bestStreak = 0, running = 0, previous = -Infinity;
  for (const key of [...counts.keys()].sort()) {
    const at = Date.parse(`${key}T00:00:00Z`);
    running = at - previous === DAY ? running + 1 : 1;
    previous = at;
    if (running > bestStreak) bestStreak = running;
  }
  const days = Array.from({ length: 14 }, (_, index) => {
    const date = day_key(now - (13 - index) * DAY);
    return { date, count: counts.get(date) || 0 };
  });
  return { today: counts.get(today) || 0, goal, streak, bestStreak, days };
};

const progress_for = async (db: Database, learner: string) => {
  const attempt_count = await row<{ n: number }>(db, 'select count(*) as n from attempts where learner = ? and submitted_at is not null', learner);
  const mastery_rows = await rows<{ topic: string; correct: number; total: number; updated_at: number }>(
    db, 'select topic, correct, total, updated_at from mastery where learner = ? and total > 0 order by (correct * 1.0 / total) asc, total desc, topic asc', learner
  );
  const mastery = mastery_rows.map(item => ({
    topic: item.topic,
    correct: item.correct,
    total: item.total,
    accuracy: item.total ? item.correct / item.total : 0,
    updatedAt: item.updated_at
  }));
  const weakTopics: { topic: string; examId: string; correct: number; total: number; accuracy: number }[] = [];
  for (const item of mastery_rows) {
    if (item.correct / item.total >= 0.999) continue;
    const exam = await row<{ exam_id: string }>(db, 'select exam_id from questions where topic = ? order by exam_id limit 1', item.topic);
    if (!exam) continue;
    weakTopics.push({ topic: item.topic, examId: exam.exam_id, correct: item.correct, total: item.total, accuracy: item.correct / item.total });
  }
  const facts = await rows<{ id: number; kind: string; text: string; created_at: number }>(
    db, 'select id, kind, text, created_at from learner_facts where learner = ? order by id desc limit 12', learner
  );
  const recentFacts = facts.map(item => ({ id: item.id, kind: item.kind, text: item.text, createdAt: item.created_at }));
  const recommendations: { examId: string; examName: string; topic: string; accuracy: number; reason: string }[] = [];
  for (const weak of weakTopics.slice(0, 5)) {
    const exam = await row<{ name: string }>(db, 'select name from exams where id = ?', weak.examId);
    recommendations.push({
      examId: weak.examId,
      examName: exam?.name || weak.examId,
      topic: weak.topic,
      accuracy: weak.accuracy,
      reason: `Practise ${weak.topic}: ${weak.correct}/${weak.total} correct so far`
    });
  }
  if (!recommendations.length) {
    const first_exam = await row<{ id: string; name: string }>(db, 'select id, name from exams order by name limit 1');
    if (first_exam) recommendations.push({ examId: first_exam.id, examName: first_exam.name, topic: 'All topics', accuracy: 0, reason: 'Start with a short mixed set to map your strengths' });
  }
  const settings = await row<{ daily_goal: number }>(db, 'select daily_goal from learner_settings where learner = ?', learner);
  const dailyGoal = Number(settings?.daily_goal) || 10;
  const attempt_totals = await rows<{ submitted_at: number | null; total: number | null }>(
    db, 'select submitted_at, total from attempts where learner = ? and submitted_at is not null', learner
  );
  return {
    attempts: attempt_count?.n || 0,
    mastery,
    weakTopics,
    recommendations,
    recentFacts,
    dailyGoal,
    activity: activity_summary(attempt_totals, dailyGoal)
  };
};

const select_questions = async (db: Database, learner: string, exam_id: string, mode: string, count: number): Promise<QuestionRow[]> => {
  const pool = await rows<QuestionRow>(db, 'select * from questions where exam_id = ?', exam_id);
  if (mode === 'adaptive') {
    const mastered = await rows<{ topic: string; correct: number; total: number }>(
      db, 'select topic, correct, total from mastery where learner = ? and total > 0 order by (correct * 1.0 / total) asc, total desc, topic asc', learner
    );
    const rank = new Map(mastered.map((item, index) => [item.topic, index]));
    const sorted = pool.map((item, index) => ({ item, index })).sort((a, b) => {
      const ra = rank.has(a.item.topic) ? rank.get(a.item.topic)! : 10_000;
      const rb = rank.has(b.item.topic) ? rank.get(b.item.topic)! : 10_000;
      if (ra !== rb) return ra - rb;
      if (a.item.difficulty !== b.item.difficulty) return a.item.difficulty - b.item.difficulty;
      return a.index - b.index;
    });
    return sorted.slice(0, Math.min(count, sorted.length)).map(entry => entry.item);
  }
  const shuffled = pool.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, Math.min(count, shuffled.length));
};

const remote_memory = async (env: Env, learner: string, message: string): Promise<string> => {
  if (!env.LONGMEMORY_URL) return '';
  const base = env.LONGMEMORY_URL.replace(/\/+$/, '');
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (env.LONGMEMORY_TOKEN) headers.authorization = `Bearer ${env.LONGMEMORY_TOKEN}`;
  try {
    const result = await fetch(`${base}/v1/recall`, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ user_id: learner, text: message, query: message, mode: 'strict', token_budget: 500 })
    });
    if (!result.ok || !result.body) { await result.body?.cancel().catch(() => {}); return ''; }
    const data: unknown = await result.json();
    if (!data || typeof data !== 'object') return '';
    const value = data as { context?: unknown; memory?: unknown; text?: unknown };
    const context = typeof value.context === 'string' ? value.context : typeof value.memory === 'string' ? value.memory : typeof value.text === 'string' ? value.text : '';
    return context.slice(0, 4000);
  } catch {
    return '';
  }
};

const ingest_memory = async (env: Env, learner: string, text: string): Promise<void> => {
  if (!env.LONGMEMORY_URL) return;
  const base = env.LONGMEMORY_URL.replace(/\/+$/, '');
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (env.LONGMEMORY_TOKEN) headers.authorization = `Bearer ${env.LONGMEMORY_TOKEN}`;
  try {
    const result = await fetch(`${base}/v1/ingest`, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(6000),
      body: JSON.stringify({ user_id: learner, text, source: 'examlab-tutor' })
    });
    await result.body?.cancel().catch(() => {});
  } catch {
    // Remote memory is an enhancement; a missed write must not break tutoring.
  }
};

const ai_explanation = async (env: Env, question: QuestionRow, learner_message: string, facts: string[], remote: string): Promise<string> => {
  if (!env.AI_API_KEY) return '';
  const base = (env.AI_BASE_URL || 'https://llm.leaflow.cloud/v1').replace(/\/+$/, '');
  const options = parse_json_array(question.options);
  const system = [
    "You are ExamLab's patient study tutor.",
    'Use the stored exam question and its explanation to answer the learner\'s doubt.',
    'Never generate a question paper or new exam questions: the question bank already supplies questions.',
    'Explain reasoning step by step, correct misconceptions, and adapt to the learner\'s remembered preferences.',
    'If the learner asks for a practice question, use the stored question and explain its reasoning instead.'
  ].join(' ');
  const context = [
    `Question (${question.topic}, difficulty ${question.difficulty}): ${question.prompt}`,
    `Options: ${options.map((option, index) => `${String.fromCharCode(65 + index)}. ${option}`).join(' | ')}`,
    `Correct answer: ${String.fromCharCode(65 + question.answer)}. ${options[question.answer] ?? ''}`,
    `Explanation: ${question.explanation}`,
    `Hint: ${question.hint}`,
    facts.length ? `Learner memory:\n${facts.join('\n')}` : '',
    remote ? `LongMemory context:\n${remote}` : '',
    `Learner question: ${learner_message}`
  ].filter(Boolean).join('\n\n');
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.AI_API_KEY}` },
      body: JSON.stringify({
        model: env.AI_MODEL || 'deepseek-v4.1-flash',
        messages: [{ role: 'system', content: system }, { role: 'user', content: context }],
        stream: false,
        max_tokens: 1400
      })
    });
    if (!response.ok || !response.body) { await response.body?.cancel().catch(() => {}); return ''; }
    const data: unknown = await response.json();
    const choices = (data as { choices?: { message?: { content?: unknown } }[] })?.choices;
    const raw = choices?.[0]?.message?.content;
    const text = typeof raw === 'string'
      ? raw
      : Array.isArray(raw) ? raw.map(part => part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : '').join('') : '';
    return text.trim().slice(0, 20_000);
  } catch {
    return '';
  }
};

const bank_explanation = (question: QuestionRow, learner_message: string, facts: string[], remote: string): string => {
  const options = parse_json_array(question.options);
  const answer_text = options[question.answer] ?? String(question.answer);
  const lines = [
    `Let's work through this ${question.topic} question together.`,
    '',
    `Question: ${question.prompt}`,
    `Correct answer: ${answer_text}`,
    '',
    `Why: ${question.explanation}`,
    `Hint to remember: ${question.hint}`
  ];
  if (facts.length) lines.push('', `I remember: ${facts[0]}`);
  if (remote) lines.push('', `Your learning style note: ${remote.slice(0, 300)}`);
  if (learner_message) lines.push('', `You asked: “${learner_message}”. Focus on the step where the question changes from the given information to ${answer_text}.`);
  lines.push('', "I can explain any step again, but exam questions stay in the preloaded bank rather than being generated.");
  return lines.join('\n');
};

export const handle = async (request: Request, env: Env): Promise<Response> => {
  try {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();
    const db = env?.DB;
    if (!db) return fail('database unavailable', 500);
    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS' } });

    if (method === 'GET' && path === '/api/health') {
      const exams = await row<{ n: number }>(db, 'select count(*) as n from exams');
      const questions = await row<{ n: number }>(db, 'select count(*) as n from questions');
      return json({ ok: true, exams: exams?.n || 0, questions: questions?.n || 0 });
    }

    if (method === 'GET' && path === '/api/exams') {
      const category = url.searchParams.get('category');
      const exam_rows = category
        ? await rows<Record<string, unknown>>(db, 'select e.id, e.name, e.category, e.description, e.accent, (select count(*) from questions q where q.exam_id = e.id) as questionCount from exams e where e.category = ? order by e.name', category)
        : await rows<Record<string, unknown>>(db, 'select e.id, e.name, e.category, e.description, e.accent, (select count(*) from questions q where q.exam_id = e.id) as questionCount from exams e order by e.name');
      const categories = (await rows<{ category: string }>(db, 'select distinct category from exams order by category')).map(item => item.category);
      return json({ exams: exam_rows, categories });
    }

    const exam_match = path.match(/^\/api\/exams\/([^/]+)$/);
    if (method === 'GET' && exam_match) {
      const exam_id = decodeURIComponent(exam_match[1]);
      const exam = await row<Record<string, unknown>>(db, 'select id, name, category, description, accent from exams where id = ?', exam_id);
      if (!exam) return fail('exam not found', 404);
      const question_rows = await rows<QuestionRow>(db, 'select * from questions where exam_id = ? order by id', exam_id);
      return json({ exam: { ...exam, questionCount: question_rows.length }, questions: question_rows.map(public_question) });
    }

    if (method === 'POST' && path === '/api/attempts') {
      const body = await read_body(request);
      if (!body) return fail('invalid request body', 400);
      const { learner, examId, count, mode } = body;
      if (!valid_learner(learner)) return fail('invalid learner id', 400);
      const attempt_mode = mode === undefined ? 'practice' : mode;
      if (attempt_mode !== 'practice' && attempt_mode !== 'timed' && attempt_mode !== 'adaptive' && attempt_mode !== 'review') return fail('invalid mode', 400);
      const requested_count = count === undefined ? 10 : count;
      if (typeof requested_count !== 'number' || !Number.isInteger(requested_count) || requested_count < 1 || requested_count > 50) return fail('count must be between 1 and 50', 400);
      let attempt_exam_id = 'review';
      let selected: QuestionRow[];
      if (attempt_mode === 'review') {
        selected = await rows<QuestionRow>(
          db, 'select q.* from bookmarks b join questions q on q.id = b.question_id where b.learner = ? order by b.created_at desc limit ?', learner, requested_count
        );
        if (!selected.length) return fail('no bookmarked questions', 409);
      } else {
        if (typeof examId !== 'string' || !examId) return fail('examId is required', 400);
        const exam = await row<{ id: string }>(db, 'select id from exams where id = ?', examId);
        if (!exam) return fail('exam not found', 404);
        attempt_exam_id = examId;
        selected = await select_questions(db, learner, examId, attempt_mode, requested_count);
        if (!selected.length) return fail('no questions available', 409);
      }
      const id = crypto.randomUUID();
      const now = Date.now();
      const question_ids = selected.map(item => item.id);
      await execute(db, 'insert into attempts (id, learner, exam_id, mode, started_at, question_ids) values (?, ?, ?, ?, ?, ?)', id, learner, attempt_exam_id, attempt_mode, now, JSON.stringify(question_ids));
      return json({
        attempt: { id, examId: attempt_exam_id, mode: attempt_mode, startedAt: now, total: selected.length, questions: selected.map(public_question) }
      }, 201);
    }

    if (method === 'GET' && path === '/api/attempts') {
      const learner = url.searchParams.get('learner');
      if (!valid_learner(learner)) return fail('invalid learner id', 400);
      const attempt_rows = await rows<Record<string, unknown>>(
        db, 'select id, exam_id, mode, started_at, submitted_at, duration_sec, score, total from attempts where learner = ? order by started_at desc limit 50', learner
      );
      return json({
        attempts: attempt_rows.map(item => ({
          id: item.id,
          examId: item.exam_id,
          mode: item.mode,
          startedAt: item.started_at,
          submittedAt: item.submitted_at,
          durationSec: item.duration_sec,
          score: item.score,
          total: item.total
        }))
      });
    }

    const attempt_match = path.match(/^\/api\/attempts\/([^/]+)$/);
    if (method === 'GET' && attempt_match) {
      const learner = url.searchParams.get('learner');
      if (!valid_learner(learner)) return fail('invalid learner id', 400);
      const attempt_id = decodeURIComponent(attempt_match[1]);
      const attempt = await row<{
        id: string; learner: string; exam_id: string; mode: string; started_at: number;
        submitted_at: number | null; duration_sec: number | null; score: number | null; total: number | null; question_ids: string;
      }>(
        db, 'select id, learner, exam_id, mode, started_at, submitted_at, duration_sec, score, total, question_ids from attempts where id = ?', attempt_id
      );
      if (!attempt || attempt.learner !== learner) return fail('attempt not found', 404);
      if (attempt.submitted_at === null) return fail('attempt not submitted', 409);
      const answer_rows = await rows<{ question_id: string; chosen: number | null; correct: number }>(
        db, 'select question_id, chosen, correct from attempt_answers where attempt_id = ?', attempt_id
      );
      const answer_map = new Map(answer_rows.map(item => [item.question_id, item]));
      const results = [];
      for (const question_id of parse_json_array(attempt.question_ids)) {
        const question = await row<QuestionRow>(db, 'select * from questions where id = ?', question_id);
        if (!question) continue;
        const stored = answer_map.get(question.id);
        const chosen = stored?.chosen === undefined ? null : stored.chosen;
        results.push({
          questionId: question.id,
          id: question.id,
          examId: question.exam_id,
          topic: question.topic,
          difficulty: question.difficulty,
          prompt: question.prompt,
          options: parse_json_array(question.options),
          hint: question.hint,
          chosen,
          correct: chosen !== null && chosen === question.answer,
          answer: question.answer,
          explanation: question.explanation
        });
      }
      return json({
        attempt: {
          id: attempt.id,
          examId: attempt.exam_id,
          mode: attempt.mode,
          startedAt: attempt.started_at,
          submittedAt: attempt.submitted_at,
          durationSec: attempt.duration_sec,
          score: attempt.score,
          total: attempt.total
        },
        results
      });
    }

    const submit_match = path.match(/^\/api\/attempts\/([^/]+)\/submit$/);
    if (method === 'POST' && submit_match) {
      const attempt_id = decodeURIComponent(submit_match[1]);
      const body = await read_body(request);
      if (!body) return fail('invalid request body', 400);
      if (!valid_learner(body.learner)) return fail('invalid learner id', 400);
      const learner = body.learner;
      const attempt = await row<{ id: string; learner: string; exam_id: string; mode: string; started_at: number; submitted_at: number | null; question_ids: string }>(
        db, 'select id, learner, exam_id, mode, started_at, submitted_at, question_ids from attempts where id = ?', attempt_id
      );
      if (!attempt || attempt.learner !== learner) return fail('attempt not found', 404);
      if (attempt.submitted_at !== null) return fail('attempt already submitted', 409);
      const raw_answers = body.answers === undefined ? [] : body.answers;
      if (!Array.isArray(raw_answers) || raw_answers.length > 100) return fail('invalid answers', 400);
      const answers = new Map<string, number | null>();
      for (const entry of raw_answers) {
        if (!entry || typeof entry !== 'object') return fail('invalid answers', 400);
        const item = entry as { questionId?: unknown; chosen?: unknown };
        if (typeof item.questionId !== 'string' || !item.questionId) return fail('invalid answers', 400);
        if (item.chosen !== null && item.chosen !== undefined && (typeof item.chosen !== 'number' || !Number.isInteger(item.chosen) || item.chosen < 0 || item.chosen > 3)) return fail('invalid answer choice', 400);
        answers.set(item.questionId, item.chosen === undefined || item.chosen === null ? null : item.chosen);
      }
      const question_ids = parse_json_array(attempt.question_ids);
      const question_rows = [] as (QuestionRow | undefined)[];
      for (const question_id of question_ids) {
        question_rows.push(await row<QuestionRow>(db, 'select * from questions where id = ?', question_id) || undefined);
      }
      let score = 0;
      const results = [];
      const mastery_updates = new Map<string, { correct: number; total: number }>();
      const now = Date.now();
      const statements: Statement[] = [];
      for (let i = 0; i < question_ids.length; i++) {
        const question = question_rows[i];
        if (!question) continue;
        const chosen = answers.has(question.id) ? answers.get(question.id)! : null;
        const correct = chosen !== null && chosen === question.answer;
        if (correct) score++;
        const stat = mastery_updates.get(question.topic) || { correct: 0, total: 0 };
        stat.total++;
        if (correct) stat.correct++;
        mastery_updates.set(question.topic, stat);
        statements.push(db.prepare('insert into attempt_answers (attempt_id, question_id, chosen, correct) values (?, ?, ?, ?)').bind(attempt_id, question.id, chosen, correct ? 1 : 0));
        results.push({
          questionId: question.id,
          id: question.id,
          examId: question.exam_id,
          topic: question.topic,
          difficulty: question.difficulty,
          prompt: question.prompt,
          options: parse_json_array(question.options),
          hint: question.hint,
          chosen,
          correct,
          answer: question.answer,
          explanation: question.explanation
        });
      }
      const total = question_ids.length;
      const duration_sec = Math.max(0, Math.round((now - attempt.started_at) / 1000));
      await db.batch([
        ...statements,
        db.prepare('update attempts set submitted_at = ?, duration_sec = ?, score = ?, total = ? where id = ?').bind(now, duration_sec, score, total, attempt_id),
        ...[...mastery_updates.entries()].map(([topic, stat]) => db.prepare(
          'insert into mastery (learner, topic, correct, total, updated_at) values (?, ?, ?, ?, ?) on conflict(learner, topic) do update set correct = correct + excluded.correct, total = total + excluded.total, updated_at = excluded.updated_at'
        ).bind(learner, topic, stat.correct, stat.total, now))
      ]);
      const exam_row = await row<{ name: string }>(db, 'select name from exams where id = ?', attempt.exam_id);
      const exam_label = exam_row?.name || (attempt.mode === 'review' ? 'Review session' : attempt.exam_id);
      const fact_text = `Completed ${exam_label}: scored ${score}/${total}`;
      await execute(db, 'insert into learner_facts (learner, kind, text, created_at) values (?, ?, ?, ?)', learner, 'attempt', fact_text, now);
      return json({
        attempt: { id: attempt.id, examId: attempt.exam_id, mode: attempt.mode, score, total, submittedAt: now, durationSec: duration_sec },
        results
      });
    }

    if (method === 'GET' && path === '/api/progress') {
      const learner = url.searchParams.get('learner');
      if (!valid_learner(learner)) return fail('invalid learner id', 400);
      return json(await progress_for(db, learner));
    }

    if (method === 'GET' && path === '/api/bookmarks') {
      const learner = url.searchParams.get('learner');
      if (!valid_learner(learner)) return fail('invalid learner id', 400);
      const bookmark_rows = await rows<{
        question_id: string; note: string; created_at: number; prompt: string; answer: number;
        explanation: string; topic: string; exam_id: string;
      }>(
        db,
        `select b.question_id, b.note, b.created_at, q.prompt, q.answer, q.explanation, q.topic, q.exam_id
         from bookmarks b join questions q on q.id = b.question_id
         where b.learner = ? order by b.created_at desc`,
        learner
      );
      return json({
        bookmarks: bookmark_rows.map(item => ({
          questionId: item.question_id,
          note: item.note,
          prompt: item.prompt,
          answer: item.answer,
          explanation: item.explanation,
          topic: item.topic,
          examId: item.exam_id,
          createdAt: item.created_at
        }))
      });
    }

    if (method === 'POST' && path === '/api/bookmarks') {
      const body = await read_body(request);
      if (!body) return fail('invalid request body', 400);
      if (!valid_learner(body.learner)) return fail('invalid learner id', 400);
      if (typeof body.questionId !== 'string' || !body.questionId) return fail('questionId is required', 400);
      if (body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 1000)) return fail('note must be 1000 characters or fewer', 400);
      const note = typeof body.note === 'string' ? body.note : '';
      const question = await row<{ id: string }>(db, 'select id from questions where id = ?', body.questionId);
      if (!question) return fail('question not found', 404);
      const now = Date.now();
      await execute(
        db,
        `insert into bookmarks (learner, question_id, note, created_at) values (?, ?, ?, ?)
         on conflict(learner, question_id) do update set note = excluded.note`,
        body.learner, question.id, note, now
      );
      return json({ bookmark: { questionId: question.id, note, createdAt: now } });
    }

    const bookmark_match = path.match(/^\/api\/bookmarks\/([^/]+)$/);
    if (method === 'DELETE' && bookmark_match) {
      const learner = url.searchParams.get('learner');
      if (!valid_learner(learner)) return fail('invalid learner id', 400);
      const question_id = decodeURIComponent(bookmark_match[1]);
      await execute(db, 'delete from bookmarks where learner = ? and question_id = ?', learner, question_id);
      return json({ ok: true });
    }

    if (method === 'GET' && path === '/api/settings') {
      const learner = url.searchParams.get('learner');
      if (!valid_learner(learner)) return fail('invalid learner id', 400);
      const settings = await row<{ daily_goal: number; updated_at: number }>(db, 'select daily_goal, updated_at from learner_settings where learner = ?', learner);
      return json({ settings: { dailyGoal: Number(settings?.daily_goal) || 10, updatedAt: settings?.updated_at || null } });
    }

    if (method === 'POST' && path === '/api/settings') {
      const body = await read_body(request);
      if (!body) return fail('invalid request body', 400);
      if (!valid_learner(body.learner)) return fail('invalid learner id', 400);
      const goal = body.dailyGoal;
      if (typeof goal !== 'number' || !Number.isInteger(goal) || goal < 1 || goal > 500) return fail('dailyGoal must be between 1 and 500', 400);
      const now = Date.now();
      await execute(
        db,
        'insert into learner_settings (learner, daily_goal, updated_at) values (?, ?, ?) on conflict(learner) do update set daily_goal = excluded.daily_goal, updated_at = excluded.updated_at',
        body.learner, goal, now
      );
      return json({ ok: true, settings: { dailyGoal: goal, updatedAt: now } });
    }

    if (method === 'POST' && path === '/api/tutor/explain') {
      const body = await read_body(request);
      if (!body) return fail('invalid request body', 400);
      if (!valid_learner(body.learner)) return fail('invalid learner id', 400);
      if (typeof body.questionId !== 'string' || !body.questionId) return fail('questionId is required', 400);
      if (typeof body.message !== 'string' || !body.message.trim()) return fail('message is required', 400);
      const learner = body.learner;
      const message = body.message.trim().slice(0, 2000);
      const question = await row<QuestionRow>(db, 'select * from questions where id = ?', body.questionId);
      if (!question) return fail('question not found', 404);
      const fact_rows = await rows<{ text: string; kind: string }>(db, 'select text, kind from learner_facts where learner = ? order by id desc limit 8', learner);
      const facts = fact_rows.map(item => item.text);
      const remote = await remote_memory(env, learner, message);
      const now = Date.now();
      await execute(db, 'insert into tutor_messages (learner, question_id, exam_id, role, content, created_at) values (?, ?, ?, ?, ?, ?)', learner, question.id, question.exam_id, 'user', message, now);
      let reply = await ai_explanation(env, question, message, facts, remote);
      let source = reply ? 'ai' : 'bank';
      if (!reply) reply = bank_explanation(question, message, facts, remote);
      await execute(db, 'insert into tutor_messages (learner, question_id, exam_id, role, content, created_at) values (?, ?, ?, ?, ?, ?)', learner, question.id, question.exam_id, 'assistant', reply, now + 1);
      const fact_text = `Asked about ${question.topic} (${question.id}): ${message.slice(0, 140)}`;
      await execute(db, 'insert into learner_facts (learner, kind, text, created_at) values (?, ?, ?, ?)', learner, 'doubt', fact_text, now + 2);
      await ingest_memory(env, learner, `Learner asked about ${question.topic}: ${message}. Tutor explained ${question.explanation}`);
      return json({
        source,
        reply,
        question: {
          id: question.id,
          prompt: question.prompt,
          options: parse_json_array(question.options),
          answer: question.answer,
          explanation: question.explanation,
          hint: question.hint,
          topic: question.topic,
          difficulty: question.difficulty,
          examId: question.exam_id
        },
        memory: { facts, remote: remote || null }
      });
    }

    if (method === 'GET' && path === '/api/tutor/history') {
      const learner = url.searchParams.get('learner');
      if (!valid_learner(learner)) return fail('invalid learner id', 400);
      const messages = await rows<{ id: number; question_id: string | null; exam_id: string | null; role: string; content: string; created_at: number }>(
        db, 'select id, question_id, exam_id, role, content, created_at from tutor_messages where learner = ? order by id desc limit 50', learner
      );
      return json({ messages: messages.reverse().map(item => ({ id: item.id, questionId: item.question_id, examId: item.exam_id, role: item.role, content: item.content, createdAt: item.created_at })) });
    }

    return fail('not found', 404);
  } catch (err) {
    console.error('examlab request failed', err);
    return fail('internal error', 500);
  }
};

