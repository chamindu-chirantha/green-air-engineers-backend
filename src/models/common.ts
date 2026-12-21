import { Schema, type SchemaDefinitionProperty } from 'mongoose';

/**
 * Money is stored as integer minor units (e.g., paise or cents)
 * so arithmetic never suffers from IEEE-754 floating-point rounding errors.
 */
export function minorUnitMoneyField(options: {
  required?: boolean;
  defaultValue?: number;
} = {}): SchemaDefinitionProperty<number> {
  const { required = true, defaultValue = 0 } = options;
  return {
    type: Number,
    required,
    default: defaultValue,
    min: [0, 'Money amount cannot be negative'],
    validate: {
      validator: (value: number) => Number.isInteger(value),
      message: 'Money amount must be an integer in minor units (e.g., paise/cents)',
    },
  };
}

export interface CustomerSnapshot {
  customerId?: string;
  fullName: string;
  phone: string;
  email?: string;
  address?: string;
}

export const CustomerSnapshotSchema = new Schema<CustomerSnapshot>(
  {
    customerId: { type: String, trim: true },
    fullName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true },
    address: { type: String, trim: true },
  },
  { _id: false },
);

export interface ShopSnapshot {
  shopName: string;
  logoUrl?: string;
  phone: string;
  email: string;
  address: string;
}

export const ShopSnapshotSchema = new Schema<ShopSnapshot>(
  {
    shopName: { type: String, required: true, trim: true },
    logoUrl: { type: String, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    address: { type: String, required: true, trim: true },
  },
  { _id: false },
);
