'use strict';

/* ==========================================================================
   Unity Model College — Result Management System (front-end SPA)
   ========================================================================== */

const state = {
  token: localStorage.getItem('srms_token') || null,
  user: null,
  authMeta: {},
  pub: null,       // public meta (classes, subjects, grading, settings)
  session: null,
  term: null,
  view: null,
  profile: null,   // cached /api/teacher/profile (avoids re-fetching on every view)
};

const GRADE_CLASS = { A1: 'g-a', B2: 'g-a', B3: 'g-b', C4: 'g-c', C5: 'g-c', C6: 'g-c', D7: 'g-d', E8: 'g-e', F9: 'g-f' };

/* ------------------------------- utilities ------------------------------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => (v === null || v === undefined || v === '' ? '—' : Number(v).toFixed(d));
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

const ICONS = {
  grid: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  teacher: '<path d="M22 10 12 5 2 10l10 5 10-5zM6 12v5c0 1 3 2 6 2s6-1 6-2v-5"/>',
  class: '<path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-5h6v5"/>',
  book: '<path d="M4 4h7a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4zM20 4h-7a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h7z"/>',
  chart: '<path d="M3 3v18h18M8 17V9M13 17V5M18 17v-6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  print: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2M6 14h12v8H6z"/>',
  clipboard: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
};
const icon = (n, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[n] || ''}</svg>`;

/* ------------------------------- theme ---------------------------------- */
const THEME_KEY = 'srms_theme';
const currentTheme = () => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(THEME_KEY, t); } catch { /* ignore */ }
  $$('#theme-btn').forEach((b) => (b.innerHTML = icon(t === 'dark' ? 'sun' : 'moon')));
}
function toggleTheme() { applyTheme(currentTheme() === 'dark' ? 'light' : 'dark'); }
const themeButton = (cls = '') =>
  `<button class="btn ghost sm theme-btn ${cls}" id="theme-btn" type="button" title="Toggle dark mode" aria-label="Toggle dark mode">${icon(currentTheme() === 'dark' ? 'sun' : 'moon')}</button>`;

