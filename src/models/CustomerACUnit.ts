import { Schema, model, type Document, type Types } from 'mongoose';

export type ACType = 'split' | 'window' | 'cassette' | 'ductable' | 'vrf' | 'other';

export interface ICustomerACUnit extends Document {
  customer: Types.ObjectId;
  brand: string;
  modelName: string;
  acType: ACType;
  btuCapacity: number;
  serialNumber?: string;
  installationLocation?: string;
  notes?: string;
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
      enum: ['split', 'window', 'cassette', 'ductable', 'vrf', 'other'],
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
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

CustomerACUnitSchema.index({ customer: 1 });
CustomerACUnitSchema.index({ serialNumber: 1 }, { sparse: true });

export const CustomerACUnit = model<ICustomerACUnit>(
  'CustomerACUnit',
  CustomerACUnitSchema,
);
