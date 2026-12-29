import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import {
  requireOwnerAuth,
  type AuthenticatedRequest,
} from '../middleware/requireOwnerAuth.js';
import { Owner } from '../models/Owner.js';
import {
  clearAuthCookie,
  hashPassword,
  isValidEmail,
  setAuthCookie,
  signOwnerToken,
  validatePassword,
  verifyPassword,
} from '../utils/auth.js';

export const authRouter = Router();

const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please try again later.' },
});

/**
 * Reports whether the initial shop owner account has already been created.
 */
authRouter.get('/status', async (_req, res) => {
  if (mongoose.connection.readyState !== 1 && process.env.NODE_ENV !== 'test') {
    res.status(503).json({
      error: 'Database is not connected. Set MONGODB_URI in backend/.env.',
    });
    return;
  }
  try {
    const count = await Owner.countDocuments();
    res.json({ initialized: count > 0 });
  } catch {
    res.status(500).json({ error: 'Unable to check setup status.' });
  }
});

/**
 * User/owner registration. Allows creating accounts with unique emails.
 */
authRouter.post('/register', authRateLimiter, async (req, res) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (name.length < 2 || name.length > 100) {
      res.status(400).json({ error: 'User name must be between 2 and 100 characters.' });
      return;
    }

    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      res.status(400).json({ error: passwordError });
      return;
    }

    const existingOwner = await Owner.findOne({ email }).select('_id');
    if (existingOwner) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const passwordHash = await hashPassword(password);
    const owner = await Owner.create({ name, email, passwordHash });

    res.status(201).json({
      message: 'Account created successfully. Please sign in.',
      owner: {
        id: owner._id.toString(),
        name: owner.name,
        email: owner.email,
      },
    });
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 11000
    ) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    res.status(500).json({ error: 'Unable to complete registration.' });
  }
});

/**
 * Owner login. Returns a generic error for any invalid email or password.
 */
authRouter.post('/login', authRateLimiter, async (req, res) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!isValidEmail(email) || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const owner = await Owner.findOne({ email }).select('name email passwordHash');
    const isMatch = await verifyPassword(password, owner?.passwordHash ?? null);

    if (!owner || !isMatch) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = signOwnerToken({
      ownerId: owner._id.toString(),
      name: owner.name,
      email: owner.email,
    });
    setAuthCookie(res, token);

    res.json({
      owner: {
        id: owner._id.toString(),
        name: owner.name,
        email: owner.email,
      },
    });
  } catch {
    res.status(500).json({ error: 'Unable to sign in right now.' });
  }
});

authRouter.post('/logout', (_req, res) => {
  clearAuthCookie(res);
  res.json({ message: 'Logged out successfully.' });
});

authRouter.get('/me', requireOwnerAuth, (req: AuthenticatedRequest, res) => {
  res.json({ owner: req.owner });
});

authRouter.patch(
  '/profile',
  requireOwnerAuth,
  async (req: AuthenticatedRequest, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';

    if (name.length < 2 || name.length > 100) {
      res.status(400).json({
        error: 'Profile name must be between 2 and 100 characters.',
      });
      return;
    }

    try {
      const owner = await Owner.findByIdAndUpdate(
        req.owner?.id,
        { name },
        { new: true, runValidators: true },
      ).select('name email');

      if (!owner) {
        res.status(404).json({ error: 'Owner profile not found.' });
        return;
      }

      const updatedOwner = {
        id: owner._id.toString(),
        name: owner.name,
        email: owner.email,
      };
      setAuthCookie(
        res,
        signOwnerToken({
          ownerId: updatedOwner.id,
          name: updatedOwner.name,
          email: updatedOwner.email,
        }),
      );
      res.json({ owner: updatedOwner });
    } catch {
      res.status(500).json({ error: 'Unable to update the profile name.' });
    }
  },
);
