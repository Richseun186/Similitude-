'use strict';

import { getSetting, setSetting } from './db.js';
import {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  loginLockSeconds,
  recordLoginFailure,
  clearLoginFailures,
} from './auth.js';
import { computeResult, gradeFor, assignPositions, GRADE_BANDS, SCORE_MAX } from './grading.js';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const json = (status, data) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });

const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

const sessionsList = async (env) => JSON.parse(await getSetting(env, 'sessions', '["2025/2026"]'));
const termsList = async (env) => JSON.parse(await getSetting(env, 'terms', '["First Term","Second Term","Third Term"]'));

async function staffOf(env, userId) {
  return env.DB.prepare(
    'SELECT s.*, u.name, u.email, u.phone FROM staff s JOIN users u ON u.id = s.user_id WHERE s.user_id = ?'
  )
    .bind(userId)
    .first();
}

async function classRow(env, id) {
  return env.DB.prepare('SELECT * FROM classes WHERE id = ?').bind(id).first();
}

async function isFormTeacherOf(env, staff, classId) {
  if (!staff) return false;
  const c = await classRow(env, classId);
  return !!(c && c.form_teacher_id === staff.id);
}

async function hasAssignment(env, staff, subjectId, classId) {
  if (!staff) return false;
  const row = await env.DB.prepare(
    'SELECT 1 AS ok FROM teacher_subjects WHERE staff_id = ? AND subject_id = ? AND class_id = ?'
  )
    .bind(staff.id, subjectId, classId)
    .first();
  return !!row;
}

async function classPublishStatus(env, classId, session, term) {
  const row = await env.DB.prepare(
    'SELECT * FROM class_publish WHERE class_id = ? AND session = ? AND term = ?'
  )
    .bind(classId, session, term)
    .first();
  return row ? row.status : 'open';
}

async function ensurePublishRow(env, classId, session, term) {
  await env.DB.prepare(
    'INSERT OR IGNORE INTO class_publish (class_id, session, term, status) VALUES (?, ?, ?, ?)'
  )
    .bind(classId, session, term, 'open')
    .run();
}

/** Link a parent portal account to a student (idempotent). */
async function ensureParentAccount(env, student) {
  const existing = await env.DB.prepare("SELECT id FROM users WHERE username = ? AND role = 'parent'")
    .bind(student.admission_no)
    .first();
  let userId;
  if (existing) {
    userId = existing.id;
  } else {
    const created = await env.DB.prepare(
      `INSERT INTO users (username, password_hash, role, name, email, phone, must_change_password)
       VALUES (?, ?, 'parent', ?, ?, ?, 1) RETURNING id`
    )
      .bind(
        student.admission_no,
        hashPassword(student.admission_no),
        student.guardian_name || 'Parent',
        student.guardian_email || null,
        student.guardian_phone || null
      )
      .first();
    userId = created.id;
  }
  await env.DB.prepare('INSERT OR IGNORE INTO parent_students (user_id, student_id, relationship) VALUES (?, ?, ?)')
    .bind(userId, student.id, 'Parent')
    .run();
  return userId;
}

// ---------------------------------------------------------------------------
// Report builder
// ---------------------------------------------------------------------------
async function buildReport(env, studentId, session, term) {
  const student = await env.DB.prepare(
    `SELECT s.*, c.name AS class_name, c.level, c.stage, c.section, c.stream AS class_stream, c.form_teacher_id
     FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE s.id = ?`
  )
    .bind(studentId)
    .first();
  if (!student) return null;

  const classResults = (
    await env.DB.prepare(
      `SELECT r.*, sub.name AS subject_name, sub.code AS subject_code
       FROM results r JOIN subjects sub ON sub.id = r.subject_id
       WHERE r.class_id = ? AND r.session = ? AND r.term = ?`
    )
      .bind(student.class_id, session, term)
      .all()
  ).results;

  const bySubject = {};
  for (const r of classResults) (bySubject[r.subject_id] ||= []).push(r);

  const subjectPositions = {};
  for (const sid of Object.keys(bySubject)) {
    const list = [...bySubject[sid]].sort((a, b) => b.total - a.total);
    let pos = 0;
    let prev = null;
    list.forEach((r, i) => {
      if (prev === null || r.total !== prev) pos = i + 1;
      subjectPositions[`${sid}:${r.student_id}`] = pos;
      prev = r.total;
    });
  }

  const mine = classResults
    .filter((r) => r.student_id === studentId)
    .map((r) => ({ ...r, position: subjectPositions[`${r.subject_id}:${studentId}`] }))
    .sort((a, b) => a.subject_name.localeCompare(b.subject_name));

  const studentTotals = {};
  for (const r of classResults) studentTotals[r.student_id] = (studentTotals[r.student_id] || 0) + r.total;
  const ranked = Object.entries(studentTotals).sort((a, b) => b[1] - a[1]);
  let overallPosition = null;
  let prevSum = null;
  ranked.forEach(([sid, sum], i) => {
    if (prevSum === null || sum !== prevSum) overallPosition = i + 1;
    if (String(sid) === String(studentId)) student.overall_position = overallPosition;
    prevSum = sum;
  });

  const totalSubjects = mine.length;
  const totalScore = mine.reduce((a, r) => a + r.total, 0);
  const average = totalSubjects ? +(totalScore / totalSubjects).toFixed(2) : 0;
  const overall = gradeFor(average);
  const meta = (await env.DB.prepare('SELECT * FROM report_meta WHERE student_id = ? AND session = ? AND term = ?')
    .bind(studentId, session, term)
    .first()) || null;
  const formTeacherRow = student.form_teacher_id
    ? await env.DB.prepare('SELECT u.name FROM staff st JOIN users u ON u.id = st.user_id WHERE st.id = ?')
        .bind(student.form_teacher_id)
        .first()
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
    publishStatus: await classPublishStatus(env, student.class_id, session, term),
  };
}

