-- Additive only. No public view or review foreign key.
CREATE TABLE IF NOT EXISTS workshop_feedback (
  id TEXT PRIMARY KEY,
  resource TEXT NOT NULL CHECK(resource IN ('personal','facilitator')),
  helpful INTEGER CHECK(helpful BETWEEN 1 AND 5),
  valuable TEXT NOT NULL CHECK(length(valuable)<=600),
  improve TEXT NOT NULL CHECK(length(improve)<=600),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workshop_feedback_age ON workshop_feedback(created_at);
