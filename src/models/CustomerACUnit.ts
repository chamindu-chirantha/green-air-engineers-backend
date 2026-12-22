import { Schema, model, type Document, type Types } from 'mongoose';
import { minorUnitMoneyField } from './common.js';

export type ACType =
  | 'split'
  | 'inverter'
  | 'window'
  | 'cassette'
  | 'ductable'
  | 'vrf'
  | 'other';

export interface ICustomerACUnit extends Document {
  customer: Types.ObjectId;
  brand: string;
  modelName: string;
  acType: ACType;
  btuCapacity: number;
  priceCapacity: number; // Minor units (cents/paisa of Rs.)
  serialNumber?: string;
  installationLocation?: string;
  notes?: string;
  isArchived: boolean;
  archivedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const CustomerACUnitSchema = new Schema<ICustomerACUnit>(
  {
    customer: {
      type: Schema.Types.ObjectId,
      ref: 'Customer',
      required: [true, 'Customer reference is required'],
    },
    brand: {
      type: String,
      required: [true, 'AC brand is required'],
      trim: true,
    },
    modelName: {
      type: String,
      required: [true, 'AC model is required'],
      trim: true,
    },
    acType: {
      type: String,
      enum: ['split', 'inverter', 'window', 'cassette', 'ductable', 'vrf', 'other'],
      required: [true, 'AC type is required'],
      default: 'split',
    },
    btuCapacity: {
      type: Number,
      required: [true, 'BTU capacity is required'],
      min: [3000, 'BTU capacity must be at least 3000'],
      validate: {
        validator: Number.isInteger,
        message: 'BTU capacity must be a whole number',
      },
    },
    priceCapacity: minorUnitMoneyField({ required: false, defaultValue: 0 }),
    serialNumber: {
      type: String,
      trim: true,
    },
    installationLocation: {
      type: String,
      trim: true,
    },
    notes: {
      type: String,
      trim: true,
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

CustomerACUnitSchema.index({ customer: 1, isArchived: 1 });
CustomerACUnitSchema.index({ serialNumber: 1 }, { sparse: true });
CustomerACUnitSchema.index({ brand: 1, modelName: 1 });

export const CustomerACUnit = model<ICustomerACUnit>(
  'CustomerACUnit',
  CustomerACUnitSchema,
);
