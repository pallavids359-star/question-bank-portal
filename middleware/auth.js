'use strict';
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../lib/config');

/**
 * Verify JWT in Authorization: Bearer <token> header.
 * Attaches decoded payload to req.user on success.
 */
function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: no token provided.' });
  }
  const token = header.slice(7).trim();
  let decoded;
  try {
    decoded = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
  } catch (err) {
    const expired = err && err.name === 'TokenExpiredError';
    return res.status(401).json({
      error: expired
        ? 'Session expired. Please log in again.'
        : 'Unauthorized: invalid token.',
      code: expired ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID',
    });
  }
  req.user = decoded;
  renewTokenIfNeeded(decoded, res);
  next();
}

/**
 * Sliding session (added): while someone keeps using the portal, a token
 * that has used up more than half of its lifetime is replaced by a fresh one
 * (same claims) in the X-Refresh-Token response header. Active users are no
 * longer logged out mid-work; a token left unused still expires as before.
 */
function renewTokenIfNeeded(decoded, res) {
  try {
    if (!decoded || !decoded.exp || !decoded.iat || res.headersSent) return;
    const nowSeconds = Math.floor(Date.now() / 1000);
    const lifetime = decoded.exp - decoded.iat;
    if (lifetime <= 0 || decoded.exp - nowSeconds > lifetime / 2) return;
    const { iat, exp, nbf, ...claims } = decoded;
    const fresh = jwt.sign(claims, getJwtSecret(), { algorithm: 'HS256', expiresIn: lifetime });
    res.setHeader('X-Refresh-Token', fresh);
  } catch (_) {
    // Renewal is best-effort; the current token is still valid.
  }
}

/**
 * Factory: returns middleware that allows only the listed roles.
 * Must be used AFTER requireAuth.
 */
function requireRole(...roles) {
  return function roleGuard(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthorized.' });
    }
    const userRole = (req.user.role || '').toLowerCase();
    const allowed = roles.map(r => r.toLowerCase());
    if (!allowed.includes(userRole)) {
      return res.status(403).json({
        error: `Forbidden: requires one of [${roles.join(', ')}], but you are "${req.user.role}".`,
      });
    }
    next();
  };
}

module.exports = { requireAuth, requireRole, renewTokenIfNeeded };
