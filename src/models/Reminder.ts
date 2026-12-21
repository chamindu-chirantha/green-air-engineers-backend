import { Schema, model, type Document, type Types } from 'mongoose';
import type { NotificationChannel } from './Customer.js';

export type ReminderChannel = NotificationChannel | 'in_app';
export type ReminderStatus = 'pending' | 'sent' | 'failed' | 'dismissed' | 'cancelled';

export interface IReminder extends Document {
  serviceRecord: Types.ObjectId;
  customer: Types.ObjectId;
  dueDate: Date;
  channel: ReminderChannel;
  status: ReminderStatus;
  idempotencyKey: string;
  attempts: number;
  createdAt: Date;
  updatedAt: Date;
}

const ReminderSchema = new Schema<IReminder>(
  {
    serviceRecord: {
      type: Schema.Types.ObjectId,
      ref: 'ServiceRecord',
      required: [true, 'Service record reference is required'],
    },
    customer: {
      type: Schema.Types.ObjectId,
      ref: 'Customer',
      required: [true, 'Customer reference is required'],
    },
    dueDate: {
      type: Date,
      required: [true, 'Reminder due date is required'],
    },
    channel: {
      type: String,
      enum: ['sms', 'whatsapp', 'email', 'in_app'],
      default: 'in_app',
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'sent', 'failed', 'dismissed', 'cancelled'],
      default: 'pending',
      required: true,
    },
    idempotencyKey: {
      type: String,
      required: [true, 'Idempotency key is required'],
      unique: true,
      trim: true,
    },
    attempts: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Attempts cannot be negative'],
      validate: {
        validator: Number.isInteger,
        message: 'Attempts must be a whole number',
      },
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

ReminderSchema.index({ status: 1, dueDate: 1 });
ReminderSchema.index({ customer: 1 });
ReminderSchema.index({ serviceRecord: 1 });

export const Reminder = model<IReminder>('Reminder', ReminderSchema);
