import dotenv from 'dotenv';

dotenv.config();

export interface EnvConfig {
  nodeEnv: string;
  port: number;
  clientUrl: string;
  mongoUri: string | null;
  jwtSecret: string | null;
  jwtExpiresIn: string;
  reminderTimezone: string;
  reminderWorkerIntervalMs: number;
  notificationProvider: string;
  allowLiveNotificationsInDev: boolean;
  testNotificationAllowedRecipients: string[];
  ownerAlertEmail: string | null;
  cronSecret: string | null;
  smtpHost: string | null;
  smtpPort: number;
  smtpUser: string | null;
  smtpPass: string | null;
  smtpFrom: string | null;
  smsProvider: string | null;
  smsApiKey: string | null;
  smsSenderId: string | null;
}

export const env: EnvConfig = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 5000),
  clientUrl: process.env.CLIENT_URL ?? 'http://localhost:5173',
  mongoUri: process.env.MONGODB_URI?.trim() || null,
  jwtSecret: process.env.JWT_SECRET?.trim() || null,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN?.trim() || '7d',
  reminderTimezone: process.env.REMINDER_TIMEZONE?.trim() || 'Asia/Colombo',
  reminderWorkerIntervalMs: Number(
    process.env.REMINDER_WORKER_INTERVAL_MS ?? 300000,
  ),
  notificationProvider:
    process.env.NOTIFICATION_PROVIDER?.trim().toLowerCase() || 'mock',
  allowLiveNotificationsInDev:
    process.env.ALLOW_LIVE_NOTIFICATIONS_IN_DEV?.trim().toLowerCase() === 'true',
  testNotificationAllowedRecipients: (
    process.env.TEST_NOTIFICATION_ALLOWED_RECIPIENTS ?? ''
  )
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  ownerAlertEmail: process.env.OWNER_ALERT_EMAIL?.trim() || null,
  cronSecret: process.env.CRON_SECRET?.trim() || null,
  smtpHost: process.env.SMTP_HOST?.trim() || null,
  smtpPort: Number(process.env.SMTP_PORT ?? 587),
  smtpUser: process.env.SMTP_USER?.trim() || null,
  smtpPass: process.env.SMTP_PASS?.trim() || null,
  smtpFrom: process.env.SMTP_FROM?.trim() || null,
  smsProvider: process.env.SMS_PROVIDER?.trim().toLowerCase() || null,
  smsApiKey: process.env.SMS_API_KEY?.trim() || null,
  smsSenderId: process.env.SMS_SENDER_ID?.trim() || null,
};

export function requireMongoUri(): string {
  if (!env.mongoUri) {
    throw new Error(
      'MONGODB_URI is not set. Add it to backend/.env (never commit secrets).',
    );
  }
  return env.mongoUri;
}

export function requireJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim() || env.jwtSecret;
  if (!secret || secret.length < 16) {
    throw new Error(
      'JWT_SECRET is missing or too short (minimum 16 characters). Set it in backend/.env.',
    );
  }
  return secret;
}