// ---------------------------------------------------------------------------
// Route handlers.  Each returns a Fetch API Response.
// ---------------------------------------------------------------------------
const handlers = {};

// ---- Auth ------------------------------------------------------------------
handlers.login = async ({ env, body }) => {
  const { username, password, role } = body || {};
  if (!username || !password) return json(400, { error: 'Username and password are required.' });
  const loginKey = String(username).trim().toLowerCase();

  // Reject while the account is locked out from repeated failures.
  const lockedFor = await loginLockSeconds(env, loginKey);
  if (lockedFor) {
    return json(429, { error: `Too many failed attempts. Please try again in ${Math.ceil(lockedFor / 60)} minute(s).` });
  }

  const user = await env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(String(username).trim()).first();
  if (!user || !verifyPassword(password, user.password_hash)) {
    const lockSeconds = await recordLoginFailure(env, loginKey);
    if (lockSeconds) {
      return json(429, { error: `Too many failed attempts. Please try again in ${Math.ceil(lockSeconds / 60)} minute(s).` });
    }
    return json(401, { error: 'Invalid credentials. Please check and try again.' });
  }
  if (role && user.role !== role) {
    return json(403, { error: `This account is registered as a ${user.role}, not a ${role}.` });
  }
  if (!user.active) return json(403, { error: 'This account has been deactivated.' });

  await clearLoginFailures(env, loginKey);
  const token = await createSession(env, user.id, user.role);
  const meta = {};
  if (user.role === 'teacher') {
    const staff = await staffOf(env, user.id);
    const formClass = staff
      ? await env.DB.prepare('SELECT id, name FROM classes WHERE form_teacher_id = ?').bind(staff.id).first()
      : null;
    meta.staff = staff ? { id: staff.id, staff_no: staff.staff_no, designation: staff.designation } : null;
    meta.formClass = formClass || null;
  }
  if (user.role === 'parent') {
    meta.children = (
      await env.DB.prepare(
        `SELECT s.id, s.admission_no, s.first_name, s.last_name, c.name AS class_name
         FROM parent_students ps JOIN students s ON s.id = ps.student_id
         LEFT JOIN classes c ON c.id = s.class_id WHERE ps.user_id = ?`
      )
        .bind(user.id)
        .all()
    ).results;
  }
  return json(200, {
    token,
    user: { id: user.id, username: user.username, role: user.role, name: user.name, mustChangePassword: !!user.must_change_password },
    meta,
  });
};

handlers.logout = async ({ env, token }) => {
  await destroySession(env, token);
  return json(200, { ok: true });
};

handlers.me = async ({ env, user }) => {
  const meta = {};
  if (user.role === 'teacher') {
    const staff = await staffOf(env, user.id);
    const formClass = staff
      ? await env.DB.prepare('SELECT id, name FROM classes WHERE form_teacher_id = ?').bind(staff.id).first()
      : null;
    meta.staff = staff ? { id: staff.id, staff_no: staff.staff_no, designation: staff.designation } : null;
    meta.formClass = formClass || null;
  }
  if (user.role === 'parent') {
    meta.children = (
      await env.DB.prepare(
        `SELECT s.id, s.admission_no, s.first_name, s.last_name, c.name AS class_name
         FROM parent_students ps JOIN students s ON s.id = ps.student_id
         LEFT JOIN classes c ON c.id = s.class_id WHERE ps.user_id = ?`
      )
        .bind(user.id)
        .all()
    ).results;
  }
  return json(200, {
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      name: user.name,
      email: user.email,
      phone: user.phone,
      mustChangePassword: !!user.must_change_password,
    },
    meta,
  });
};

handlers.changePassword = async ({ env, body, user }) => {
  const { currentPassword, newPassword } = body || {};
  if (!newPassword || String(newPassword).length < 6) return json(400, { error: 'New password must be at least 6 characters.' });
  const row = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
  if (!verifyPassword(currentPassword, row.password_hash)) return json(400, { error: 'Current password is incorrect.' });
  await env.DB.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?')
    .bind(hashPassword(newPassword), user.id)
    .run();
  return json(200, { ok: true });
};

