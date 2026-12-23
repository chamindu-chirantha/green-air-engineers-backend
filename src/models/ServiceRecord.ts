import { Schema, model, type Document, type Types } from 'mongoose';
import { minorUnitMoneyField } from './common.js';

export type ServiceType =
  | 'general_service'
  | 'deep_cleaning'
  | 'gas_refill'
  | 'repair'
  | 'installation'
  | 'other'
  | 'routine_service'
  | 'uninstallation'
  | 'inspection';

export type ServiceStatus = 'scheduled' | 'in_progress' | 'completed' | 'cancelled';

export interface IServiceRecord extends Document {
  customer: Types.ObjectId;
  customerACUnit: Types.ObjectId;
  serviceDate: Date;
  serviceType: ServiceType;
  problemDescription?: string;
  workPerformed: string;
  partsCharge: number;
  labourCharge: number;
  discount: number;
  total: number;
  nextServiceDate: Date;
  notes?: string;
  status: ServiceStatus;
  createdAt: Date;
  updatedAt: Date;
}

const ServiceRecordSchema = new Schema<IServiceRecord>(
  {
    customer: {
      type: Schema.Types.ObjectId,
      ref: 'Customer',
      required: [true, 'Customer reference is required'],
    },
    customerACUnit: {
      type: Schema.Types.ObjectId,
      ref: 'CustomerACUnit',
      required: [true, 'Customer AC unit reference is required'],
    },
    serviceDate: {
      type: Date,
      required: [true, 'Service date is required'],
    },
    serviceType: {
      type: String,
      enum: [
        'general_service',
        'deep_cleaning',
        'gas_refill',
        'repair',
        'installation',
        'other',
        'routine_service',
        'uninstallation',
        'inspection',
      ],
      required: [true, 'Service type is required'],
    },
    problemDescription: {
      type: String,
      trim: true,
    },
    workPerformed: {
      type: String,
      required: [true, 'Work performed description is required'],
      trim: true,
    },
    partsCharge: minorUnitMoneyField({ defaultValue: 0 }),
    labourCharge: minorUnitMoneyField({ defaultValue: 0 }),
    discount: minorUnitMoneyField({ defaultValue: 0 }),
    total: minorUnitMoneyField({ defaultValue: 0 }),
    nextServiceDate: {
      type: Date,
      required: [true, 'Next service date is required'],
    },
    notes: {
      type: String,
      trim: true,
    },
    status: {
      type: String,
      enum: ['scheduled', 'in_progress', 'completed', 'cancelled'],
      default: 'completed',
      required: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

ServiceRecordSchema.pre('validate', function (next) {
  const gross = this.partsCharge + this.labourCharge;
  if (this.discount > gross) {
    this.invalidate('discount', 'Discount cannot exceed parts + labour charges');
  }
  const expectedTotal = Math.max(0, gross - this.discount);
  if (this.total !== expectedTotal) {
    this.total = expectedTotal;
  }
  next();
});

ServiceRecordSchema.index({ customer: 1, serviceDate: -1 });
ServiceRecordSchema.index({ customerACUnit: 1, serviceDate: -1 });
ServiceRecordSchema.index({ serviceType: 1, serviceDate: -1 });
ServiceRecordSchema.index({ nextServiceDate: 1 });
ServiceRecordSchema.index({ status: 1 });

export const ServiceRecord = model<IServiceRecord>(
  'ServiceRecord',
  ServiceRecordSchema,
);
