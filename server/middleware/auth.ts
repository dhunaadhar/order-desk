import crypto from 'crypto';
import type Database from 'better-sqlite3';
import type { NextFunction, Request, Response } from 'express';
import type { User, UserRole } from '../../shared/types.js';
import { NORTHSTAR_BUSINESS_ID } from '../database/seed.js';

export interface AuthContext {
  userId: string;
  businessId: string;
  role: UserRole;
  name: string;
  email: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hexHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function getAdminAuthStatus(db: Database.Database): {
  envPasscodeConfigured: boolean;
  ownerClaimed: boolean;
  requiresInitialClaim: boolean;
} {
  const envConfigured = Boolean(process.env.ORDER_DESK_ADMIN_PASSCODE?.trim());
  const owner = db
    .prepare('SELECT password_hash FROM users WHERE id = ?')
    .get('usr_owner_ns') as { password_hash: string | null } | undefined;
  const ownerClaimed = Boolean(owner?.password_hash);
  return {
    envPasscodeConfigured: envConfigured,
    ownerClaimed,
    requiresInitialClaim: !envConfigured && !ownerClaimed,
  };
}

export function createSessionForUser(
  db: Database.Database,
  user: { id: string; business_id: string; role: UserRole; name: string; email: string }
): { token: string; auth: AuthContext } {
  const rawToken = `od_${crypto.randomBytes(32).toString('hex')}`;
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 12 * 3600 * 1000).toISOString();

  db.prepare(`
    INSERT INTO auth_sessions (token_hash, user_id, business_id, role, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(tokenHash, user.id, user.business_id, user.role, expiresAt, now.toISOString());

  return {
    token: rawToken,
    auth: {
      userId: user.id,
      businessId: user.business_id,
      role: user.role,
      name: user.name,
      email: user.email,
    },
  };
}

export function verifySessionToken(db: Database.Database, rawToken: string): AuthContext | null {
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const row = db
    .prepare(
      `SELECT s.user_id, s.business_id, s.role, s.expires_at, u.name, u.email
       FROM auth_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        user_id: string;
        business_id: string;
        role: UserRole;
        expires_at: string;
        name: string;
        email: string;
      }
    | undefined;

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  return {
    userId: row.user_id,
    businessId: row.business_id,
    role: row.role,
    name: row.name,
    email: row.email,
  };
}

export function revokeSessionToken(db: Database.Database, rawToken: string): void {
  if (!rawToken) return;
  db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(hashToken(rawToken));
}

export function claimInitialOwnerPasscode(
  db: Database.Database,
  passcode: string
): { token: string; auth: AuthContext } {
  const status = getAdminAuthStatus(db);
  if (!status.requiresInitialClaim) {
    throw new Error('Owner passcode has already been claimed or configured via server environment.');
  }
  if (!passcode || passcode.trim().length < 6) {
    throw new Error('Passcode must be at least 6 characters.');
  }

  const hashed = hashPassword(passcode.trim());
  const tx = db.transaction(() => {
    const owner = db
      .prepare('SELECT id, business_id, role, name, email, password_hash FROM users WHERE id = ?')
      .get('usr_owner_ns') as (User & { password_hash: string | null }) | undefined;

    if (!owner) {
      throw new Error('Default workspace owner record missing.');
    }
    if (owner.password_hash) {
      throw new Error('Owner passcode already claimed.');
    }

    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashed, owner.id);
    return owner;
  });

  const owner = tx();
  return createSessionForUser(db, owner);
}

export function authenticateWithPasscode(
  db: Database.Database,
  passcode: string,
  requestedRole: UserRole = 'OWNER',
  businessId: string = NORTHSTAR_BUSINESS_ID
): { token: string; auth: AuthContext } {
  const envPasscode = process.env.ORDER_DESK_ADMIN_PASSCODE?.trim();
  const ownerRow = db
    .prepare('SELECT id, business_id, role, name, email, password_hash FROM users WHERE business_id = ? AND role = \'OWNER\'')
    .get(businessId) as (User & { password_hash: string | null }) | undefined;

  if (!ownerRow) {
    throw new Error('Workspace owner account not found.');
  }

  let valid = false;
  if (envPasscode) {
    // Configured env passcode always overrides claimed fallback hash
    const a = Buffer.from(passcode.trim(), 'utf8');
    const b = Buffer.from(envPasscode, 'utf8');
    valid = a.length === b.length && crypto.timingSafeEqual(a, b);
  } else if (ownerRow.password_hash) {
    valid = verifyPassword(passcode.trim(), ownerRow.password_hash);
  } else {
    throw new Error('Workspace passcode has not been initialized yet. Complete first-run setup.');
  }

  if (!valid) {
    throw new Error('Invalid workspace passcode.');
  }

  // Allow signing into OWNER, OPERATOR, or VIEWER role for RBAC verification
  const targetUser =
    (db
      .prepare('SELECT id, business_id, role, name, email FROM users WHERE business_id = ? AND role = ?')
      .get(businessId, requestedRole) as User | undefined) ?? ownerRow;

  return createSessionForUser(db, targetUser);
}

/**
 * Express middleware enforcing Bearer token authentication.
 * Business ID is ALWAYS derived from the verified server session — never trusted from client body/query.
 */
export function requireAuth(db: Database.Database) {
  return (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const auth = verifySessionToken(db, token);

    if (!auth) {
      res.status(401).json({ error: 'Authentication required. Provide a valid Bearer session token.' });
      return;
    }

    req.auth = auth;
    next();
  };
}

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!allowedRoles.includes(req.auth.role)) {
      res.status(403).json({
        error: `Forbidden: role ${req.auth.role} cannot perform this operation (required: ${allowedRoles.join(' or ')}).`,
      });
      return;
    }
    next();
  };
}

/**
 * Simple in-memory sliding window rate limiter for sensitive routes.
 */
export function createRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const arr = (hits.get(key) ?? []).filter((ts) => now - ts < windowMs);
    if (arr.length >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please slow down and try again shortly.' });
      return;
    }
    arr.push(now);
    hits.set(key, arr);
    next();
  };
}
