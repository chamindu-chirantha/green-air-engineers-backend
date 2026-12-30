import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';

process.env.NODE_ENV = 'test';
process.env.NOTIFICATION_PROVIDER = 'mock';
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'reminders-test-secret-key-32-chars-min';
}
process.env.CRON_SECRET = 'test-cron-secret-value-12345';

import { app } from '../app.js';
import { NotificationLog } from '../models/NotificationLog.js';
import { Reminder } from '../models/Reminder.js';
import {
  getNotificationProvider,
  setNotificationProviderOverride,
} from '../services/notificationService.js';
import { signOwnerToken } from '../utils/auth.js';
import {
  buildReminderIdempotencyKey,
  dispatchReminder,
  processDueReminders,
  scheduleRemindersForService,
} from '../services/reminderService.js';
import {
  formatUtcDateIso,
  getTodayRangeInTimeZone,
  subtractCalendarDaysUtc,
} from '../utils/serviceDates.js';

interface StoredReminder {
  _id: mongoose.Types.ObjectId;
  serviceRecord: mongoose.Types.ObjectId;
  customer: mongoose.Types.ObjectId;
  customerACUnit?: mongoose.Types.ObjectId;
  nextServiceDate: Date;
  dueDate: Date;
  channel: 'sms' | 'whatsapp' | 'email' | 'in_app';
  status: 'pending' | 'sent' | 'failed' | 'dismissed' | 'cancelled';
  idempotencyKey: string;
  attempts: number;
  lastAttemptAt?: Date;
  sentAt?: Date;
  lastError?: string;
  processingLockedUntil?: Date;
  save: () => Promise<StoredReminder>;
}

interface StoredLog {
  _id: mongoose.Types.ObjectId;
  reminder: mongoose.Types.ObjectId;
  channel: string;
  attemptTime: Date;
  providerMessageId?: string;
  status: string;
  errorDetails?: string;
}