async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = {};
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    if (res.status === 401 && state.user) { logout(); }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function toast(msg, type = 'info') {
  const root = $('#toast-root');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  root.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

function openModal({ title, body, submit = 'Save', wide = false, onSubmit }) {
  const root = $('#modal-root');
  root.style.display = 'block';
  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal ${wide ? 'wide' : ''}">
        <div class="modal-head"><h3>${esc(title)}</h3><button class="icon-btn" data-close>&times;</button></div>
        <form class="modal-body" id="modal-form">${body}</form>
        <div class="modal-foot">
          <button class="btn ghost" data-close type="button">Cancel</button>
          <button class="btn primary" id="modal-submit" type="button">${esc(submit)}</button>
        </div>
      </div>
    </div>`;
  $$('[data-close]', root).forEach((b) => (b.onclick = closeModal));
  const form = $('#modal-form');
  const doSubmit = async () => {
    if (!form.reportValidity()) return;
    const data = Object.fromEntries(new FormData(form).entries());
    $$('input[type=checkbox]', form).forEach((c) => (data[c.name] = c.checked));
    try { await onSubmit(data); } catch (e) { toast(e.message, 'error'); }
  };
  $('#modal-submit').onclick = doSubmit;
  form.onsubmit = (e) => { e.preventDefault(); doSubmit(); };
}
function closeModal() { const r = $('#modal-root'); r.style.display = 'none'; r.innerHTML = ''; }

function confirmAction(message, onYes) {
  openModal({
    title: 'Please confirm',
    body: `<p style="margin:0">${esc(message)}</p>`,
    submit: 'Yes, continue',
    onSubmit: async () => { closeModal(); await onYes(); },
  });
}

/* ------------------------------- boot / login ---------------------------- */
async function boot() {
  try { state.pub = await api('/api/meta'); } catch { /* offline */ }
  if (state.token) {
    try {
      const { user, meta } = await api('/api/auth/me');
      state.user = user; state.authMeta = meta || {};
      return renderApp();
    } catch { localStorage.removeItem('srms_token'); state.token = null; }
  }
  renderLogin();
}

const DEMO = {
  admin: { username: 'admin', password: 'admin123', label: 'admin / admin123' },
  teacher: { username: 'adaeze.okafor', password: 'teacher123', label: 'adaeze.okafor / teacher123' },
  parent: { username: 'UMC/2025/001', password: 'UMC/2025/001', label: 'UMC/2025/001 / UMC/2025/001' },
};

function renderLogin() {
  let role = 'admin';
  $('#app').innerHTML = `
  <div class="login-wrap">
    <div class="login-brand">
      <div class="brand-logo">
        <div class="brand-crest">UM</div>
        <div><b>Unity Model College</b><span>${esc(state.pub?.settings?.school_motto || 'Knowledge, Character and Service')}</span></div>
      </div>
      <div class="login-hero">
        <h1>School Result<br>Management System</h1>
        <p>One portal for administrators, teachers and parents to record, approve, publish and view terminal results — built around the NERDC national curriculum.</p>
        <ul class="login-points">
          <li><span class="dot"></span> Form &amp; subject teachers record and submit scores</li>
          <li><span class="dot"></span> Admin collates, approves and publishes results</li>
          <li><span class="dot"></span> Parents log in with the student's admission number</li>
        </ul>
      </div>
      <div class="login-foot">&copy; ${new Date().getFullYear()} Unity Model College &middot; Ikeja, Lagos &middot; Nigeria</div>
    </div>
    <div class="login-panel">
      ${themeButton('login-theme')}
      <div class="login-card">
        <h2>Welcome back</h2>
        <div class="sub">Sign in to your portal</div>
        <div class="role-tabs" id="role-tabs">
          <button class="role-tab active" data-role="admin" type="button">Admin</button>
          <button class="role-tab" data-role="teacher" type="button">Teacher</button>
          <button class="role-tab" data-role="parent" type="button">Parent</button>
        </div>
        <form id="login-form">
          <div class="field">
            <label id="user-label">Username</label>
            <input name="username" id="username" autocomplete="username" required />
          </div>
          <div class="field">
            <label>Password</label>
            <input name="password" type="password" id="password" autocomplete="current-password" required />
          </div>
          <button class="btn primary block" id="login-btn" type="submit">Sign in</button>
        </form>
        <div class="hint-box" id="login-hint"></div>
      </div>
    </div>
  </div>`;

  function setRole(r) {
    role = r;
    $$('.role-tab').forEach((t) => t.classList.toggle('active', t.dataset.role === r));
    const label = $('#user-label');
    const userInput = $('#username');
    if (r === 'parent') {
      label.textContent = "Student's Admission Number";
      userInput.placeholder = 'e.g. UMC/2025/001';
      $('#login-hint').innerHTML = 'Parent accounts use the <b>student\'s admission number</b> as both the username and the default password. Example: <code>UMC/2025/001</code>';
    } else {
      label.textContent = 'Username';
      userInput.placeholder = '';
      $('#login-hint').innerHTML = `Demo: <code>${esc(DEMO[r].label)}</code>`;
    }
    userInput.value = '';
    $('#password').value = '';
  }
  $$('.role-tab').forEach((t) => (t.onclick = () => setRole(t.dataset.role)));
  $('#theme-btn').onclick = toggleTheme;
  setRole('admin');

  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('#login-btn');
    btn.disabled = true; btn.textContent = 'Signing in…';
    try {
      const { token, user, meta } = await api('/api/auth/login', {
        method: 'POST',
        body: { role, username: $('#username').value.trim(), password: $('#password').value },
      });
      state.token = token; localStorage.setItem('srms_token', token);
      state.user = user; state.authMeta = meta || {};
      toast(`Welcome, ${user.name}`, 'success');
      renderApp();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false; btn.textContent = 'Sign in';
    }
  };
}

function logout() {
  api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  localStorage.removeItem('srms_token');
  state.token = null; state.user = null; state.authMeta = {}; state.view = null; state.profile = null;
  closeModal();
  renderLogin();
}

/* ------------------------------- app shell ------------------------------- */
const NAV = {
  admin: [
    { id: 'overview', label: 'Dashboard', icon: 'grid' },
    { id: 'students', label: 'Students', icon: 'users' },
    { id: 'teachers', label: 'Teachers', icon: 'teacher' },
    { id: 'classes', label: 'Classes', icon: 'class' },
    { id: 'subjects', label: 'Subjects', icon: 'book' },
    { id: 'results', label: 'Results', icon: 'clipboard' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
  ],
  teacher: [
    { id: 'tdashboard', label: 'Dashboard', icon: 'grid' },
    { id: 'tentry', label: 'Score Entry', icon: 'clipboard' },
    { id: 'myclass', label: 'My Class', icon: 'class' },
  ],
  parent: [
    { id: 'pdashboard', label: 'Dashboard', icon: 'grid' },
    { id: 'presults', label: 'Report Cards', icon: 'book' },
  ],
};

function navFor(role) {
  if (role === 'teacher') {
    const items = NAV.teacher.filter((n) => n.id !== 'myclass' || state.authMeta.formClass);
    return items;
  }
  return NAV[role] || [];
}

function renderApp() {
  const role = state.user.role;
  state.session = state.session || state.pub?.settings?.session || null;
  state.term = state.term || state.pub?.settings?.term || null;
  const nav = navFor(role);
  const navHtml = nav
    .map((n) => `<button class="nav-item" data-view="${n.id}">${icon(n.icon)}<span>${n.label}</span></button>`)
    .join('');

  $('#app').innerHTML = `
  <div class="shell">
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <div class="brand-crest">UM</div>
        <div><b>${esc(state.pub?.settings?.school_name || 'Unity Model College')}</b><span>Result Management</span></div>
      </div>
      <nav class="nav">
        <div class="nav-group">${role === 'admin' ? 'Administration' : role === 'teacher' ? 'Teaching' : 'Family Portal'}</div>
        ${navHtml}
      </nav>
      <div class="side-foot">${esc(state.session || '')} &middot; ${esc(state.term || '')}</div>
    </aside>
    <div class="main">
      <header class="topbar">
        <button class="hamburger" id="hamburger">${icon('grid')}</button>
        <div class="page-title" id="page-title">Dashboard</div>
        <div class="spacer"></div>
        ${themeButton()}
        <div class="user-chip">
          <div class="who" style="text-align:right"><b>${esc(state.user.name)}</b><span>${esc(role)}</span></div>
          <div class="avatar">${esc(initials(state.user.name))}</div>
        </div>
        <button class="btn ghost sm" id="pwd-btn">Password</button>
        <button class="btn danger sm" id="logout-btn">${icon('logout')} Logout</button>
      </header>
      <div class="content" id="content"></div>
    </div>
  </div>`;

  $('#logout-btn').onclick = logout;
  $('#pwd-btn').onclick = changePasswordModal;
  $('#theme-btn').onclick = toggleTheme;
  $('#hamburger').onclick = () => $('#sidebar').classList.toggle('open');
  $$('.nav-item').forEach((b) => (b.onclick = () => { state.view = b.dataset.view; $('#sidebar').classList.remove('open'); renderView(); }));

  state.view = state.view && nav.some((n) => n.id === state.view) ? state.view : nav[0].id;
  if (state.user.mustChangePassword) {
    toast('Please set a new password to continue.', 'info');
    forcedPasswordChange();
    return;
  }
  renderView();
}

function setActiveNav() {
  $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
  const found = navFor(state.user.role).find((n) => n.id === state.view);
  $('#page-title').innerHTML = found ? found.label : '';
}

function changePasswordModal() {
  openModal({
    title: 'Change password',
    submit: 'Update password',
    body: `
      <div class="field"><label>Current password</label><input name="currentPassword" type="password" required></div>
      <div class="field"><label>New password</label><input name="newPassword" type="password" minlength="6" required></div>
      <div class="field"><label>Confirm new password</label><input name="confirmPassword" type="password" minlength="6" required></div>`,
    onSubmit: async (d) => {
      if (d.newPassword !== d.confirmPassword) throw new Error('New passwords do not match.');
      await api('/api/auth/change-password', { method: 'POST', body: { currentPassword: d.currentPassword, newPassword: d.newPassword } });
      closeModal(); toast('Password updated successfully.', 'success');
    },
  });
}

/* Non-dismissable prompt shown when the account still uses a default password.
   The server blocks every other endpoint until must_change_password is cleared. */
function forcedPasswordChange() {
  const root = $('#modal-root');
  root.style.display = 'block';
  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="modal">
        <div class="modal-head"><h3>Set a new password</h3></div>
        <form class="modal-body" id="modal-form">
          <p style="margin:0 0 14px">For your security, please replace the default password before using the portal.</p>
          <div class="field"><label>Current password</label><input name="currentPassword" type="password" required></div>
          <div class="field"><label>New password</label><input name="newPassword" type="password" minlength="6" required></div>
          <div class="field"><label>Confirm new password</label><input name="confirmPassword" type="password" minlength="6" required></div>
        </form>
        <div class="modal-foot">
          <button class="btn ghost" id="forced-logout" type="button">Log out</button>
          <button class="btn primary" id="modal-submit" type="button">Update password</button>
        </div>
      </div>
    </div>`;
  const form = $('#modal-form');
  const doSubmit = async () => {
    if (!form.reportValidity()) return;
    const d = Object.fromEntries(new FormData(form).entries());
    if (d.newPassword !== d.confirmPassword) return toast('New passwords do not match.', 'error');
    const btn = $('#modal-submit');
    btn.disabled = true; btn.textContent = 'Updating…';
    try {
      await api('/api/auth/change-password', { method: 'POST', body: { currentPassword: d.currentPassword, newPassword: d.newPassword } });
      state.user.mustChangePassword = false;
      closeModal();
      toast('Password updated. Welcome!', 'success');
      renderView();
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false; btn.textContent = 'Update password';
    }
  };
  $('#forced-logout').onclick = logout;
  $('#modal-submit').onclick = doSubmit;
  form.onsubmit = (e) => { e.preventDefault(); doSubmit(); };
}

/* ------------------------------- views router ---------------------------- */
async function renderView() {
  setActiveNav();
  const c = $('#content');
  c.innerHTML = '<div class="empty"><div class="spinner"></div><div style="margin-top:12px">Loading…</div></div>';
  try {
    if (state.view === 'overview') return adminOverview(c);
    if (state.view === 'students') return adminStudents(c);
    if (state.view === 'teachers') return adminTeachers(c);
    if (state.view === 'classes') return adminClasses(c);
    if (state.view === 'subjects') return adminSubjects(c);
    if (state.view === 'results') return adminResults(c);
    if (state.view === 'settings') return adminSettings(c);
    if (state.view === 'tdashboard') return teacherDashboard(c);
    if (state.view === 'tentry') return teacherEntry(c);
    if (state.view === 'myclass') return teacherClass(c);
    if (state.view === 'pdashboard') return parentDashboard(c);
    if (state.view === 'presults') return parentResults(c);
  } catch (e) {
    c.innerHTML = `<div class="card"><div class="empty">${esc(e.message)}</div></div>`;
  }
}

const pageHead = (title, sub, extra = '') =>
  `<div class="page-head"><div><h2>${esc(title)}</h2>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div><div class="spacer"></div>${extra}</div>`;

/* =========================== ADMIN: Overview ============================= */
async function adminOverview(c) {
  const d = await api('/api/admin/overview');
  state.session = d.session; state.term = d.term;
  const stats = [
    ['users', 'Students', d.counts.students],
    ['teacher', 'Teachers', d.counts.teachers],
    ['class', 'Classes', d.counts.classes],
    ['book', 'Subjects (NERDC)', d.counts.subjects],
    ['clipboard', 'Results this term', d.counts.results],
  ];
  c.innerHTML = `
    ${pageHead('Dashboard', `Overview for ${d.session} · ${d.term}`)}
    <div class="stat-grid">
      ${stats.map(([ic, lbl, val]) => `<div class="stat"><div class="ic">${icon(ic)}</div><div class="val">${val}</div><div class="lbl">${lbl}</div></div>`).join('')}
    </div>
    <div class="card">
      <div class="card-head"><h3>Classes &amp; result status</h3><div class="spacer"></div>
        <span class="badge grey">${d.byClass.length} classes</span></div>
      <div class="card-body tight"><div class="table-wrap"><table class="data">
        <thead><tr><th>Class</th><th>Form Teacher</th><th class="num">Students</th><th class="num">Subjects</th><th class="num">Results</th><th>Status</th><th class="center">Actions</th></tr></thead>
        <tbody>
          ${d.byClass.map((r) => `
            <tr>
              <td><b>${esc(r.name)}</b> ${r.stream ? `<span class="badge blue">${esc(r.stream)}</span>` : ''}</td>
              <td>${esc(r.form_teacher || '—')}</td>
              <td class="num">${r.students}</td>
              <td class="num">${r.subjects}</td>
              <td class="num">${r.result_count}</td>
              <td>${publishBadge(r.publish_status)}</td>
              <td class="center">
                ${r.publish_status === 'published'
                  ? `<button class="btn sm ghost" data-unpub="${r.id}">Unpublish</button>`
                  : `<button class="btn sm primary" data-pub="${r.id}">Publish</button>`}
                <button class="btn sm-link" data-broad="${r.id}">Broadsheet</button>
              </td>
            </tr>`).join('')}
        </tbody>
      </table></div></div>
    </div>`;

  $$('[data-pub]', c).forEach((b) => (b.onclick = () => publishClass(b.dataset.pub, true)));
  $$('[data-unpub]', c).forEach((b) => (b.onclick = () => publishClass(b.dataset.unpub, false)));
  $$('[data-broad]', c).forEach((b) => (b.onclick = () => showBroadsheet(b.dataset.broad)));
}

const publishBadge = (s) => {
  if (s === 'published') return '<span class="badge green">Published</span>';
  if (s === 'submitted') return '<span class="badge gold">Submitted</span>';
  return '<span class="badge grey">In progress</span>';
};

async function publishClass(classId, on) {
  try {
    await api(on ? '/api/admin/publish' : '/api/admin/unpublish', { method: 'POST', body: { class_id: classId } });
    toast(on ? 'Results published to parents.' : 'Results unpublished.', 'success');
    renderView();
  } catch (e) { toast(e.message, 'error'); }
}

/* =========================== ADMIN: Students ============================= */
async function adminStudents(c) {
  const classes = state.pub.classes;
  const [data] = await Promise.all([api('/api/students')]);
  const render = (list) => list.map((s) => `
    <tr>
      <td><b>${esc(s.admission_no)}</b></td>
      <td>${esc(s.last_name)}, ${esc(s.first_name)}</td>
      <td>${esc(s.gender || '—')}</td>
      <td>${s.class_name ? `<span class="badge blue">${esc(s.class_name)}</span>` : '<span class="badge grey">Unassigned</span>'}</td>
      <td>${esc(s.guardian_name || '—')}<br><small style="color:var(--muted)">${esc(s.guardian_phone || '')}</small></td>
      <td class="center">
        <button class="btn sm-link" data-edit="${s.id}">Edit</button>
        <button class="btn sm-link danger" data-del="${s.id}">Delete</button>
      </td>
    </tr>`).join('');

  c.innerHTML = `
    ${pageHead('Students', `${data.students.length} enrolled students`)}
    <div class="card">
      <div class="card-head">
        <div class="toolbar">
          <input type="search" id="s-search" placeholder="Search name or admission no…" />
          <select id="s-class"><option value="">All classes</option>${classes.map((cl) => `<option value="${cl.name}">${esc(cl.name)}</option>`).join('')}</select>
        </div>
        <div class="spacer"></div>
        <button class="btn primary" id="add-student">${icon('plus')} Add student</button>
      </div>
      <div class="card-body tight"><div class="table-wrap"><table class="data">
        <thead><tr><th>Admission No.</th><th>Name</th><th>Gender</th><th>Class</th><th>Guardian</th><th class="center">Actions</th></tr></thead>
        <tbody id="s-body">${render(data.students)}</tbody>
      </table></div></div>
    </div>`;

  const body = $('#s-body');
  const applyFilter = async () => {
    const params = new URLSearchParams();
    if ($('#s-search').value) params.set('q', $('#s-search').value);
    if ($('#s-class').value) params.set('class_id', classes.find((cl) => cl.name === $('#s-class').value).id);
    const r = await api('/api/students?' + params.toString());
    body.innerHTML = render(r.students);
    wireRow(r.students);
  };
  let t; $('#s-search').oninput = () => { clearTimeout(t); t = setTimeout(applyFilter, 250); };
  $('#s-class').onchange = applyFilter;
  $('#add-student').onclick = () => studentModal(null);

  function wireRow(list) {
    $$('[data-edit]', body).forEach((b) => (b.onclick = () => studentModal(list.find((x) => x.id == b.dataset.edit))));
    $$('[data-del]', body).forEach((b) => (b.onclick = () => confirmAction('Delete this student and all their results?', async () => {
      await api(`/api/students/${b.dataset.del}`, { method: 'DELETE' });
      toast('Student deleted.', 'success'); renderView();
    })));
  }
  wireRow(data.students);
}

function studentModal(s) {
  const classes = state.pub.classes;
  openModal({
    title: s ? 'Edit student' : 'Add student',
    wide: true,
    submit: s ? 'Save changes' : 'Create student',
    body: `
      <div class="grid-2">
        <div class="field"><label>Admission number *</label><input name="admission_no" value="${esc(s?.admission_no || '')}" required /></div>
        <div class="field"><label>Class</label><select name="class_id"><option value="">Unassigned</option>${classes.map((cl) => `<option value="${cl.id}" ${s?.class_id == cl.id ? 'selected' : ''}>${esc(cl.name)}</option>`).join('')}</select></div>
        <div class="field"><label>First name *</label><input name="first_name" value="${esc(s?.first_name || '')}" required /></div>
        <div class="field"><label>Last name *</label><input name="last_name" value="${esc(s?.last_name || '')}" required /></div>
        <div class="field"><label>Gender</label><select name="gender"><option value="">—</option><option ${s?.gender === 'Male' ? 'selected' : ''}>Male</option><option ${s?.gender === 'Female' ? 'selected' : ''}>Female</option></select></div>
        <div class="field"><label>Date of birth</label><input name="dob" type="date" value="${esc(s?.dob || '')}" /></div>
        <div class="field"><label>Guardian name</label><input name="guardian_name" value="${esc(s?.guardian_name || '')}" /></div>
        <div class="field"><label>Guardian phone</label><input name="guardian_phone" value="${esc(s?.guardian_phone || '')}" /></div>
      </div>
      <div class="field"><label>Guardian email</label><input name="guardian_email" type="email" value="${esc(s?.guardian_email || '')}" /></div>
      <p class="sub" style="color:var(--muted);font-size:12.5px;margin:0">A parent portal account is created automatically (login = admission number).</p>`,
    onSubmit: async (d) => {
      const payload = { ...d, class_id: d.class_id ? Number(d.class_id) : null };
      if (s) await api(`/api/students/${s.id}`, { method: 'PUT', body: payload });
      else await api('/api/students', { method: 'POST', body: payload });
      closeModal(); toast('Saved.', 'success'); renderView();
    },
  });
}

/* =========================== ADMIN: Teachers ============================= */
async function adminTeachers(c) {
  const data = await api('/api/teachers');
  const render = (list) => list.map((t) => `
    <tr>
      <td><b>${esc(t.staff_no || '—')}</b></td>
      <td>${esc(t.name)}<br><small style="color:var(--muted)">${esc(t.email || '')}</small></td>
      <td>${designationBadge(t.designation)}</td>
      <td>${t.form_class ? `<span class="badge green">${esc(t.form_class)}</span>` : '<span class="badge grey">—</span>'}</td>
      <td class="num">${t.assignment_count}</td>
      <td class="center">
        <button class="btn sm-link" data-assign="${t.id}">Subjects</button>
        <button class="btn sm-link" data-edit="${t.id}">Edit</button>
        <button class="btn sm-link danger" data-del="${t.id}">Delete</button>
      </td>
    </tr>`).join('');

  c.innerHTML = `
    ${pageHead('Teachers', `${data.teachers.length} staff members`)}
    <div class="card">
      <div class="card-head"><h3>Staff list</h3><div class="spacer"></div><button class="btn primary" id="add-teacher">${icon('plus')} Add teacher</button></div>
      <div class="card-body tight"><div class="table-wrap"><table class="data">
        <thead><tr><th>Staff No.</th><th>Name</th><th>Role</th><th>Form class</th><th class="num">Subjects</th><th class="center">Actions</th></tr></thead>
        <tbody>${render(data.teachers)}</tbody>
      </table></div></div>
    </div>`;

  $('#add-teacher').onclick = () => teacherModal(null);
  $$('[data-edit]', c).forEach((b) => (b.onclick = () => teacherModal(data.teachers.find((x) => x.id == b.dataset.edit))));
  $$('[data-assign]', c).forEach((b) => (b.onclick = () => assignmentsModal(data.teachers.find((x) => x.id == b.dataset.assign))));
  $$('[data-del]', c).forEach((b) => (b.onclick = () => confirmAction('Delete this teacher account?', async () => {
    await api(`/api/teachers/${b.dataset.del}`, { method: 'DELETE' }); toast('Teacher deleted.', 'success'); renderView();
  })));
}

const designationBadge = (d) => d === 'form_teacher' ? '<span class="badge gold">Form Teacher</span>'
  : d === 'both' ? '<span class="badge green">Form &amp; Subject</span>'
  : '<span class="badge blue">Subject Teacher</span>';

function teacherModal(t) {
  const classes = state.pub.classes;
  openModal({
    title: t ? 'Edit teacher' : 'Add teacher',
    wide: true, submit: t ? 'Save changes' : 'Create teacher',
    body: `
      <div class="grid-2">
        <div class="field"><label>Full name *</label><input name="name" value="${esc(t?.name || '')}" required /></div>
        <div class="field"><label>Staff number</label><input name="staff_no" value="${esc(t?.staff_no || '')}" /></div>
        <div class="field"><label>Email</label><input name="email" type="email" value="${esc(t?.email || '')}" /></div>
        <div class="field"><label>Phone</label><input name="phone" value="${esc(t?.phone || '')}" /></div>
        <div class="field"><label>Role</label><select name="designation">
          <option value="subject_teacher" ${t?.designation === 'subject_teacher' ? 'selected' : ''}>Subject Teacher</option>
          <option value="form_teacher" ${t?.designation === 'form_teacher' ? 'selected' : ''}>Form Teacher</option>
          <option value="both" ${t?.designation === 'both' ? 'selected' : ''}>Form &amp; Subject Teacher</option>
        </select></div>
        <div class="field"><label>Form class (if any)</label><select name="form_class_id"><option value="">None</option>${classes.map((cl) => `<option value="${cl.id}">${esc(cl.name)}</option>`).join('')}</select></div>
      </div>
      ${t ? '' : '<div class="field"><label>Login username</label><input name="username" placeholder="auto from name" /></div><div class="field"><label>Default password</label><input name="password" value="teacher123" /></div>'}`,
    onSubmit: async (d) => {
      if (t) await api(`/api/teachers/${t.id}`, { method: 'PUT', body: { ...d, form_class_id: d.form_class_id ? Number(d.form_class_id) : null } });
      else await api('/api/teachers', { method: 'POST', body: d });
      closeModal(); toast('Saved.', 'success'); renderView();
    },
  });
}

async function assignmentsModal(t) {
  const [mine, all] = await Promise.all([api(`/api/teachers/${t.id}/assignments`), Promise.resolve(state.pub)]);
  const classes = all.classes;
  const render = (list) => list.length ? list.map((a) => `
    <tr><td>${esc(a.subject_name)}</td><td><span class="badge blue">${esc(a.class_name)}</span></td>
    <td class="center"><button class="btn sm-link danger" data-rm="${a.id}">Remove</button></td></tr>`).join('')
    : '<tr><td colspan="3" class="empty">No subjects assigned yet.</td></tr>';

  openModal({
    title: `Subjects — ${t.name}`, wide: true, submit: 'Done',
    body: `
      <div class="table-wrap" style="margin-bottom:16px"><table class="data">
        <thead><tr><th>Subject</th><th>Class</th><th class="center">Action</th></tr></thead>
        <tbody id="asg-body">${render(mine.assignments)}</tbody></table></div>
      <div class="grid-2">
        <div class="field"><label>Add subject</label><select id="asg-subject">${all.subjects.map((s) => `<option value="${s.id}" data-stage="${s.stage}">${esc(s.name)} (${esc(s.stage)})</option>`).join('')}</select></div>
        <div class="field"><label>Add class</label><select id="asg-class">${classes.map((cl) => `<option value="${cl.id}">${esc(cl.name)}</option>`).join('')}</select></div>
      </div>
      <button class="btn gold" id="asg-add" type="button">${icon('plus')} Add assignment</button>`,
    onSubmit: async () => { closeModal(); renderView(); },
  });

  const refresh = async () => {
    const r = await api(`/api/teachers/${t.id}/assignments`);
    $('#asg-body').innerHTML = render(r.assignments);
    wire();
  };
  function wire() {
    $$('[data-rm]').forEach((b) => (b.onclick = async () => {
      await api(`/api/assignments/${b.dataset.rm}`, { method: 'DELETE' }); await refresh();
    }));
  }
  wire();
  $('#asg-add').onclick = async () => {
    try {
      await api(`/api/teachers/${t.id}/assignments`, { method: 'POST', body: { subject_id: Number($('#asg-subject').value), class_id: Number($('#asg-class').value) } });
      await refresh(); toast('Assignment added.', 'success');
    } catch (e) { toast(e.message, 'error'); }
  };
}

/* =========================== ADMIN: Classes ============================== */
async function adminClasses(c) {
  const data = await api('/api/classes');
  const teachers = (await api('/api/teachers')).teachers;
  c.innerHTML = `
    ${pageHead('Classes', `${data.classes.length} classes`)}
    <div class="card">
      <div class="card-head"><h3>Class list</h3><div class="spacer"></div><button class="btn primary" id="add-class">${icon('plus')} Add class</button></div>
      <div class="card-body tight"><div class="table-wrap"><table class="data">
        <thead><tr><th>Class</th><th>Level</th><th>Stage</th><th>Stream</th><th>Form Teacher</th><th class="num">Students</th><th class="num">Subjects</th><th class="center">Actions</th></tr></thead>
        <tbody>
          ${data.classes.map((cl) => `
            <tr>
              <td><b>${esc(cl.name)}</b></td><td>${esc(cl.level)}</td>
              <td>${stageBadge(cl.stage)}</td><td>${cl.stream ? esc(cl.stream) : '—'}</td>
              <td>${esc(cl.form_teacher_name || '—')}</td>
              <td class="num">${cl.student_count}</td><td class="num">${cl.subject_count}</td>
              <td class="center">
                <button class="btn sm-link" data-subjects="${cl.id}">Subjects</button>
                <button class="btn sm-link" data-edit="${cl.id}">Edit</button>
                <button class="btn sm-link danger" data-del="${cl.id}">Delete</button>
              </td>
            </tr>`).join('')}
        </tbody>
      </table></div></div>
    </div>`;

  $('#add-class').onclick = () => classModal(null, teachers);
  $$('[data-edit]', c).forEach((b) => (b.onclick = () => classModal(data.classes.find((x) => x.id == b.dataset.edit), teachers)));
  $$('[data-subjects]', c).forEach((b) => (b.onclick = () => classSubjectsModal(data.classes.find((x) => x.id == b.dataset.subjects))));
  $$('[data-del]', c).forEach((b) => (b.onclick = () => confirmAction('Delete this class?', async () => {
    await api(`/api/classes/${b.dataset.del}`, { method: 'DELETE' }); toast('Class deleted.', 'success'); renderView();
  })));
}

const stageBadge = (s) => s === 'senior' ? '<span class="badge blue">Senior</span>' : s === 'junior' ? '<span class="badge gold">Junior</span>' : '<span class="badge green">Primary</span>';

function classModal(cl, teachers) {
  openModal({
    title: cl ? 'Edit class' : 'Add class', wide: true, submit: cl ? 'Save changes' : 'Create class',
    body: `
      <div class="grid-2">
        <div class="field"><label>Class name *</label><input name="name" value="${esc(cl?.name || '')}" placeholder="e.g. JSS1A" required /></div>
        <div class="field"><label>Level *</label><input name="level" value="${esc(cl?.level || '')}" placeholder="e.g. JSS1" required /></div>
        <div class="field"><label>Stage *</label><select name="stage">
          <option value="junior" ${cl?.stage === 'junior' ? 'selected' : ''}>Junior Secondary</option>
          <option value="senior" ${cl?.stage === 'senior' ? 'selected' : ''}>Senior Secondary</option>
          <option value="primary" ${cl?.stage === 'primary' ? 'selected' : ''}>Primary</option>
        </select></div>
        <div class="field"><label>Stream (senior)</label><select name="stream"><option value="">—</option>${['Science', 'Arts', 'Commercial'].map((s) => `<option ${cl?.stream === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
        <div class="field"><label>Section</label><input name="section" value="${esc(cl?.section || '')}" placeholder="A" /></div>
        <div class="field"><label>Form teacher</label><select name="form_teacher_id"><option value="">None</option>${teachers.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></div>
      </div>`,
    onSubmit: async (d) => {
      const payload = { ...d, form_teacher_id: d.form_teacher_id ? Number(d.form_teacher_id) : null };
      if (cl) await api(`/api/classes/${cl.id}`, { method: 'PUT', body: payload });
      else await api('/api/classes', { method: 'POST', body: payload });
      closeModal(); toast('Saved.', 'success'); renderView();
    },
  });
}

async function classSubjectsModal(cl) {
  const mine = (await api(`/api/classes/${cl.id}/subjects`)).subjects.map((s) => s.id);
  const byStage = {};
  state.pub.subjects.filter((s) => s.stage === cl.stage).forEach((s) => (byStage[s.category] ||= []).push(s));
  const list = (arr) => arr.map((s) => `<label style="display:flex;gap:8px;align-items:center;padding:6px 0"><input type="checkbox" name="sub_${s.id}" ${mine.includes(s.id) ? 'checked' : ''}/> ${esc(s.name)} <small style="color:var(--muted)">${esc(s.code || '')}</small></label>`).join('');
  openModal({
    title: `Subjects — ${cl.name}`, wide: true, submit: 'Save subjects',
    body: `
      <p class="sub" style="color:var(--muted);font-size:12.5px;margin-top:0">Select the subjects offered in ${esc(cl.name)} (stage: ${esc(cl.stage)}).</p>
      <div class="grid-2">
        <div><h4 style="margin-bottom:6px">Core</h4>${list(byStage.core || [])}</div>
        <div><h4 style="margin-bottom:6px">Electives</h4>${list(byStage.elective || [])}</div>
      </div>`,
    onSubmit: async (d) => {
      const ids = Object.keys(d).filter((k) => k.startsWith('sub_') && d[k]).map((k) => Number(k.slice(4)));
      await api(`/api/classes/${cl.id}/subjects`, { method: 'PUT', body: { subject_ids: ids } });
      closeModal(); toast('Subjects updated.', 'success'); renderView();
    },
  });
}

/* =========================== ADMIN: Subjects ============================= */
async function adminSubjects(c) {
  const subjects = state.pub.subjects;
  c.innerHTML = `
    ${pageHead('Subjects', 'NERDC-aligned national curriculum subjects')}
    <div class="card">
      <div class="card-head">
        <div class="toolbar"><select id="st-filter"><option value="">All stages</option><option value="primary">Primary</option><option value="junior">Junior Secondary</option><option value="senior">Senior Secondary</option></select></div>
        <div class="spacer"></div>
        <button class="btn primary" id="add-subject">${icon('plus')} Add subject</button>
      </div>
      <div class="card-body tight"><div class="table-wrap"><table class="data">
        <thead><tr><th>Subject</th><th>Code</th><th>Stage</th><th>Category</th><th>Stream</th><th class="center">Actions</th></tr></thead>
        <tbody id="st-body"></tbody>
      </table></div></div>
    </div>`;

  const draw = () => {
    const f = $('#st-filter').value;
    const list = subjects.filter((s) => !f || s.stage === f);
    $('#st-body').innerHTML = list.map((s) => `
      <tr><td>${esc(s.name)}</td><td>${esc(s.code || '—')}</td><td>${stageBadge(s.stage)}</td>
      <td>${s.category === 'core' ? '<span class="badge green">Core</span>' : '<span class="badge grey">Elective</span>'}</td>
      <td>${s.stream ? esc(s.stream) : '—'}</td>
      <td class="center"><button class="btn sm-link" data-edit="${s.id}">Edit</button><button class="btn sm-link danger" data-del="${s.id}">Delete</button></td></tr>`).join('');
    $$('[data-edit]', c).forEach((b) => (b.onclick = () => subjectModal(subjects.find((x) => x.id == b.dataset.edit))));
    $$('[data-del]', c).forEach((b) => (b.onclick = () => confirmAction('Delete this subject?', async () => {
      await api(`/api/subjects/${b.dataset.del}`, { method: 'DELETE' }); toast('Subject deleted.', 'success'); state.pub = await api('/api/meta'); renderView();
    })));
  };
  $('#st-filter').onchange = draw;
  $('#add-subject').onclick = () => subjectModal(null);
  draw();
}

function subjectModal(s) {
  openModal({
    title: s ? 'Edit subject' : 'Add subject', submit: s ? 'Save' : 'Create',
    body: `
      <div class="field"><label>Subject name *</label><input name="name" value="${esc(s?.name || '')}" required /></div>
      <div class="grid-2">
        <div class="field"><label>Code</label><input name="code" value="${esc(s?.code || '')}" /></div>
        <div class="field"><label>Stage *</label><select name="stage"><option value="primary" ${s?.stage === 'primary' ? 'selected' : ''}>Primary</option><option value="junior" ${s?.stage === 'junior' ? 'selected' : ''}>Junior Secondary</option><option value="senior" ${s?.stage === 'senior' ? 'selected' : ''}>Senior Secondary</option></select></div>
        <div class="field"><label>Category *</label><select name="category"><option value="core" ${s?.category === 'core' ? 'selected' : ''}>Core</option><option value="elective" ${s?.category === 'elective' ? 'selected' : ''}>Elective</option></select></div>
        <div class="field"><label>Stream</label><select name="stream"><option value="">—</option>${['science', 'arts', 'commercial', 'vocational'].map((x) => `<option ${s?.stream === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
      </div>`,
    onSubmit: async (d) => {
      if (s) await api(`/api/subjects/${s.id}`, { method: 'PUT', body: d });
      else await api('/api/subjects', { method: 'POST', body: d });
      closeModal(); toast('Saved.', 'success'); state.pub = await api('/api/meta'); renderView();
    },
  });
}

/* =========================== ADMIN: Results ============================== */
async function adminResults(c) {
  const classes = state.pub.classes;
  c.innerHTML = `
    ${pageHead('Results', 'Browse and publish terminal results')}
    <div class="card">
      <div class="card-head">
        <div class="toolbar">
          <select id="r-class">${classes.map((cl) => `<option value="${cl.id}">${esc(cl.name)}</option>`).join('')}</select>
          <select id="r-session">${state.pub.sessions.map((s) => `<option ${s === state.session ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
          <select id="r-term">${state.pub.terms.map((t) => `<option ${t === state.term ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        </div>
        <div class="spacer"></div>
        <button class="btn ghost" id="r-broad">Broadsheet</button>
        <button class="btn primary" id="r-publish">Publish class</button>
      </div>
      <div class="card-body tight"><div id="r-out"></div></div>
    </div>`;

  const load = async () => {
    const params = new URLSearchParams({ class_id: $('#r-class').value, session: $('#r-session').value, term: $('#r-term').value });
    const d = await api('/api/results?' + params.toString());
    const out = $('#r-out');
    if (!d.results.length) { out.innerHTML = '<div class="empty">No results captured for this class/term yet.</div>'; return; }
    out.innerHTML = `<div class="table-wrap"><table class="data">
      <thead><tr><th>Student</th><th>Subject</th><th class="num">CA1</th><th class="num">CA2</th><th class="num">Exam</th><th class="num">Total</th><th class="center">Grade</th><th class="center">Status</th></tr></thead>
      <tbody>${d.results.map((r) => `
        <tr><td>${esc(r.last_name)}, ${esc(r.first_name)}</td><td>${esc(r.subject_name)}</td>
        <td class="num">${num(r.ca1)}</td><td class="num">${num(r.ca2)}</td><td class="num">${num(r.exam)}</td>
        <td class="num"><b>${num(r.total)}</b></td>
        <td class="center"><span class="grade ${GRADE_CLASS[r.grade] || 'g-c'}">${esc(r.grade)}</span></td>
        <td class="center">${r.status === 'published' ? '<span class="badge green">Published</span>' : '<span class="badge grey">Draft</span>'}</td></tr>`).join('')}
      </tbody></table></div>`;
  };
  $('#r-class').onchange = load; $('#r-session').onchange = load; $('#r-term').onchange = load;
  $('#r-broad').onclick = () => showBroadsheet($('#r-class').value, $('#r-session').value, $('#r-term').value);
  $('#r-publish').onclick = () => publishClass($('#r-class').value, true);
  load();
}

/* =========================== Broadsheet (shared) ========================= */
async function showBroadsheet(classId, session, term) {
  session = session || state.session; term = term || state.term;
  const params = new URLSearchParams({ session, term });
  const d = await api(`/api/teacher/class/${classId}/broadsheet?` + params.toString());
  const head = d.subjects.map((s) => `<th class="num" title="${esc(s.name)}">${esc(s.code || s.name.slice(0, 3))}</th>`).join('');
  openModal({
    title: `Broadsheet — ${d.class.name} · ${session} · ${term}`, wide: true, submit: 'Close',
    body: `<div class="table-wrap"><table class="data" style="font-size:12.5px">
      <thead><tr><th>#</th><th>Student</th>${head}<th class="num">Total</th><th class="num">Avg</th><th class="center">Grade</th><th class="num">Pos</th></tr></thead>
      <tbody>${d.rows.map((r, i) => `
        <tr><td>${i + 1}</td><td>${esc(r.student.last_name)}, ${esc(r.student.first_name)}</td>
        ${r.scores.map((sc) => `<td class="num">${sc ? num(sc.total) : '—'}</td>`).join('')}
        <td class="num"><b>${num(r.total)}</b></td><td class="num">${num(r.average, 1)}</td>
        <td class="center"><span class="grade ${GRADE_CLASS[r.grade] || 'g-c'}">${esc(r.grade)}</span></td>
        <td class="num"><b>${r.position}</b></td></tr>`).join('')}
      </tbody></table></div>
      <p class="sub" style="color:var(--muted);font-size:12px;margin-top:10px">Status: ${esc(d.publishStatus)}</p>`,
    onSubmit: async () => closeModal(),
  });
}

/* =========================== ADMIN: Settings ============================= */
async function adminSettings(c) {
  const s = (await api('/api/settings')).settings;
  c.innerHTML = `
    ${pageHead('Settings', 'School profile and current academic period')}
    <div class="card"><div class="card-body">
      <form id="set-form" class="grid-2">
        <div class="field"><label>School name</label><input name="school_name" value="${esc(s.school_name || '')}" /></div>
        <div class="field"><label>Motto</label><input name="school_motto" value="${esc(s.school_motto || '')}" /></div>
        <div class="field" style="grid-column:1/-1"><label>Address</label><input name="school_address" value="${esc(s.school_address || '')}" /></div>
        <div class="field"><label>Current session</label><select name="session">${state.pub.sessions.map((x) => `<option ${x === s.session ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
        <div class="field"><label>Current term</label><select name="term">${state.pub.terms.map((x) => `<option ${x === s.term ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
        <div style="grid-column:1/-1"><button class="btn primary" type="submit">Save settings</button></div>
      </form>
    </div></div>`;
  $('#set-form').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target).entries());
    await api('/api/settings', { method: 'PUT', body: d });
    state.pub = await api('/api/meta');
    state.session = d.session; state.term = d.term;
    toast('Settings saved.', 'success'); renderView();
  };
}

/* =========================== TEACHER: Dashboard ========================== */
// Cached so switching between teacher views doesn't re-hit the network every time.
async function getProfile(force = false) {
  if (!force && state.profile) return state.profile;
  state.profile = await api('/api/teacher/profile');
  return state.profile;
}

async function teacherDashboard(c) {
  const p = await getProfile(true); // refresh on the landing view, then cache for other views
  state.session = state.session || state.pub.settings.session;
  state.term = state.term || state.pub.settings.term;
  c.innerHTML = `
    ${pageHead('Teacher Dashboard', `${esc(p.staff.name)} · ${esc(p.staff.staff_no || '')}`)}
    <div class="stat-grid">
      <div class="stat"><div class="ic">${icon('teacher')}</div><div class="val" style="font-size:16px">${esc(p.staff.name)}</div><div class="lbl">${designationBadge(p.staff.designation)}</div></div>
      <div class="stat"><div class="ic">${icon('clipboard')}</div><div class="val">${p.assignments.length}</div><div class="lbl">Subject assignments</div></div>
      <div class="stat"><div class="ic">${icon('class')}</div><div class="val" style="font-size:16px">${p.formClass ? esc(p.formClass.name) : '—'}</div><div class="lbl">Form class</div></div>
    </div>
    <div class="card">
      <div class="card-head"><h3>My subject assignments</h3></div>
      <div class="card-body tight">${p.assignments.length ? `<div class="table-wrap"><table class="data">
        <thead><tr><th>Subject</th><th>Class</th><th>Stage</th><th class="center">Action</th></tr></thead>
        <tbody>${p.assignments.map((a) => `<tr><td>${esc(a.subject_name)}</td><td><span class="badge blue">${esc(a.class_name)}</span></td><td>${stageBadge(a.stage)}</td>
        <td class="center"><button class="btn sm primary" data-entry="${a.subject_id}:${a.class_id}">Enter scores</button></td></tr>`).join('')}</tbody>
      </table></div>` : '<div class="empty">No subjects assigned yet. Contact the administrator.</div>'}</div>
    </div>`;
  $$('[data-entry]', c).forEach((b) => (b.onclick = () => { state.view = 'tentry'; state._entry = b.dataset.entry; renderView(); }));
}

/* =========================== TEACHER: Score Entry ======================== */
async function teacherEntry(c) {
  const p = await getProfile();
  const assignments = p.assignments;
  if (!assignments.length) {
    c.innerHTML = pageHead('Score Entry') + '<div class="card"><div class="empty">You have no subject assignments yet.</div></div>';
    return;
  }
  const current = state._entry && assignments.find((a) => `${a.subject_id}:${a.class_id}` === state._entry) ? state._entry : `${assignments[0].subject_id}:${assignments[0].class_id}`;
  const [subjId, classId] = current.split(':').map(Number);
  const sessions = state.pub.sessions, terms = state.pub.terms;
  const data = await api(`/api/teacher/entry?subject_id=${subjId}&class_id=${classId}&session=${encodeURIComponent(state.session)}&term=${encodeURIComponent(state.term)}`);
  const max = data.scoreMax;

  c.innerHTML = `
    ${pageHead('Score Entry', 'Record Continuous Assessment and Examination scores')}
    <div class="card">
      <div class="card-head">
        <div class="toolbar">
          <select id="e-assign">${assignments.map((a) => `<option value="${a.subject_id}:${a.class_id}" ${(`${a.subject_id}:${a.class_id}` === current) ? 'selected' : ''}>${esc(a.subject_name)} — ${esc(a.class_name)}</option>`).join('')}</select>
          <select id="e-session">${sessions.map((s) => `<option ${s === state.session ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
          <select id="e-term">${terms.map((t) => `<option ${t === state.term ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
        </div>
        <div class="spacer"></div>
        <span>${publishBadge(data.publishStatus)}</span>
        <button class="btn primary" id="e-save" ${data.publishStatus === 'published' ? 'disabled' : ''}>Save scores</button>
      </div>
      <div class="card-body tight">
        ${data.publishStatus === 'published' ? '<div class="empty" style="padding:14px">Results for this class have been published and are now read-only.</div>' : ''}
        <div class="table-wrap"><table class="data">
          <thead><tr><th>#</th><th>Admission No.</th><th>Student</th><th class="num">CA1 (${max.ca1})</th><th class="num">CA2 (${max.ca2})</th><th class="num">Exam (${max.exam})</th><th class="num">Total</th><th class="center">Grade</th></tr></thead>
          <tbody>${data.rows.map((r, i) => {
            const res = r.result || {};
            return `<tr data-sid="${r.student.id}">
              <td>${i + 1}</td><td>${esc(r.student.admission_no)}</td><td>${esc(r.student.last_name)}, ${esc(r.student.first_name)}</td>
              <td class="num"><input class="score-input" data-f="ca1" max="${max.ca1}" value="${res.ca1 ?? ''}" ${data.publishStatus === 'published' ? 'disabled' : ''}/></td>
              <td class="num"><input class="score-input" data-f="ca2" max="${max.ca2}" value="${res.ca2 ?? ''}" ${data.publishStatus === 'published' ? 'disabled' : ''}/></td>
              <td class="num"><input class="score-input" data-f="exam" max="${max.exam}" value="${res.exam ?? ''}" ${data.publishStatus === 'published' ? 'disabled' : ''}/></td>
              <td class="num score-total">${res.total != null ? num(res.total) : '—'}</td>
              <td class="center grade-cell">${res.grade ? `<span class="grade ${GRADE_CLASS[res.grade] || 'g-c'}">${esc(res.grade)}</span>` : '—'}</td>
            </tr>`;
          }).join('')}</tbody>
        </table></div>
      </div>
    </div>`;

  const gradeOf = (t) => t >= 75 ? 'A1' : t >= 70 ? 'B2' : t >= 65 ? 'B3' : t >= 60 ? 'C4' : t >= 55 ? 'C5' : t >= 50 ? 'C6' : t >= 45 ? 'D7' : t >= 40 ? 'E8' : 'F9';
  const recalc = (tr) => {
    const g = (f) => Number(($(`[data-f=${f}]`, tr).value || 0));
    let total = 0;
    ['ca1', 'ca2', 'exam'].forEach((f) => { const inp = $(`[data-f=${f}]`, tr); const mx = max[f]; let v = Number(inp.value || 0); if (v < 0) v = 0; if (v > mx) v = mx; total += v; });
    const grade = gradeOf(total);
    $('.score-total', tr).textContent = total;
    $('.grade-cell', tr).innerHTML = `<span class="grade ${GRADE_CLASS[grade]}">${grade}</span>`;
  };
  $$('#content tbody tr').forEach((tr) => { if (tr.dataset.sid) $$('input', tr).forEach((inp) => (inp.oninput = () => recalc(tr))); });

  const go = () => {
    const [s, cl] = $('#e-assign').value.split(':');
    state._entry = `${s}:${cl}`; state.session = $('#e-session').value; state.term = $('#e-term').value; renderView();
  };
  $('#e-assign').onchange = go; $('#e-session').onchange = go; $('#e-term').onchange = go;

  $('#e-save').onclick = async () => {
    const records = [];
    $$('#content tbody tr').forEach((tr) => {
      if (!tr.dataset.sid) return;
      const ca1 = $(`[data-f=ca1]`, tr).value, ca2 = $(`[data-f=ca2]`, tr).value, exam = $(`[data-f=exam]`, tr).value;
      if (ca1 === '' && ca2 === '' && exam === '') return;
      records.push({ student_id: Number(tr.dataset.sid), ca1: Number(ca1 || 0), ca2: Number(ca2 || 0), exam: Number(exam || 0) });
    });
    try {
      const r = await api('/api/teacher/entry', { method: 'POST', body: { subject_id: Number(subjId), class_id: Number(classId), session: state.session, term: state.term, records } });
      toast(`${r.saved} result(s) saved.`, 'success');
    } catch (e) { toast(e.message, 'error'); }
  };
}

/* =========================== TEACHER: My Class =========================== */
async function teacherClass(c) {
  const p = await getProfile();
  if (!p.formClass) { c.innerHTML = pageHead('My Class') + '<div class="card"><div class="empty">You are not a form teacher.</div></div>'; return; }
  const classId = p.formClass.id;
  const sessions = state.pub.sessions, terms = state.pub.terms;
  const campaign = { session: state.session, term: state.term };

  const load = async () => {
    const params = new URLSearchParams({ session: campaign.session, term: campaign.term });
    const [broad, meta] = await Promise.all([
      api(`/api/teacher/class/${classId}/broadsheet?` + params.toString()),
      api(`/api/teacher/class/${classId}/report-meta?` + params.toString()),
    ]);
    const head = broad.subjects.map((s) => `<th class="num" title="${esc(s.name)}">${esc(s.code || s.name.slice(0, 3))}</th>`).join('');
    const metaMap = Object.fromEntries(meta.rows.map((m) => [m.student_id, m]));

    c.innerHTML = `
      ${pageHead(`My Class — ${broad.class.name}`, `${campaign.session} · ${campaign.term} · ${broad.rows.length} students`)}
      <div class="card">
        <div class="card-head">
          <div class="toolbar">
            <select id="c-session">${sessions.map((s) => `<option ${s === campaign.session ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
            <select id="c-term">${terms.map((t) => `<option ${t === campaign.term ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
          </div>
          <div class="spacer"></div>
          <span>${publishBadge(broad.publishStatus)}</span>
          <button class="btn primary" id="c-submit" ${broad.publishStatus === 'published' ? 'disabled' : ''}>Submit to admin</button>
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3>Broadsheet</h3><div class="spacer"></div><span class="badge grey">${broad.subjects.length} subjects</span></div>
        <div class="card-body tight"><div class="table-wrap"><table class="data" style="font-size:12.5px">
          <thead><tr><th>#</th><th>Student</th>${head}<th class="num">Total</th><th class="num">Avg</th><th class="center">Grade</th><th class="num">Pos</th></tr></thead>
          <tbody>${broad.rows.map((r, i) => `<tr>
            <td>${i + 1}</td><td>${esc(r.student.last_name)}, ${esc(r.student.first_name)}</td>
            ${r.scores.map((sc) => `<td class="num">${sc ? num(sc.total) : '—'}</td>`).join('')}
            <td class="num"><b>${num(r.total)}</b></td><td class="num">${num(r.average, 1)}</td>
            <td class="center"><span class="grade ${GRADE_CLASS[r.grade] || 'g-c'}">${esc(r.grade)}</span></td>
            <td class="num"><b>${r.position}</b></td></tr>`).join('')}</tbody>
        </table></div></div>
      </div>

      <div class="card">
        <div class="card-head"><h3>Attendance &amp; form teacher's comment</h3><div class="spacer"></div><button class="btn gold sm" id="c-save">Save attendance &amp; comments</button></div>
        <div class="card-body tight"><div class="table-wrap"><table class="data">
          <thead><tr><th>Student</th><th class="num">Days present</th><th class="num">Days in term</th><th>Comment</th></tr></thead>
          <tbody>${meta.rows.map((m) => `<tr data-sid="${m.student_id}">
            <td>${esc(m.last_name)}, ${esc(m.first_name)}</td>
            <td class="num"><input class="score-input" data-f="ap" value="${m.attendance_present ?? ''}" ${broad.publishStatus === 'published' ? 'disabled' : ''}/></td>
            <td class="num"><input class="score-input" data-f="at" value="${m.attendance_total ?? ''}" ${broad.publishStatus === 'published' ? 'disabled' : ''}/></td>
            <td><input data-f="cm" style="width:100%;min-width:260px;padding:7px 9px;border:1px solid var(--line);border-radius:8px" value="${esc(m.form_teacher_comment || '')}" ${broad.publishStatus === 'published' ? 'disabled' : ''}/></td>
          </tr>`).join('')}</tbody></table></div></div>
      </div>`;

    $('#c-session').onchange = (e) => { campaign.session = e.target.value; state.session = e.target.value; load(); };
    $('#c-term').onchange = (e) => { campaign.term = e.target.value; state.term = e.target.value; load(); };
    $('#c-save').onclick = async () => {
      const records = [];
      $$('#content tbody tr[data-sid]').forEach((tr) => {
        if (!$('[data-f=cm]', tr)) return;
        records.push({
          student_id: Number(tr.dataset.sid),
          attendance_present: Number($('[data-f=ap]', tr).value || 0),
          attendance_total: Number($('[data-f=at]', tr).value || 0),
          form_teacher_comment: $('[data-f=cm]', tr).value,
        });
      });
      try { await api(`/api/teacher/class/${classId}/report-meta`, { method: 'POST', body: { session: campaign.session, term: campaign.term, records } }); toast('Attendance & comments saved.', 'success'); }
      catch (e) { toast(e.message, 'error'); }
    };
    $('#c-submit').onclick = async () => {
      try { await api(`/api/teacher/class/${classId}/submit`, { method: 'POST', body: { session: campaign.session, term: campaign.term } }); toast('Submitted to admin for publishing.', 'success'); load(); }
      catch (e) { toast(e.message, 'error'); }
    };
  };
  await load();
}

/* =========================== PARENT ====================================== */
async function parentDashboard(c) {
  const d = await api('/api/parent/children');
  state.session = state.session || d.current.session; state.term = state.term || d.current.term;
  c.innerHTML = `
    ${pageHead('Parent Portal', 'Your children and their academic records')}
    <div class="stat-grid">
      ${d.children.map((ch) => `
        <div class="stat">
          <div class="ic">${icon('users')}</div>
          <div class="val" style="font-size:17px">${esc(ch.first_name)} ${esc(ch.last_name)}</div>
          <div class="lbl">${esc(ch.class_name || 'No class')} · ${esc(ch.relationship || '')}</div>
          <div style="margin-top:12px"><span class="badge grey">Adm: ${esc(ch.admission_no)}</span></div>
          <button class="btn primary sm" style="margin-top:12px" data-child="${ch.id}">View report card</button>
        </div>`).join('')}
    </div>`;
  $$('[data-child]', c).forEach((b) => (b.onclick = () => { state._child = b.dataset.child; state.view = 'presults'; renderView(); }));
}

async function parentResults(c) {
  const d = await api('/api/parent/children');
  if (!d.children.length) { c.innerHTML = pageHead('Report Cards') + '<div class="card"><div class="empty">No students linked to your account.</div></div>'; return; }
  const childId = state._child || d.children[0].id;
  const selector = `
    <div class="toolbar">
      ${d.children.length > 1 ? `<select id="p-child">${d.children.map((ch) => `<option value="${ch.id}" ${ch.id == childId ? 'selected' : ''}>${esc(ch.first_name)} ${esc(ch.last_name)} — ${esc(ch.class_name || '')}</option>`).join('')}</select>` : ''}
      <select id="p-session">${d.sessions.map((s) => `<option ${s === state.session ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
      <select id="p-term">${d.terms.map((t) => `<option ${t === state.term ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
      <button class="btn ghost" id="p-print">${icon('print')} Print</button>
    </div>`;

  const report = await api(`/api/parent/students/${childId}/report?session=${encodeURIComponent(state.session)}&term=${encodeURIComponent(state.term)}`);
  c.innerHTML = pageHead('Report Card', 'Terminal result statement') + `<div class="no-print">${selector}</div><div id="report-area">${renderReport(report)}</div>`;

  if ($('#p-child')) $('#p-child').onchange = (e) => { state._child = e.target.value; renderView(); };
  $('#p-session').onchange = (e) => { state.session = e.target.value; renderView(); };
  $('#p-term').onchange = (e) => { state.term = e.target.value; renderView(); };
  $('#p-print').onclick = () => window.print();
}

function renderReport(r) {
  const school = state.pub.settings;
  const stu = r.student;
  const grading = state.pub.grading;
  const gradeKey = grading.map((g) => `<span><i class="grade ${GRADE_CLASS[g.grade]}">${g.grade}</i>${g.min}–100 ${esc(g.remark)}</span>`).join('');

  if (r.hidden) {
    return `
      <div class="report">
        <div class="report-head"><div class="crest">UM</div><div><h2>${esc(school.school_name || 'School')}</h2><div class="motto">${esc(school.school_motto || '')}</div></div></div>
        <div class="report-meta">
          <div><span>Student</span><b>${esc(stu.first_name)} ${esc(stu.last_name)}</b></div>
          <div><span>Admission No.</span><b>${esc(stu.admission_no)}</b></div>
          <div><span>Class</span><b>${esc(stu.class_name || '—')}</b></div>
          <div><span>Session / Term</span><b>${esc(r.session)} · ${esc(r.term)}</b></div>
        </div>
        <div class="empty" style="padding:48px"><div style="font-size:15px;font-weight:600;color:var(--text)">Result not yet published</div><div style="margin-top:6px">The result for ${esc(r.session)} ${esc(r.term)} has not been published by the school yet. Please check back later.</div></div>
      </div>`;
  }

  const pct = Math.max(0, Math.min(100, r.summary.average));
  return `
    <div class="report" id="printable-report">
      <div class="report-head">
        <div class="crest">UM</div>
        <div style="flex:1">
          <h2>${esc(school.school_name || 'School')}</h2>
          <div class="motto">${esc(school.school_motto || '')}</div>
          <div class="addr">${esc(school.school_address || '')}</div>
        </div>
        <div style="text-align:right">
          <div style="font-weight:700;font-size:14px">TERMINAL REPORT SHEET</div>
          <div style="font-size:12.5px;opacity:.85">${esc(r.session)} — ${esc(r.term)}</div>
        </div>
      </div>
      <div class="report-meta">
        <div><span>Student name</span><b>${esc(stu.first_name)} ${esc(stu.last_name)}</b></div>
        <div><span>Admission number</span><b>${esc(stu.admission_no)}</b></div>
        <div><span>Class</span><b>${esc(stu.class_name || '—')}${stu.class_stream ? ' · ' + esc(stu.class_stream) : ''}</b></div>
        <div><span>Gender</span><b>${esc(stu.gender || '—')}</b></div>
      </div>
      <div class="report-summary">
        <div class="sum-box"><span>Subjects</span><b>${r.summary.totalSubjects}</b></div>
        <div class="sum-box"><span>Total score</span><b>${num(r.summary.totalScore)}</b></div>
        <div class="sum-box"><span>Average</span><b>${num(r.summary.average, 2)}%</b><div class="cumulative-bar"><i style="width:${pct}%"></i></div></div>
        <div class="sum-box"><span>Position in class</span><b>${r.summary.overallPosition || '—'} <small style="font-size:12px;color:var(--muted)">of ${r.summary.classSize}</small></b></div>
        <div class="sum-box"><span>Overall grade</span><b><span class="grade ${GRADE_CLASS[r.summary.overallGrade] || 'g-c'}">${esc(r.summary.overallGrade || '—')}</span></b></div>
      </div>
      <div class="table-wrap">
        <table class="data">
          <thead><tr><th>Subject</th><th class="num">CA1 (20)</th><th class="num">CA2 (20)</th><th class="num">Exam (60)</th><th class="num">Total (100)</th><th class="center">Grade</th><th class="center">Remark</th><th class="num">Position</th></tr></thead>
          <tbody>${r.subjects.map((s) => {
            const g = grading.find((x) => x.grade === s.grade);
            return `<tr><td>${esc(s.subject_name)}</td><td class="num">${num(s.ca1)}</td><td class="num">${num(s.ca2)}</td><td class="num">${num(s.exam)}</td>
              <td class="num"><b>${num(s.total)}</b></td>
              <td class="center"><span class="grade ${GRADE_CLASS[s.grade] || 'g-c'}">${esc(s.grade)}</span></td>
              <td class="center">${esc(g ? g.remark : '')}</td><td class="num">${s.position || '—'}</td></tr>`;
          }).join('')}</tbody>
        </table>
      </div>
      <div class="comment-block">
        <div class="comment"><span>Attendance</span><p>${r.meta ? `${r.meta.attendance_present} of ${r.meta.attendance_total} days present` : 'Not recorded'}</p></div>
        <div class="comment"><span>Form teacher's comment</span><p>${esc(r.meta?.form_teacher_comment || '—')}</p></div>
        <div class="comment"><span>Principal's comment</span><p>${esc(r.meta?.principal_comment || '—')}</p></div>
        ${r.meta?.next_term_begins ? `<div class="comment"><span>Next term begins</span><p>${esc(r.meta.next_term_begins)}</p></div>` : ''}
        <p style="font-size:12px;color:var(--muted);margin:4px 0 0">Class teacher: <b>${esc(r.formTeacher || '—')}</b></p>
      </div>
      <div class="grade-key">
        <b style="width:100%">Grading key (WAEC/NECO scale):</b>
        ${gradeKey}
      </div>
    </div>`;
}

/* --------------------------------- go ------------------------------------ */
boot();
