import { Schema, model, type Document, type Types } from 'mongoose';
import {
  CustomerSnapshotSchema,
  ShopSnapshotSchema,
  minorUnitMoneyField,
  type CustomerSnapshot,
  type ShopSnapshot,
} from './common.js';

export interface IInvoiceItem {
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

const InvoiceItemSchema = new Schema<IInvoiceItem>(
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

export type InvoiceStatus = 'draft' | 'issued' | 'paid' | 'void';

export interface IInvoice extends Document {
  invoiceNumber: string;
  customer: Types.ObjectId;
  serviceRecord?: Types.ObjectId;
  customerSnapshot: CustomerSnapshot;
  shopSnapshot: ShopSnapshot;
  items: IInvoiceItem[];
  subtotal: number;
  discount: number;
  total: number;
  issuedAt: Date;
  dueDate?: Date;
  status: InvoiceStatus;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
}

const InvoiceSchema = new Schema<IInvoice>(
  {
    invoiceNumber: {
      type: String,
      required: [true, 'Invoice number is required'],
      unique: true,
      trim: true,
    },
    customer: {
      type: Schema.Types.ObjectId,
      ref: 'Customer',
      required: [true, 'Customer reference is required'],
    },
    serviceRecord: {
      type: Schema.Types.ObjectId,
      ref: 'ServiceRecord',
    },
    customerSnapshot: {
      type: CustomerSnapshotSchema,
      required: [true, 'Historical customer snapshot is required'],
    },
    shopSnapshot: {
      type: ShopSnapshotSchema,
      required: [true, 'Historical shop snapshot is required'],
    },
    items: {
      type: [InvoiceItemSchema],
      validate: {
        validator: (items: IInvoiceItem[]) => items.length > 0,
        message: 'Invoice must include at least one item',
      },
    },
    subtotal: minorUnitMoneyField({ defaultValue: 0 }),
    discount: minorUnitMoneyField({ defaultValue: 0 }),
    total: minorUnitMoneyField({ defaultValue: 0 }),
    issuedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    dueDate: {
      type: Date,
    },
    status: {
      type: String,
      enum: ['draft', 'issued', 'paid', 'void'],
      default: 'issued',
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

InvoiceSchema.pre('validate', function (next) {
  let computedSubtotal = 0;
  for (const item of this.items) {
    item.lineTotal = item.quantity * item.unitPrice;
    computedSubtotal += item.lineTotal;
  }
  this.subtotal = computedSubtotal;
  if (this.discount > computedSubtotal) {
    this.invalidate('discount', 'Discount cannot exceed invoice subtotal');
  }
  this.total = Math.max(0, computedSubtotal - this.discount);
  next();
});

InvoiceSchema.index({ customer: 1, issuedAt: -1 });
InvoiceSchema.index({ status: 1 });

export const Invoice = model<IInvoice>('Invoice', InvoiceSchema);
