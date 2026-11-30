'use strict';

import crypto from 'node:crypto';

const SESSION_HOURS = 12;

// Brute-force protection: after LOGIN_MAX_FAILURES failed attempts for a given
// username within LOGIN_WINDOW_MS, that username is locked for LOGIN_LOCK_MS.
const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;

/** Hash a plaintext password using scrypt. Format: scrypt$<salt>$<hash> */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

/** Constant-time verification of a password against a stored hash. */
function verifyPassword(password, stored) {
  if (!stored) return false;
  const parts = String(stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hash] = parts;
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

/** Create a session token for a user and persist it in D1. */
async function createSession(env, userId, role) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_HOURS * 60 * 60 * 1000);
  await env.DB.prepare(
    'INSERT INTO sessions (token, user_id, role, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(token, userId, role, now.toISOString(), expires.toISOString())
    .run();
  return token;
}

/** Resolve a token to the current user (or null when missing/expired). */
async function getUserByToken(env, token) {
  if (!token) return null;
  const session = await env.DB.prepare('SELECT * FROM sessions WHERE token = ?').bind(token).first();
  if (!session) return null;
  if (new Date(session.expires_at) < new Date()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return null;
  }
  const user = await env.DB.prepare(
    'SELECT id, username, role, name, email, phone, active, must_change_password FROM users WHERE id = ?'
  )
    .bind(session.user_id)
    .first();
  if (!user || !user.active) return null;
  return user;
}

async function destroySession(env, token) {
  if (!token) return;
  await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
}

/** Extract a bearer token from an incoming Fetch API request. */
function tokenFromRequest(request) {
  const header = request.headers.get('authorization') || '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return null;
}

/** Seconds left on an active lockout for this key, or 0 when not locked. */
async function loginLockSeconds(env, key) {
  const row = await env.DB.prepare('SELECT blocked_until FROM login_attempts WHERE key = ?')
    .bind(key)
    .first();
  if (!row || !row.blocked_until) return 0;
  const remaining = new Date(row.blocked_until).getTime() - Date.now();
  return remaining > 0 ? Math.ceil(remaining / 1000) : 0;
}

/** Record a failed login. Returns the lockout length (seconds) once tripped, else 0. */
async function recordLoginFailure(env, key) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT attempts, window_start FROM login_attempts WHERE key = ?')
    .bind(key)
    .first();

  // Reset the counter when the previous failure was outside the window.
  const inWindow = row && new Date(row.window_start).getTime() > now - LOGIN_WINDOW_MS;
  let attempts = inWindow ? row.attempts + 1 : 1;
  let blockedUntil = null;
  let lockSeconds = 0;
  if (attempts >= LOGIN_MAX_FAILURES) {
    blockedUntil = new Date(now + LOGIN_LOCK_MS).toISOString();
    lockSeconds = Math.ceil(LOGIN_LOCK_MS / 1000);
    attempts = 0; // the lock, not the counter, is now in effect
  }

  await env.DB.prepare(
    `INSERT INTO login_attempts (key, attempts, window_start, blocked_until) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       attempts = excluded.attempts,
       window_start = excluded.window_start,
       blocked_until = excluded.blocked_until`
  )
    .bind(key, attempts, new Date(now).toISOString(), blockedUntil)
    .run();

  return lockSeconds;
}

/** Clear failure history for a key (called after a successful login). */
async function clearLoginFailures(env, key) {
  await env.DB.prepare('DELETE FROM login_attempts WHERE key = ?').bind(key).run();
}

export {
  hashPassword,
  verifyPassword,
  createSession,
  getUserByToken,
  destroySession,
  tokenFromRequest,
  loginLockSeconds,
  recordLoginFailure,
  clearLoginFailures,
  SESSION_HOURS,
  LOGIN_MAX_FAILURES,
};
