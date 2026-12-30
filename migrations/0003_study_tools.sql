-- Study tools: flagged question notebook and per-learner settings.
CREATE TABLE IF NOT EXISTS bookmarks (
  learner TEXT NOT NULL,
  question_id TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (learner, question_id)
);

CREATE INDEX IF NOT EXISTS bookmarks_learner_created ON bookmarks(learner, created_at DESC);

CREATE TABLE IF NOT EXISTS learner_settings (
  learner TEXT PRIMARY KEY,
  daily_goal INTEGER NOT NULL DEFAULT 10,
  updated_at INTEGER NOT NULL
);