// ---- Meta ------------------------------------------------------------------
handlers.meta = async ({ env }) => {
  return json(200, {
    settings: {
      school_name: await getSetting(env, 'school_name', 'School'),
      school_motto: await getSetting(env, 'school_motto', ''),
      school_address: await getSetting(env, 'school_address', ''),
      session: await getSetting(env, 'session', '2025/2026'),
      term: await getSetting(env, 'term', 'First Term'),
    },
    sessions: await sessionsList(env),
    terms: await termsList(env),
    stages: ['primary', 'junior', 'senior'],
    classStreams: ['Science', 'Arts', 'Commercial'],
    grading: GRADE_BANDS.map((b) => ({ min: b.min, grade: b.grade, remark: b.remark })),
    scoreMax: SCORE_MAX,
    classes: (await env.DB.prepare('SELECT id, name, level, stage, section, stream, form_teacher_id FROM classes ORDER BY stage, level, name').all()).results,
    subjects: (await env.DB.prepare('SELECT id, name, code, stage, category, stream FROM subjects ORDER BY stage, name').all()).results,
  });
};

// ---- Classes (admin) -------------------------------------------------------
handlers.listClasses = async ({ env }) => {
  const rows = (
    await env.DB.prepare(
      `SELECT c.*, u.name AS form_teacher_name,
              (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS student_count,
              (SELECT COUNT(*) FROM class_subjects cs WHERE cs.class_id = c.id) AS subject_count
       FROM classes c
       LEFT JOIN staff st ON st.id = c.form_teacher_id
       LEFT JOIN users u ON u.id = st.user_id
       ORDER BY c.stage, c.level, c.name`
    ).all()
  ).results;
  return json(200, { classes: rows });
};

handlers.createClass = async ({ env, body }) => {
  const { name, level, stage, section, stream, form_teacher_id } = body || {};
  if (!name || !level || !stage) return json(400, { error: 'name, level and stage are required.' });
  try {
    const created = await env.DB.prepare(
      'INSERT INTO classes (name, level, stage, section, stream, form_teacher_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING id'
    )
      .bind(name, level, stage, section || null, stream || null, form_teacher_id || null)
      .first();
    return json(201, { class: await classRow(env, created.id) });
  } catch {
    return json(400, { error: 'A class with that name already exists.' });
  }
};

handlers.updateClass = async ({ env, body, params }) => {
  const c = await classRow(env, params.id);
  if (!c) return json(404, { error: 'Class not found.' });
  const { name = c.name, level = c.level, stage = c.stage, section = c.section, stream = c.stream, form_teacher_id = c.form_teacher_id } = body || {};
  await env.DB.prepare('UPDATE classes SET name = ?, level = ?, stage = ?, section = ?, stream = ?, form_teacher_id = ? WHERE id = ?')
    .bind(name, level, stage, section || null, stream || null, form_teacher_id || null, c.id)
    .run();
  return json(200, { class: await classRow(env, c.id) });
};

handlers.deleteClass = async ({ env, params }) => {
  await env.DB.prepare('DELETE FROM classes WHERE id = ?').bind(params.id).run();
  return json(200, { ok: true });
};

handlers.classStudents = async ({ env, params }) => {
  const students = (
    await env.DB.prepare('SELECT * FROM students WHERE class_id = ? ORDER BY last_name, first_name').bind(params.id).all()
  ).results;
  return json(200, { students });
};

handlers.classSubjects = async ({ env, params }) => {
  const subjects = (
    await env.DB.prepare(
      `SELECT sub.* FROM class_subjects cs JOIN subjects sub ON sub.id = cs.subject_id
       WHERE cs.class_id = ? ORDER BY sub.category, sub.name`
    )
      .bind(params.id)
      .all()
  ).results;
  return json(200, { subjects });
};

handlers.setClassSubjects = async ({ env, params, body }) => {
  const ids = (body && body.subject_ids) || [];
  const stmts = [env.DB.prepare('DELETE FROM class_subjects WHERE class_id = ?').bind(params.id)];
  for (const sid of ids) {
    stmts.push(env.DB.prepare('INSERT OR IGNORE INTO class_subjects (class_id, subject_id) VALUES (?, ?)').bind(params.id, sid));
  }
  await env.DB.batch(stmts);
  return json(200, { ok: true });
};

// ---- Subjects (admin) ------------------------------------------------------
handlers.listSubjects = async ({ env, query }) => {
  let sql = 'SELECT * FROM subjects';
  const args = [];
  if (query.stage) {
    sql += ' WHERE stage = ?';
    args.push(query.stage);
  }
  sql += ' ORDER BY stage, category, name';
  const subjects = (await env.DB.prepare(sql).bind(...args).all()).results;
  return json(200, { subjects });
};

handlers.createSubject = async ({ env, body }) => {
  const { name, code, stage, category, stream } = body || {};
  if (!name || !stage || !category) return json(400, { error: 'name, stage and category are required.' });
  try {
    const subject = await env.DB.prepare(
      'INSERT INTO subjects (name, code, stage, category, stream) VALUES (?, ?, ?, ?, ?) RETURNING *'
    )
      .bind(name, code || null, stage, category, stream || null)
      .first();
    return json(201, { subject });
  } catch {
    return json(400, { error: 'That subject already exists for this stage.' });
  }
};

handlers.updateSubject = async ({ env, body, params }) => {
  const s = await env.DB.prepare('SELECT * FROM subjects WHERE id = ?').bind(params.id).first();
  if (!s) return json(404, { error: 'Subject not found.' });
  const { name = s.name, code = s.code, stage = s.stage, category = s.category, stream = s.stream } = body || {};
  await env.DB.prepare('UPDATE subjects SET name = ?, code = ?, stage = ?, category = ?, stream = ? WHERE id = ?')
    .bind(name, code || null, stage, category, stream || null, s.id)
    .run();
  return json(200, { subject: await env.DB.prepare('SELECT * FROM subjects WHERE id = ?').bind(s.id).first() });
};

