import { Schema, model, type Document } from 'mongoose';

export type NotificationChannel = 'sms' | 'whatsapp' | 'email';
export type ConsentStatus = 'granted' | 'pending' | 'revoked';

export interface ICustomer extends Document {
  fullName: string;
  phone: string; // Normalized E.164 Sri Lankan phone, e.g. +94771234567
  phoneDisplay: string; // Readable display format, e.g. +94 77 123 4567
  email?: string;
  address?: string;
  registerDate: Date;
  notificationPreferences: {
    sms: boolean;
    whatsapp: boolean;
    email: boolean;
    preferredChannel: NotificationChannel;
  };
  consent: {
    status: ConsentStatus;
    grantedAt?: Date;
    revokedAt?: Date;
  };
  isArchived: boolean;
  archivedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const CustomerSchema = new Schema<ICustomer>(
  {
    fullName: {
      type: String,
      required: [true, 'Customer full name is required'],
      trim: true,
      minlength: [2, 'Customer name must be at least 2 characters'],
      maxlength: [120, 'Customer name must be 120 characters or fewer'],
    },
    phone: {
      type: String,
      required: [true, 'Customer phone number is required'],
      trim: true,
    },
    phoneDisplay: {
      type: String,
      trim: true,
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      match: [EMAIL_REGEX, 'Please provide a valid email address'],
    },
    address: {
      type: String,
      trim: true,
    },
    registerDate: {
      type: Date,
      default: Date.now,
      required: true,
    },
    notificationPreferences: {
      sms: { type: Boolean, default: true },
      whatsapp: { type: Boolean, default: false },
      email: { type: Boolean, default: false },
      preferredChannel: {
        type: String,
        enum: ['sms', 'whatsapp', 'email'],
        default: 'sms',
      },
    },
    consent: {
      status: {
        type: String,
        enum: ['granted', 'pending', 'revoked'],
        default: 'pending',
      },
      grantedAt: { type: Date },
      revokedAt: { type: Date },
    },
    isArchived: {
      type: Boolean,
      default: false,
      required: true,
    },
    archivedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

CustomerSchema.pre('validate', function (next) {
  if (!this.phoneDisplay && this.phone) {
    this.phoneDisplay = this.phone;
  }
  next();
});

CustomerSchema.index({ phone: 1 });
CustomerSchema.index({ isArchived: 1, fullName: 1 });
CustomerSchema.index({ isArchived: 1, createdAt: -1 });

export const Customer = model<ICustomer>('Customer', CustomerSchema);
