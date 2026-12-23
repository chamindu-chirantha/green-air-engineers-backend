import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'invoice-test-secret-key-32-chars-min';
}

import { app } from '../app.js';
import { Customer } from '../models/Customer.js';
import { Invoice } from '../models/Invoice.js';
import { signOwnerToken } from '../utils/auth.js';

interface StoredInvoice {
  _id: mongoose.Types.ObjectId;
  invoiceNumber: string;
  jobNumber: string;
  customer: mongoose.Types.ObjectId;
  customerSnapshot: {
    customerId?: string;
    fullName: string;
    phone: string;
    email?: string;
    address?: string;
  };
  shopSnapshot: {
    shopName: string;
    logoUrl?: string;
    phone: string;
    email: string;
    address: string;
  };
  items: Array<{
    description: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  subtotal: number;
  discount: number;
  total: number;
  invoiceDate: Date;
  issuedAt: Date;
  warrantyPeriod?: string;
  paymentTerms?: {
    instructions?: string;
    bankName?: string;
    accountHolderName?: string;
    accountNumber?: string;
    additionalInfo?: string;
  };
  status: string;
  createdAt: Date;
  updatedAt: Date;
  save: () => Promise<StoredInvoice>;
}

function recomputeInvoiceTotals(doc: StoredInvoice): void {
  let subtotal = 0;
  for (const item of doc.items) {
    item.lineTotal = Math.round(item.quantity * item.unitPrice);
    subtotal += item.lineTotal;
  }
  doc.subtotal = subtotal;
  doc.total = Math.max(0, subtotal - (doc.discount ?? 0));
}

async function runInvoiceTests(): Promise<void> {
  const customerId = new mongoose.Types.ObjectId();
  const mockCustomer = {
    _id: customerId,
    fullName: 'Mr. Arshanath',
    phone: '+94752648992',
    phoneDisplay: '0752648992',
    email: 'arshanath@example.com',
    address: 'Moratuwa rd, Katubadda.',
  };

  const store: StoredInvoice[] = [];

  Customer.findById = ((id: unknown) => {
    const found = String(id) === customerId.toString() ? mockCustomer : null;
    const promise = Promise.resolve(found);
    return Object.assign(promise, { lean: async () => found });
  }) as unknown as typeof Customer.findById;

  Invoice.exists = ((query: Record<string, unknown>) => {
    const matched = store.some((inv) => {
      if (query._id && typeof query._id === 'object' && '$ne' in query._id) {
        if (inv._id.toString() === String((query._id as { $ne: unknown }).$ne)) {
          return false;
        }
      }
      if (query.invoiceNumber && inv.invoiceNumber === query.invoiceNumber) {
        return true;
      }
      if (query.jobNumber && inv.jobNumber === query.jobNumber) {
        return true;
      }
      return false;
    });
    return Promise.resolve(
      matched ? { _id: new mongoose.Types.ObjectId() } : null,
    );
  }) as unknown as typeof Invoice.exists;

  Invoice.countDocuments = (() =>
    Promise.resolve(store.length)) as unknown as typeof Invoice.countDocuments;

  Invoice.find = (() => {
    const chain = {
      sort: () => chain,
      skip: () => chain,
      limit: () => chain,
      lean: async () => [...store],
    };
    return chain;
  }) as unknown as typeof Invoice.find;

  Invoice.findById = ((id: unknown) => {
    const found = store.find((i) => i._id.toString() === String(id)) ?? null;
    const promise = Promise.resolve(found);
    return Object.assign(promise, { lean: async () => found });
  }) as unknown as typeof Invoice.findById;

  Invoice.create = (async (doc: Partial<StoredInvoice>) => {
    const now = new Date();
    const record: StoredInvoice = {
      _id: new mongoose.Types.ObjectId(),
      invoiceNumber: doc.invoiceNumber ?? 'GAE-INV-TEST-1',
      jobNumber: doc.jobNumber ?? 'GAE-JOB-TEST-1',
      customer: doc.customer as mongoose.Types.ObjectId,
      customerSnapshot: doc.customerSnapshot!,
      shopSnapshot: doc.shopSnapshot!,
      items: doc.items ?? [],
      subtotal: 0,
      discount: 0,
      total: 0,
      invoiceDate: doc.invoiceDate ?? now,
      issuedAt: doc.issuedAt ?? now,
      warrantyPeriod: doc.warrantyPeriod,
      paymentTerms: doc.paymentTerms,
      status: doc.status ?? 'issued',
      createdAt: now,
      updatedAt: now,
      save: async () => {
        recomputeInvoiceTotals(record);
        record.updatedAt = new Date();
        return record;
      },
    };
    recomputeInvoiceTotals(record);
    store.unshift(record);
    return record;
  }) as unknown as typeof Invoice.create;

  Invoice.findByIdAndDelete = (async (id: unknown) => {
    const idx = store.findIndex((i) => i._id.toString() === String(id));
    if (idx < 0) return null;
    const [removed] = store.splice(idx, 1);
    return removed;
  }) as unknown as typeof Invoice.findByIdAndDelete;

  const token = signOwnerToken({
    ownerId: new mongoose.Types.ObjectId().toString(),
    name: 'Test Owner',
    email: 'owner@greenairengineers.com',
  });
  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://localhost:${port}`;

  try {
    // 1. Unauthenticated blocked
    const unauth = await fetch(`${baseUrl}/api/invoices`);
    assert.equal(unauth.status, 401);

    // 2. Empty items rejected
    const badRes = await fetch(`${baseUrl}/api/invoices`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerId.toString(),
        invoiceDate: '2026-10-26',
        items: [],
      }),
    });
    assert.equal(badRes.status, 400);

    // 3. Create invoice with decimal quantity (1.5) & payment terms
    const createRes = await fetch(`${baseUrl}/api/invoices`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerId.toString(),
        invoiceDate: '2026-10-26',
        jobNumber: 'GAE00038',
        items: [
          { description: '18000 BTU Midea Inverter A/C', priceRs: 105000, quantity: 1 },
          { description: 'Copper Piping (m)', priceRs: 5500, quantity: 1.5 },
        ],
        warrantyPeriod: 'No Warranty',
        paymentTerms: {
          bankName: "People's bank (Gangodawila)",
          accountNumber: '097100110029937',
          accountHolderName: 'Green Air Engineers(Pvt)Ltd.',
        },
        status: 'issued',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as { invoice: StoredInvoice };
    const created = createdBody.invoice;
    assert.ok(created.invoiceNumber.startsWith('GAE-INV-'));
    assert.equal(created.jobNumber, 'GAE00038');
    assert.equal(created.total, 11325000); // 105000 + (5500 * 1.5 = 8250) = 113250.00

    // 4. Duplicate invoice number rejected (409)
    const dupRes = await fetch(`${baseUrl}/api/invoices`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerId.toString(),
        invoiceNumber: created.invoiceNumber,
        invoiceDate: '2026-10-26',
        items: [{ description: 'Test', priceRs: 1000, quantity: 1 }],
      }),
    });
    assert.equal(dupRes.status, 409);

    // 5. Historical snapshot preserved after customer edit
    mockCustomer.fullName = 'Changed Later';
    const invId = created._id.toString();
    const viewRes = await fetch(`${baseUrl}/api/invoices/${invId}`, {
      headers: authHeaders,
    });
    assert.equal(viewRes.status, 200);
    const viewBody = (await viewRes.json()) as { invoice: StoredInvoice };
    assert.equal(viewBody.invoice.customerSnapshot.fullName, 'Mr. Arshanath');

    // 6. Update invoice & recalculate
    const updateRes = await fetch(`${baseUrl}/api/invoices/${invId}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerId.toString(),
        invoiceDate: '2026-10-27',
        jobNumber: 'GAE00039',
        items: [
          { description: 'Outdoor Bracket', priceRs: 2500, quantity: 0.5 },
        ],
        warrantyPeriod: '6 Months',
        status: 'paid',
      }),
    });
    assert.equal(updateRes.status, 200);
    const updatedBody = (await updateRes.json()) as { invoice: StoredInvoice };
    assert.equal(updatedBody.invoice.total, 125000); // 2500 * 0.5 = 1250.00
    assert.equal(updatedBody.invoice.warrantyPeriod, '6 Months');

    // 7. PDF generation returns valid %PDF- binary
    const pdfRes = await fetch(`${baseUrl}/api/invoices/${invId}/pdf`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBytes.subarray(0, 5).toString('ascii') === '%PDF-');
    assert.ok(pdfBytes.length > 2000);

    // 8. Delete invoice
    const delRes = await fetch(`${baseUrl}/api/invoices/${invId}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(delRes.status, 200);
    assert.equal(store.length, 0);

    console.log('All Invoice CRUD, decimal qty, calculation, snapshot & PDF tests passed.');
  } finally {
    server.close();
  }
}

runInvoiceTests().catch((error) => {
  console.error('Invoice tests failed:', error);
  process.exit(1);
});
