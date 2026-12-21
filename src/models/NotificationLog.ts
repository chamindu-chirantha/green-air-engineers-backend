import { Schema, model, type Document, type Types } from 'mongoose';
import type { ReminderChannel } from './Reminder.js';

export type NotificationDeliveryStatus = 'sent' | 'failed';

export interface INotificationLog extends Document {
  reminder: Types.ObjectId;
  channel: ReminderChannel;
  attemptTime: Date;
  providerMessageId?: string;
  status: NotificationDeliveryStatus;
  errorDetails?: string;
}

const NotificationLogSchema = new Schema<INotificationLog>(
  {
    reminder: {
      type: Schema.Types.ObjectId,
      ref: 'Reminder',
      required: [true, 'Reminder reference is required'],
    },
    channel: {
      type: String,
      enum: ['sms', 'whatsapp', 'email', 'in_app'],
      required: [true, 'Notification channel is required'],
    },
    attemptTime: {
      type: Date,
      default: Date.now,
      required: true,
    },
    providerMessageId: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['sent', 'failed'],
      required: [true, 'Delivery status is required'],
    },
    errorDetails: {
      type: String,
      trim: true,
    },
  },
  {
    versionKey: false,
  },
);

NotificationLogSchema.index({ reminder: 1, attemptTime: -1 });

export const NotificationLog = model<INotificationLog>(
  'NotificationLog',
  NotificationLogSchema,
);
