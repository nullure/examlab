const app = document.getElementById('app');
const toast = document.getElementById('toast');
const learner_key = 'examlab.learner';
let toast_timer;
let active_cleanup = null;

const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const say = message => {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toast_timer);
  toast_timer = setTimeout(() => toast.classList.remove('show'), 3200);
};

function learner_id() {
  let id = localStorage.getItem(learner_key);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id || '')) {
    id = crypto.randomUUID();
    localStorage.setItem(learner_key, id);
  }
  return id;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) }
  });
  let data = {};
  try { data = await response.json(); } catch { /* empty body */ }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const download_json = (name, data) => {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const flag_question = async (questionId, button) => {
  try {
    await api('/api/bookmarks', {
      method: 'POST',
      body: JSON.stringify({ learner: learner_id(), questionId, note: '' })
    });
    if (button) { button.textContent = 'Flagged ✓'; button.disabled = true; }
    say('Saved to your flagged review list.');
  } catch (err) { say(err.message); }
};

const state = {
  exams: [], categories: [], filter: 'All', search: '',
  attempt: null, answers: {}, current: 0, results: null, timer: null,
  tutor: { examId: '', questionId: '', questions: [], messages: [], busy: false, examQuestions: [] }
};

function set_route(cleanup) {
  if (active_cleanup) active_cleanup();
  active_cleanup = cleanup || null;
}
function navigate(hash) { location.hash = hash; }
function set_nav(name) {
  document.querySelectorAll('[data-nav]').forEach(link => {
    if (link.dataset.nav === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

const style_of = accent => `style="--spine:${/^#[0-9a-f]{6}$/i.test(accent || '') ? accent : '#2049a8'}"`;

async function load_exams() {
  const data = await api('/api/exams');
  state.exams = data.exams;
  state.categories = data.categories;
  return data;
}

// ---------- Library ----------
async function view_library() {
  set_nav('library');
  app.innerHTML = '<div class="panel"><p class="muted">Loading the question bank…</p></div>';
  let health = { exams: 0, questions: 0 };
  try { [health] = await Promise.all([api('/api/health'), load_exams()]); }
  catch (err) { app.innerHTML = `<div class="panel"><h2>Couldn't load the question bank</h2><p>${esc(err.message)}</p></div>`; return; }
  const render_grid = () => {
    const query = state.search.trim().toLowerCase();
    const visible = state.exams.filter(exam => {
      const matchesCategory = state.filter === 'All' || exam.category === state.filter;
      const haystack = `${exam.name} ${exam.category} ${exam.description}`.toLowerCase();
      return matchesCategory && (!query || haystack.includes(query));
    });
    const grid = document.getElementById('examGrid');
    if (grid) grid.innerHTML = visible.length ? visible.map(exam => `
          <a class="docket" href="#/exam/${esc(exam.id)}" ${style_of(exam.accent)}>
            <div class="docket-top">
              <span class="pill">${esc(exam.category)}</span>
              <span class="docket-meta">${esc(exam.questionCount)} questions</span>
            </div>
            <h3>${esc(exam.name)}</h3>
            <p class="muted">${esc(exam.description)}</p>
          </a>`).join('') : `<div class="panel empty" style="grid-column:1/-1"><h2>No exams match that filter</h2><p class="muted">Try another category or clear the search.</p></div>`;
    app.querySelectorAll('[data-cat]').forEach(button => button.setAttribute('aria-pressed', String(state.filter === button.dataset.cat)));
  };
  const draw = () => {
    app.innerHTML = `
      <section class="hero">
        <div class="hero-copy">
          <h1>Practice the paper. Ask why.</h1>
          <p class="lede">A curated question bank across school, university and competitive exams — with worked explanations from the bank and a tutor for your doubts. No generated papers.</p>
        </div>
        <div class="hero-stats" aria-label="Question bank size">
          <div class="stat"><strong>${esc(health.exams)}</strong><span>exams ready</span></div>
          <div class="stat"><strong>${esc(health.questions)}</strong><span>verified questions</span></div>
        </div>
      </section>
      <div class="toolbar">
        <input class="search" id="examSearch" type="search" placeholder="Search exams, subjects or topics" value="${esc(state.search)}" aria-label="Search exams">
        <div class="chips" role="group" aria-label="Filter by category">
          ${['All', ...state.categories].map(cat => `<button class="chip" data-cat="${esc(cat)}" aria-pressed="${state.filter === cat}">${esc(cat)}</button>`).join('')}
        </div>
      </div>
      <div class="exam-grid" id="examGrid"></div>`;
    // Only the grid re-renders on input so the search field keeps focus and caret.
    document.getElementById('examSearch')?.addEventListener('input', event => { state.search = event.target.value; render_grid(); });
    app.querySelectorAll('[data-cat]').forEach(button => button.addEventListener('click', () => { state.filter = button.dataset.cat; render_grid(); }));
    render_grid();
  };
  draw();
}

// ---------- Exam detail / start ----------
async function view_exam(id) {
  set_nav('library');
  app.innerHTML = '<div class="panel"><p class="muted">Loading exam…</p></div>';
  let data;
  try { data = await api(`/api/exams/${encodeURIComponent(id)}`); }
  catch (err) { app.innerHTML = `<div class="panel"><h2>Exam not found</h2><p>${esc(err.message)}</p><p><a class="btn secondary" href="#/library">Back to question bank</a></p></div>`; return; }
  const { exam, questions } = data;
  const topics = [...new Set(questions.map(q => q.topic))];
  app.innerHTML = `
    <p><a class="btn ghost" href="#/library">Back to question bank</a></p>
    <section class="panel">
      <div class="exam-header">
        <div>
          <span class="pill">${esc(exam.category)}</span>
          <h1 style="margin-top:12px">${esc(exam.name)}</h1>
          <p class="lede">${esc(exam.description)}</p>
          <div class="topic-list">${topics.map(topic => `<span class="pill warm">${esc(topic)}</span>`).join('')}</div>
        </div>
        <div class="stack" style="min-width:240px">
          <div class="field">
            <label for="mode">Session mode</label>
            <select id="mode">
              <option value="practice">Practice — untimed</option>
              <option value="timed">Timed — 60 seconds per question</option>
              <option value="adaptive">Adaptive — weak topics first</option>
            </select>
          </div>
          <div class="field">
            <label for="count">Questions</label>
            <select id="count">
              ${[5, 10, 15, 20].filter(n => n <= Math.max(5, questions.length)).map(n => `<option value="${n}" ${n === 5 ? 'selected' : ''}>${n} questions</option>`).join('')}
            </select>
          </div>
          <button class="btn" id="startBtn">Start session</button>
        </div>
      </div>
      <h3>Question preview</h3>
      <div class="stack">
        ${questions.slice(0, 2).map((q, index) => `<p class="muted"><strong>${index + 1}.</strong> ${esc(q.prompt)}</p>`).join('')}
      </div>
    </section>`;
  document.getElementById('startBtn')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const count = Number(document.getElementById('count').value);
      const mode = document.getElementById('mode').value;
      const result = await api('/api/attempts', {
        method: 'POST',
        body: JSON.stringify({ learner: learner_id(), examId: exam.id, count, mode })
      });
      state.attempt = result.attempt;
      state.answers = {};
      state.current = 0;
      state.results = null;
      sessionStorage.setItem(`examlab.attempt.${result.attempt.id}`, JSON.stringify(result.attempt));
      navigate(`#/attempt/${result.attempt.id}`);
    } catch (err) { say(err.message); button.disabled = false; }
  });
}

// ---------- Attempt quiz ----------
function view_attempt(id) {
  set_nav('library');
  let attempt = state.attempt?.id === id ? state.attempt : null;
  if (!attempt) {
    try { attempt = JSON.parse(sessionStorage.getItem(`examlab.attempt.${id}`) || 'null'); } catch { attempt = null; }
  }
  if (!attempt) {
    app.innerHTML = `<div class="panel"><h2>This session isn't loaded</h2><p class="muted">Start a fresh session from the question bank.</p><p><a class="btn" href="#/library">Browse exams</a></p></div>`;
    return;
  }
  state.attempt = attempt;
  if (state.results?.attempt?.id === id) { view_results(); return; }
  const questions = attempt.questions;
  if (attempt.mode === 'timed' && attempt.deadline === undefined) attempt.deadline = Date.now() + questions.length * 60000;
  let remaining = attempt.mode === 'timed' ? Math.max(0, Math.ceil((attempt.deadline - Date.now()) / 1000)) : null;
  const format_time = secs => secs === null ? '' : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

  const draw = () => {
    const question = questions[state.current];
    const chosen = state.answers[question.id];
    const answered = questions.filter(q => state.answers[q.id] !== undefined).length;
    app.innerHTML = `
      <div class="row between" style="margin-bottom:14px">
        <div>
          <h2 style="margin-bottom:4px">${esc(questions.length)}-question session</h2>
          <span class="muted">${esc(attempt.mode)} mode · ${answered} answered</span>
        </div>
        <div class="row">
          ${attempt.mode === 'timed' ? `<span class="pill warm" id="timer">${format_time(remaining)}</span>` : ''}
          <button class="btn secondary small" id="submitTop">Submit session</button>
        </div>
      </div>
      <div class="progress-bar" aria-hidden="true"><span style="width:${(answered / questions.length) * 100}%"></span></div>
      <div class="quiz-layout" style="margin-top:18px">
        <section class="panel">
          <div class="row between">
            <span class="pill">Question ${state.current + 1} of ${questions.length}</span>
            <span class="pill warm">${esc(question.topic)}</span>
          </div>
          <p class="question-text">${esc(question.prompt)}</p>
          <div class="options" role="radiogroup" aria-label="Answer options">
            ${question.options.map((option, index) => `
              <label class="option">
                <input type="radio" name="answer" value="${index}" ${chosen === index ? 'checked' : ''}>
                <span class="option-letter">${String.fromCharCode(65 + index)}</span>
                <span>${esc(option)}</span>
              </label>`).join('')}
          </div>
          <div class="row between" style="margin-top:20px">
            <button class="btn secondary" id="prevBtn" ${state.current === 0 ? 'disabled' : ''}>Previous</button>
            <button class="btn" id="nextBtn">${state.current === questions.length - 1 ? 'Review' : 'Next'}</button>
          </div>
        </section>
        <aside class="panel">
          <h3>Questions</h3>
          <div class="navigator">
            ${questions.map((q, index) => `<button class="nav-dot ${state.answers[q.id] !== undefined ? 'answered' : ''} ${index === state.current ? 'current' : ''}" data-jump="${index}" aria-label="Question ${index + 1}">${index + 1}</button>`).join('')}
          </div>
          <p class="muted" style="margin-top:14px">Unanswered questions are marked wrong when you submit.</p>
        </aside>
      </div>`;
    app.querySelectorAll('input[name="answer"]').forEach(input => input.addEventListener('change', () => {
      state.answers[question.id] = Number(input.value);
      draw();
    }));
    app.querySelectorAll('[data-jump]').forEach(button => button.addEventListener('click', () => { state.current = Number(button.dataset.jump); draw(); }));
    document.getElementById('prevBtn')?.addEventListener('click', () => { if (state.current > 0) { state.current--; draw(); } });
    document.getElementById('nextBtn')?.addEventListener('click', () => {
      if (state.current < questions.length - 1) { state.current++; draw(); }
      else say('Use "Submit session" to grade your answers.');
    });
    document.getElementById('submitTop')?.addEventListener('click', submit);
  };

  const submit = async () => {
    clearInterval(state.timer);
    app.innerHTML = '<div class="panel"><p class="muted">Grading your session…</p></div>';
    try {
      const payload = questions.map(q => ({ questionId: q.id, chosen: state.answers[q.id] ?? null }));
      const result = await api(`/api/attempts/${encodeURIComponent(attempt.id)}/submit`, {
        method: 'POST',
        body: JSON.stringify({ learner: learner_id(), answers: payload })
      });
      state.results = result;
      view_results();
    } catch (err) {
      say(err.message);
      draw();
    }
  };

  const on_keydown = event => {
    if (state.results || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    const tag = target?.tagName;
    if (target?.isContentEditable || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (tag === 'INPUT' && !['radio', 'checkbox'].includes(target.type)) return;
    const question = questions[state.current];
    const key = event.key.toLowerCase();
    const letter_index = ['1', '2', '3', '4'].includes(key) ? Number(key) - 1 : ['a', 'b', 'c', 'd'].includes(key) ? 'abcd'.indexOf(key) : -1;
    if (letter_index >= 0 && letter_index < question.options.length) {
      event.preventDefault();
      state.answers[question.id] = letter_index;
      draw();
      return;
    }
    if (event.key === 'ArrowRight' || event.key === 'Enter') {
      event.preventDefault();
      if (state.current < questions.length - 1) { state.current++; draw(); }
      else say('Use "Submit session" to grade your answers.');
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (state.current > 0) { state.current--; draw(); }
    }
  };
  document.addEventListener('keydown', on_keydown);
  set_route(() => {
    clearInterval(state.timer);
    document.removeEventListener('keydown', on_keydown);
  });
  draw();
  if (attempt.mode === 'timed') {
    state.timer = setInterval(() => {
      remaining = Math.max(0, Math.ceil((attempt.deadline - Date.now()) / 1000));
      const timer = document.getElementById('timer');
      if (timer) timer.textContent = format_time(remaining);
      if (remaining <= 0) { clearInterval(state.timer); submit(); }
    }, 1000);
  }
}

function view_results(reopened = false) {
  set_nav(reopened ? 'progress' : 'library');
  const { attempt, results } = state.results;
  const percent = attempt.total ? Math.round((attempt.score / attempt.total) * 100) : 0;
  const label = attempt.examId === 'review' ? 'Flagged review' : attempt.mode;
  app.innerHTML = `
    <section class="panel">
      <div class="row between">
        <div>
          <span class="pill ${percent >= 70 ? 'good' : 'warm'}">${esc(label)} session</span>
          <h2 style="margin:12px 0 4px">${reopened ? 'Session review' : 'Session complete'}</h2>
          <p class="muted">${esc(attempt.durationSec || 0)}s elapsed${attempt.submittedAt ? ` · submitted ${esc(new Date(attempt.submittedAt).toLocaleDateString())}` : ''}</p>
        </div>
        <div style="text-align:right">
          <div class="score-big">${esc(attempt.score)}/${esc(attempt.total)}</div>
          <div class="muted">${percent}% correct</div>
        </div>
      </div>
      <div class="row" style="margin-top:18px">
        ${reopened ? '<a class="btn secondary" href="#/progress">Back to progress</a>' : '<a class="btn" href="#/library">Practice another exam</a>'}
        <a class="btn secondary" href="#/progress">See my progress</a>
        <a class="btn secondary" href="#/review">Flagged review</a>
      </div>
    </section>
    <div class="stack" style="margin-top:18px">
      ${results.map((item, index) => {
        const item_exam = item.examId || (attempt.examId === 'review' ? '' : attempt.examId);
        const tutor_query = `questionId=${encodeURIComponent(item.questionId)}${item_exam ? `&examId=${encodeURIComponent(item_exam)}` : ''}`;
        return `
        <article class="panel review-card ${item.correct ? 'ok' : 'miss'}">
          <div class="row between">
            <span class="pill ${item.correct ? 'good' : 'bad'}">${item.correct ? 'Correct' : 'Review'}</span>
            <span class="muted">${index + 1}. ${esc(item.topic)}</span>
          </div>
          <p class="question-text" style="font-size:1.05rem">${esc(item.prompt)}</p>
          <div class="options" role="list">
            ${item.options.map((option, option_index) => {
              const cls = option_index === item.answer ? 'correct' : (option_index === item.chosen && !item.correct ? 'wrong' : '');
              return `<div class="option ${cls}" role="listitem"><span class="option-letter">${String.fromCharCode(65 + option_index)}</span><span>${esc(option)}</span></div>`;
            }).join('')}
          </div>
          <div class="explanation">
            <strong>Why ${String.fromCharCode(65 + item.answer)} is right:</strong>
            <p style="margin-top:6px">${esc(item.explanation)}</p>
            ${item.hint ? `<p class="muted">Hint: ${esc(item.hint)}</p>` : ''}
          </div>
          <div class="row" style="margin-top:14px">
            <a class="btn secondary small" href="#/tutor?${tutor_query}" data-tutor-question="${esc(item.questionId)}" data-tutor-exam="${esc(item_exam)}">Ask the tutor about this question</a>
            <button class="btn secondary small" type="button" data-flag-question="${esc(item.questionId)}">Flag for review</button>
          </div>
        </article>`;
      }).join('')}
    </div>`;
  document.querySelectorAll('[data-tutor-question]').forEach(link => link.addEventListener('click', () => {
    state.tutor = { ...state.tutor, questionId: link.dataset.tutorQuestion, examId: link.dataset.tutorExam || state.tutor.examId, messages: [] };
  }));
  app.querySelectorAll('[data-flag-question]').forEach(button => button.addEventListener('click', () => flag_question(button.dataset.flagQuestion, button)));
}

// ---------- Flagged review ----------
async function view_review() {
  set_nav('review');
  app.innerHTML = '<div class="panel"><p class="muted">Loading your flagged questions…</p></div>';
  let data;
  try { data = await api(`/api/bookmarks?learner=${encodeURIComponent(learner_id())}`); }
  catch (err) { app.innerHTML = `<div class="panel"><h2>Couldn't load flagged questions</h2><p>${esc(err.message)}</p></div>`; return; }
  let bookmarks = data.bookmarks || [];
  const draw = () => {
    app.innerHTML = `
      <section class="panel">
        <div class="row between">
          <div>
            <h1>Flagged review</h1>
            <p class="lede">Your mistake notebook. Keep a note on why a question tripped you up, then practise only flagged questions.</p>
          </div>
          <div class="stat"><strong>${esc(bookmarks.length)}</strong><span>flagged questions</span></div>
        </div>
        <div class="row" style="margin-top:16px">
          <button class="btn" id="practiceFlagged" type="button" ${bookmarks.length ? '' : 'disabled'}>Practice flagged</button>
          <a class="btn secondary" href="#/library">Find more questions</a>
        </div>
      </section>
      ${bookmarks.length ? `<div class="stack" style="margin-top:18px">
        ${bookmarks.map(item => `
          <article class="panel review-card">
            <div class="row between">
              <span class="pill warm">${esc(item.topic)}</span>
              <span class="muted">${esc(item.examId)} · ${esc(new Date(item.createdAt).toLocaleDateString())}</span>
            </div>
            <p class="question-text" style="font-size:1.05rem">${esc(item.prompt)}</p>
            <p><span class="pill good">Correct option ${String.fromCharCode(65 + Number(item.answer))}</span></p>
            <div class="explanation">
              <strong>Why it's right:</strong>
              <p style="margin-top:6px">${esc(item.explanation)}</p>
            </div>
            <div class="field" style="margin-top:14px">
              <label for="note-${esc(item.questionId)}">Your note</label>
              <textarea id="note-${esc(item.questionId)}" maxlength="1000" placeholder="Why did you miss this? What is the rule to remember?">${esc(item.note || '')}</textarea>
            </div>
            <div class="row" style="margin-top:10px">
              <button class="btn small" type="button" data-save-note="${esc(item.questionId)}">Save note</button>
              <button class="btn secondary small" type="button" data-remove-flag="${esc(item.questionId)}">Remove flag</button>
              <a class="btn secondary small" href="#/tutor?questionId=${encodeURIComponent(item.questionId)}&examId=${encodeURIComponent(item.examId)}">Ask the tutor</a>
            </div>
          </article>`).join('')}
      </div>` : `<div class="panel empty" style="margin-top:18px"><h2>No flagged questions yet</h2><p class="muted">Submit a session and flag any question you want to revisit. It will show up here.</p></div>`}`;

    document.getElementById('practiceFlagged')?.addEventListener('click', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const result = await api('/api/attempts', {
          method: 'POST',
          body: JSON.stringify({ learner: learner_id(), mode: 'review', count: Math.min(20, bookmarks.length) })
        });
        state.attempt = result.attempt;
        state.answers = {};
        state.current = 0;
        state.results = null;
        sessionStorage.setItem(`examlab.attempt.${result.attempt.id}`, JSON.stringify(result.attempt));
        navigate(`#/attempt/${result.attempt.id}`);
      } catch (err) { say(err.message); button.disabled = false; }
    });
    app.querySelectorAll('[data-save-note]').forEach(button => button.addEventListener('click', async () => {
      const question_id = button.dataset.saveNote;
      const note = document.getElementById(`note-${question_id}`)?.value || '';
      button.disabled = true;
      try {
        const saved = await api('/api/bookmarks', {
          method: 'POST',
          body: JSON.stringify({ learner: learner_id(), questionId: question_id, note })
        });
        bookmarks = bookmarks.map(item => item.questionId === question_id ? { ...item, note: saved.bookmark?.note ?? note } : item);
        say('Note saved.');
      } catch (err) { say(err.message); }
      finally { button.disabled = false; }
    }));
    app.querySelectorAll('[data-remove-flag]').forEach(button => button.addEventListener('click', async () => {
      const question_id = button.dataset.removeFlag;
      button.disabled = true;
      try {
        await api(`/api/bookmarks/${encodeURIComponent(question_id)}?learner=${encodeURIComponent(learner_id())}`, { method: 'DELETE' });
        bookmarks = bookmarks.filter(item => item.questionId !== question_id);
        say('Removed from flagged review.');
        draw();
      } catch (err) { say(err.message); button.disabled = false; }
    }));
  };
  draw();
}

async function view_attempt_review(id) {
  set_nav('progress');
  app.innerHTML = '<div class="panel"><p class="muted">Loading session review…</p></div>';
  try {
    const data = await api(`/api/attempts/${encodeURIComponent(id)}?learner=${encodeURIComponent(learner_id())}`);
    state.attempt = null;
    state.results = data;
    view_results(true);
  } catch (err) {
    app.innerHTML = `<div class="panel"><h2>Couldn't open that session</h2><p>${esc(err.message)}</p><p><a class="btn secondary" href="#/progress">Back to progress</a></p></div>`;
  }
}

// ---------- Progress ----------
async function view_progress() {
  set_nav('progress');
  app.innerHTML = '<div class="panel"><p class="muted">Loading your progress…</p></div>';
  const my_id = learner_id();
  let progress, history, bookmark_data;
  try {
    [progress, history, bookmark_data] = await Promise.all([
      api(`/api/progress?learner=${encodeURIComponent(my_id)}`),
      api(`/api/attempts?learner=${encodeURIComponent(my_id)}`),
      api(`/api/bookmarks?learner=${encodeURIComponent(my_id)}`).catch(() => ({ bookmarks: [] }))
    ]);
  } catch (err) { app.innerHTML = `<div class="panel"><h2>Couldn't load progress</h2><p>${esc(err.message)}</p></div>`; return; }
  const submitted = history.attempts.filter(item => item.submittedAt);
  const bookmarks = bookmark_data.bookmarks || [];
  const activity = progress.activity || {
    today: 0, goal: progress.dailyGoal || 10, streak: 0, bestStreak: 0, days: []
  };
  const daily_goal = progress.dailyGoal || activity.goal || 10;
  const max_activity = Math.max(1, activity.goal, ...activity.days.map(day => day.count));
  const goal_pct = Math.min(100, Math.round((activity.today / Math.max(1, activity.goal)) * 100));
  const activity_bars = activity.days.map(day => `
    <span class="activity-day ${day.count > 0 ? 'active' : ''}" title="${esc(day.date)}: ${esc(day.count)} question${day.count === 1 ? '' : 's'}">
      <i style="height:${Math.max(8, Math.round((day.count / max_activity) * 100))}%"></i>
      <small>${esc(String(day.date).slice(8))}</small>
    </span>`).join('');
  const start_recommended = async exam_id => {
    try {
      const result = await api('/api/attempts', {
        method: 'POST',
        body: JSON.stringify({ learner: learner_id(), examId: exam_id, mode: 'adaptive', count: 5 })
      });
      state.attempt = result.attempt; state.answers = {}; state.current = 0; state.results = null;
      sessionStorage.setItem(`examlab.attempt.${result.attempt.id}`, JSON.stringify(result.attempt));
      navigate(`#/attempt/${result.attempt.id}`);
    } catch (err) { say(err.message); }
  };
  app.innerHTML = `
    <section class="panel">
      <div class="row between">
        <div>
          <h1>Your learning map</h1>
          <p class="lede">Built from your attempts and doubts. Weak topics rise to the top of adaptive sessions.</p>
        </div>
        <div class="stat"><strong>${esc(progress.attempts)}</strong><span>sessions submitted</span></div>
      </div>
    </section>
    <div class="stack" style="margin-top:18px">
      <section class="panel">
        <div class="row between">
          <div>
            <h2>Daily rhythm</h2>
            <p class="muted" style="margin:0">Questions you answer in submitted sessions count toward your daily goal.</p>
          </div>
          <div class="row">
            <div class="stat"><strong>${esc(activity.streak)}</strong><span>day streak</span></div>
            <div class="stat"><strong>${esc(activity.today)}/${esc(activity.goal)}</strong><span>today</span></div>
          </div>
        </div>
        <div class="mastery-track" role="progressbar" aria-label="Daily goal" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${goal_pct}" style="margin-top:16px"><div class="mastery-fill" style="width:${goal_pct}%"></div></div>
        <div class="activity-days" aria-label="Questions practised over the last 14 days">${activity_bars}</div>
        <form id="goalForm" class="row" style="margin-top:16px;align-items:end">
          <div class="field">
            <label for="dailyGoal">Daily goal (questions)</label>
            <input id="dailyGoal" name="dailyGoal" type="number" min="1" max="500" value="${esc(daily_goal)}" required>
          </div>
          <button class="btn small" type="submit">Save goal</button>
          <span class="muted">Best streak: ${esc(activity.bestStreak)} day${activity.bestStreak === 1 ? '' : 's'}${activity.today >= activity.goal ? ' · goal reached today' : ''}</span>
        </form>
      </section>
      ${progress.recommendations.length ? `
        <section class="panel">
          <h2>Recommended next</h2>
          <div class="stack">
            ${progress.recommendations.map(rec => `
              <div class="row between" style="border-top:1px solid var(--rule);padding-top:12px">
                <div>
                  <h3 style="margin-bottom:2px">${esc(rec.examName)}</h3>
                  <p class="muted" style="margin:0">${esc(rec.reason)}</p>
                </div>
                <button class="btn small" data-start-exam="${esc(rec.examId)}">Start adaptive set</button>
              </div>`).join('')}
          </div>
        </section>` : ''}
      <section class="panel">
        <h2>Topic mastery</h2>
        ${progress.mastery.length ? `
          <div class="stack">
            ${progress.mastery.map(item => {
              const pct = Math.round(item.accuracy * 100);
              return `<div class="mastery-row">
                <div class="mastery-head"><strong>${esc(item.topic)}</strong><span>${pct}% · ${esc(item.correct)}/${esc(item.total)}</span></div>
                <div class="mastery-track"><div class="mastery-fill ${pct < 60 ? 'weak' : ''}" style="width:${pct}%"></div></div>
              </div>`;
            }).join('')}
          </div>` : `<div class="empty"><h3>No mastery data yet</h3><p class="muted">Submit a session to start building your learning map.</p><a class="btn" href="#/library">Choose an exam</a></div>`}
      </section>
      <section class="panel">
        <h2>Recent sessions</h2>
        ${submitted.length ? `
          <div class="stack">
            ${submitted.map(item => `
              <a class="session-link row between" href="#/attempts/${esc(item.id)}">
                <div><strong>${esc(item.examId === 'review' ? 'Flagged review' : item.examId)}</strong> <span class="muted">· ${esc(item.mode)} · ${esc(new Date(item.startedAt).toLocaleDateString())}</span></div>
                <span class="pill ${item.total && item.score / item.total >= .7 ? 'good' : 'warm'}">${esc(item.score ?? '–')}/${esc(item.total)}</span>
              </a>`).join('')}
          </div>` : '<p class="muted">Your submitted sessions will appear here.</p>'}
      </section>
      <section class="panel">
        <h2>Profile &amp; backup</h2>
        <p class="muted">This browser keeps your progress under a private sync code. Paste the same code on another device to continue where you left off.</p>
        <div class="stack">
          <div class="field">
            <label for="syncCode">Your sync code</label>
            <div class="row">
              <input id="syncCode" class="sync-code" value="${esc(my_id)}" readonly aria-label="Your sync code">
              <button class="btn secondary small" type="button" id="copySync">Copy code</button>
            </div>
          </div>
          <form id="switchProfileForm" class="row" style="align-items:end">
            <div class="field" style="flex:1">
              <label for="newSyncCode">Use an existing sync code</label>
              <input id="newSyncCode" placeholder="xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx" autocomplete="off" spellcheck="false">
            </div>
            <button class="btn small" type="submit">Switch profile</button>
          </form>
          <div class="row">
            <button class="btn secondary small" type="button" id="exportBackup">Download backup</button>
            <span class="muted">Includes progress, session history and ${esc(bookmarks.length)} flagged question${bookmarks.length === 1 ? '' : 's'}.</span>
          </div>
        </div>
      </section>
      ${progress.recentFacts.length ? `
        <section class="panel">
          <h2>Learning memory</h2>
          <p class="muted">Facts ExamLab remembers for you from sessions and tutor doubts.</p>
          <div class="facts">${progress.recentFacts.map(fact => `<span class="fact">${esc(fact.text)}</span>`).join('')}</div>
        </section>` : ''}
    </div>`;
  app.querySelectorAll('[data-start-exam]').forEach(button => button.addEventListener('click', () => start_recommended(button.dataset.startExam)));
  document.getElementById('goalForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const value = Number(document.getElementById('dailyGoal').value);
    if (!Number.isInteger(value) || value < 1 || value > 500) { say('Choose a daily goal between 1 and 500.'); return; }
    try {
      await api('/api/settings', { method: 'POST', body: JSON.stringify({ learner: my_id, dailyGoal: value }) });
      say('Daily goal updated.');
      await view_progress();
    } catch (err) { say(err.message); }
  });
  document.getElementById('copySync')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(my_id);
      say('Sync code copied.');
    } catch { say('Select and copy the sync code above.'); }
  });
  document.getElementById('switchProfileForm')?.addEventListener('submit', event => {
    event.preventDefault();
    const code = document.getElementById('newSyncCode').value.trim().toLowerCase();
    if (!UUID_PATTERN.test(code)) { say('Enter a valid sync code from another device.'); return; }
    localStorage.setItem(learner_key, code);
    say('Switched to that learning profile.');
    void view_progress();
  });
  document.getElementById('exportBackup')?.addEventListener('click', () => {
    download_json(`examlab-backup-${my_id.slice(0, 8)}.json`, {
      version: 1,
      exportedAt: new Date().toISOString(),
      learner: my_id,
      progress,
      attempts: history.attempts,
      bookmarks
    });
    say('Backup downloaded.');
  });
}

