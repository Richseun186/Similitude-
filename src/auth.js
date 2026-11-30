'use strict';

const crypto = require('node:crypto');
const { db } = require('./db');

const SESSION_HOURS = 12;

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

/** Create a session token for a user and persist it. */
function createSession(userId, role) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_HOURS * 60 * 60 * 1000);
  db.prepare(
    'INSERT INTO sessions (token, user_id, role, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
  ).run(token, userId, role, now.toISOString(), expires.toISOString());
  return token;
}

/** Resolve a token to the current user (or null when missing/expired). */
function getUserByToken(token) {
  if (!token) return null;
  const session = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
  if (!session) return null;
  if (new Date(session.expires_at) < new Date()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  const user = db
    .prepare('SELECT id, username, role, name, email, phone, active FROM users WHERE id = ?')
    .get(session.user_id);
  if (!user || !user.active) return null;
  return user;
}

function destroySession(token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

/** Extract a bearer token from an incoming request. */
function tokenFromRequest(req) {
  const header = req.headers['authorization'] || '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return null;
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  getUserByToken,
  destroySession,
  tokenFromRequest,
  SESSION_HOURS,
};
