'use strict';

import crypto from 'node:crypto';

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
    'SELECT id, username, role, name, email, phone, active FROM users WHERE id = ?'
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

export {
  hashPassword,
  verifyPassword,
  createSession,
  getUserByToken,
  destroySession,
  tokenFromRequest,
  SESSION_HOURS,
};
