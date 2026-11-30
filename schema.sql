-- ---------------------------------------------------------------------------
-- School Result Management System - Cloudflare D1 schema
-- Apply with:
--   npx wrangler d1 execute school-result-system --local  --file=./schema.sql
--   npx wrangler d1 execute school-result-system --remote --file=./schema.sql
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL,             -- admin | teacher | parent
  name          TEXT NOT NULL,
  email         TEXT,
  phone         TEXT,
  must_change_password INTEGER DEFAULT 0,
  active        INTEGER DEFAULT 1,
  created_at    TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS subjects (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  name     TEXT NOT NULL,
  code     TEXT,
  stage    TEXT NOT NULL,                  -- primary | junior | senior | all
  category TEXT NOT NULL,                  -- core | elective
  stream   TEXT,                           -- science | arts | commercial | vocational | general
  UNIQUE(name, stage)
);

CREATE TABLE IF NOT EXISTS staff (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER UNIQUE NOT NULL,
  staff_no    TEXT UNIQUE,
  designation TEXT NOT NULL DEFAULT 'subject_teacher',  -- form_teacher | subject_teacher | both
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS classes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT UNIQUE NOT NULL,    -- JSS1A
  level           TEXT NOT NULL,           -- JSS1
  stage           TEXT NOT NULL,           -- primary | junior | senior
  section         TEXT,                    -- A / B
  stream          TEXT,                    -- Science / Arts / Commercial (senior only)
  form_teacher_id INTEGER,
  FOREIGN KEY (form_teacher_id) REFERENCES staff(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS students (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  admission_no   TEXT UNIQUE NOT NULL,
  first_name     TEXT NOT NULL,
  last_name      TEXT NOT NULL,
  other_name     TEXT,
  gender         TEXT,
  dob            TEXT,
  class_id       INTEGER,
  guardian_name  TEXT,
  guardian_phone TEXT,
  guardian_email TEXT,
  status         TEXT DEFAULT 'active',    -- active | graduated | withdrawn
  created_at     TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS parent_students (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL,
  student_id   INTEGER NOT NULL,
  relationship TEXT DEFAULT 'Parent',
  UNIQUE(user_id, student_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS teacher_subjects (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id   INTEGER NOT NULL,
  subject_id INTEGER NOT NULL,
  class_id   INTEGER NOT NULL,
  UNIQUE(staff_id, subject_id, class_id),
  FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE CASCADE,
  FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
  FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS class_subjects (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id   INTEGER NOT NULL,
  subject_id INTEGER NOT NULL,
  UNIQUE(class_id, subject_id),
  FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE,
  FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS results (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id INTEGER NOT NULL,
  subject_id INTEGER NOT NULL,
  class_id   INTEGER NOT NULL,
  session    TEXT NOT NULL,
  term       TEXT NOT NULL,
  ca1        REAL DEFAULT 0,
  ca2        REAL DEFAULT 0,
  exam       REAL DEFAULT 0,
  total      REAL DEFAULT 0,
  grade      TEXT,
  entered_by INTEGER,
  status     TEXT DEFAULT 'draft',         -- draft | published
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(student_id, subject_id, session, term),
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS report_meta (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id           INTEGER NOT NULL,
  class_id             INTEGER NOT NULL,
  session              TEXT NOT NULL,
  term                 TEXT NOT NULL,
  attendance_present   INTEGER DEFAULT 0,
  attendance_total     INTEGER DEFAULT 0,
  form_teacher_comment TEXT,
  principal_comment    TEXT,
  next_term_begins     TEXT,
  UNIQUE(student_id, session, term),
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS class_publish (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id     INTEGER NOT NULL,
  session      TEXT NOT NULL,
  term         TEXT NOT NULL,
  status       TEXT DEFAULT 'open',        -- open | submitted | published
  submitted_by INTEGER,
  published_by INTEGER,
  updated_at   TEXT DEFAULT (datetime('now')),
  UNIQUE(class_id, session, term),
  FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  role       TEXT,
  created_at TEXT,
  expires_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Failed-login tracking for brute-force protection (keyed by username).
CREATE TABLE IF NOT EXISTS login_attempts (
  key           TEXT PRIMARY KEY,
  attempts      INTEGER NOT NULL DEFAULT 0,
  window_start  TEXT NOT NULL,
  blocked_until TEXT
);

CREATE INDEX IF NOT EXISTS idx_results_lookup ON results(student_id, session, term);
CREATE INDEX IF NOT EXISTS idx_results_class ON results(class_id, session, term);
CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_id);
