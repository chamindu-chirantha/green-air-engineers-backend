import bcrypt from 'bcryptjs';
import type { Response } from 'express';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { env, requireJwtSecret } from '../config/env.js';

export const AUTH_COOKIE_NAME = 'ac_care_token';
const BCRYPT_ROUNDS = 12;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Precomputed dummy hash used when an email is not found so login timing stays uniform.
const DUMMY_PASSWORD_HASH =
  '$2b$12$C6UzMDM.H6dfI/f/IKxGhu5r5s2x2R2rQ1k8hX8jY5f0b3hK2t9uG';

export interface OwnerTokenPayload {
  ownerId: string;
  name: string;
  email: string;
}

export function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(email.trim());
}

export function validatePassword(password: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password must be 128 characters or fewer.';
  }
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(
  password: string,
  hash: string | null,
): Promise<boolean> {
  if (!hash) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    return false;
  }
  return bcrypt.compare(password, hash);
}

export function signOwnerToken(payload: OwnerTokenPayload): string {
  const secret = requireJwtSecret();
  const options: SignOptions = {
    expiresIn: env.jwtExpiresIn as SignOptions['expiresIn'],
  };
  return jwt.sign(payload, secret, options);
}

export function verifyOwnerToken(token: string): OwnerTokenPayload {
  const secret = requireJwtSecret();
  const decoded = jwt.verify(token, secret);
  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    typeof decoded.ownerId !== 'string' ||
    typeof decoded.name !== 'string' ||
    typeof decoded.email !== 'string'
  ) {
    throw new Error('Invalid token payload');
  }
  return {
    ownerId: decoded.ownerId,
    name: decoded.name,
    email: decoded.email,
  };
}

export function setAuthCookie(res: Response, token: string): void {
  const isProd = env.nodeEnv === 'production' || Boolean(process.env.VERCEL);
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function clearAuthCookie(res: Response): void {
  const isProd = env.nodeEnv === 'production' || Boolean(process.env.VERCEL);
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
    path: '/',
  });
}
