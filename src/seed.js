'use strict';

/**
 * Seeds the Cloudflare D1 database with:
 *  - NERDC-aligned Nigerian subjects (Primary, Junior & Senior Secondary)
 *  - Staff accounts (admin, form teachers, subject teachers)
 *  - Classes, students, subject allocations
 *  - Parent portal accounts (username = student admission number)
 *  - Sample results for two terms + attendance & comments
 *
 * Exposed through the Worker at POST /api/dev/seed (guarded by the SEED_TOKEN
 * secret). Rows are given explicit ids and inserted in dependency order so the
 * whole seed can be flushed in chunked `env.DB.batch()` calls.
 */

import { setSetting } from './db.js';
import { hashPassword } from './auth.js';
import { computeResult } from './grading.js';

const TABLES = [
  'results', 'report_meta', 'class_publish', 'teacher_subjects', 'class_subjects',
  'parent_students', 'students', 'classes', 'staff', 'subjects', 'sessions', 'users', 'settings',
];

/** D1 caps how much work a single batch can carry; keep chunks modest. */
async function flush(DB, stmts, size = 50) {
  for (let i = 0; i < stmts.length; i += size) {
    const slice = stmts.slice(i, i + size);
    if (slice.length) await DB.batch(slice);
  }
}

// ---------------------------------------------------------------------------
// NERDC subject catalogue
// ---------------------------------------------------------------------------
const PRIMARY_SUBJECTS = [
  ['English Studies', 'ENG', 'core', null],
  ['Mathematics', 'MTH', 'core', null],
  ['Basic Science and Technology', 'BST', 'core', null],
  ['National Values Education', 'NVE', 'core', null],
  ['Cultural and Creative Arts', 'CCA', 'core', null],
  ['Nigerian Language', 'NGL', 'core', null],
  ['Pre-Vocational Studies', 'PVS', 'core', null],
  ['Physical and Health Education', 'PHE', 'core', null],
  ['Computer Studies (ICT)', 'ICT', 'core', null],
  ['Christian Religious Studies', 'CRS', 'elective', null],
  ['Islamic Religious Studies', 'IRS', 'elective', null],
  ['French', 'FRE', 'elective', null],
  ['Arabic', 'ARA', 'elective', null],
];

const JUNIOR_SUBJECTS = [
  ['English Studies', 'ENG', 'core', null],
  ['Mathematics', 'MTH', 'core', null],
  ['Basic Science', 'BSC', 'core', null],
  ['Basic Technology', 'BTE', 'core', null],
  ['Social Studies', 'SOS', 'core', null],
  ['Civic Education', 'CIV', 'core', null],
  ['Business Studies', 'BUS', 'core', null],
  ['Agricultural Science', 'AGR', 'core', null],
  ['Home Economics', 'HEC', 'core', null],
  ['Computer Studies (ICT)', 'ICT', 'core', null],
  ['Physical and Health Education', 'PHE', 'core', null],
  ['Cultural and Creative Arts', 'CCA', 'core', null],
  ['Christian Religious Studies', 'CRS', 'elective', null],
  ['Islamic Religious Studies', 'IRS', 'elective', null],
  ['Nigerian Language', 'NGL', 'elective', null],
  ['French', 'FRE', 'elective', null],
  ['Arabic', 'ARA', 'elective', null],
  ['Security Education', 'SEC', 'elective', null],
];

