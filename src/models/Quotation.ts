import { Schema, model, type Document, type Types } from 'mongoose';
import {
  CustomerSnapshotSchema,
  ShopSnapshotSchema,
  minorUnitMoneyField,
  type CustomerSnapshot,
  type ShopSnapshot,
} from './common.js';

export interface IQuotationItem {
  description: string;
  quantity: number;
  unitPrice: number; // Minor units (cents/paisa of Rs.)
  lineTotal: number; // Minor units
}

export interface IQuotationExtraCharge {
  description: string;
  amount: number; // Minor units
}

const QuotationItemSchema = new Schema<IQuotationItem>(
  {
    description: {
      type: String,
      required: [true, 'Item description is required'],
      trim: true,
    },
    quantity: {
      type: Number,
      required: [true, 'Quantity is required'],
      min: [1, 'Quantity must be at least 1'],
      validate: {
        validator: Number.isInteger,
        message: 'Quantity must be a whole number',
      },
    },
    unitPrice: minorUnitMoneyField({ defaultValue: 0 }),
    lineTotal: minorUnitMoneyField({ defaultValue: 0 }),
  },
  { _id: true },
);

const QuotationExtraChargeSchema = new Schema<IQuotationExtraCharge>(
  {
    description: {
      type: String,
      required: [true, 'Extra charge description is required'],
      trim: true,
    },
    amount: minorUnitMoneyField({ defaultValue: 0 }),
  },
  { _id: true },
);

export type QuotationStatus =
  | 'draft'
  | 'sent'
  | 'accepted'
  | 'rejected'
  | 'expired';

export interface IQuotation extends Document {
  quotationNumber: string;
  customer: Types.ObjectId;
  customerSnapshot: CustomerSnapshot;
  shopSnapshot: ShopSnapshot;
  subject: string;
  quotationDate: Date;
  items: IQuotationItem[];
  extraCharges: IQuotationExtraCharge[];
  subtotal: number;
  extraChargesTotal: number;
  discount: number;
  total: number;
  warrantyPeriod?: string;
  termsAndConditions?: string;
  issuedAt: Date;
  validUntil?: Date;
  status: QuotationStatus;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const QuotationSchema = new Schema<IQuotation>(
  {
    quotationNumber: {
      type: String,
      required: [true, 'Quotation number is required'],
      unique: true,
      trim: true,
    },
    customer: {
      type: Schema.Types.ObjectId,
      ref: 'Customer',
      required: [true, 'Customer reference is required'],
    },
    customerSnapshot: {
      type: CustomerSnapshotSchema,
      required: [true, 'Historical customer snapshot is required'],
    },
    shopSnapshot: {
      type: ShopSnapshotSchema,
      required: [true, 'Historical shop snapshot is required'],
    },
    subject: {
      type: String,
      required: [true, 'Quotation subject is required'],
      trim: true,
      default: 'QUOTATION',
    },
    quotationDate: {
      type: Date,
      required: [true, 'Quotation date is required'],
      default: Date.now,
    },
    items: {
      type: [QuotationItemSchema],
      validate: {
        validator: (items: IQuotationItem[]) => items.length > 0,
        message: 'Quotation must include at least one item',
      },
    },
    extraCharges: {
      type: [QuotationExtraChargeSchema],
      default: [],
    },
    subtotal: minorUnitMoneyField({ defaultValue: 0 }),
    extraChargesTotal: minorUnitMoneyField({ defaultValue: 0 }),
    discount: minorUnitMoneyField({ defaultValue: 0 }),
    total: minorUnitMoneyField({ defaultValue: 0 }),
    warrantyPeriod: {
      type: String,
      trim: true,
    },
    termsAndConditions: {
      type: String,
      trim: true,
    },
    issuedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    validUntil: {
      type: Date,
    },
    status: {
      type: String,
      enum: ['draft', 'sent', 'accepted', 'rejected', 'expired'],
      default: 'draft',
      required: true,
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

QuotationSchema.pre('validate', function (next) {
  let computedSubtotal = 0;
  for (const item of this.items) {
    item.lineTotal = item.quantity * item.unitPrice;
    computedSubtotal += item.lineTotal;
  }
  this.subtotal = computedSubtotal;

  let computedExtra = 0;
  for (const extra of this.extraCharges ?? []) {
    computedExtra += extra.amount;
  }
  this.extraChargesTotal = computedExtra;

  const gross = computedSubtotal + computedExtra;
  if (this.discount > gross) {
    this.invalidate('discount', 'Discount cannot exceed quotation total');
  }
  this.total = Math.max(0, gross - (this.discount ?? 0));
  next();
});

QuotationSchema.index({ customer: 1, quotationDate: -1 });
QuotationSchema.index({ quotationDate: -1 });
QuotationSchema.index({ status: 1 });

export const Quotation = model<IQuotation>('Quotation', QuotationSchema);
