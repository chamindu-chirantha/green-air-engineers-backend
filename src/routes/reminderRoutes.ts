import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import {
  requireOwnerAuth,
  type AuthenticatedRequest,
} from '../middleware/requireOwnerAuth.js';
import { NotificationLog } from '../models/NotificationLog.js';
import { Reminder } from '../models/Reminder.js';
import { getNotificationProvider } from '../services/notificationService.js';
import {
  dispatchReminder,
  processDueReminders,
} from '../services/reminderService.js';
import { normalizeSriLankanPhone } from '../utils/phone.js';
import { getTodayRangeInTimeZone } from '../utils/serviceDates.js';

export const reminderRouter = Router();

function safeCompareSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireCronSecret(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const expected = process.env.CRON_SECRET?.trim() || env.cronSecret;
  if (!expected) {
    res.status(503).json({
      error: 'Scheduled reminder secret (CRON_SECRET) is not configured.',
    });
    return;
  }

  const authHeader = req.headers.authorization;
  const bearer =
    authHeader && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
  const headerSecret =
    typeof req.headers['x-cron-secret'] === 'string'
      ? req.headers['x-cron-secret'].trim()
      : '';
  const provided = bearer || headerSecret;

  if (!provided || !safeCompareSecret(provided, expected)) {
    res.status(401).json({ error: 'Unauthorized scheduled trigger.' });
    return;
  }

  next();
}

async function handleCronExecution(_req: Request, res: Response): Promise<void> {
  try {
    const result = await processDueReminders();
    res.json({
      ok: true,
      ...result,
      executedAt: new Date().toISOString(),
    });
  } catch {
    res.status(500).json({ error: 'Scheduled reminder processing failed.' });
  }
}

/**
 * Scheduled serverless cron endpoints (Vercel Cron sends GET with Bearer CRON_SECRET).
 * Mounted before owner session auth so external/platform cron triggers can authenticate via CRON_SECRET.
 */
reminderRouter.get('/cron', requireCronSecret, handleCronExecution);
reminderRouter.post('/cron', requireCronSecret, handleCronExecution);

reminderRouter.use(requireOwnerAuth);

/**
 * GET /api/reminders/dashboard-alerts
 * Returns due/overdue in-app alerts for the owner's dashboard.
 */
reminderRouter.get('/dashboard-alerts', async (_req, res) => {
  try {
    const { endOfTodayUtc } = getTodayRangeInTimeZone(env.reminderTimezone);

    const alerts = await Reminder.find({
      channel: 'in_app',
      dueDate: { $lte: endOfTodayUtc },
      status: { $in: ['pending', 'sent'] },
    })
      .populate('customer', 'fullName phone phoneDisplay')
      .populate('customerACUnit', 'brand modelName acType')
      .sort({ dueDate: 1 })
      .limit(10)
      .lean();

    res.json({ alerts, count: alerts.length });
  } catch {
    res.status(500).json({ error: 'Unable to load dashboard reminder alerts.' });
  }
});

/**
 * GET /api/reminders?category=upcoming|sent|failed|overdue|all&page=1&limit=10
 */
reminderRouter.get('/', async (req, res) => {
  try {
    const category =
      typeof req.query.category === 'string'
        ? req.query.category.trim().toLowerCase()
        : 'all';
    const page = Math.max(
      1,
      Number.parseInt(String(req.query.page ?? '1'), 10) || 1,
    );
    const limit = Math.min(
      50,
      Math.max(1, Number.parseInt(String(req.query.limit ?? '10'), 10) || 10),
    );

    const { startOfTodayUtc } = getTodayRangeInTimeZone(env.reminderTimezone);
    const filter: Record<string, unknown> = {};

    if (category === 'upcoming') {
      filter.status = 'pending';
      filter.dueDate = { $gte: startOfTodayUtc };
    } else if (category === 'overdue') {
      filter.status = 'pending';
      filter.dueDate = { $lt: startOfTodayUtc };
    } else if (category === 'sent') {
      filter.status = 'sent';
    } else if (category === 'failed') {
      filter.status = 'failed';
    }

    const totalItems = await Reminder.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const safePage = Math.min(page, totalPages);

    const items = await Reminder.find(filter)
      .populate('customer', 'fullName phone phoneDisplay')
      .populate('customerACUnit', 'brand modelName acType')
      .sort({ dueDate: 1, createdAt: -1 })
      .skip((safePage - 1) * limit)
      .limit(limit)
      .lean();

    res.json({
      items,
      pagination: {
        page: safePage,
        limit,
        totalItems,
        totalPages,
      },
    });
  } catch {
    res.status(500).json({ error: 'Unable to load reminders.' });
  }
});

/**
 * GET /api/reminders/:id/logs
 */
reminderRouter.get('/:id/logs', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid reminder ID.' });
    return;
  }

  try {
    const logs = await NotificationLog.find({ reminder: id })
      .sort({ attemptTime: -1 })
      .limit(25)
      .lean();
    res.json({ logs });
  } catch {
    res.status(500).json({ error: 'Unable to load notification logs.' });
  }
});