const SENIOR_SUBJECTS = [
  ['English Language', 'ENG', 'core', null],
  ['Mathematics', 'MTH', 'core', null],
  ['Civic Education', 'CIV', 'core', null],
  // Science
  ['Biology', 'BIO', 'elective', 'science'],
  ['Chemistry', 'CHM', 'elective', 'science'],
  ['Physics', 'PHY', 'elective', 'science'],
  ['Further Mathematics', 'FMT', 'elective', 'science'],
  ['Agricultural Science', 'AGR', 'elective', 'science'],
  ['Health Education', 'HED', 'elective', 'science'],
  ['Computer Science', 'CSC', 'elective', 'science'],
  // Arts / Humanities
  ['Literature in English', 'LIT', 'elective', 'arts'],
  ['Government', 'GOV', 'elective', 'arts'],
  ['History', 'HIS', 'elective', 'arts'],
  ['Geography', 'GEO', 'elective', 'arts'],
  ['Christian Religious Studies', 'CRS', 'elective', 'arts'],
  ['Islamic Religious Studies', 'IRS', 'elective', 'arts'],
  ['French', 'FRE', 'elective', 'arts'],
  ['Nigerian Language', 'NGL', 'elective', 'arts'],
  ['Fine Arts', 'FAR', 'elective', 'arts'],
  ['Music', 'MUS', 'elective', 'arts'],
  // Commercial
  ['Economics', 'ECO', 'elective', 'commercial'],
  ['Financial Accounting', 'ACC', 'elective', 'commercial'],
  ['Commerce', 'COM', 'elective', 'commercial'],
  ['Office Practice', 'OFP', 'elective', 'commercial'],
  ['Marketing', 'MKT', 'elective', 'commercial'],
  ['Book Keeping', 'BKP', 'elective', 'commercial'],
  ['Insurance', 'INS', 'elective', 'commercial'],
  ['Store Management', 'STM', 'elective', 'commercial'],
  // Technical / Vocational / Trade (Entrepreneurship)
  ['Technical Drawing', 'TDR', 'elective', 'vocational'],
  ['Data Processing', 'DPS', 'elective', 'vocational'],
  ['Woodwork', 'WOD', 'elective', 'vocational'],
  ['Metalwork', 'MET', 'elective', 'vocational'],
  ['Auto Mechanics', 'AUM', 'elective', 'vocational'],
  ['Building Construction', 'BUC', 'elective', 'vocational'],
  ['Electronics', 'ELX', 'elective', 'vocational'],
  ['Home Management', 'HOM', 'elective', 'vocational'],
  ['Food and Nutrition', 'FNT', 'elective', 'vocational'],
  ['Clothing and Textiles', 'CLT', 'elective', 'vocational'],
  ['Cosmetology', 'COS', 'elective', 'vocational'],
  ['Catering and Confectionery', 'CAT', 'elective', 'vocational'],
  ['GSM and Phone Repairs', 'GSM', 'elective', 'vocational'],
];

// ---------------------------------------------------------------------------
// Which subjects are offered by each class
// ---------------------------------------------------------------------------
const STAGE_CORE = {
  primary: ['English Studies', 'Mathematics', 'Basic Science and Technology', 'National Values Education', 'Cultural and Creative Arts', 'Nigerian Language', 'Pre-Vocational Studies', 'Physical and Health Education', 'Computer Studies (ICT)', 'Christian Religious Studies'],
  junior: ['English Studies', 'Mathematics', 'Basic Science', 'Basic Technology', 'Social Studies', 'Civic Education', 'Business Studies', 'Agricultural Science', 'Home Economics', 'Computer Studies (ICT)', 'Physical and Health Education', 'Cultural and Creative Arts', 'Christian Religious Studies'],
  senior: ['English Language', 'Mathematics', 'Civic Education'],
};
const STAGE_ELECTIVES = {
  primary: ['Islamic Religious Studies', 'French', 'Arabic'],
  junior: ['Islamic Religious Studies', 'Nigerian Language', 'French', 'Security Education'],
};
const SENIOR_STREAM_ELECTIVES = {
  Science: ['Biology', 'Chemistry', 'Physics', 'Further Mathematics', 'Agricultural Science', 'Computer Science', 'Data Processing', 'Health Education', 'Technical Drawing'],
  Commercial: ['Financial Accounting', 'Commerce', 'Economics', 'Government', 'Office Practice', 'Marketing', 'Book Keeping', 'Insurance', 'Data Processing'],
  Arts: ['Literature in English', 'Government', 'History', 'Geography', 'Economics', 'Christian Religious Studies', 'French', 'Fine Arts', 'Music'],
};

const CLASSES = [
  { name: 'JSS1A', level: 'JSS1', stage: 'junior', section: 'A', stream: null },
  { name: 'JSS1B', level: 'JSS1', stage: 'junior', section: 'B', stream: null },
  { name: 'JSS2A', level: 'JSS2', stage: 'junior', section: 'A', stream: null },
  { name: 'JSS3A', level: 'JSS3', stage: 'junior', section: 'A', stream: null },
  { name: 'SS1A', level: 'SS1', stage: 'senior', section: 'A', stream: 'Science' },
  { name: 'SS1B', level: 'SS1', stage: 'senior', section: 'B', stream: 'Commercial' },
  { name: 'SS2A', level: 'SS2', stage: 'senior', section: 'A', stream: 'Science' },
  { name: 'SS3A', level: 'SS3', stage: 'senior', section: 'A', stream: 'Science' },
];

