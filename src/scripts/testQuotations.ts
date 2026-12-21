import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'quotation-test-secret-key-32-chars-min';
}

import { app } from '../app.js';
import { Customer } from '../models/Customer.js';
import { Quotation } from '../models/Quotation.js';
import { signOwnerToken } from '../utils/auth.js';

interface StoredQuotation {
  _id: mongoose.Types.ObjectId;
  quotationNumber: string;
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
  subject: string;
  quotationDate: Date;
  issuedAt: Date;
  items: Array<{
    description: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  extraCharges: Array<{
    description: string;
    amount: number;
  }>;
  subtotal: number;
  extraChargesTotal: number;
  discount: number;
  total: number;
  warrantyPeriod?: string;
  termsAndConditions?: string;
  status: string;
  notes?: string;
  createdAt: Date;
  updatedAt: Date;
  save: () => Promise<StoredQuotation>;
}

function recomputeTotals(doc: StoredQuotation): void {
  let subtotal = 0;
  for (const item of doc.items) {
    item.lineTotal = item.quantity * item.unitPrice;
    subtotal += item.lineTotal;
  }
  let extra = 0;
  for (const e of doc.extraCharges) {
    extra += e.amount;
  }
  doc.subtotal = subtotal;
  doc.extraChargesTotal = extra;
  doc.total = Math.max(0, subtotal + extra - (doc.discount ?? 0));
}

async function runQuotationTests(): Promise<void> {
  const customerId = new mongoose.Types.ObjectId();
  const mockCustomer = {
    _id: customerId,
    fullName: 'Alliance Finance (Piliyandala)',
    phone: '+94771234567',
    phoneDisplay: '+94 77 123 4567',
    email: 'alliance@example.com',
    address: 'Piliyandala',
  };

  const store: StoredQuotation[] = [];

  Customer.findById = ((id: string) => {
    const found = id === customerId.toString() ? mockCustomer : null;
    const promise = Promise.resolve(found);
    return Object.assign(promise, { lean: async () => found });
  }) as unknown as typeof Customer.findById;

  Quotation.exists = ((query: { quotationNumber?: string }) =>
    Promise.resolve(
      store.some((q) => q.quotationNumber === query.quotationNumber)
        ? { _id: new mongoose.Types.ObjectId() }
        : null,
    )) as unknown as typeof Quotation.exists;

  Quotation.countDocuments = ((filter: Record<string, unknown> = {}) => {
    const matched = store.filter((q) => {
      if (Array.isArray(filter.$or)) {
        const anyMatch = (filter.$or as Record<string, unknown>[]).some((cond) => {
          if (cond.quotationNumber instanceof RegExp)
            return cond.quotationNumber.test(q.quotationNumber);
          if (cond.subject instanceof RegExp) return cond.subject.test(q.subject);
          if (cond['customerSnapshot.fullName'] instanceof RegExp)
            return cond['customerSnapshot.fullName'].test(q.customerSnapshot.fullName);
          return false;
        });
        if (!anyMatch) return false;
      }
      return true;
    });
    return Promise.resolve(matched.length);
  }) as unknown as typeof Quotation.countDocuments;

  Quotation.find = (() => {
    const chain = {
      sort: () => chain,
      skip: () => chain,
      limit: () => chain,
      lean: async () => [...store],
    };
    return chain;
  }) as unknown as typeof Quotation.find;

  Quotation.findById = ((id: string) => {
    const found = store.find((q) => q._id.toString() === id) ?? null;
    const promise = Promise.resolve(found);
    return Object.assign(promise, { lean: async () => found });
  }) as unknown as typeof Quotation.findById;

  Quotation.create = (async (doc: Partial<StoredQuotation>) => {
    const now = new Date();
    const record: StoredQuotation = {
      _id: new mongoose.Types.ObjectId(),
      quotationNumber: doc.quotationNumber ?? 'GAE-QUO-TEST-1',
      customer: doc.customer as mongoose.Types.ObjectId,
      customerSnapshot: doc.customerSnapshot!,
      shopSnapshot: doc.shopSnapshot!,
      subject: doc.subject ?? '',
      quotationDate: doc.quotationDate ?? now,
      issuedAt: doc.issuedAt ?? now,
      items: doc.items ?? [],
      extraCharges: doc.extraCharges ?? [],
      subtotal: 0,
      extraChargesTotal: 0,
      discount: 0,
      total: 0,
      warrantyPeriod: doc.warrantyPeriod,
      termsAndConditions: doc.termsAndConditions,
      status: doc.status ?? 'draft',
      notes: doc.notes,
      createdAt: now,
      updatedAt: now,
      save: async () => {
        recomputeTotals(record);
        record.updatedAt = new Date();
        return record;
      },
    };
    recomputeTotals(record);
    store.unshift(record);
    return record;
  }) as unknown as typeof Quotation.create;

  Quotation.findByIdAndDelete = (async (id: string) => {
    const idx = store.findIndex((q) => q._id.toString() === id);
    if (idx < 0) return null;
    const [removed] = store.splice(idx, 1);
    return removed;
  }) as unknown as typeof Quotation.findByIdAndDelete;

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
    const unauth = await fetch(`${baseUrl}/api/quotations`);
    assert.equal(unauth.status, 401);

    // 2. Validation error on empty items
    const badRes = await fetch(`${baseUrl}/api/quotations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerId.toString(),
        subject: 'QUOTATION FOR SERVICE',
        quotationDate: '2026-12-15',
        items: [],
      }),
    });
    assert.equal(badRes.status, 400);

    // 3. Create quotation with items + extra charges + editable warranty
    const createRes = await fetch(`${baseUrl}/api/quotations`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerId.toString(),
        subject: 'QUOTATION FOR CONVERTING AN INVERTER A/C TO A NON - INVERTER',
        quotationDate: '2026-12-15',
        items: [
          { description: 'Wall Mount A/C Normal Service', quantity: 1, rateRs: 2500 },
          {
            description: 'Wall Mount A/C Indoor High-Pressure Service',
            quantity: 1,
            rateRs: 4000,
          },
          { description: 'Wall Mount A/C Overall Service', quantity: 1, rateRs: 7500 },
        ],
        extraCharges: [
          { description: 'Wall Mount A/C Gas Top-up', amountRs: 7000 },
        ],
        warrantyPeriod: '6 Months Service Warranty',
        termsAndConditions: 'This Quotation valid for five days from the date of issue.',
        status: 'sent',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as { quotation: StoredQuotation };
    const created = createdBody.quotation;
    assert.ok(created.quotationNumber.startsWith('GAE-QUO-'));
    assert.equal(created.subtotal, 1400000); // Rs. 14,000.00
    assert.equal(created.extraChargesTotal, 700000); // Rs. 7,000.00
    assert.equal(created.total, 2100000); // Rs. 21,000.00
    assert.equal(created.warrantyPeriod, '6 Months Service Warranty');

    // 4. Historical snapshot preserved even if customer record changes later
    mockCustomer.fullName = 'Changed Customer Name Later';
    const qId = created._id.toString();
    const viewRes = await fetch(`${baseUrl}/api/quotations/${qId}`, {
      headers: authHeaders,
    });
    assert.equal(viewRes.status, 200);
    const viewBody = (await viewRes.json()) as { quotation: StoredQuotation };
    assert.equal(
      viewBody.quotation.customerSnapshot.fullName,
      'Alliance Finance (Piliyandala)',
    );

    // 5. Update quotation & recalculate
    const updateRes = await fetch(`${baseUrl}/api/quotations/${qId}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerId.toString(),
        subject: 'QUOTATION FOR FULL AC OVERHAUL',
        quotationDate: '2026-12-16',
        items: [
          { description: 'Wall Mount A/C Normal Service', quantity: 2, rateRs: 2500 },
        ],
        extraCharges: [{ description: 'Transport', amountRs: 1500 }],
        warrantyPeriod: '1 Year',
        termsAndConditions: 'Valid for 7 days.',
        status: 'accepted',
      }),
    });
    assert.equal(updateRes.status, 200);
    const updatedBody = (await updateRes.json()) as { quotation: StoredQuotation };
    assert.equal(updatedBody.quotation.subtotal, 500000); // 2 * 2500
    assert.equal(updatedBody.quotation.extraChargesTotal, 150000); // 1500
    assert.equal(updatedBody.quotation.total, 650000); // 6500
    assert.equal(updatedBody.quotation.warrantyPeriod, '1 Year');

    // 6. PDF generation returns valid %PDF- binary
    const pdfRes = await fetch(`${baseUrl}/api/quotations/${qId}/pdf`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBytes.subarray(0, 5).toString('ascii') === '%PDF-');
    assert.ok(pdfBytes.length > 2000);

    // 7. Delete quotation
    const deleteRes = await fetch(`${baseUrl}/api/quotations/${qId}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(deleteRes.status, 200);
    assert.equal(store.length, 0);

    console.log('All Quotation CRUD, calculation, snapshot & PDF tests passed.');
  } finally {
    server.close();
  }
}

runQuotationTests().catch((error) => {
  console.error('Quotation tests failed:', error);
  process.exit(1);
});
