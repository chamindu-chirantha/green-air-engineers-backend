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
  quantity: number; // Supports decimals (e.g., 0.5, 1.5)
  unitPrice: number; // Minor units (cents/paisa of Rs.)
  lineTotal: number; // Minor units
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
      validate: {
        validator: (value: number) => Number.isFinite(value) && value > 0,
        message: 'Quantity must be greater than 0',
      },
    },
    unitPrice: minorUnitMoneyField({ defaultValue: 0 }),
    lineTotal: minorUnitMoneyField({ defaultValue: 0 }),
  },
  { _id: true },
);

export interface IPaymentTerms {
  instructions?: string;
  bankName?: string;
  accountHolderName?: string;
  accountNumber?: string;
  additionalInfo?: string;
}

const PaymentTermsSchema = new Schema<IPaymentTerms>(
  {
    instructions: { type: String, trim: true },
    bankName: { type: String, trim: true },
    accountHolderName: { type: String, trim: true },
    accountNumber: { type: String, trim: true },
    additionalInfo: { type: String, trim: true },
  },
  { _id: false },
);

export type InvoiceStatus = 'draft' | 'issued' | 'paid' | 'void';

export interface IInvoice extends Document {
  invoiceNumber: string;
  jobNumber: string;
  customer: Types.ObjectId;
  customerACUnit?: Types.ObjectId;
  serviceRecord?: Types.ObjectId;
  customerSnapshot: CustomerSnapshot;
  shopSnapshot: ShopSnapshot;
  items: IInvoiceItem[];
  subtotal: number;
  discount: number;
  total: number;
  invoiceDate: Date;
  issuedAt: Date;
  dueDate?: Date;
  warrantyPeriod?: string;
  paymentTerms?: IPaymentTerms;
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
    jobNumber: {
      type: String,
      required: [true, 'Job number is required'],
      trim: true,
    },
    customer: {
      type: Schema.Types.ObjectId,
      ref: 'Customer',
      required: [true, 'Customer reference is required'],
    },
    customerACUnit: {
      type: Schema.Types.ObjectId,
      ref: 'CustomerACUnit',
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
    invoiceDate: {
      type: Date,
      default: Date.now,
      required: true,
    },
    issuedAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
    dueDate: {
      type: Date,
    },
    warrantyPeriod: {
      type: String,
      trim: true,
    },
    paymentTerms: {
      type: PaymentTermsSchema,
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
    item.lineTotal = Math.round(item.quantity * item.unitPrice);
    computedSubtotal += item.lineTotal;
  }
  this.subtotal = computedSubtotal;
  if (this.discount > computedSubtotal) {
    this.invalidate('discount', 'Discount cannot exceed invoice subtotal');
  }
  this.total = Math.max(0, computedSubtotal - (this.discount ?? 0));
  next();
});

InvoiceSchema.index({ customer: 1, invoiceDate: -1 });
InvoiceSchema.index({ invoiceDate: -1 });
InvoiceSchema.index({ jobNumber: 1 });
InvoiceSchema.index({ status: 1 });

export const Invoice = model<IInvoice>('Invoice', InvoiceSchema);
