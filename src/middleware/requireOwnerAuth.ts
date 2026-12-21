import type { NextFunction, Request, Response } from 'express';
import { AUTH_COOKIE_NAME, verifyOwnerToken } from '../utils/auth.js';

export interface AuthenticatedRequest extends Request {
  owner?: {
    id: string;
    name: string;
    email: string;
  };
}

export function requireOwnerAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  const cookieToken = req.cookies?.[AUTH_COOKIE_NAME] as string | undefined;
  const authHeader = req.headers.authorization;
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : undefined;

  const token = cookieToken || bearerToken;

  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  try {
    const payload = verifyOwnerToken(token);
    req.owner = {
      id: payload.ownerId,
      name: payload.name,
      email: payload.email,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired session.' });
  }
}