async function runReminderTests(): Promise<void> {
  // 1. 3-calendar-day subtraction test (including month boundary)
  assert.equal(
    formatUtcDateIso(subtractCalendarDaysUtc('2027-03-01', 3)),
    '2027-02-26',
  );
  assert.equal(
    formatUtcDateIso(subtractCalendarDaysUtc('2027-04-17', 3)),
    '2027-04-14',
  );

  const customerId = new mongoose.Types.ObjectId();
  const unitId = new mongoose.Types.ObjectId();
  const serviceId = new mongoose.Types.ObjectId();

  const mockCustomer = {
    _id: customerId,
    fullName: 'Ruwan Bandara',
    phone: '+94771234567',
    phoneDisplay: '+94 77 123 4567',
    email: 'ruwan@example.com',
    notificationPreferences: {
      sms: true,
      whatsapp: false,
      email: true,
      preferredChannel: 'sms' as const,
    },
    consent: {
      status: 'granted' as const,
    },
  };

  const mockUnit = {
    _id: unitId,
    brand: 'Daikin',
    modelName: 'FTKF50',
  };

  const reminders: StoredReminder[] = [];
  const logs: StoredLog[] = [];

  Reminder.updateMany = (async (
    filter: Record<string, unknown>,
    update: { status: StoredReminder['status'] },
  ) => {
    let modified = 0;
    for (const r of reminders) {
      if (
        filter.serviceRecord &&
        r.serviceRecord.toString() !== String(filter.serviceRecord)
      ) {
        continue;
      }
      if (
        filter.status &&
        typeof filter.status === 'object' &&
        '$in' in filter.status
      ) {
        const allowed = (filter.status as { $in: string[] }).$in;
        if (!allowed.includes(r.status)) continue;
      }
      if (
        filter.idempotencyKey &&
        typeof filter.idempotencyKey === 'object' &&
        '$nin' in filter.idempotencyKey
      ) {
        const excluded = (filter.idempotencyKey as { $nin: string[] }).$nin;
        if (excluded.includes(r.idempotencyKey)) continue;
      }
      r.status = update.status;
      modified += 1;
    }
    return { modifiedCount: modified };
  }) as unknown as typeof Reminder.updateMany;

  Reminder.findOne = (async (query: { idempotencyKey?: string }) =>
    reminders.find((r) => r.idempotencyKey === query.idempotencyKey) ??
    null) as unknown as typeof Reminder.findOne;

  Reminder.create = (async (doc: Partial<StoredReminder>) => {
    const rec: StoredReminder = {
      _id: new mongoose.Types.ObjectId(),
      serviceRecord: doc.serviceRecord as mongoose.Types.ObjectId,
      customer: doc.customer as mongoose.Types.ObjectId,
      customerACUnit: doc.customerACUnit,
      nextServiceDate: doc.nextServiceDate!,
      dueDate: doc.dueDate!,
      channel: doc.channel!,
      status: doc.status ?? 'pending',
      idempotencyKey: doc.idempotencyKey!,
      attempts: doc.attempts ?? 0,
      save: async () => rec,
    };
    reminders.push(rec);
    return rec;
  }) as unknown as typeof Reminder.create;

  Reminder.findById = ((id: unknown) => {
    const found = reminders.find((r) => r._id.toString() === String(id)) ?? null;
    const promise = Promise.resolve(found);
    const populateChain = {
      populate: () => ({
        lean: async () =>
          found
            ? { ...found, customer: mockCustomer, customerACUnit: mockUnit }
            : null,
      }),
    };
    return Object.assign(promise, {
      populate: () => populateChain,
    });
  }) as unknown as typeof Reminder.findById;

  Reminder.find = ((filter: Record<string, unknown> = {}) => {
    const matched = reminders.filter((r) => {
      if (
        filter.dueDate &&
        typeof filter.dueDate === 'object' &&
        '$lte' in filter.dueDate
      ) {
        if (r.dueDate > (filter.dueDate as { $lte: Date }).$lte) return false;
      }
      if (Array.isArray(filter.$or)) {
        const ok = (filter.$or as Array<Record<string, unknown>>).some(
          (branch) => {
            if (branch.status === 'pending' && r.status === 'pending') return true;
            if (branch.status === 'failed' && r.status === 'failed') {
              return r.attempts < 3;
            }
            return false;
          },
        );
        if (!ok) return false;
      }
      return true;
    });
    const chain = {
      sort: () => chain,
      limit: () => chain,
      lean: async () => matched,
    };
    return chain;
  }) as unknown as typeof Reminder.find;

  Reminder.findOneAndUpdate = ((
    filter: Record<string, unknown>,
    update: { $set?: { processingLockedUntil?: Date } },
  ) => {
    const now = new Date();
    const dueLimit = (filter.dueDate as { $lte?: Date } | undefined)?.$lte;
    const andClauses = (filter.$and as Array<Record<string, unknown>>) ?? [];
    const lastAttemptClause = andClauses[1] as
      | { $or?: Array<{ lastAttemptAt?: { $lt?: Date } }> }
      | undefined;
    const runStartedAt = lastAttemptClause?.$or?.[2]?.lastAttemptAt?.$lt;

    const candidate = reminders
      .filter((r) => {
        if (dueLimit && r.dueDate > dueLimit) return false;
        const eligibleStatus =
          r.status === 'pending' || (r.status === 'failed' && r.attempts < 3);
        if (!eligibleStatus) return false;
        if (runStartedAt && r.lastAttemptAt && r.lastAttemptAt >= runStartedAt) {
          return false;
        }
        if (r.processingLockedUntil && r.processingLockedUntil > now) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime())[0];

    if (candidate && update.$set?.processingLockedUntil) {
      candidate.processingLockedUntil = update.$set.processingLockedUntil;
    }

    return {
      lean: async () => (candidate ? { ...candidate } : null),
    };
  }) as unknown as typeof Reminder.findOneAndUpdate;

  NotificationLog.create = (async (doc: Partial<StoredLog>) => {
    const entry: StoredLog = {
      _id: new mongoose.Types.ObjectId(),
      reminder: doc.reminder as mongoose.Types.ObjectId,
      channel: doc.channel ?? 'in_app',
      attemptTime: doc.attemptTime ?? new Date(),
      providerMessageId: doc.providerMessageId,
      status: doc.status ?? 'sent',
      errorDetails: doc.errorDetails,
    };
    logs.push(entry);
    return entry;
  }) as unknown as typeof NotificationLog.create;

  // 2. Schedule reminders for 2027-04-17 -> due 2027-04-14 across in_app, sms, email
  const scheduled1 = await scheduleRemindersForService(
    {
      _id: serviceId,
      customer: customerId,
      customerACUnit: unitId,
      nextServiceDate: new Date('2027-04-17T00:00:00.000Z'),
      status: 'completed',
    },
    mockCustomer,
  );
  assert.equal(scheduled1.length, 3);
  assert.equal(
    scheduled1[0].idempotencyKey,
    buildReminderIdempotencyKey(
      serviceId.toString(),
      new Date('2027-04-14T00:00:00.000Z'),
      'in_app',
    ),
  );

  // 3. Re-saving same nextServiceDate does NOT create duplicates (idempotency)
  await scheduleRemindersForService(
    {
      _id: serviceId,
      customer: customerId,
      customerACUnit: unitId,
      nextServiceDate: new Date('2027-04-17T00:00:00.000Z'),
      status: 'completed',
    },
    mockCustomer,
  );
  assert.equal(reminders.length, 3);

  // 4. Changing nextServiceDate cancels old pending reminders and creates new ones
  const { startOfTodayUtc } = getTodayRangeInTimeZone('Asia/Colombo');
  const dueNextServiceDate = new Date(
    Date.UTC(
      startOfTodayUtc.getUTCFullYear(),
      startOfTodayUtc.getUTCMonth(),
      startOfTodayUtc.getUTCDate() + 3,
    ),
  );
  await scheduleRemindersForService(
    {
      _id: serviceId,
      customer: customerId,
      customerACUnit: unitId,
      nextServiceDate: dueNextServiceDate,
      status: 'completed',
    },
    mockCustomer,
  );
  const cancelledCount = reminders.filter((r) => r.status === 'cancelled').length;
  const pendingCount = reminders.filter((r) => r.status === 'pending').length;
  assert.equal(cancelledCount, 3);
  assert.equal(pendingCount, 3);

  // 5. Simulate provider failure, then retry with mock provider succeeding
  setNotificationProviderOverride({
    name: 'failing-test-provider',
    async send() {
      return { ok: false, errorDetails: 'Simulated gateway timeout' };
    },
  });

  const firstRun = await processDueReminders();
  assert.equal(firstRun.processed, 3);
  assert.equal(firstRun.sent, 1); // in_app succeeds
  assert.equal(firstRun.failed, 2); // sms & email fail

  const failedSms = reminders.find(
    (r) => r.status === 'failed' && r.channel === 'sms',
  );
  assert.ok(failedSms);
  assert.equal(failedSms.attempts, 1);

  // Switch back to mock provider and manual-retry the failed SMS reminder
  setNotificationProviderOverride(null);
  const retryOutcome = await dispatchReminder(failedSms._id.toString());
  assert.equal(retryOutcome.status, 'sent');
  assert.equal(failedSms.attempts, 2);
  assert.equal(failedSms.status, 'sent');
  assert.ok(logs.some((l) => l.status === 'failed'));
  assert.ok(
    logs.some(
      (l) =>
        l.status === 'sent' &&
        l.providerMessageId?.startsWith('mock-sms-'),
    ),
  );

  // 6. Consent revoked cancels external channel on dispatch
  const pendingEmail = reminders.find(
    (r) => r.status === 'failed' && r.channel === 'email',
  );
  assert.ok(pendingEmail);
  mockCustomer.consent = { status: 'revoked' as unknown as 'granted' };
  const revokedOutcome = await dispatchReminder(pendingEmail._id.toString());
  assert.equal(revokedOutcome.status, 'cancelled');

  // 7. Overdue recovery + concurrent execution safety + HTTP /api/reminders/cron auth
  mockCustomer.consent = { status: 'granted' };
  const overdueDueDate = new Date(
    Date.UTC(
      startOfTodayUtc.getUTCFullYear(),
      startOfTodayUtc.getUTCMonth(),
      startOfTodayUtc.getUTCDate() - 2,
    ),
  );
  const overdueReminder = await Reminder.create({
    serviceRecord: serviceId,
    customer: customerId,
    customerACUnit: unitId,
    nextServiceDate: new Date(overdueDueDate.getTime() + 3 * 86400000),
    dueDate: overdueDueDate,
    channel: 'sms',
    status: 'pending',
    idempotencyKey: `rem:${serviceId.toString()}:overdue-test:sms`,
    attempts: 0,
  });

  // Two concurrent runs should process the overdue reminder only once
  const [runA, runB] = await Promise.all([
    processDueReminders(),
    processDueReminders(),
  ]);
  assert.equal(runA.processed + runB.processed, 1);
  assert.equal(overdueReminder.status, 'sent');
  assert.equal(overdueReminder.attempts, 1);

  // Test HTTP /api/reminders/cron endpoint
  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://localhost:${port}`;
  try {
    const unauthCron = await fetch(`${baseUrl}/api/reminders/cron`);
    assert.equal(unauthCron.status, 401);

    const badSecretCron = await fetch(`${baseUrl}/api/reminders/cron`, {
      headers: { Authorization: 'Bearer wrong-secret' },
    });
    assert.equal(badSecretCron.status, 401);

    const validCron = await fetch(`${baseUrl}/api/reminders/cron`, {
      headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
    });
    assert.equal(validCron.status, 200);
    const cronBody = (await validCron.json()) as {
      ok: boolean;
      timezone: string;
    };
    assert.equal(cronBody.ok, true);
    assert.equal(cronBody.timezone, 'Asia/Colombo');

    // 8. Multi-channel provider safety & Text.lk / Brevo validation tests
    process.env.NOTIFICATION_PROVIDER = 'multi';
    process.env.ALLOW_LIVE_NOTIFICATIONS_IN_DEV = 'false';
    const devBlockedProvider = getNotificationProvider();
    assert.equal(devBlockedProvider.name, 'dev-guard');
    const devBlockedRes = await devBlockedProvider.send({
      channel: 'sms',
      recipientName: 'Test',
      recipientPhone: '0771234567',
      subject: 'Test',
      message: 'Hello',
    });
    assert.equal(devBlockedRes.ok, false);

    // Enable live in dev to test missing-config validation & Text.lk payload normalization
    process.env.ALLOW_LIVE_NOTIFICATIONS_IN_DEV = 'true';
    const multiProvider = getNotificationProvider();
    assert.equal(multiProvider.name, 'multi');

    delete process.env.SMTP_HOST;
    const missingSmtpRes = await multiProvider.send({
      channel: 'email',
      recipientName: 'Test',
      recipientEmail: 'owner@greenairengineers.com',
      subject: 'Test',
      message: 'Hello',
    });
    assert.equal(missingSmtpRes.ok, false);
    assert.ok(missingSmtpRes.errorDetails?.includes('SMTP_HOST'));

    delete process.env.SMS_API_KEY;
    const missingSmsRes = await multiProvider.send({
      channel: 'sms',
      recipientName: 'Test',
      recipientPhone: '0771234567',
      subject: 'Test',
      message: 'Hello',
    });
    assert.equal(missingSmsRes.ok, false);
    assert.ok(missingSmsRes.errorDetails?.includes('SMS_API_KEY'));

    // Stub global fetch only for app.text.lk to verify +94 normalization & response parsing
    process.env.SMS_PROVIDER = 'textlk';
    process.env.SMS_API_KEY = 'test-textlk-key';
    process.env.SMS_SENDER_ID = 'GREENAIR';
    const originalFetch = globalThis.fetch;
    const capturedSmsBody: Record<string, unknown> = {};
    globalThis.fetch = (async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ) => {
      if (typeof input === 'string' && input.includes('app.text.lk')) {
        Object.assign(
          capturedSmsBody,
          JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        );
        return new Response(
          JSON.stringify({ status: 'success', data: { uid: 'textlk-msg-999' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      const smsOkRes = await multiProvider.send({
        channel: 'sms',
        recipientName: 'Ruwan',
        recipientPhone: '0771234567',
        subject: 'Reminder',
        message: 'Service due soon',
      });
      assert.equal(smsOkRes.ok, true);
      assert.equal(smsOkRes.providerMessageId, 'textlk-msg-999');
      assert.equal(capturedSmsBody.recipient, '+94771234567');
      assert.equal(capturedSmsBody.sender_id, 'GREENAIR');
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 9. Test-notification endpoint authorization & mock send
    process.env.NOTIFICATION_PROVIDER = 'mock';
    process.env.ALLOW_LIVE_NOTIFICATIONS_IN_DEV = 'false';
    process.env.TEST_NOTIFICATION_ALLOWED_RECIPIENTS = '+94771234567';

    const ownerToken = signOwnerToken({
      ownerId: new mongoose.Types.ObjectId().toString(),
      name: 'Owner',
      email: 'owner@greenairengineers.com',
    });

    const forbiddenTestSms = await fetch(
      `${baseUrl}/api/reminders/test-notification`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
          channel: 'sms',
          recipient: '0719999999',
        }),
      },
    );
    assert.equal(forbiddenTestSms.status, 403);

    const allowedTestSms = await fetch(
      `${baseUrl}/api/reminders/test-notification`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({
          channel: 'sms',
          recipient: '0771234567',
        }),
      },
    );
    assert.equal(allowedTestSms.status, 200);
    const allowedSmsBody = (await allowedTestSms.json()) as {
      ok: boolean;
      provider: string;
      recipient: string;
      providerMessageId: string;
    };
    assert.equal(allowedSmsBody.ok, true);
    assert.equal(allowedSmsBody.provider, 'mock');
    assert.equal(allowedSmsBody.recipient, '+94771234567');
    assert.ok(allowedSmsBody.providerMessageId.startsWith('mock-sms-'));
  } finally {
    server.close();
  }

  console.log(
    'All Phase 8 Reminder scheduling, concurrency, overdue recovery & cron endpoint tests passed.',
  );
}

runReminderTests().catch((error) => {
  console.error('Reminder tests failed:', error);
  process.exit(1);
});
