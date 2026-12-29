import nodemailer from 'nodemailer';
import type { ReminderChannel } from '../models/Reminder.js';
import { normalizeSriLankanPhone } from '../utils/phone.js';

export interface NotificationSendPayload {
  channel: ReminderChannel;
  recipientName: string;
  recipientPhone?: string;
  recipientEmail?: string;
  subject: string;
  message: string;
}

export interface NotificationSendResult {
  ok: boolean;
  providerMessageId?: string;
  errorDetails?: string;
}

export interface NotificationProvider {
  name: string;
  send(payload: NotificationSendPayload): Promise<NotificationSendResult>;
}

const TEXTLK_ENDPOINT = 'https://app.text.lk/api/v3/sms/send';

function getSmtpConfig() {
  const host = process.env.SMTP_HOST?.trim() || '';
  const port = Number(process.env.SMTP_PORT ?? 587);
  const user = process.env.SMTP_USER?.trim() || '';
  const pass = process.env.SMTP_PASS?.trim() || '';
  const from = process.env.SMTP_FROM?.trim() || '';

  const missing: string[] = [];
  if (!host) missing.push('SMTP_HOST');
  if (!Number.isFinite(port) || port <= 0) missing.push('SMTP_PORT');
  if (!user) missing.push('SMTP_USER');
  if (!pass) missing.push('SMTP_PASS');
  if (!from) missing.push('SMTP_FROM');

  return { host, port, user, pass, from, missing };
}

function getSmsConfig() {
  const provider = process.env.SMS_PROVIDER?.trim().toLowerCase() || '';
  const apiKey = process.env.SMS_API_KEY?.trim() || '';
  const senderId = process.env.SMS_SENDER_ID?.trim() || '';

  const missing: string[] = [];
  if (!provider) missing.push('SMS_PROVIDER');
  if (!apiKey) missing.push('SMS_API_KEY');
  if (!senderId) missing.push('SMS_SENDER_ID');

  return { provider, apiKey, senderId, missing };
}

class MockNotificationProvider implements NotificationProvider {
  name = 'mock';

  async send(
    payload: NotificationSendPayload,
  ): Promise<NotificationSendResult> {
    const id = `mock-${payload.channel}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    return {
      ok: true,
      providerMessageId: id,
    };
  }
}

class DevGuardNotificationProvider implements NotificationProvider {
  name = 'dev-guard';

  async send(
    payload: NotificationSendPayload,
  ): Promise<NotificationSendResult> {
    return {
      ok: false,
      errorDetails: `Blocked live ${payload.channel} send in development. Set ALLOW_LIVE_NOTIFICATIONS_IN_DEV=true or use NOTIFICATION_PROVIDER=mock.`,
    };
  }
}

class MultiChannelNotificationProvider implements NotificationProvider {
  name = 'multi';

  async send(
    payload: NotificationSendPayload,
  ): Promise<NotificationSendResult> {
    if (payload.channel === 'email') {
      return this.sendEmailViaBrevoSmtp(payload);
    }
    if (payload.channel === 'sms') {
      return this.sendSmsViaTextLk(payload);
    }
    return {
      ok: false,
      errorDetails: `Unsupported external notification channel: ${payload.channel}`,
    };
  }

  private async sendEmailViaBrevoSmtp(
    payload: NotificationSendPayload,
  ): Promise<NotificationSendResult> {
    const recipient = payload.recipientEmail?.trim();
    if (!recipient) {
      return {
        ok: false,
        errorDetails: 'Recipient email address is missing.',
      };
    }

    const smtp = getSmtpConfig();
    if (smtp.missing.length > 0) {
      return {
        ok: false,
        errorDetails: `Missing email configuration: ${smtp.missing.join(', ')}`,
      };
    }

    try {
      const transporter = nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.port === 465,
        auth: {
          user: smtp.user,
          pass: smtp.pass,
        },
      });

      const info = await transporter.sendMail({
        from: smtp.from,
        to: recipient,
        subject: payload.subject,
        text: payload.message,
      });

      return {
        ok: true,
        providerMessageId: info.messageId || undefined,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'SMTP delivery failed.';
      const hint = message.includes('535')
        ? ' (Check SMTP_USER: use your Brevo SMTP Login ID like xxxx@smtp-brevo.com from Brevo > SMTP & API > SMTP, not your Gmail address, and verify SMTP_PASS.)'
        : '';
      return {
        ok: false,
        errorDetails: `Email send error: ${message}${hint}`,
      };
    }
  }

  private async sendSmsViaTextLk(
    payload: NotificationSendPayload,
  ): Promise<NotificationSendResult> {
    const normalized = normalizeSriLankanPhone(payload.recipientPhone ?? '');
    if (!normalized) {
      return {
        ok: false,
        errorDetails:
          'Recipient phone number is missing or not a valid Sri Lankan number.',
      };
    }

    const sms = getSmsConfig();
    if (sms.missing.length > 0) {
      return {
        ok: false,
        errorDetails: `Missing SMS configuration: ${sms.missing.join(', ')}`,
      };
    }

    if (sms.provider !== 'textlk') {
      return {
        ok: false,
        errorDetails: `Unsupported SMS_PROVIDER "${sms.provider}". Expected "textlk".`,
      };
    }

    try {
      const response = await fetch(TEXTLK_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sms.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          recipient: normalized.normalized,
          sender_id: sms.senderId,
          type: 'plain',
          message: payload.message,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        status?: string;
        message?: string;
        data?: { uid?: string; id?: string; message_id?: string };
      };

      if (!response.ok || data.status === 'error') {
        return {
          ok: false,
          errorDetails:
            data.message || `SMS provider responded with status ${response.status}.`,
        };
      }

      const providerMessageId =
        data.data?.uid || data.data?.id || data.data?.message_id;

      return {
        ok: true,
        providerMessageId,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'SMS gateway request failed.';
      return {
        ok: false,
        errorDetails: `SMS send error: ${message}`,
      };
    }
  }
}

class UnconfiguredLiveProvider implements NotificationProvider {
  name = 'unconfigured';

  async send(
    payload: NotificationSendPayload,
  ): Promise<NotificationSendResult> {
    return {
      ok: false,
      errorDetails: `Unsupported NOTIFICATION_PROVIDER for ${payload.channel}. Use "mock" or "multi".`,
    };
  }
}

let customProviderOverride: NotificationProvider | null = null;

export function setNotificationProviderOverride(
  provider: NotificationProvider | null,
): void {
  customProviderOverride = provider;
}

export function getNotificationProvider(): NotificationProvider {
  if (customProviderOverride) {
    return customProviderOverride;
  }

  const mode =
    process.env.NOTIFICATION_PROVIDER?.trim().toLowerCase() || 'mock';

  if (mode === 'mock') {
    return new MockNotificationProvider();
  }

  if (mode === 'multi') {
    const isProduction = process.env.NODE_ENV === 'production';
    const allowInDev =
      process.env.ALLOW_LIVE_NOTIFICATIONS_IN_DEV?.trim().toLowerCase() ===
      'true';

    if (!isProduction && !allowInDev) {
      return new DevGuardNotificationProvider();
    }

    return new MultiChannelNotificationProvider();
  }

  return new UnconfiguredLiveProvider();
}
