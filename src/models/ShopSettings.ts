import { Schema, model, type Document } from 'mongoose';

export interface IShopSettings extends Document {
  shopName: string;
  logoUrl?: string;
  phone: string;
  email: string;
  address: string;
  defaultServiceIntervalMonths: number;
  reminderLeadDays: number;
  updatedAt: Date;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ShopSettingsSchema = new Schema<IShopSettings>(
  {
    shopName: {
      type: String,
      required: [true, 'Shop name is required'],
      trim: true,
      default: 'GREEN AIR ENGINEERS',
    },
    logoUrl: {
      type: String,
      trim: true,
      default: '/green-air-logo.jpg',
    },
    phone: {
      type: String,
      required: [true, 'Shop phone is required'],
      trim: true,
    },
    email: {
      type: String,
      required: [true, 'Shop email is required'],
      trim: true,
      lowercase: true,
      match: [EMAIL_REGEX, 'Please provide a valid shop email address'],
    },
    address: {
      type: String,
      required: [true, 'Shop address is required'],
      trim: true,
    },
    defaultServiceIntervalMonths: {
      type: Number,
      required: true,
      default: 4,
      min: [1, 'Service interval must be at least 1 month'],
      max: [60, 'Service interval cannot exceed 60 months'],
      validate: {
        validator: Number.isInteger,
        message: 'Service interval months must be a whole number',
      },
    },
    reminderLeadDays: {
      type: Number,
      required: true,
      default: 3,
      min: [0, 'Reminder lead days cannot be negative'],
      max: [90, 'Reminder lead days cannot exceed 90 days'],
      validate: {
        validator: Number.isInteger,
        message: 'Reminder lead days must be a whole number',
      },
    },
  },
  {
    timestamps: { createdAt: false, updatedAt: true },
    versionKey: false,
  },
);

export const ShopSettings = model<IShopSettings>('ShopSettings', ShopSettingsSchema);
