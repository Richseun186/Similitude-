'use strict';

const { db, getSetting, setSetting } = require('./db');
const { hashPassword, verifyPassword, createSession, destroySession, tokenFromRequest } = require('./auth');
const { computeResult, gradeFor, assignPositions, GRADE_BANDS, SCORE_MAX } = require('./grading');

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const SESSIONS_LIST = () => JSON.parse(getSetting('sessions', '["2025/2026"]'));
const TERMS_LIST = () => JSON.parse(getSetting('terms', '["First Term","Second Term","Third Term"]'));

const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

function staffOf(userId) {
  return db
    .prepare('SELECT s.*, u.name, u.email, u.phone FROM staff s JOIN users u ON u.id = s.user_id WHERE s.user_id = ?')
    .get(userId);
}

function classRow(id) {
  return db.prepare('SELECT * FROM classes WHERE id = ?').get(id);
}

function isFormTeacherOf(staff, classId) {
  if (!staff) return false;
  const c = classRow(classId);
  return !!(c && c.form_teacher_id === staff.id);
}

function hasAssignment(staff, subjectId, classId) {
  if (!staff) return false;
  return !!db
    .prepare('SELECT 1 FROM teacher_subjects WHERE staff_id = ? AND subject_id = ? AND class_id = ?')
    .get(staff.id, subjectId, classId);
}

function classPublishStatus(classId, session, term) {
  const row = db
    .prepare('SELECT * FROM class_publish WHERE class_id = ? AND session = ? AND term = ?')
    .get(classId, session, term);
  return row ? row.status : 'open';
}

function ensurePublishRow(classId, session, term) {
  db.prepare(
    'INSERT OR IGNORE INTO class_publish (class_id, session, term, status) VALUES (?, ?, ?, ?)'
  ).run(classId, session, term, 'open');
}

/** Link a parent portal account to a student (idempotent). */
function ensureParentAccount(student) {
  const existing = db.prepare("SELECT id FROM users WHERE username = ? AND role = 'parent'").get(student.admission_no);
  let userId;
  if (existing) {
    userId = existing.id;
  } else {
    userId = Number(
      db
        .prepare(
          `INSERT INTO users (username, password_hash, role, name, email, phone, must_change_password)
           VALUES (?, ?, 'parent', ?, ?, ?, 1)`
        )
        .run(student.admission_no, hashPassword(student.admission_no), student.guardian_name || 'Parent', student.guardian_email || null, student.guardian_phone || null)
        .lastInsertRowid
    );
  }
  db.prepare('INSERT OR IGNORE INTO parent_students (user_id, student_id, relationship) VALUES (?, ?, ?)').run(
    userId, student.id, 'Parent'
  );
  return userId;
}

// ---------------------------------------------------------------------------
// Report builder
// ---------------------------------------------------------------------------
function buildReport(studentId, session, term) {
  const student = db
    .prepare(
      `SELECT s.*, c.name AS class_name, c.level, c.stage, c.section, c.stream AS class_stream, c.form_teacher_id
       FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE s.id = ?`
    )
    .get(studentId);
  if (!student) return null;

  const classResults = db
    .prepare(
      `SELECT r.*, sub.name AS subject_name, sub.code AS subject_code
       FROM results r JOIN subjects sub ON sub.id = r.subject_id
       WHERE r.class_id = ? AND r.session = ? AND r.term = ?`
    )
    .all(student.class_id, session, term);

  const bySubject = {};
  for (const r of classResults) (bySubject[r.subject_id] ||= []).push(r);

  const subjectPositions = {};
  for (const sid of Object.keys(bySubject)) {
    const list = [...bySubject[sid]].sort((a, b) => b.total - a.total);
    let pos = 0, prev = null;
    list.forEach((r, i) => { if (prev === null || r.total !== prev) pos = i + 1; subjectPositions[`${sid}:${r.student_id}`] = pos; prev = r.total; });
  }

  const mine = classResults
    .filter((r) => r.student_id === studentId)
    .map((r) => ({ ...r, position: subjectPositions[`${r.subject_id}:${studentId}`] }))
    .sort((a, b) => a.subject_name.localeCompare(b.subject_name));

  const studentTotals = {};
  for (const r of classResults) studentTotals[r.student_id] = (studentTotals[r.student_id] || 0) + r.total;
  const ranked = Object.entries(studentTotals).sort((a, b) => b[1] - a[1]);
  let overallPosition = null, prevSum = null;
  ranked.forEach(([sid, sum], i) => {
    if (prevSum === null || sum !== prevSum) { overallPosition = i + 1; }
    if (String(sid) === String(studentId)) student.overall_position = overallPosition;
    prevSum = sum;
  });

  const totalSubjects = mine.length;
  const totalScore = mine.reduce((a, r) => a + r.total, 0);
  const average = totalSubjects ? +(totalScore / totalSubjects).toFixed(2) : 0;
  const overall = gradeFor(average);
  const meta = db.prepare('SELECT * FROM report_meta WHERE student_id = ? AND session = ? AND term = ?').get(studentId, session, term) || null;
  const formTeacherRow = student.form_teacher_id
    ? db.prepare('SELECT u.name FROM staff st JOIN users u ON u.id = st.user_id WHERE st.id = ?').get(student.form_teacher_id)
    : null;
  const published = totalSubjects > 0 && mine.every((r) => r.status === 'published');

  return {
    student,
    session,
    term,
    subjects: mine,
    summary: {
      totalSubjects,
      totalScore,
      average,
      overallPosition: student.overall_position || null,
      classSize: Object.keys(studentTotals).length,
      overallGrade: overall.grade,
      overallRemark: overall.remark,
    },
    meta,
    formTeacher: formTeacherRow ? formTeacherRow.name : null,
    published,
    publishStatus: classPublishStatus(student.class_id, session, term),
  };
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------
const handlers = {};

// ---- Auth ------------------------------------------------------------------
handlers.login = (req, res, { body }) => {
  const { username, password, role } = body || {};
  if (!username || !password) return res.json(400, { error: 'Username and password are required.' });
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username).trim());
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.json(401, { error: 'Invalid credentials. Please check and try again.' });
  }
  if (role && user.role !== role) {
    return res.json(403, { error: `This account is registered as a ${user.role}, not a ${role}.` });
  }
  if (!user.active) return res.json(403, { error: 'This account has been deactivated.' });

  const token = createSession(user.id, user.role);
  const meta = {};
  if (user.role === 'teacher') {
    const staff = staffOf(user.id);
    const formClass = staff ? db.prepare('SELECT id, name FROM classes WHERE form_teacher_id = ?').get(staff.id) : null;
    meta.staff = staff ? { id: staff.id, staff_no: staff.staff_no, designation: staff.designation } : null;
    meta.formClass = formClass || null;
  }
  if (user.role === 'parent') {
    meta.children = db
      .prepare(
        `SELECT s.id, s.admission_no, s.first_name, s.last_name, c.name AS class_name
         FROM parent_students ps JOIN students s ON s.id = ps.student_id
         LEFT JOIN classes c ON c.id = s.class_id WHERE ps.user_id = ?`
      )
      .all(user.id);
  }
  res.json(200, {
    token,
    user: { id: user.id, username: user.username, role: user.role, name: user.name, mustChangePassword: !!user.must_change_password },
    meta,
  });
};