const TEACHERS = [
  { name: 'Mrs. Adaeze Okafor', username: 'adaeze.okafor', staffNo: 'STF/001', designation: 'both', formClass: 'JSS1A', phone: '+234 803 100 0001', teaches: [['Mathematics', 'junior', ['JSS1A', 'JSS1B']], ['Basic Science', 'junior', ['JSS1A']]] },
  { name: 'Mr. Ibrahim Bello', username: 'ibrahim.bello', staffNo: 'STF/002', designation: 'both', formClass: 'JSS1B', phone: '+234 803 100 0002', teaches: [['English Studies', 'junior', ['JSS1A', 'JSS1B']], ['Social Studies', 'junior', ['JSS1B']]] },
  { name: 'Mrs. Grace Adeyemi', username: 'grace.adeyemi', staffNo: 'STF/003', designation: 'both', formClass: 'JSS2A', phone: '+234 803 100 0003', teaches: [['Basic Science', 'junior', ['JSS2A', 'JSS3A']], ['Agricultural Science', 'junior', ['JSS2A']]] },
  { name: 'Mr. Chukwuma Eze', username: 'chukwuma.eze', staffNo: 'STF/004', designation: 'both', formClass: 'JSS3A', phone: '+234 803 100 0004', teaches: [['Social Studies', 'junior', ['JSS2A', 'JSS3A']], ['Civic Education', 'junior', ['JSS3A']]] },
  { name: 'Mr. Tunde Balogun', username: 'tunde.balogun', staffNo: 'STF/005', designation: 'both', formClass: 'SS1A', phone: '+234 803 100 0005', teaches: [['Biology', 'senior', ['SS1A', 'SS2A', 'SS3A']], ['Chemistry', 'senior', ['SS1A', 'SS2A']]] },
  { name: 'Mrs. Ngozi Nwosu', username: 'ngozi.nwosu', staffNo: 'STF/006', designation: 'both', formClass: 'SS1B', phone: '+234 803 100 0006', teaches: [['Financial Accounting', 'senior', ['SS1B']], ['Commerce', 'senior', ['SS1B']], ['Economics', 'senior', ['SS1B']]] },
  { name: 'Mr. Samuel Johnson', username: 'samuel.johnson', staffNo: 'STF/007', designation: 'subject_teacher', formClass: null, phone: '+234 803 100 0007', teaches: [['Physics', 'senior', ['SS1A', 'SS2A', 'SS3A']], ['Mathematics', 'senior', ['SS2A', 'SS3A']]] },
  { name: 'Mrs. Fatima Yusuf', username: 'fatima.yusuf', staffNo: 'STF/008', designation: 'subject_teacher', formClass: null, phone: '+234 803 100 0008', teaches: [['English Language', 'senior', ['SS1A', 'SS1B', 'SS2A', 'SS3A']], ['Literature in English', 'senior', ['SS1B']]] },
  { name: 'Mr. Peter Okonkwo', username: 'peter.okonkwo', staffNo: 'STF/009', designation: 'subject_teacher', formClass: null, phone: '+234 803 100 0009', teaches: [['Computer Studies (ICT)', 'junior', ['JSS1A', 'JSS1B', 'JSS2A', 'JSS3A']], ['Computer Science', 'senior', ['SS1A', 'SS2A', 'SS3A']]] },
  { name: 'Mrs. Blessing Ade', username: 'blessing.ade', staffNo: 'STF/010', designation: 'subject_teacher', formClass: null, phone: '+234 803 100 0010', teaches: [['Christian Religious Studies', 'junior', ['JSS1A', 'JSS1B', 'JSS2A', 'JSS3A']], ['Christian Religious Studies', 'senior', ['SS1A', 'SS1B', 'SS2A', 'SS3A']]] },
];