// ---------- Tutor ----------
async function view_tutor(params) {
  set_nav('tutor');
  const question_id = params.get('questionId') || state.tutor.questionId || '';
  const exam_id = params.get('examId') || state.tutor.examId || '';
  if (question_id && state.tutor.questionId !== question_id) {
    state.tutor.questionId = question_id;
    state.tutor.messages = [];
  }
  if (exam_id) state.tutor.examId = exam_id;
  try {
    if (!state.exams.length) await load_exams();
  } catch (err) { /* exam selector optional */ }
  if (!state.tutor.examId && state.exams.length) state.tutor.examId = state.exams[0].id;

  const question_options = () => state.tutor.examQuestions.map(q => `<option value="${esc(q.id)}" ${q.id === state.tutor.questionId ? 'selected' : ''}>${esc(q.prompt.slice(0, 110))}</option>`).join('');
  const draw = () => {
    const messages = state.tutor.messages;
    app.innerHTML = `
      <h1>Ask a tutor</h1>
      <p class="lede">Stuck on a question? The tutor explains the reasoning from the stored question bank — it never generates new papers.</p>
      <div class="tutor-layout" style="margin-top:18px">
        <aside class="panel stack">
          <div class="field">
            <label for="tutorExam">Exam</label>
            <select id="tutorExam">
              ${state.exams.map(exam => `<option value="${esc(exam.id)}" ${exam.id === state.tutor.examId ? 'selected' : ''}>${esc(exam.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="tutorQuestion">Question</label>
            <select id="tutorQuestion"><option value="">Loading…</option></select>
          </div>
          <div class="facts" id="memoryFacts"></div>
        </aside>
        <section class="panel">
          <div class="chat-log" id="chatLog">
            ${messages.length ? messages.map(message => `<div class="bubble ${message.role}">${esc(message.content)}${message.source ? `<span class="meta">${message.source === 'ai' ? 'AI tutor' : 'Question bank explanation'}</span>` : ''}</div>`).join('') : '<div class="empty"><h3>No doubts yet</h3><p class="muted">Pick a question, type what is confusing you, and ask.</p></div>'}
          </div>
          <form id="tutorForm" class="stack" style="margin-top:16px">
            <div class="field">
              <label for="tutorMessage">Your question</label>
              <textarea id="tutorMessage" placeholder="Why do we divide both sides here?"></textarea>
            </div>
            <div class="row">
              <button class="btn" type="submit" id="askBtn" ${state.tutor.busy ? 'disabled' : ''}>${state.tutor.busy ? 'Thinking…' : 'Ask the tutor'}</button>
              <button class="btn ghost small" type="button" id="clearTutor">Clear conversation</button>
            </div>
          </form>
        </section>
      </div>`;

    const exam_select = document.getElementById('tutorExam');
    const question_select = document.getElementById('tutorQuestion');
    const load_questions = async () => {
      exam_select.disabled = true;
      question_select.innerHTML = '<option value="">Loading…</option>';
      try {
        const data = await api(`/api/exams/${encodeURIComponent(state.tutor.examId)}`);
        state.tutor.examQuestions = data.questions;
        if (!data.questions.some(q => q.id === state.tutor.questionId)) state.tutor.questionId = data.questions[0]?.id || '';
        question_select.innerHTML = question_options();
        question_select.disabled = false;
      } catch (err) { question_select.innerHTML = '<option value="">Could not load questions</option>'; }
      exam_select.disabled = false;
    };
    exam_select?.addEventListener('change', () => { state.tutor.examId = exam_select.value; state.tutor.questionId = ''; state.tutor.messages = []; load_questions(); });
    question_select?.addEventListener('change', () => { state.tutor.questionId = question_select.value; state.tutor.messages = []; draw(); });
    load_questions().then(() => { if (messages.length) { const log = document.getElementById('chatLog'); log.scrollTop = log.scrollHeight; } });

    document.getElementById('tutorForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const textarea = document.getElementById('tutorMessage');
      const message = textarea.value.trim();
      if (!message) { say('Type a doubt for the tutor first.'); return; }
      if (!state.tutor.questionId) { say('Choose a question to discuss.'); return; }
      state.tutor.messages.push({ role: 'user', content: message });
      state.tutor.busy = true;
      draw();
      try {
        const result = await api('/api/tutor/explain', {
          method: 'POST',
          body: JSON.stringify({ learner: learner_id(), questionId: state.tutor.questionId, message })
        });
        state.tutor.messages.push({ role: 'assistant', content: result.reply, source: result.source });
        const facts = document.getElementById('memoryFacts');
        if (facts) facts.innerHTML = (result.memory?.facts || []).map(fact => `<span class="fact">${esc(fact.text || fact)}</span>`).join('');
        document.querySelectorAll('#chatLog').forEach(log => { log.scrollTop = log.scrollHeight; });
      } catch (err) {
        state.tutor.messages.push({ role: 'assistant', content: `Could not reach the tutor: ${err.message}` });
        say(err.message);
      } finally {
        state.tutor.busy = false;
        draw();
      }
    });
    document.getElementById('clearTutor')?.addEventListener('click', () => {
      state.tutor.messages = [];
      localStorage.removeItem('examlab.tutor');
      draw();
    });
  };
  draw();
}

// ---------- Router ----------
async function route() {
  const raw = (location.hash || '#/library').replace(/^#/, '');
  const [path, query = ''] = raw.split('?');
  const params = new URLSearchParams(query);
  const parts = path.split('/').filter(Boolean);
  set_route(null);
  if (parts[0] === 'exam' && parts[1]) return view_exam(decodeURIComponent(parts[1]));
  if (parts[0] === 'attempts' && parts[1]) return view_attempt_review(decodeURIComponent(parts[1]));
  if (parts[0] === 'attempt' && parts[1]) return view_attempt(decodeURIComponent(parts[1]));
  if (parts[0] === 'review') return view_review();
  if (parts[0] === 'progress') return view_progress();
  if (parts[0] === 'tutor') return view_tutor(params);
  return view_library();
}
window.addEventListener('hashchange', route);
route();

// ---------- PWA install and offline shell ----------
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
let install_prompt = null;
const install_button = document.getElementById('installBtn');
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  install_prompt = event;
  if (install_button) install_button.hidden = false;
});
install_button?.addEventListener('click', async () => {
  if (!install_prompt) return;
  install_prompt.prompt();
  await install_prompt.userChoice.catch(() => null);
  install_prompt = null;
  install_button.hidden = true;
});
window.addEventListener('appinstalled', () => {
  install_prompt = null;
  if (install_button) install_button.hidden = true;
});
