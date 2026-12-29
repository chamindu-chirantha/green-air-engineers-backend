import mongoose from 'mongoose';
import { env } from '../config/env.js';
import type { ICustomer } from '../models/Customer.js';
import { NotificationLog } from '../models/NotificationLog.js';
import {
  Reminder,
  type IReminder,
  type ReminderChannel,
} from '../models/Reminder.js';
import type { IServiceRecord } from '../models/ServiceRecord.js';
import {
  formatUtcDateIso,
  getTodayRangeInTimeZone,
  subtractCalendarDaysUtc,
} from '../utils/serviceDates.js';
import { getNotificationProvider } from './notificationService.js';

export const MAX_REMINDER_ATTEMPTS = 3;

export function buildReminderIdempotencyKey(
  serviceRecordId: string,
  dueDate: Date,
  channel: ReminderChannel,
): string {
  return `rem:${serviceRecordId}:${formatUtcDateIso(dueDate)}:${channel}`;
}

export function resolveEnabledChannelsForCustomer(
  customer: Pick<ICustomer, 'email' | 'notificationPreferences' | 'consent'>,
): ReminderChannel[] {
  const channels: ReminderChannel[] = ['in_app'];

  if (customer.consent?.status !== 'granted') {
    return channels;
  }

  if (customer.notificationPreferences?.sms) {
    channels.push('sms');
  }
  if (customer.notificationPreferences?.email && customer.email?.trim()) {
    channels.push('email');
  }

  return channels;
}

/**
 * Schedules 3-day pre-service reminders for a saved/updated ServiceRecord.
 * Uses the saved `nextServiceDate` directly (including any manual owner edit).
 * Cancels/supersedes old pending/failed reminders if nextServiceDate or channels change.
 */
export async function scheduleRemindersForService(
  serviceRecord: Pick<
    IServiceRecord,
    '_id' | 'customer' | 'customerACUnit' | 'nextServiceDate' | 'status'
  >,
  customer: Pick<ICustomer, 'email' | 'notificationPreferences' | 'consent'>,
): Promise<IReminder[]> {
  const serviceIdStr = serviceRecord._id.toString();

  if (serviceRecord.status === 'cancelled' || !serviceRecord.nextServiceDate) {
    await Reminder.updateMany(
      {
        serviceRecord: serviceRecord._id,
        status: { $in: ['pending', 'failed'] },
      },
      { status: 'cancelled' },
    );
    return [];
  }

  const dueDate = subtractCalendarDaysUtc(serviceRecord.nextServiceDate, 3);
  const channels = resolveEnabledChannelsForCustomer(customer);
  const targetKeys = channels.map((ch) =>
    buildReminderIdempotencyKey(serviceIdStr, dueDate, ch),
  );

  // Cancel any superseded pending/failed reminders for this service record
  await Reminder.updateMany(
    {
      serviceRecord: serviceRecord._id,
      status: { $in: ['pending', 'failed'] },
      idempotencyKey: { $nin: targetKeys },
    },
    { status: 'cancelled' },
  );

  const scheduled: IReminder[] = [];
  for (let i = 0; i < channels.length; i += 1) {
    const channel = channels[i];
    const idempotencyKey = targetKeys[i];

    const existing = await Reminder.findOne({ idempotencyKey });
    if (existing) {
      if (existing.status === 'cancelled') {
        existing.status = 'pending';
        await existing.save();
      }
      scheduled.push(existing);
      continue;
    }

    const created = await Reminder.create({
      serviceRecord: serviceRecord._id,
      customer: serviceRecord.customer,
      customerACUnit: serviceRecord.customerACUnit,
      nextServiceDate: serviceRecord.nextServiceDate,
      dueDate,
      channel,
      status: 'pending',
      idempotencyKey,
      attempts: 0,
    });
    scheduled.push(created);
  }

  return scheduled;
}

