# ExamLab

ExamLab is a Cloudflare-deployable exam practice app with a curated question bank. It ships with **24 exams and 120 verified multiple-choice questions** (SAT, ACT, GRE, JEE, NEET, UPSC, GATE, AP, CBSE, AWS and more) so the app never needs AI to write a question paper. AI is used only to explain doubts against the stored question, answer and explanation.

## What it does

- **Question bank** — browse and filter exams by category or search; preview topics before starting.
- **Practice sessions** — practice (untimed), timed (60 seconds per question), adaptive (weak topics first) or review (only flagged questions). Keyboard shortcuts `1–4`/`A–D`, `Enter` and arrow keys work during a session.
- **Grading and review** — every attempt is scored against the stored answer key and shows the worked explanation. Past sessions reopen from the progress page for review.
- **Flagged review notebook** — flag missed or tricky questions, save a note on each, and practise just that set later.
- **Progress dashboard** — daily goal and 14-day activity strip, streak and best streak, topic mastery bars, weak topics, recommendations, session history and learned facts.
- **Profile sync and backup** — copy the browser's learner sync code to continue on another device, or download a JSON backup of progress, attempts and flagged questions.
- **PWA / offline shell** — installable with an app manifest, icons and a service worker that caches the shell and public question bank while keeping learner data network-only.
- **AI tutor** — asks the configured model to explain a stored question in the learner's own context. It is explicitly instructed **never to generate a question paper or new exam questions**. Without an API key, or if the AI request fails, a deterministic explanation from the question bank is returned instead.
- **Personal learning memory** — attempts and tutor doubts are stored as learner facts in D1. When `LONGMEMORY_URL` is configured, the tutor also recalls context from and ingests exchanges into a LongMemory server.

## Stack

- Cloudflare Workers (`src/worker.ts` → `src/app.ts`)
- Cloudflare D1 (SQLite) for exams, questions, attempts, mastery, tutor messages and learner facts
- Static assets (`public/`) served by Workers Assets with SPA fallback
- No runtime dependencies — Web APIs only

## Local development

Requires Node.js 22 or newer.

```sh
npm install
npm run seed                 # regenerate migrations/0002_seed.sql from seed/catalog.json
npm test                     # build seed + run all tests against an in-memory D1 shim
npx wrangler d1 migrations apply examlab-db --local
npm run dev                  # local Worker + assets on http://localhost:8787
```

`npm test` uses `tests/helpers/d1.mjs`, a thin `node:sqlite` shim implementing the D1 API surface used by the Worker.

## Deploy to Cloudflare

```sh
npm install
npx wrangler login
npx wrangler d1 create examlab-db
```

Copy the returned `database_id` into `wrangler.toml` under `[[d1_databases]]`, then:

```sh
npm run db:migrate:remote      # or: npx wrangler d1 migrations apply examlab-db --remote
npm run deploy
```

### Configuration

Set variables in `wrangler.toml` `[vars]` and secrets with `wrangler secret put`.

| Variable | Purpose | Default |
| --- | --- | --- |
| `AI_API_KEY` | OpenAI-compatible key for the tutor. Omit to use the deterministic bank explanation. | — |
| `AI_BASE_URL` | OpenAI-compatible base URL (HTTPS, or HTTP on loopback). | `https://llm.leaflow.cloud/v1` |
| `AI_MODEL` | Chat model used for explanations. | `deepseek-v4.1-flash` |
| `LONGMEMORY_URL` | Optional LongMemory server base URL with `/v1/recall` and `/v1/ingest`. | — |
| `LONGMEMORY_TOKEN` | Optional bearer token for LongMemory. | — |

The default AI configuration targets Leaflow (`deepseek-v4.1-flash`), the same provider PageLM uses.

## API

All responses are JSON. Learner identifiers are UUIDs generated in the browser and stored in `localStorage`; no account is required.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Service status, exam and question counts |
| GET | `/api/exams?category=` | Catalog with question counts and categories |
| GET | `/api/exams/:id` | Exam metadata and questions without answers |
| POST | `/api/attempts` | Start a session: `{learner, examId, count?, mode?}`. `mode: "review"` uses flagged questions and needs no `examId` |
| GET | `/api/attempts?learner=` | Recent attempts for a learner |
| GET | `/api/attempts/:id?learner=` | Reopen a submitted attempt and its graded results |
| POST | `/api/attempts/:id/submit` | Grade answers, update mastery, return explanations |
| GET | `/api/progress?learner=` | Daily goal/activity, mastery, weak topics, recommendations, recent facts |
| GET | `/api/bookmarks?learner=` | Flagged questions with notes, answers and explanations |
| POST | `/api/bookmarks` | Add or update a flag: `{learner, questionId, note?}` |
| DELETE | `/api/bookmarks/:questionId?learner=` | Remove a flag |
| GET | `/api/settings?learner=` | Learner settings (default daily goal of 10 questions) |
| POST | `/api/settings` | Update settings: `{learner, dailyGoal}` (1–500) |
| POST | `/api/tutor/explain` | Explain a stored question: `{learner, questionId, message}` |
| GET | `/api/tutor/history?learner=` | Recent tutor conversation for a learner |

## Adding exams and questions

Edit `seed/catalog.json` (exams and questions), then run `npm run seed` to regenerate `migrations/0002_seed.sql`. Apply the migration with Wrangler. Each question needs four options, a 0-based answer index, an explanation, hint and tags.

## Project layout

```
src/worker.ts            Worker entry point
src/app.ts               HTTP API, grading, adaptive selection, tutor, memory
migrations/0001_schema.sql
migrations/0002_seed.sql generated catalog seed
seed/catalog.json        curated exams and questions
scripts/build-seed.mjs   validates catalog and writes seed SQL
public/                  single-page frontend (HTML, CSS, JS)
tests/                   node:test API tests and D1 shim
```