/**
 * POST /api/reminders/:id/retry
 */
reminderRouter.post('/:id/retry', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid reminder ID.' });
    return;
  }

  try {
    const outcome = await dispatchReminder(id);
    const reminder = await Reminder.findById(id)
      .populate('customer', 'fullName phone phoneDisplay')
      .populate('customerACUnit', 'brand modelName acType')
      .lean();
    res.json({ outcome, reminder });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'Unable to retry reminder.';
    res.status(400).json({ error: msg });
  }
});

/**
 * POST /api/reminders/:id/dismiss
 */
reminderRouter.post('/:id/dismiss', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid reminder ID.' });
    return;
  }

  try {
    const reminder = await Reminder.findByIdAndUpdate(
      id,
      { status: 'dismissed' },
      { new: true },
    ).lean();
    if (!reminder) {
      res.status(404).json({ error: 'Reminder not found.' });
      return;
    }
    res.json({ reminder });
  } catch {
    res.status(500).json({ error: 'Unable to dismiss reminder.' });
  }
});

/**
 * POST /api/reminders/process-due
 */
reminderRouter.post('/process-due', async (_req, res) => {
  try {
    const result = await processDueReminders();
    res.json(result);
  } catch {
    res.status(500).json({ error: 'Unable to process due reminders.' });
  }
});

/**
 * POST /api/reminders/test-notification
 * Sends a single test notification ONLY to an explicitly authorized test recipient.
 */
reminderRouter.post(
  '/test-notification',
  async (req: AuthenticatedRequest, res: Response) => {
    const channel =
      typeof req.body?.channel === 'string'
        ? req.body.channel.trim().toLowerCase()
        : '';
    const recipient =
      typeof req.body?.recipient === 'string' ? req.body.recipient.trim() : '';
    const customMessage =
      typeof req.body?.message === 'string' && req.body.message.trim()
        ? req.body.message.trim()
        : 'Test notification from AC Care — GREEN AIR ENGINEERS.';

    if (channel !== 'email' && channel !== 'sms') {
      res
        .status(400)
        .json({ error: 'Channel must be either "email" or "sms".' });
      return;
    }

    if (!recipient) {
      res.status(400).json({ error: 'Recipient is required.' });
      return;
    }

    const configuredAllowlist = (
      process.env.TEST_NOTIFICATION_ALLOWED_RECIPIENTS ?? ''
    )
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);

    if (channel === 'email') {
      const normalizedEmail = recipient.toLowerCase();
      const allowedEmails = new Set(
        configuredAllowlist
          .filter((entry) => entry.includes('@'))
          .map((entry) => entry.toLowerCase()),
      );
      if (req.owner?.email) {
        allowedEmails.add(req.owner.email.toLowerCase());
      }

      if (!allowedEmails.has(normalizedEmail)) {
        res.status(403).json({
          error:
            'Email recipient is not authorized for test notifications. Add it to TEST_NOTIFICATION_ALLOWED_RECIPIENTS or use your owner email.',
        });
        return;
      }

      const provider = getNotificationProvider();
      const result = await provider.send({
        channel: 'email',
        recipientName: req.owner?.name ?? 'Authorized Tester',
        recipientEmail: normalizedEmail,
        subject: 'AC Care Test Email — GREEN AIR ENGINEERS',
        message: customMessage,
      });

      res.status(result.ok ? 200 : 502).json({
        ok: result.ok,
        provider: provider.name,
        channel: 'email',
        recipient: normalizedEmail,
        providerMessageId: result.providerMessageId,
        errorDetails: result.errorDetails,
      });
      return;
    }

    // SMS channel
    const normalizedPhone = normalizeSriLankanPhone(recipient);
    if (!normalizedPhone) {
      res.status(400).json({
        error:
          'Recipient must be a valid Sri Lankan phone number (e.g. 0771234567 or +94771234567).',
      });
      return;
    }

    const allowedPhones = new Set(
      configuredAllowlist
        .map((entry) => normalizeSriLankanPhone(entry)?.normalized)
        .filter((v): v is string => Boolean(v)),
    );

    if (!allowedPhones.has(normalizedPhone.normalized)) {
      res.status(403).json({
        error:
          'SMS recipient is not authorized for test notifications. Add it to TEST_NOTIFICATION_ALLOWED_RECIPIENTS.',
      });
      return;
    }

    const provider = getNotificationProvider();
    const result = await provider.send({
      channel: 'sms',
      recipientName: req.owner?.name ?? 'Authorized Tester',
      recipientPhone: normalizedPhone.normalized,
      subject: 'AC Care Test SMS',
      message: customMessage,
    });

    res.status(result.ok ? 200 : 502).json({
      ok: result.ok,
      provider: provider.name,
      channel: 'sms',
      recipient: normalizedPhone.normalized,
      providerMessageId: result.providerMessageId,
      errorDetails: result.errorDetails,
    });
  },
);