export async function dispatchReminder(
  reminderId: string,
): Promise<{ status: 'sent' | 'failed' | 'cancelled' }> {
  const reminder = await Reminder.findById(reminderId);
  if (!reminder) {
    throw new Error('Reminder not found.');
  }

  const populated = await Reminder.findById(reminderId)
    .populate('customer', 'fullName phone phoneDisplay email notificationPreferences consent')
    .populate('customerACUnit', 'brand modelName')
    .lean();

  const customerObj = populated?.customer as unknown as
    | (Pick<
        ICustomer,
        'fullName' | 'phone' | 'phoneDisplay' | 'email' | 'notificationPreferences' | 'consent'
      > & { _id: mongoose.Types.ObjectId })
    | undefined;

  const unitObj = populated?.customerACUnit as unknown as
    | { brand?: string; modelName?: string }
    | undefined;

  const now = new Date();
  reminder.attempts += 1;
  reminder.lastAttemptAt = now;

  // Respect consent & channel opt-in at send time for external channels
  if (reminder.channel !== 'in_app') {
    const hasConsent = customerObj?.consent?.status === 'granted';
    const optedIn =
      (reminder.channel === 'sms' &&
        customerObj?.notificationPreferences?.sms) ||
      (reminder.channel === 'email' &&
        customerObj?.notificationPreferences?.email &&
        Boolean(customerObj?.email));

    if (!hasConsent || !optedIn) {
      reminder.status = 'cancelled';
      reminder.lastError =
        'Cancelled: customer has not consented or opted into this channel.';
      await reminder.save();
      await NotificationLog.create({
        reminder: reminder._id,
        channel: reminder.channel,
        attemptTime: now,
        status: 'failed',
        errorDetails: reminder.lastError,
      });
      return { status: 'cancelled' };
    }
  }

  if (reminder.channel === 'in_app') {
    reminder.status = 'sent';
    reminder.sentAt = now;
    reminder.lastError = undefined;
    reminder.processingLockedUntil = undefined;
    await reminder.save();
    await NotificationLog.create({
      reminder: reminder._id,
      channel: 'in_app',
      attemptTime: now,
      providerMessageId: `in-app-${reminder._id.toString()}`,
      status: 'sent',
    });
    return { status: 'sent' };
  }

  const unitLabel = unitObj?.brand
    ? `${unitObj.brand} ${unitObj.modelName ?? ''}`.trim()
    : 'AC Unit';
  const nextDateStr = formatUtcDateIso(new Date(reminder.nextServiceDate));

  const provider = getNotificationProvider();
  const result = await provider.send({
    channel: reminder.channel,
    recipientName: customerObj?.fullName ?? 'Customer',
    recipientPhone: customerObj?.phone,
    recipientEmail: customerObj?.email,
    subject: 'AC Service Reminder — GREEN AIR ENGINEERS',
    message: `Dear ${customerObj?.fullName ?? 'Customer'}, your ${unitLabel} is due for service on ${nextDateStr}. — GREEN AIR ENGINEERS`,
  });

  if (result.ok) {
    reminder.status = 'sent';
    reminder.sentAt = now;
    reminder.lastError = undefined;
    reminder.processingLockedUntil = undefined;
    await reminder.save();

    await NotificationLog.create({
      reminder: reminder._id,
      channel: reminder.channel,
      attemptTime: now,
      providerMessageId: result.providerMessageId,
      status: 'sent',
    });
    return { status: 'sent' };
  }

  reminder.status = 'failed';
  reminder.lastError = result.errorDetails || 'Delivery failed.';
  reminder.processingLockedUntil = undefined;
  await reminder.save();

  await NotificationLog.create({
    reminder: reminder._id,
    channel: reminder.channel,
    attemptTime: now,
    status: 'failed',
    errorDetails: reminder.lastError,
  });

  return { status: 'failed' };
}

/**
 * Atomically claims and processes all due reminders up to the end of today in Asia/Colombo.
 * Safe against duplicate and concurrent executions across serverless invocations.
 */
export async function processDueReminders(limit = 100): Promise<{
  processed: number;
  sent: number;
  failed: number;
  timezone: string;
  todayIso: string;
}> {
  const { todayIso, endOfTodayUtc } = getTodayRangeInTimeZone(
    env.reminderTimezone,
  );
  const runStartedAt = new Date();
  const lockDurationMs = 2 * 60 * 1000;

  let processed = 0;
  let sent = 0;
  let failed = 0;

  for (let i = 0; i < limit; i += 1) {
    const now = new Date();
    const lockUntil = new Date(now.getTime() + lockDurationMs);

    const claimed = await Reminder.findOneAndUpdate(
      {
        dueDate: { $lte: endOfTodayUtc },
        $and: [
          {
            $or: [
              { status: 'pending' },
              { status: 'failed', attempts: { $lt: MAX_REMINDER_ATTEMPTS } },
            ],
          },
          {
            $or: [
              { lastAttemptAt: { $exists: false } },
              { lastAttemptAt: null },
              { lastAttemptAt: { $lt: runStartedAt } },
            ],
          },
          {
            $or: [
              { processingLockedUntil: { $exists: false } },
              { processingLockedUntil: null },
              { processingLockedUntil: { $lte: now } },
            ],
          },
        ],
      },
      {
        $set: { processingLockedUntil: lockUntil },
      },
      {
        sort: { dueDate: 1 },
        new: true,
      },
    ).lean();

    if (!claimed) {
      break;
    }

    processed += 1;
    try {
      const outcome = await dispatchReminder(claimed._id.toString());
      if (outcome.status === 'sent') sent += 1;
      else if (outcome.status === 'failed') failed += 1;
    } catch {
      failed += 1;
      await Reminder.findByIdAndUpdate(claimed._id, {
        $unset: { processingLockedUntil: 1 },
      }).catch(() => undefined);
    }
  }

  return {
    processed,
    sent,
    failed,
    timezone: env.reminderTimezone,
    todayIso,
  };
}

/**
 * Local-development-only background worker.
 * Never started in production or Vercel serverless environments.
 */
export function startReminderWorker(): () => void {
  if (process.env.VERCEL || env.nodeEnv === 'production') {
    return () => undefined;
  }

  const runIfConnected = () => {
    if (mongoose.connection.readyState === 1) {
      void processDueReminders().catch((err) => {
        console.error('Reminder worker error:', err);
      });
    }
  };

  const initialTimer = setTimeout(runIfConnected, 5000);
  const intervalTimer = setInterval(
    runIfConnected,
    Math.max(15000, env.reminderWorkerIntervalMs),
  );

  return () => {
    clearTimeout(initialTimer);
    clearInterval(intervalTimer);
  };
}