const MALE = ['Chinedu', 'Emeka', 'Tunde', 'Segun', 'Musa', 'Ibrahim', 'Yakubu', 'Kelechi', 'Obinna', 'Femi', 'Dapo', 'Uche', 'Bashir', 'Ifeanyi', 'Adewale', 'Gbenga', 'Kunle', 'Chidi', 'Nnamdi', 'Suleiman'];
const FEMALE = ['Ngozi', 'Adaeze', 'Chioma', 'Amina', 'Fatima', 'Aisha', 'Bukola', 'Funke', 'Yetunde', 'Ifeoma', 'Nkechi', 'Zainab', 'Halima', 'Omolara', 'Temitope', 'Blessing', 'Grace', 'Esther', 'Hauwa', 'Rukayat'];
const SURNAMES = ['Okafor', 'Bello', 'Adeyemi', 'Eze', 'Balogun', 'Nwosu', 'Johnson', 'Yusuf', 'Okonkwo', 'Ade', 'Musa', 'Ibrahim', 'Obi', 'Ogbonna', 'Lawal', 'Salami', 'Danjuma', 'Umeh', 'Chukwu', 'Ajayi'];

const CURRENT_SESSION = '2025/2026';
const PREVIOUS_SESSION = '2024/2025';
const CURRENT_TERM = 'First Term';

/**
 * Wipe + repopulate the database. Returns a small summary.
 * @returns {Promise<{ok:boolean, skipped?:boolean, message?:string, counts?:object}>}
 */