handlers.logout = (req, res, { token }) => {
  destroySession(token);
  res.json(200, { ok: true });
};

handlers.me = (req, res, { user }) => {
  const meta = {};
  if (user.role === 'teacher') {
    const staff = staffOf(user.id);
    const formClass = staff ? db.prepare('SELECT id, name FROM classes WHERE form_teacher_id = ?').get(staff.id) : null;
    meta.staff = staff ? { id: staff.id, staff_no: staff.staff_no, designation: staff.designation } : null;
    meta.formClass = formClass || null;
  }
  if (user.role === 'parent') {
    meta.children = db
      .prepare(
        `SELECT s.id, s.admission_no, s.first_name, s.last_name, c.name AS class_name
         FROM parent_students ps JOIN students s ON s.id = ps.student_id
         LEFT JOIN classes c ON c.id = s.class_id WHERE ps.user_id = ?`
      )
      .all(user.id);
  }
  res.json(200, { user, meta });
};

handlers.changePassword = (req, res, { body, user }) => {
  const { currentPassword, newPassword } = body || {};
  if (!newPassword || String(newPassword).length < 6) return res.json(400, { error: 'New password must be at least 6 characters.' });
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
  if (!verifyPassword(currentPassword, row.password_hash)) return res.json(400, { error: 'Current password is incorrect.' });
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(newPassword), user.id);
  res.json(200, { ok: true });
};

// ---- Meta ------------------------------------------------------------------
handlers.meta = (req, res) => {
  res.json(200, {
    settings: {
      school_name: getSetting('school_name', 'School'),
      school_motto: getSetting('school_motto', ''),
      school_address: getSetting('school_address', ''),
      session: getSetting('session', '2025/2026'),
      term: getSetting('term', 'First Term'),
    },
    sessions: SESSIONS_LIST(),
    terms: TERMS_LIST(),
    stages: ['primary', 'junior', 'senior'],
    classStreams: ['Science', 'Arts', 'Commercial'],
    grading: GRADE_BANDS.map((b) => ({ min: b.min, grade: b.grade, remark: b.remark })),
    scoreMax: SCORE_MAX,
    classes: db.prepare('SELECT id, name, level, stage, section, stream, form_teacher_id FROM classes ORDER BY stage, level, name').all(),
    subjects: db.prepare('SELECT id, name, code, stage, category, stream FROM subjects ORDER BY stage, name').all(),
  });
};

// ---- Classes (admin) -------------------------------------------------------
handlers.listClasses = (req, res) => {
  const rows = db
    .prepare(
      `SELECT c.*, u.name AS form_teacher_name,
              (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS student_count,
              (SELECT COUNT(*) FROM class_subjects cs WHERE cs.class_id = c.id) AS subject_count
       FROM classes c
       LEFT JOIN staff st ON st.id = c.form_teacher_id
       LEFT JOIN users u ON u.id = st.user_id
       ORDER BY c.stage, c.level, c.name`
    )
    .all();
  res.json(200, { classes: rows });
};