handlers.deleteSubject = async ({ env, params }) => {
  await env.DB.prepare('DELETE FROM subjects WHERE id = ?').bind(params.id).run();
  return json(200, { ok: true });
};

// ---- Students (admin) ------------------------------------------------------
handlers.listStudents = async ({ env, query }) => {
  let sql = `SELECT s.*, c.name AS class_name, c.level AS class_level
             FROM students s LEFT JOIN classes c ON c.id = s.class_id WHERE 1=1`;
  const args = [];
  if (query.class_id) {
    sql += ' AND s.class_id = ?';
    args.push(query.class_id);
  }
  if (query.q) {
    sql += ' AND (s.first_name LIKE ? OR s.last_name LIKE ? OR s.admission_no LIKE ?)';
    const q = `%${query.q}%`;
    args.push(q, q, q);
  }
  sql += ' ORDER BY c.name, s.last_name, s.first_name';
  const students = (await env.DB.prepare(sql).bind(...args).all()).results;
  return json(200, { students });
};

handlers.createStudent = async ({ env, body }) => {
  const { admission_no, first_name, last_name, other_name, gender, dob, class_id, guardian_name, guardian_phone, guardian_email } = body || {};
  if (!admission_no || !first_name || !last_name) return json(400, { error: 'Admission number, first name and last name are required.' });
  try {
    const student = await env.DB.prepare(
      `INSERT INTO students (admission_no, first_name, last_name, other_name, gender, dob, class_id, guardian_name, guardian_phone, guardian_email)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
    )
      .bind(admission_no, first_name, last_name, other_name || null, gender || null, dob || null, class_id || null, guardian_name || null, guardian_phone || null, guardian_email || null)
      .first();
    await ensureParentAccount(env, student);
    return json(201, { student });
  } catch {
    return json(400, { error: 'A student with that admission number already exists.' });
  }
};

handlers.updateStudent = async ({ env, body, params }) => {
  const s = await env.DB.prepare('SELECT * FROM students WHERE id = ?').bind(params.id).first();
  if (!s) return json(404, { error: 'Student not found.' });
  const merged = { ...s, ...body };
  await env.DB.prepare(
    `UPDATE students SET admission_no = ?, first_name = ?, last_name = ?, other_name = ?, gender = ?, dob = ?, class_id = ?,
     guardian_name = ?, guardian_phone = ?, guardian_email = ?, status = ? WHERE id = ?`
  )
    .bind(
      merged.admission_no,
      merged.first_name,
      merged.last_name,
      merged.other_name || null,
      merged.gender || null,
      merged.dob || null,
      merged.class_id || null,
      merged.guardian_name || null,
      merged.guardian_phone || null,
      merged.guardian_email || null,
      merged.status || 'active',
      s.id
    )
    .run();
  const student = await env.DB.prepare('SELECT * FROM students WHERE id = ?').bind(s.id).first();
  await ensureParentAccount(env, student);
  return json(200, { student });
};

handlers.deleteStudent = async ({ env, params }) => {
  const s = await env.DB.prepare('SELECT id, admission_no FROM students WHERE id = ?').bind(params.id).first();
  if (s) {
    await env.DB.prepare('DELETE FROM students WHERE id = ?').bind(s.id).run();
    await env.DB.prepare("DELETE FROM users WHERE username = ? AND role = 'parent'").bind(s.admission_no).run();
  }
  return json(200, { ok: true });
};

// ---- Teachers (admin) ------------------------------------------------------
handlers.listTeachers = async ({ env }) => {
  const teachers = (
    await env.DB.prepare(
      `SELECT st.id, st.staff_no, st.designation, u.id AS user_id, u.name, u.email, u.phone,
              (SELECT c.name FROM classes c WHERE c.form_teacher_id = st.id) AS form_class,
              (SELECT COUNT(*) FROM teacher_subjects ts WHERE ts.staff_id = st.id) AS assignment_count
       FROM staff st JOIN users u ON u.id = st.user_id ORDER BY st.staff_no`
    ).all()
  ).results;
  return json(200, { teachers });
};

handlers.createTeacher = async ({ env, body }) => {
  const { name, username, email, phone, staff_no, password, designation = 'subject_teacher' } = body || {};
  if (!name) return json(400, { error: 'Teacher name is required.' });
  const uname = username || (email ? String(email).split('@')[0] : name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, ''));
  const taken = await env.DB.prepare('SELECT 1 AS ok FROM users WHERE username = ?').bind(uname).first();
  const uniqName = taken ? `${uname}.${Date.now().toString().slice(-4)}` : uname;
  try {
    const user = await env.DB.prepare(
      `INSERT INTO users (username, password_hash, role, name, email, phone) VALUES (?, ?, 'teacher', ?, ?, ?) RETURNING id`
    )
      .bind(uniqName, hashPassword(password || 'teacher123'), name, email || null, phone || null)
      .first();
    const staff = await env.DB.prepare('INSERT INTO staff (user_id, staff_no, designation) VALUES (?, ?, ?) RETURNING id')
      .bind(user.id, staff_no || `STF/${Date.now().toString().slice(-4)}`, designation)
      .first();
    return json(201, { teacher: { id: staff.id, name, username: uniqName, designation } });
  } catch {
    return json(400, { error: 'Unable to create teacher (duplicate staff number?).' });
  }
};

handlers.updateTeacher = async ({ env, body, params }) => {
  const staff = await env.DB.prepare('SELECT * FROM staff WHERE id = ?').bind(params.id).first();
  if (!staff) return json(404, { error: 'Teacher not found.' });
  const { name, email, phone, staff_no, designation, form_class_id } = { ...staff, ...body };
  await env.DB.prepare('UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ?')
    .bind(name, email || null, phone || null, staff.user_id)
    .run();
  await env.DB.prepare('UPDATE staff SET staff_no = ?, designation = ? WHERE id = ?')
    .bind(staff_no || null, designation || 'subject_teacher', staff.id)
    .run();
  await env.DB.prepare('UPDATE classes SET form_teacher_id = NULL WHERE form_teacher_id = ?').bind(staff.id).run();
  if (form_class_id) {
    await env.DB.prepare('UPDATE classes SET form_teacher_id = ? WHERE id = ?').bind(staff.id, form_class_id).run();
  }
  return json(200, { ok: true });
};

handlers.deleteTeacher = async ({ env, params }) => {
  const staff = await env.DB.prepare('SELECT * FROM staff WHERE id = ?').bind(params.id).first();
  if (staff) await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(staff.user_id).run();
  return json(200, { ok: true });
};

handlers.teacherAssignments = async ({ env, params }) => {
  const assignments = (
    await env.DB.prepare(
      `SELECT ts.id, ts.subject_id, ts.class_id, sub.name AS subject_name, sub.code AS subject_code,
              c.name AS class_name
       FROM teacher_subjects ts JOIN subjects sub ON sub.id = ts.subject_id JOIN classes c ON c.id = ts.class_id
       WHERE ts.staff_id = ? ORDER BY c.name, sub.name`
    )
      .bind(params.id)
      .all()
  ).results;
  return json(200, { assignments });
};

handlers.addTeacherAssignment = async ({ env, params, body }) => {
  const { subject_id, class_id } = body || {};
  if (!subject_id || !class_id) return json(400, { error: 'subject_id and class_id are required.' });
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO teacher_subjects (staff_id, subject_id, class_id) VALUES (?, ?, ?)').bind(params.id, subject_id, class_id),
    env.DB.prepare('INSERT OR IGNORE INTO class_subjects (class_id, subject_id) VALUES (?, ?)').bind(class_id, subject_id),
  ]);
  return json(201, { ok: true });
};

handlers.deleteAssignment = async ({ env, params }) => {
  await env.DB.prepare('DELETE FROM teacher_subjects WHERE id = ?').bind(params.id).run();
  return json(200, { ok: true });
};

// ---- Admin overview & results ---------------------------------------------
handlers.adminOverview = async ({ env }) => {
  const session = await getSetting(env, 'session');
  const term = await getSetting(env, 'term');
  const [students, teachers, classes, subjects, results] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS n FROM students WHERE status = 'active'"),
    env.DB.prepare('SELECT COUNT(*) AS n FROM staff'),
    env.DB.prepare('SELECT COUNT(*) AS n FROM classes'),
    env.DB.prepare('SELECT COUNT(*) AS n FROM subjects'),
    env.DB.prepare('SELECT COUNT(*) AS n FROM results WHERE session = ? AND term = ?').bind(session, term),
  ]);
  const counts = {
    students: students.results[0].n,
    teachers: teachers.results[0].n,
    classes: classes.results[0].n,
    subjects: subjects.results[0].n,
    results: results.results[0].n,
  };
  const byClass = (
    await env.DB.prepare(
      `SELECT c.id, c.name, c.stage, c.stream, u.name AS form_teacher,
              (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id) AS students,
              (SELECT COUNT(*) FROM class_subjects cs WHERE cs.class_id = c.id) AS subjects,
              COALESCE((SELECT cp.status FROM class_publish cp WHERE cp.class_id = c.id AND cp.session = ? AND cp.term = ?), 'open') AS publish_status,
              (SELECT COUNT(*) FROM results r WHERE r.class_id = c.id AND r.session = ? AND r.term = ?) AS result_count
       FROM classes c LEFT JOIN staff st ON st.id = c.form_teacher_id LEFT JOIN users u ON u.id = st.user_id
       ORDER BY c.stage, c.level, c.name`
    )
      .bind(session, term, session, term)
      .all()
  ).results;
  const gradeDistribution = (
    await env.DB.prepare(`SELECT grade, COUNT(*) AS n FROM results WHERE session = ? AND term = ? GROUP BY grade ORDER BY grade`)
      .bind(session, term)
      .all()
  ).results;
  return json(200, { session, term, counts, byClass, gradeDistribution });
};

handlers.listResults = async ({ env, query }) => {
  const session = query.session || (await getSetting(env, 'session'));
  const term = query.term || (await getSetting(env, 'term'));
  const { class_id, subject_id, student_id } = query;
  let sql = `SELECT r.*, s.admission_no, s.first_name, s.last_name, sub.name AS subject_name, c.name AS class_name
             FROM results r JOIN students s ON s.id = r.student_id JOIN subjects sub ON sub.id = r.subject_id
             JOIN classes c ON c.id = r.class_id WHERE r.session = ? AND r.term = ?`;
  const args = [session, term];
  if (class_id) {
    sql += ' AND r.class_id = ?';
    args.push(class_id);
  }
  if (subject_id) {
    sql += ' AND r.subject_id = ?';
    args.push(subject_id);
  }
  if (student_id) {
    sql += ' AND r.student_id = ?';
    args.push(student_id);
  }
  sql += ' ORDER BY c.name, s.last_name, sub.name';
  const results = (await env.DB.prepare(sql).bind(...args).all()).results;
  return json(200, { results });
};

handlers.publishClass = async ({ env, body, user }) => {
  const b = body || {};
  const class_id = b.class_id;
  const session = b.session || (await getSetting(env, 'session'));
  const term = b.term || (await getSetting(env, 'term'));
  if (!class_id) return json(400, { error: 'class_id is required.' });
  await ensurePublishRow(env, class_id, session, term);
  const staff = await staffOf(env, user.id);
  await env.DB.batch([
    env.DB.prepare('UPDATE class_publish SET status = ?, published_by = ?, updated_at = ? WHERE class_id = ? AND session = ? AND term = ?')
      .bind('published', staff ? staff.id : null, now(), class_id, session, term),
    env.DB.prepare("UPDATE results SET status = 'published' WHERE class_id = ? AND session = ? AND term = ?").bind(class_id, session, term),
  ]);
  return json(200, { ok: true });
};

handlers.unpublishClass = async ({ env, body }) => {
  const b = body || {};
  const class_id = b.class_id;
  const session = b.session || (await getSetting(env, 'session'));
  const term = b.term || (await getSetting(env, 'term'));
  if (!class_id) return json(400, { error: 'class_id is required.' });
  await ensurePublishRow(env, class_id, session, term);
  await env.DB.batch([
    env.DB.prepare('UPDATE class_publish SET status = ?, updated_at = ? WHERE class_id = ? AND session = ? AND term = ?')
      .bind('open', now(), class_id, session, term),
    env.DB.prepare("UPDATE results SET status = 'draft' WHERE class_id = ? AND session = ? AND term = ?").bind(class_id, session, term),
  ]);
  return json(200, { ok: true });
};

handlers.getSettings = async ({ env }) => {
  const rows = (await env.DB.prepare('SELECT key, value FROM settings').all()).results;
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return json(200, { settings: out });
};

handlers.updateSettings = async ({ env, body }) => {
  const entries = Object.entries(body || {});
  if (entries.length) {
    await env.DB.batch(
      entries.map(([k, v]) =>
        env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, String(v))
      )
    );
  }
  return json(200, { ok: true });
};

// ---- Teacher portal --------------------------------------------------------
handlers.teacherProfile = async ({ env, user }) => {
  const staff = await staffOf(env, user.id);
  if (!staff) return json(404, { error: 'No staff record linked to this account.' });
  const assignments = (
    await env.DB.prepare(
      `SELECT ts.id, ts.subject_id, ts.class_id, sub.name AS subject_name, sub.code AS subject_code, c.name AS class_name, c.stage
       FROM teacher_subjects ts JOIN subjects sub ON sub.id = ts.subject_id JOIN classes c ON c.id = ts.class_id
       WHERE ts.staff_id = ? ORDER BY c.name, sub.name`
    )
      .bind(staff.id)
      .all()
  ).results;
  const formClass = (await env.DB.prepare('SELECT id, name, level, stage, stream FROM classes WHERE form_teacher_id = ?').bind(staff.id).first()) || null;
  return json(200, { staff: { id: staff.id, staff_no: staff.staff_no, designation: staff.designation, name: staff.name }, assignments, formClass });
};

handlers.teacherEntry = async ({ env, user, query }) => {
  const staff = await staffOf(env, user.id);
  const subject_id = query.subject_id;
  const class_id = query.class_id;
  const session = query.session || (await getSetting(env, 'session'));
  const term = query.term || (await getSetting(env, 'term'));
  if (!subject_id || !class_id) return json(400, { error: 'subject_id and class_id are required.' });
  const allowed = (await hasAssignment(env, staff, Number(subject_id), Number(class_id))) || (await isFormTeacherOf(env, staff, Number(class_id)));
  if (!allowed) return json(403, { error: 'You are not assigned to this subject and class.' });
  const students = (
    await env.DB.prepare('SELECT id, admission_no, first_name, last_name FROM students WHERE class_id = ? ORDER BY last_name, first_name').bind(class_id).all()
  ).results;
  const existing = (
    await env.DB.prepare('SELECT * FROM results WHERE class_id = ? AND subject_id = ? AND session = ? AND term = ?')
      .bind(class_id, subject_id, session, term)
      .all()
  ).results;
  const map = Object.fromEntries(existing.map((r) => [r.student_id, r]));
  const rows = students.map((s) => ({ student: s, result: map[s.id] || null }));
  return json(200, { session, term, publishStatus: await classPublishStatus(env, Number(class_id), session, term), scoreMax: SCORE_MAX, rows });
};

handlers.teacherSaveEntry = async ({ env, user, body }) => {
  const staff = await staffOf(env, user.id);
  const b = body || {};
  const subject_id = b.subject_id;
  const class_id = b.class_id;
  const session = b.session || (await getSetting(env, 'session'));
  const term = b.term || (await getSetting(env, 'term'));
  const records = b.records || [];
  if (!subject_id || !class_id) return json(400, { error: 'subject_id and class_id are required.' });
  const allowed = (await hasAssignment(env, staff, Number(subject_id), Number(class_id))) || (await isFormTeacherOf(env, staff, Number(class_id)));
  if (!allowed) return json(403, { error: 'You are not assigned to this subject and class.' });
  if ((await classPublishStatus(env, Number(class_id), session, term)) === 'published') {
    return json(403, { error: 'Results for this class have been published and can no longer be edited.' });
  }
  const stmts = records.map((rec) => {
    const r = computeResult({ ca1: rec.ca1, ca2: rec.ca2, exam: rec.exam });
    return env.DB.prepare(
      `INSERT INTO results (student_id, subject_id, class_id, session, term, ca1, ca2, exam, total, grade, entered_by, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)
       ON CONFLICT(student_id, subject_id, session, term)
       DO UPDATE SET ca1 = excluded.ca1, ca2 = excluded.ca2, exam = excluded.exam, total = excluded.total,
                     grade = excluded.grade, entered_by = excluded.entered_by, updated_at = excluded.updated_at`
    ).bind(rec.student_id, subject_id, class_id, session, term, r.ca1, r.ca2, r.exam, r.total, r.grade, staff ? staff.id : null, now());
  });
  if (stmts.length) await env.DB.batch(stmts);
  return json(200, { ok: true, saved: records.length });
};

handlers.teacherClassStudents = async ({ env, user, params, query }) => {
  const staff = await staffOf(env, user.id);
  if (user.role !== 'admin' && !(await isFormTeacherOf(env, staff, Number(params.classId)))) {
    return json(403, { error: 'Only the form teacher of this class can view it here.' });
  }
  const students = (
    await env.DB.prepare('SELECT id, admission_no, first_name, last_name, gender FROM students WHERE class_id = ? ORDER BY last_name, first_name')
      .bind(params.classId)
      .all()
  ).results;
  const session = query.session || (await getSetting(env, 'session'));
  const term = query.term || (await getSetting(env, 'term'));
  return json(200, { students, publishStatus: await classPublishStatus(env, Number(params.classId), session, term) });
};

handlers.teacherBroadsheet = async ({ env, user, params, query }) => {
  const staff = await staffOf(env, user.id);
  const classId = Number(params.classId);
  if (user.role !== 'admin' && !(await isFormTeacherOf(env, staff, classId))) {
    return json(403, { error: 'Only the form teacher of this class can view the broadsheet.' });
  }
  const session = query.session || (await getSetting(env, 'session'));
  const term = query.term || (await getSetting(env, 'term'));
  const cls = await classRow(env, classId);
  const students = (
    await env.DB.prepare('SELECT id, admission_no, first_name, last_name FROM students WHERE class_id = ? ORDER BY last_name, first_name').bind(classId).all()
  ).results;
  const subjects = (
    await env.DB.prepare('SELECT sub.id, sub.name, sub.code FROM class_subjects cs JOIN subjects sub ON sub.id = cs.subject_id WHERE cs.class_id = ? ORDER BY sub.name')
      .bind(classId)
      .all()
  ).results;
  const results = (await env.DB.prepare('SELECT * FROM results WHERE class_id = ? AND session = ? AND term = ?').bind(classId, session, term).all()).results;
  const cell = {};
  for (const r of results) cell[`${r.student_id}:${r.subject_id}`] = r;

  const rows = students.map((s) => {
    const scores = subjects.map((sub) => cell[`${s.id}:${sub.id}`] || null);
    const total = scores.reduce((a, r) => a + (r ? r.total : 0), 0);
    const avg = subjects.length ? +(total / subjects.length).toFixed(2) : 0;
    const { grade } = gradeFor(avg);
    return { student: s, scores, total, average: avg, grade };
  });
  assignPositions(rows.map((r) => ({ total: r.total, _ref: r }))).forEach((x) => {
    x._ref.position = x.position;
  });

  return json(200, {
    class: cls,
    session,
    term,
    subjects,
    publishStatus: await classPublishStatus(env, classId, session, term),
    rows,
    grading: GRADE_BANDS,
  });
};

handlers.teacherReportMeta = async ({ env, user, params, query }) => {
  const staff = await staffOf(env, user.id);
  const classId = Number(params.classId);
  if (user.role !== 'admin' && !(await isFormTeacherOf(env, staff, classId))) return json(403, { error: 'Not permitted for this class.' });
  const session = query.session || (await getSetting(env, 'session'));
  const term = query.term || (await getSetting(env, 'term'));
  const rows = (
    await env.DB.prepare(
      `SELECT s.id AS student_id, s.admission_no, s.first_name, s.last_name, rm.attendance_present, rm.attendance_total, rm.form_teacher_comment
       FROM students s LEFT JOIN report_meta rm ON rm.student_id = s.id AND rm.session = ? AND rm.term = ?
       WHERE s.class_id = ? ORDER BY s.last_name, s.first_name`
    )
      .bind(session, term, classId)
      .all()
  ).results;
  return json(200, { session, term, rows });
};

handlers.teacherSaveReportMeta = async ({ env, user, params, body }) => {
  const staff = await staffOf(env, user.id);
  const classId = Number(params.classId);
  if (user.role !== 'admin' && !(await isFormTeacherOf(env, staff, classId))) return json(403, { error: 'Not permitted for this class.' });
  const b = body || {};
  const session = b.session || (await getSetting(env, 'session'));
  const term = b.term || (await getSetting(env, 'term'));
  const records = b.records || [];
  const stmts = records.map((rec) =>
    env.DB.prepare(
      `INSERT INTO report_meta (student_id, class_id, session, term, attendance_present, attendance_total, form_teacher_comment)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(student_id, session, term)
       DO UPDATE SET attendance_present = excluded.attendance_present, attendance_total = excluded.attendance_total,
                     form_teacher_comment = excluded.form_teacher_comment`
    ).bind(rec.student_id, classId, session, term, rec.attendance_present || 0, rec.attendance_total || 0, rec.form_teacher_comment || '')
  );
  if (stmts.length) await env.DB.batch(stmts);
  return json(200, { ok: true });
};

handlers.teacherSubmitClass = async ({ env, user, params, body }) => {
  const staff = await staffOf(env, user.id);
  const classId = Number(params.classId);
  if (user.role !== 'admin' && !(await isFormTeacherOf(env, staff, classId))) return json(403, { error: 'Not permitted for this class.' });
  const b = body || {};
  const session = b.session || (await getSetting(env, 'session'));
  const term = b.term || (await getSetting(env, 'term'));
  await ensurePublishRow(env, classId, session, term);
  await env.DB.prepare('UPDATE class_publish SET status = ?, submitted_by = ?, updated_at = ? WHERE class_id = ? AND session = ? AND term = ?')
    .bind('submitted', staff ? staff.id : null, now(), classId, session, term)
    .run();
  return json(200, { ok: true });
};

// ---- Parent portal ---------------------------------------------------------
handlers.parentChildren = async ({ env, user }) => {
  const children = (
    await env.DB.prepare(
      `SELECT s.id, s.admission_no, s.first_name, s.last_name, s.gender, s.dob,
              c.name AS class_name, c.level, c.stage, c.stream AS class_stream, ps.relationship
       FROM parent_students ps JOIN students s ON s.id = ps.student_id
       LEFT JOIN classes c ON c.id = s.class_id WHERE ps.user_id = ?`
    )
      .bind(user.id)
      .all()
  ).results;
  return json(200, {
    children,
    sessions: await sessionsList(env),
    terms: await termsList(env),
    current: { session: await getSetting(env, 'session'), term: await getSetting(env, 'term') },
  });
};

handlers.parentReport = async ({ env, user, params, query }) => {
  const link = await env.DB.prepare('SELECT 1 AS ok FROM parent_students WHERE user_id = ? AND student_id = ?')
    .bind(user.id, params.id)
    .first();
  if (!link) return json(403, { error: 'This student is not linked to your account.' });
  const session = query.session || (await getSetting(env, 'session'));
  const term = query.term || (await getSetting(env, 'term'));
  const report = await buildReport(env, Number(params.id), session, term);
  if (!report) return json(404, { error: 'Student not found.' });
  if (!report.published) {
    return json(200, {
      ...report,
      subjects: [],
      summary: { ...report.summary, totalSubjects: 0, totalScore: 0, average: 0, overallPosition: null, overallGrade: null, overallRemark: null },
      hidden: true,
    });
  }
  return json(200, report);
};

// ---- Shared / admin report -------------------------------------------------
handlers.report = async ({ env, user, query }) => {
  const studentId = Number(query.student_id);
  if (!studentId) return json(400, { error: 'student_id is required.' });
  const session = query.session || (await getSetting(env, 'session'));
  const term = query.term || (await getSetting(env, 'term'));
  if (user.role === 'parent') {
    const link = await env.DB.prepare('SELECT 1 AS ok FROM parent_students WHERE user_id = ? AND student_id = ?')
      .bind(user.id, studentId)
      .first();
    if (!link) return json(403, { error: 'Not permitted.' });
  }
  if (user.role === 'teacher') {
    const staff = await staffOf(env, user.id);
    const st = await env.DB.prepare('SELECT class_id FROM students WHERE id = ?').bind(studentId).first();
    const teaches = st
      ? await env.DB.prepare('SELECT 1 AS ok FROM teacher_subjects WHERE staff_id = ? AND class_id = ?').bind(staff.id, st.class_id).first()
      : null;
    if (!(await isFormTeacherOf(env, staff, st ? st.class_id : -1)) && !teaches) return json(403, { error: 'Not permitted.' });
  }
  const report = await buildReport(env, studentId, session, term);
  if (!report) return json(404, { error: 'Student not found.' });
  return json(200, report);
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

export { routes, matchPath, handlers, buildReport, staffOf };