export async function seedDatabase(env, { force = false } = {}) {
  const DB = env.DB;

  const existing = await DB.prepare("SELECT 1 AS ok FROM users WHERE role = 'admin' LIMIT 1").first();
  if (existing && !force) {
    return { ok: false, skipped: true, message: 'Database already seeded. POST with ?force=1 to wipe and reseed.' };
  }

  // Reset -------------------------------------------------------------------
  for (const t of TABLES) await DB.prepare(`DELETE FROM ${t}`).run();
  try {
    await DB.prepare('DELETE FROM sqlite_sequence').run();
  } catch {
    /* sqlite_sequence may not exist yet */
  }

  // Deterministic RNG so the demo data is reproducible -----------------------
  let _seed = 20251201;
  const rand = () => { _seed = (_seed * 1103515245 + 12345) & 0x7fffffff; return _seed / 0x7fffffff; };
  const randInt = (a, b) => a + Math.floor(rand() * (b - a + 1));
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];

  // Subjects ----------------------------------------------------------------
  const subjectStmts = [];
  const subjectId = {}; // `${name}::${stage}` -> id
  let subjectSeq = 0;
  const addSubjects = (rows, stage) => {
    for (const [name, code, category, stream] of rows) {
      subjectSeq += 1;
      subjectId[`${name}::${stage}`] = subjectSeq;
      subjectStmts.push(
        DB.prepare('INSERT INTO subjects (id, name, code, stage, category, stream) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(subjectSeq, name, code, stage, category, stream)
      );
    }
  };
  addSubjects(PRIMARY_SUBJECTS, 'primary');
  addSubjects(JUNIOR_SUBJECTS, 'junior');
  addSubjects(SENIOR_SUBJECTS, 'senior');
  await flush(DB, subjectStmts);

  // Users -------------------------------------------------------------------
  const userStmts = [];
  let userSeq = 0;
  const createUser = ({ username, password, role, name, email = null, phone = null, mustChange = 0 }) => {
    userSeq += 1;
    userStmts.push(
      DB.prepare(
        `INSERT INTO users (id, username, password_hash, role, name, email, phone, must_change_password)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(userSeq, username, hashPassword(password), role, name, email, phone, mustChange)
    );
    return userSeq;
  };

  createUser({
    username: 'admin',
    password: 'admin123',
    role: 'admin',
    name: 'Mrs. Folake Adeniyi (Principal)',
    email: 'principal@unitymodelcollege.ng',
    phone: '+234 803 000 0001',
  });

  // Classes -----------------------------------------------------------------
  const classStmts = [];
  const classId = {};
  let classSeq = 0;
  for (const c of CLASSES) {
    classSeq += 1;
    classId[c.name] = classSeq;
    classStmts.push(
      DB.prepare('INSERT INTO classes (id, name, level, stage, section, stream, form_teacher_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(classSeq, c.name, c.level, c.stage, c.section, c.stream, null)
    );
  }

  // Staff + assignments -----------------------------------------------------
  const staffStmts = [];
  const classTeacherStmts = [];
  const assignmentStmts = [];
  const staffId = {};
  let staffSeq = 0;
  for (const t of TEACHERS) {
    const userId = createUser({
      username: t.username,
      password: 'teacher123',
      role: 'teacher',
      name: t.name,
      email: `${t.username}@unitymodelcollege.ng`,
      phone: t.phone,
    });
    staffSeq += 1;
    staffId[t.username] = staffSeq;
    staffStmts.push(
      DB.prepare('INSERT INTO staff (id, user_id, staff_no, designation) VALUES (?, ?, ?, ?)')
        .bind(staffSeq, userId, t.staffNo, t.designation)
    );
    if (t.formClass) {
      classTeacherStmts.push(
        DB.prepare('UPDATE classes SET form_teacher_id = ? WHERE id = ?').bind(staffSeq, classId[t.formClass])
      );
    }
    for (const [subj, stage, classes] of t.teaches) {
      const subjId = subjectId[`${subj}::${stage}`];
      if (!subjId) continue;
      for (const cn of classes) {
        assignmentStmts.push(
          DB.prepare('INSERT OR IGNORE INTO teacher_subjects (staff_id, subject_id, class_id) VALUES (?, ?, ?)')
            .bind(staffSeq, subjId, classId[cn])
        );
      }
    }
  }

  // Class subject allocation ------------------------------------------------
  const classSubjectStmts = [];
  const classSubjectIds = {};
  const subjectsForClass = (cls) => {
    const names = new Set(STAGE_CORE[cls.stage]);
    if (cls.stage === 'senior') {
      for (const n of SENIOR_STREAM_ELECTIVES[cls.stream] || []) names.add(n);
    } else {
      for (const n of STAGE_ELECTIVES[cls.stage] || []) names.add(n);
    }
    return [...names].map((n) => subjectId[`${n}::${cls.stage}`]).filter(Boolean);
  };
  for (const c of CLASSES) {
    const ids = subjectsForClass(c);
    classSubjectIds[c.name] = ids;
    for (const id of ids) {
      classSubjectStmts.push(
        DB.prepare('INSERT OR IGNORE INTO class_subjects (class_id, subject_id) VALUES (?, ?)').bind(classId[c.name], id)
      );
    }
  }

  // Students + parent portal accounts --------------------------------------
  const studentStmts = [];
  const parentLinkStmts = [];
  const studentsByClass = {};
  const studentRows = []; // { id, class_name, ability }
  let admissionCounter = 0;
  let studentSeq = 0;
  for (const c of CLASSES) {
    studentsByClass[c.name] = [];
    for (let i = 0; i < 6; i++) {
      admissionCounter += 1;
      const gender = rand() > 0.5 ? 'Male' : 'Female';
      const first = gender === 'Male' ? pick(MALE) : pick(FEMALE);
      const surname = pick(SURNAMES);
      const admissionNo = `UMC/2025/${String(admissionCounter).padStart(3, '0')}`;
      const guardianName = `${rand() > 0.5 ? 'Mr.' : 'Mrs.'} ${surname}`;
      const phone = `+234 80${randInt(3, 9)} ${randInt(100, 999)} ${randInt(1000, 9999)}`;
      const dobYear = c.stage === 'senior' ? randInt(2007, 2010) : randInt(2011, 2015);
      const dob = `${dobYear}-${String(randInt(1, 12)).padStart(2, '0')}-${String(randInt(1, 28)).padStart(2, '0')}`;

      studentSeq += 1;
      const studentId = studentSeq;
      studentStmts.push(
        DB.prepare(
          `INSERT INTO students (id, admission_no, first_name, last_name, gender, dob, class_id, guardian_name, guardian_phone, guardian_email)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(studentId, admissionNo, first, surname, gender, dob, classId[c.name], guardianName, phone, `${surname.toLowerCase()}@example.com`)
      );
      studentsByClass[c.name].push(studentId);
      studentRows.push({ id: studentId, class_name: c.name, ability: 0.45 + rand() * 0.5 });

      // Parent portal account: username & default password = admission number
      const parentUserId = createUser({
        username: admissionNo,
        password: admissionNo,
        role: 'parent',
        name: guardianName,
        phone,
        mustChange: 1,
      });
      parentLinkStmts.push(
        DB.prepare('INSERT INTO parent_students (user_id, student_id, relationship) VALUES (?, ?, ?)')
          .bind(parentUserId, studentId, rand() > 0.5 ? 'Father' : 'Mother')
      );
    }
  }

  // Results -----------------------------------------------------------------
  const resultStmts = [];
  const reportMetaStmts = [];
  const buildScores = (ability) => {
    const ca1 = Math.min(20, Math.round(20 * Math.min(1, Math.max(0.2, ability + (rand() - 0.5) * 0.35))));
    const ca2 = Math.min(20, Math.round(20 * Math.min(1, Math.max(0.2, ability + (rand() - 0.5) * 0.35))));
    const exam = Math.min(60, Math.round(60 * Math.min(1, Math.max(0.15, ability + (rand() - 0.5) * 0.3))));
    return { ca1, ca2, exam };
  };
  const seedResultsFor = (session, term, publishClasses) => {
    for (const s of studentRows) {
      const status = publishClasses.includes(s.class_name) ? 'published' : 'draft';
      const ability = s.ability * (session === CURRENT_SESSION ? 1 : 0.97);
      for (const subjId of classSubjectIds[s.class_name]) {
        const { ca1, ca2, exam } = buildScores(ability);
        const r = computeResult({ ca1, ca2, exam });
        resultStmts.push(
          DB.prepare(
            `INSERT INTO results (student_id, subject_id, class_id, session, term, ca1, ca2, exam, total, grade, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(s.id, subjId, classId[s.class_name], session, term, r.ca1, r.ca2, r.exam, r.total, r.grade, status)
        );
      }
      if (status === 'published') {
        const total = randInt(115, 125);
        const present = randInt(108, total);
        reportMetaStmts.push(
          DB.prepare(
            `INSERT INTO report_meta (student_id, class_id, session, term, attendance_present, attendance_total, form_teacher_comment, principal_comment, next_term_begins)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(
            s.id, classId[s.class_name], session, term, present, total,
            pick([
              'An excellent result. Keep up the hard work.',
              'A good result, but there is still room for improvement.',
              'A fair performance. More effort is needed in the core subjects.',
              'An impressive and consistent performance this term.',
            ]),
            'Promoted. Keep the flag flying.',
            session === CURRENT_SESSION ? '5th January, 2026' : null
          )
        );
      }
    }
  };
  seedResultsFor(PREVIOUS_SESSION, 'Third Term', CLASSES.map((c) => c.name));
  seedResultsFor(CURRENT_SESSION, CURRENT_TERM, ['JSS1A', 'SS1A']);

  // Class publish records ---------------------------------------------------
  const publishStmts = [];
  for (const c of CLASSES) {
    publishStmts.push(
      DB.prepare('INSERT INTO class_publish (class_id, session, term, status) VALUES (?, ?, ?, ?)')
        .bind(classId[c.name], PREVIOUS_SESSION, 'Third Term', 'published')
    );
    publishStmts.push(
      DB.prepare('INSERT INTO class_publish (class_id, session, term, status) VALUES (?, ?, ?, ?)')
        .bind(classId[c.name], CURRENT_SESSION, CURRENT_TERM, ['JSS1A', 'SS1A'].includes(c.name) ? 'published' : 'open')
    );
  }

  // Flush everything in dependency order ------------------------------------
  await flush(DB, userStmts);            // 1. users (staff + students reference these)
  await flush(DB, staffStmts);           // 2. staff
  await flush(DB, classStmts);           // 3. classes
  await flush(DB, classTeacherStmts);    // 4. set form teachers
  await flush(DB, assignmentStmts);      // 5. teacher_subjects
  await flush(DB, classSubjectStmts);    // 6. class_subjects
  await flush(DB, studentStmts);         // 7. students
  await flush(DB, parentLinkStmts);      // 8. parent_students
  await flush(DB, resultStmts, 40);      // 9. results (largest table)
  await flush(DB, reportMetaStmts);      // 10. report_meta
  await flush(DB, publishStmts);         // 11. class_publish

  // Settings ----------------------------------------------------------------
  await setSetting(env, 'school_name', 'Unity Model College');
  await setSetting(env, 'school_motto', 'Knowledge, Character and Service');
  await setSetting(env, 'school_address', 'Plot 12, Education Way, Ikeja, Lagos State, Nigeria');
  await setSetting(env, 'session', CURRENT_SESSION);
  await setSetting(env, 'term', CURRENT_TERM);
  await setSetting(env, 'sessions', JSON.stringify(['2023/2024', '2024/2025', '2025/2026']));
  await setSetting(env, 'terms', JSON.stringify(['First Term', 'Second Term', 'Third Term']));

  return {
    ok: true,
    counts: {
      subjects: subjectSeq,
      users: userSeq,
      staff: staffSeq,
      classes: classSeq,
      students: studentRows.length,
      results: resultStmts.length,
    },
  };
}