handlers.createClass = (req, res, { body }) => {
  const { name, level, stage, section, stream, form_teacher_id } = body || {};
  if (!name || !level || !stage) return res.json(400, { error: 'name, level and stage are required.' });
  try {
    const info = db
      .prepare('INSERT INTO classes (name, level, stage, section, stream, form_teacher_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(name, level, stage, section || null, stream || null, form_teacher_id || null);
    const id = Number(info.lastInsertRowid);
    res.json(201, { class: classRow(id) });
  } catch (e) {
    res.json(400, { error: 'A class with that name already exists.' });
  }
};

handlers.updateClass = (req, res, { body, params }) => {
  const c = classRow(params.id);
  if (!c) return res.json(404, { error: 'Class not found.' });
  const { name = c.name, level = c.level, stage = c.stage, section = c.section, stream = c.stream, form_teacher_id = c.form_teacher_id } = body || {};
  db.prepare('UPDATE classes SET name = ?, level = ?, stage = ?, section = ?, stream = ?, form_teacher_id = ? WHERE id = ?')
    .run(name, level, stage, section || null, stream || null, form_teacher_id || null, c.id);
  res.json(200, { class: classRow(c.id) });
};

handlers.deleteClass = (req, res, { params }) => {
  db.prepare('DELETE FROM classes WHERE id = ?').run(params.id);
  res.json(200, { ok: true });
};

handlers.classStudents = (req, res, { params }) => {
  const students = db.prepare('SELECT * FROM students WHERE class_id = ? ORDER BY last_name, first_name').all(params.id);
  res.json(200, { students });
};

handlers.classSubjects = (req, res, { params }) => {
  const subjects = db
    .prepare(
      `SELECT sub.* FROM class_subjects cs JOIN subjects sub ON sub.id = cs.subject_id
       WHERE cs.class_id = ? ORDER BY sub.category, sub.name`
    )
    .all(params.id);
  res.json(200, { subjects });
};

handlers.setClassSubjects = (req, res, { params, body }) => {
  const ids = (body && body.subject_ids) || [];
  db.prepare('DELETE FROM class_subjects WHERE class_id = ?').run(params.id);
  const ins = db.prepare('INSERT OR IGNORE INTO class_subjects (class_id, subject_id) VALUES (?, ?)');
  for (const sid of ids) ins.run(params.id, sid);
  res.json(200, { ok: true });
};

// ---- Subjects (admin) ------------------------------------------------------
handlers.listSubjects = (req, res, { query }) => {
  let sql = 'SELECT * FROM subjects';
  const args = [];
  if (query.stage) { sql += ' WHERE stage = ?'; args.push(query.stage); }
  sql += ' ORDER BY stage, category, name';
  res.json(200, { subjects: db.prepare(sql).all(...args) });
};

handlers.createSubject = (req, res, { body }) => {
  const { name, code, stage, category, stream } = body || {};
  if (!name || !stage || !category) return res.json(400, { error: 'name, stage and category are required.' });
  try {
    const info = db.prepare('INSERT INTO subjects (name, code, stage, category, stream) VALUES (?, ?, ?, ?, ?)')
      .run(name, code || null, stage, category, stream || null);
    res.json(201, { subject: db.prepare('SELECT * FROM subjects WHERE id = ?').get(Number(info.lastInsertRowid)) });
  } catch { res.json(400, { error: 'That subject already exists for this stage.' }); }
};

handlers.updateSubject = (req, res, { body, params }) => {
  const s = db.prepare('SELECT * FROM subjects WHERE id = ?').get(params.id);
  if (!s) return res.json(404, { error: 'Subject not found.' });
  const { name = s.name, code = s.code, stage = s.stage, category = s.category, stream = s.stream } = body || {};
  db.prepare('UPDATE subjects SET name = ?, code = ?, stage = ?, category = ?, stream = ? WHERE id = ?')
    .run(name, code || null, stage, category, stream || null, s.id);
  res.json(200, { subject: db.prepare('SELECT * FROM subjects WHERE id = ?').get(s.id) });
};

handlers.deleteSubject = (req, res, { params }) => {
  db.prepare('DELETE FROM subjects WHERE id = ?').run(params.id);
  res.json(200, { ok: true });
};

// ---- Students (admin) ------------------------------------------------------
handlers.listStudents = (req, res, { query }) => {
  let sql = `SELECT s.*, c.name AS class_name, c.level AS class_level
             FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE 1=1`;
  const args = [];
  if (query.class_id) { sql += ' AND s.class_id = ?'; args.push(query.class_id); }
  if (query.q) { sql += ' AND (s.first_name LIKE ? OR s.last_name LIKE ? OR s.admission_no LIKE ?)'; const q = `%${query.q}%`; args.push(q, q, q); }
  sql += ' ORDER BY c.name, s.last_name, s.first_name';
  res.json(200, { students: db.prepare(sql).all(...args) });
};

handlers.createStudent = (req, res, { body }) => {
  const { admission_no, first_name, last_name, other_name, gender, dob, class_id, guardian_name, guardian_phone, guardian_email } = body || {};
  if (!admission_no || !first_name || !last_name) return res.json(400, { error: 'Admission number, first name and last name are required.' });
  try {
    const info = db
      .prepare(
        `INSERT INTO students (admission_no, first_name, last_name, other_name, gender, dob, class_id, guardian_name, guardian_phone, guardian_email)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(admission_no, first_name, last_name, other_name || null, gender || null, dob || null, class_id || null, guardian_name || null, guardian_phone || null, guardian_email || null);
    const student = db.prepare('SELECT * FROM students WHERE id = ?').get(Number(info.lastInsertRowid));
    ensureParentAccount(student);
    res.json(201, { student });
  } catch { res.json(400, { error: 'A student with that admission number already exists.' }); }
};

handlers.updateStudent = (req, res, { body, params }) => {
  const s = db.prepare('SELECT * FROM students WHERE id = ?').get(params.id);
  if (!s) return res.json(404, { error: 'Student not found.' });
  const merged = { ...s, ...body };
  db.prepare(
    `UPDATE students SET admission_no = ?, first_name = ?, last_name = ?, other_name = ?, gender = ?, dob = ?, class_id = ?,
     guardian_name = ?, guardian_phone = ?, guardian_email = ?, status = ? WHERE id = ?`
  ).run(merged.admission_no, merged.first_name, merged.last_name, merged.other_name || null, merged.gender || null, merged.dob || null, merged.class_id || null,
    merged.guardian_name || null, merged.guardian_phone || null, merged.guardian_email || null, merged.status || 'active', s.id);
  const student = db.prepare('SELECT * FROM students WHERE id = ?').get(s.id);
  ensureParentAccount(student);
  res.json(200, { student });
};

handlers.deleteStudent = (req, res, { params }) => {
  const s = db.prepare('SELECT id, admission_no FROM students WHERE id = ?').get(params.id);
  if (s) {
    db.prepare('DELETE FROM students WHERE id = ?').run(s.id);
    db.prepare("DELETE FROM users WHERE username = ? AND role = 'parent'").run(s.admission_no);
  }
  res.json(200, { ok: true });
};

// ---- Teachers (admin) ------------------------------------------------------
handlers.listTeachers = (req, res) => {
  const teachers = db
    .prepare(
      `SELECT st.id, st.staff_no, st.designation, u.id AS user_id, u.name, u.email, u.phone,
              (SELECT c.name FROM classes c WHERE c.form_teacher_id = st.id) AS form_class,
              (SELECT COUNT(*) FROM teacher_subjects ts WHERE ts.staff_id = st.id) AS assignment_count
       FROM staff st JOIN users u ON u.id = st.user_id ORDER BY st.staff_no`
    )
    .all();
  res.json(200, { teachers });
};

handlers.createTeacher = (req, res, { body }) => {
  const { name, username, email, phone, staff_no, password, designation = 'subject_teacher' } = body || {};
  if (!name) return res.json(400, { error: 'Teacher name is required.' });
  const uname = username || (email ? String(email).split('@')[0] : name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, ''));
  const uniqName = db.prepare('SELECT 1 FROM users WHERE username = ?').get(uname) ? `${uname}.${Date.now().toString().slice(-4)}` : uname;
  try {
    const userId = Number(
      db.prepare(`INSERT INTO users (username, password_hash, role, name, email, phone) VALUES (?, ?, 'teacher', ?, ?, ?)`)
        .run(uniqName, hashPassword(password || 'teacher123'), name, email || null, phone || null).lastInsertRowid
    );
    const info = db.prepare('INSERT INTO staff (user_id, staff_no, designation) VALUES (?, ?, ?)')
      .run(userId, staff_no || `STF/${Date.now().toString().slice(-4)}`, designation);
    res.json(201, { teacher: { id: Number(info.lastInsertRowid), name, username: uniqName, designation } });
  } catch (e) { res.json(400, { error: 'Unable to create teacher (duplicate staff number?).' }); }
};

handlers.updateTeacher = (req, res, { body, params }) => {
  const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(params.id);
  if (!staff) return res.json(404, { error: 'Teacher not found.' });
  const { name, email, phone, staff_no, designation, form_class_id } = { ...staff, ...body };
  db.prepare('UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ?').run(name, email || null, phone || null, staff.user_id);
  db.prepare('UPDATE staff SET staff_no = ?, designation = ? WHERE id = ?').run(staff_no || null, designation || 'subject_teacher', staff.id);
  db.prepare('UPDATE classes SET form_teacher_id = NULL WHERE form_teacher_id = ?').run(staff.id);
  if (form_class_id) db.prepare('UPDATE classes SET form_teacher_id = ? WHERE id = ?').run(staff.id, form_class_id);
  res.json(200, { ok: true });
};

handlers.deleteTeacher = (req, res, { params }) => {
  const staff = db.prepare('SELECT * FROM staff WHERE id = ?').get(params.id);
  if (staff) db.prepare('DELETE FROM users WHERE id = ?').run(staff.user_id);
  res.json(200, { ok: true });
};

handlers.teacherAssignments = (req, res, { params }) => {
  const assignments = db
    .prepare(
      `SELECT ts.id, ts.subject_id, ts.class_id, sub.name AS subject_name, sub.code AS subject_code,
              c.name AS class_name
       FROM teacher_subjects ts JOIN subjects sub ON sub.id = ts.subject_id JOIN classes c ON c.id = ts.class_id
       WHERE ts.staff_id = ? ORDER BY c.name, sub.name`
    )
    .all(params.id);
  res.json(200, { assignments });
};

handlers.addTeacherAssignment = (req, res, { params, body }) => {
  const { subject_id, class_id } = body || {};
  if (!subject_id || !class_id) return res.json(400, { error: 'subject_id and class_id are required.' });
  db.prepare('INSERT OR IGNORE INTO teacher_subjects (staff_id, subject_id, class_id) VALUES (?, ?, ?)').run(params.id, subject_id, class_id);
  db.prepare('INSERT OR IGNORE INTO class_subjects (class_id, subject_id) VALUES (?, ?)').run(class_id, subject_id);
  res.json(201, { ok: true });
};

handlers.deleteAssignment = (req, res, { params }) => {
  db.prepare('DELETE FROM teacher_subjects WHERE id = ?').run(params.id);
  res.json(200, { ok: true });
};

// ---- Admin overview & results ---------------------------------------------
handlers.adminOverview = (req, res) => {
  const session = getSetting('session');
  const term = getSetting('term');
  const counts = {
    students: db.prepare("SELECT COUNT(*) AS n FROM students WHERE status = 'active'").get().n,
    teachers: db.prepare('SELECT COUNT(*) AS n FROM staff').get().n,
    classes: db.prepare('SELECT COUNT(*) AS n FROM classes').get().n,
    subjects: db.prepare('SELECT COUNT(*) AS n FROM subjects').get().n,
    results: db.prepare('SELECT COUNT(*) AS n FROM results WHERE session = ? AND term = ?').get(session, term).n,
  };
  const byClass = db
    .prepare(
      `SELECT c.id, c.name, c.stage, c.stream, u.name AS form_teacher,
              (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS students,
              (SELECT COUNT(*) FROM class_subjects cs WHERE cs.class_id = c.id) AS subjects,
              COALESCE((SELECT cp.status FROM class_publish cp WHERE cp.class_id = c.id AND cp.session = ? AND cp.term = ?), 'open') AS publish_status,
              (SELECT COUNT(*) FROM results r WHERE r.class_id = c.id AND r.session = ? AND r.term = ?) AS result_count
       FROM classes c LEFT JOIN staff st ON st.id = c.form_teacher_id LEFT JOIN users u ON u.id = st.user_id
       ORDER BY c.stage, c.level, c.name`
    )
    .all(session, term, session, term);
  const gradeDistribution = db
    .prepare(`SELECT grade, COUNT(*) AS n FROM results WHERE session = ? AND term = ? GROUP BY grade ORDER BY grade`)
    .all(session, term);
  res.json(200, { session, term, counts, byClass, gradeDistribution });
};

handlers.listResults = (req, res, { query }) => {
  const { class_id, subject_id, session = getSetting('session'), term = getSetting('term'), student_id } = query;
  let sql = `SELECT r.*, s.admission_no, s.first_name, s.last_name, sub.name AS subject_name, c.name AS class_name
             FROM results r JOIN students s ON s.id = r.student_id JOIN subjects sub ON sub.id = r.subject_id
             JOIN classes c ON c.id = r.class_id WHERE r.session = ? AND r.term = ?`;
  const args = [session, term];
  if (class_id) { sql += ' AND r.class_id = ?'; args.push(class_id); }
  if (subject_id) { sql += ' AND r.subject_id = ?'; args.push(subject_id); }
  if (student_id) { sql += ' AND r.student_id = ?'; args.push(student_id); }
  sql += ' ORDER BY c.name, s.last_name, sub.name';
  res.json(200, { results: db.prepare(sql).all(...args) });
};

handlers.publishClass = (req, res, { body, user }) => {
  const { class_id, session = getSetting('session'), term = getSetting('term') } = body || {};
  if (!class_id) return res.json(400, { error: 'class_id is required.' });
  ensurePublishRow(class_id, session, term);
  const staff = staffOf(user.id);
  db.prepare('UPDATE class_publish SET status = ?, published_by = ?, updated_at = ? WHERE class_id = ? AND session = ? AND term = ?')
    .run('published', staff ? staff.id : null, now(), class_id, session, term);
  db.prepare("UPDATE results SET status = 'published' WHERE class_id = ? AND session = ? AND term = ?").run(class_id, session, term);
  res.json(200, { ok: true });
};

handlers.unpublishClass = (req, res, { body }) => {
  const { class_id, session = getSetting('session'), term = getSetting('term') } = body || {};
  if (!class_id) return res.json(400, { error: 'class_id is required.' });
  ensurePublishRow(class_id, session, term);
  db.prepare('UPDATE class_publish SET status = ?, updated_at = ? WHERE class_id = ? AND session = ? AND term = ?')
    .run('open', now(), class_id, session, term);
  db.prepare("UPDATE results SET status = 'draft' WHERE class_id = ? AND session = ? AND term = ?").run(class_id, session, term);
  res.json(200, { ok: true });
};

handlers.getSettings = (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  res.json(200, { settings: out });
};

handlers.updateSettings = (req, res, { body }) => {
  for (const [k, v] of Object.entries(body || {})) setSetting(k, v);
  res.json(200, { ok: true });
};

// ---- Teacher portal --------------------------------------------------------
handlers.teacherProfile = (req, res, { user }) => {
  const staff = staffOf(user.id);
  if (!staff) return res.json(404, { error: 'No staff record linked to this account.' });
  const assignments = db
    .prepare(
      `SELECT ts.id, ts.subject_id, ts.class_id, sub.name AS subject_name, sub.code AS subject_code, c.name AS class_name, c.stage
       FROM teacher_subjects ts JOIN subjects sub ON sub.id = ts.subject_id JOIN classes c ON c.id = ts.class_id
       WHERE ts.staff_id = ? ORDER BY c.name, sub.name`
    )
    .all(staff.id);
  const formClass = db.prepare('SELECT id, name, level, stage, stream FROM classes WHERE form_teacher_id = ?').get(staff.id) || null;
  res.json(200, { staff: { id: staff.id, staff_no: staff.staff_no, designation: staff.designation, name: staff.name }, assignments, formClass });
};

handlers.teacherEntry = (req, res, { user, query }) => {
  const staff = staffOf(user.id);
  const { subject_id, class_id, session = getSetting('session'), term = getSetting('term') } = query;
  if (!subject_id || !class_id) return res.json(400, { error: 'subject_id and class_id are required.' });
  const allowed = hasAssignment(staff, Number(subject_id), Number(class_id)) || isFormTeacherOf(staff, Number(class_id));
  if (!allowed) return res.json(403, { error: 'You are not assigned to this subject and class.' });
  const students = db.prepare('SELECT id, admission_no, first_name, last_name FROM students WHERE class_id = ? ORDER BY last_name, first_name').all(class_id);
  const existing = db.prepare('SELECT * FROM results WHERE class_id = ? AND subject_id = ? AND session = ? AND term = ?').all(class_id, subject_id, session, term);
  const map = Object.fromEntries(existing.map((r) => [r.student_id, r]));
  const rows = students.map((s) => ({ student: s, result: map[s.id] || null }));
  res.json(200, { session, term, publishStatus: classPublishStatus(Number(class_id), session, term), scoreMax: SCORE_MAX, rows });
};

handlers.teacherSaveEntry = (req, res, { user, body }) => {
  const staff = staffOf(user.id);
  const { subject_id, class_id, session = getSetting('session'), term = getSetting('term'), records = [] } = body || {};
  if (!subject_id || !class_id) return res.json(400, { error: 'subject_id and class_id are required.' });
  const allowed = hasAssignment(staff, Number(subject_id), Number(class_id)) || isFormTeacherOf(staff, Number(class_id));
  if (!allowed) return res.json(403, { error: 'You are not assigned to this subject and class.' });
  if (classPublishStatus(Number(class_id), session, term) === 'published') {
    return res.json(403, { error: 'Results for this class have been published and can no longer be edited.' });
  }
  const upsert = db.prepare(
    `INSERT INTO results (student_id, subject_id, class_id, session, term, ca1, ca2, exam, total, grade, entered_by, status, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)
     ON CONFLICT(student_id, subject_id, session, term)
     DO UPDATE SET ca1 = excluded.ca1, ca2 = excluded.ca2, exam = excluded.exam, total = excluded.total,
                   grade = excluded.grade, entered_by = excluded.entered_by, updated_at = excluded.updated_at`
  );
  for (const rec of records) {
    const r = computeResult({ ca1: rec.ca1, ca2: rec.ca2, exam: rec.exam });
    upsert.run(rec.student_id, subject_id, class_id, session, term, r.ca1, r.ca2, r.exam, r.total, r.grade, staff ? staff.id : null, now());
  }
  res.json(200, { ok: true, saved: records.length });
};

handlers.teacherClassStudents = (req, res, { user, params }) => {
  const staff = staffOf(user.id);
  if (user.role !== 'admin' && !isFormTeacherOf(staff, Number(params.classId))) {
    return res.json(403, { error: 'Only the form teacher of this class can view it here.' });
  }
  const students = db.prepare('SELECT id, admission_no, first_name, last_name, gender FROM students WHERE class_id = ? ORDER BY last_name, first_name').all(params.classId);
  res.json(200, { students, publishStatus: classPublishStatus(Number(params.classId), req.query.session || getSetting('session'), req.query.term || getSetting('term')) });
};

handlers.teacherBroadsheet = (req, res, { user, params, query }) => {
  const staff = staffOf(user.id);
  const classId = Number(params.classId);
  if (user.role !== 'admin' && !isFormTeacherOf(staff, classId)) {
    return res.json(403, { error: 'Only the form teacher of this class can view the broadsheet.' });
  }
  const session = query.session || getSetting('session');
  const term = query.term || getSetting('term');
  const cls = classRow(classId);
  const students = db.prepare('SELECT id, admission_no, first_name, last_name FROM students WHERE class_id = ? ORDER BY last_name, first_name').all(classId);
  const subjects = db
    .prepare('SELECT sub.id, sub.name, sub.code FROM class_subjects cs JOIN subjects sub ON sub.id = cs.subject_id WHERE cs.class_id = ? ORDER BY sub.name')
    .all(classId);
  const results = db.prepare('SELECT * FROM results WHERE class_id = ? AND session = ? AND term = ?').all(classId, session, term);
  const cell = {};
  for (const r of results) cell[`${r.student_id}:${r.subject_id}`] = r;

  const rows = students.map((s) => {
    const scores = subjects.map((sub) => cell[`${s.id}:${sub.id}`] || null);
    const total = scores.reduce((a, r) => a + (r ? r.total : 0), 0);
    const avg = subjects.length ? +(total / subjects.length).toFixed(2) : 0;
    const { grade } = gradeFor(avg);
    return { student: s, scores, total, average: avg, grade };
  });
  assignPositions(rows.map((r) => ({ total: r.total, _ref: r }))).forEach((x) => { x._ref.position = x.position; });

  res.json(200, {
    class: cls, session, term, subjects,
    publishStatus: classPublishStatus(classId, session, term),
    rows, grading: GRADE_BANDS,
  });
};

handlers.teacherReportMeta = (req, res, { user, params, query }) => {
  const staff = staffOf(user.id);
  const classId = Number(params.classId);
  if (user.role !== 'admin' && !isFormTeacherOf(staff, classId)) return res.json(403, { error: 'Not permitted for this class.' });
  const session = query.session || getSetting('session');
  const term = query.term || getSetting('term');
  const rows = db
    .prepare(
      `SELECT s.id AS student_id, s.admission_no, s.first_name, s.last_name, rm.attendance_present, rm.attendance_total, rm.form_teacher_comment
       FROM students s LEFT JOIN report_meta rm ON rm.student_id = s.id AND rm.session = ? AND rm.term = ?
       WHERE s.class_id = ? ORDER BY s.last_name, s.first_name`
    )
    .all(session, term, classId);
  res.json(200, { session, term, rows });
};

handlers.teacherSaveReportMeta = (req, res, { user, params, body }) => {
  const staff = staffOf(user.id);
  const classId = Number(params.classId);
  if (user.role !== 'admin' && !isFormTeacherOf(staff, classId)) return res.json(403, { error: 'Not permitted for this class.' });
  const { session = getSetting('session'), term = getSetting('term'), records = [] } = body || {};
  const up = db.prepare(
    `INSERT INTO report_meta (student_id, class_id, session, term, attendance_present, attendance_total, form_teacher_comment)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(student_id, session, term)
     DO UPDATE SET attendance_present = excluded.attendance_present, attendance_total = excluded.attendance_total,
                   form_teacher_comment = excluded.form_teacher_comment`
  );
  for (const rec of records) {
    up.run(rec.student_id, classId, session, term, rec.attendance_present || 0, rec.attendance_total || 0, rec.form_teacher_comment || '');
  }
  res.json(200, { ok: true });
};

handlers.teacherSubmitClass = (req, res, { user, params, body }) => {
  const staff = staffOf(user.id);
  const classId = Number(params.classId);
  if (user.role !== 'admin' && !isFormTeacherOf(staff, classId)) return res.json(403, { error: 'Not permitted for this class.' });
  const { session = getSetting('session'), term = getSetting('term') } = body || {};
  ensurePublishRow(classId, session, term);
  db.prepare('UPDATE class_publish SET status = ?, submitted_by = ?, updated_at = ? WHERE class_id = ? AND session = ? AND term = ?')
    .run('submitted', staff ? staff.id : null, now(), classId, session, term);
  res.json(200, { ok: true });
};

// ---- Parent portal ---------------------------------------------------------
handlers.parentChildren = (req, res, { user }) => {
  const children = db
    .prepare(
      `SELECT s.id, s.admission_no, s.first_name, s.last_name, s.gender, s.dob,
              c.name AS class_name, c.level, c.stage, c.stream AS class_stream, ps.relationship
       FROM parent_students ps JOIN students s ON s.id = ps.student_id
       LEFT JOIN classes c ON c.id = s.class_id WHERE ps.user_id = ?`
    )
    .all(user.id);
  res.json(200, { children, sessions: SESSIONS_LIST(), terms: TERMS_LIST(), current: { session: getSetting('session'), term: getSetting('term') } });
};

handlers.parentReport = (req, res, { user, params, query }) => {
  const link = db.prepare('SELECT 1 FROM parent_students WHERE user_id = ? AND student_id = ?').get(user.id, params.id);
  if (!link) return res.json(403, { error: 'This student is not linked to your account.' });
  const session = query.session || getSetting('session');
  const term = query.term || getSetting('term');
  const report = buildReport(Number(params.id), session, term);
  if (!report) return res.json(404, { error: 'Student not found.' });
  if (!report.published) {
    return res.json(200, { ...report, subjects: [], summary: { ...report.summary, totalSubjects: 0, totalScore: 0, average: 0, overallPosition: null, overallGrade: null, overallRemark: null }, hidden: true });
  }
  res.json(200, report);
};

// ---- Shared / admin report -------------------------------------------------
handlers.report = (req, res, { user, query }) => {
  const studentId = Number(query.student_id);
  if (!studentId) return res.json(400, { error: 'student_id is required.' });
  const session = query.session || getSetting('session');
  const term = query.term || getSetting('term');
  if (user.role === 'parent') {
    const link = db.prepare('SELECT 1 FROM parent_students WHERE user_id = ? AND student_id = ?').get(user.id, studentId);
    if (!link) return res.json(403, { error: 'Not permitted.' });
  }
  if (user.role === 'teacher') {
    const staff = staffOf(user.id);
    const st = db.prepare('SELECT class_id FROM students WHERE id = ?').get(studentId);
    const teaches = st && db.prepare('SELECT 1 FROM teacher_subjects WHERE staff_id = ? AND class_id = ?').get(staff.id, st.class_id);
    if (!isFormTeacherOf(staff, st ? st.class_id : -1) && !teaches) return res.json(403, { error: 'Not permitted.' });
  }
  const report = buildReport(studentId, session, term);
  if (!report) return res.json(404, { error: 'Student not found.' });
  res.json(200, report);
};

// ---------------------------------------------------------------------------
// Route table.  roles: null = public, otherwise array of allowed roles.
// ---------------------------------------------------------------------------
const routes = [
  ['POST', '/api/auth/login', null, 'login'],
  ['POST', '/api/auth/logout', ['admin', 'teacher', 'parent'], 'logout'],
  ['GET', '/api/auth/me', ['admin', 'teacher', 'parent'], 'me'],
  ['POST', '/api/auth/change-password', ['admin', 'teacher', 'parent'], 'changePassword'],
  ['GET', '/api/meta', null, 'meta'],

  // Classes
  ['GET', '/api/classes', ['admin', 'teacher'], 'listClasses'],
  ['POST', '/api/classes', ['admin'], 'createClass'],
  ['PUT', '/api/classes/:id', ['admin'], 'updateClass'],
  ['DELETE', '/api/classes/:id', ['admin'], 'deleteClass'],
  ['GET', '/api/classes/:id/students', ['admin', 'teacher'], 'classStudents'],
  ['GET', '/api/classes/:id/subjects', ['admin', 'teacher'], 'classSubjects'],
  ['PUT', '/api/classes/:id/subjects', ['admin'], 'setClassSubjects'],

  // Subjects
  ['GET', '/api/subjects', ['admin', 'teacher'], 'listSubjects'],
  ['POST', '/api/subjects', ['admin'], 'createSubject'],
  ['PUT', '/api/subjects/:id', ['admin'], 'updateSubject'],
  ['DELETE', '/api/subjects/:id', ['admin'], 'deleteSubject'],

  // Students
  ['GET', '/api/students', ['admin', 'teacher'], 'listStudents'],
  ['POST', '/api/students', ['admin'], 'createStudent'],
  ['PUT', '/api/students/:id', ['admin'], 'updateStudent'],
  ['DELETE', '/api/students/:id', ['admin'], 'deleteStudent'],

  // Teachers
  ['GET', '/api/teachers', ['admin'], 'listTeachers'],
  ['POST', '/api/teachers', ['admin'], 'createTeacher'],
  ['PUT', '/api/teachers/:id', ['admin'], 'updateTeacher'],
  ['DELETE', '/api/teachers/:id', ['admin'], 'deleteTeacher'],
  ['GET', '/api/teachers/:id/assignments', ['admin'], 'teacherAssignments'],
  ['POST', '/api/teachers/:id/assignments', ['admin'], 'addTeacherAssignment'],
  ['DELETE', '/api/assignments/:id', ['admin'], 'deleteAssignment'],

  // Admin
  ['GET', '/api/admin/overview', ['admin'], 'adminOverview'],
  ['GET', '/api/results', ['admin', 'teacher'], 'listResults'],
  ['POST', '/api/admin/publish', ['admin'], 'publishClass'],
  ['POST', '/api/admin/unpublish', ['admin'], 'unpublishClass'],
  ['GET', '/api/settings', ['admin'], 'getSettings'],
  ['PUT', '/api/settings', ['admin'], 'updateSettings'],

  // Teacher
  ['GET', '/api/teacher/profile', ['teacher'], 'teacherProfile'],
  ['GET', '/api/teacher/entry', ['teacher', 'admin'], 'teacherEntry'],
  ['POST', '/api/teacher/entry', ['teacher', 'admin'], 'teacherSaveEntry'],
  ['GET', '/api/teacher/class/:classId/students', ['teacher', 'admin'], 'teacherClassStudents'],
  ['GET', '/api/teacher/class/:classId/broadsheet', ['teacher', 'admin'], 'teacherBroadsheet'],
  ['GET', '/api/teacher/class/:classId/report-meta', ['teacher', 'admin'], 'teacherReportMeta'],
  ['POST', '/api/teacher/class/:classId/report-meta', ['teacher', 'admin'], 'teacherSaveReportMeta'],
  ['POST', '/api/teacher/class/:classId/submit', ['teacher', 'admin'], 'teacherSubmitClass'],

  // Parent
  ['GET', '/api/parent/children', ['parent'], 'parentChildren'],
  ['GET', '/api/parent/students/:id/report', ['parent'], 'parentReport'],

  // Shared
  ['GET', '/api/report', ['admin', 'teacher', 'parent'], 'report'],
];

function matchPath(pattern, path) {
  const p = pattern.split('/').filter(Boolean);
  const a = path.split('/').filter(Boolean);
  if (p.length !== a.length) return null;
  const params = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(':')) params[p[i].slice(1)] = decodeURIComponent(a[i]);
    else if (p[i] !== a[i]) return null;
  }
  return params;
}

module.exports = { routes, matchPath, handlers, buildReport, staffOf };
