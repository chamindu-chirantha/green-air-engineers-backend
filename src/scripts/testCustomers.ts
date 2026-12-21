import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'customer-test-secret-key-32-chars-min';
}

import { app } from '../app.js';
import { Customer } from '../models/Customer.js';
import { CustomerACUnit } from '../models/CustomerACUnit.js';
import { ServiceRecord } from '../models/ServiceRecord.js';
import { signOwnerToken } from '../utils/auth.js';
import { normalizeSriLankanPhone } from '../utils/phone.js';

interface StoredCustomer {
  _id: mongoose.Types.ObjectId;
  fullName: string;
  phone: string;
  phoneDisplay: string;
  email?: string;
  address?: string;
  registerDate: Date;
  notificationPreferences: {
    sms: boolean;
    whatsapp: boolean;
    email: boolean;
    preferredChannel: 'sms' | 'whatsapp' | 'email';
  };
  consent: {
    status: 'granted' | 'pending' | 'revoked';
    grantedAt?: Date;
    revokedAt?: Date;
  };
  isArchived: boolean;
  archivedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
  save: () => Promise<StoredCustomer>;
}

async function runCustomerTests(): Promise<void> {
  // 1. Sri Lankan phone normalization unit tests
  const sl1 = normalizeSriLankanPhone('0771234567');
  assert.deepEqual(sl1, { normalized: '+94771234567', display: '+94 77 123 4567' });

  const sl2 = normalizeSriLankanPhone('+94 11 234 5678');
  assert.deepEqual(sl2, { normalized: '+94112345678', display: '+94 11 234 5678' });

  const sl3 = normalizeSriLankanPhone('94712345678');
  assert.deepEqual(sl3, { normalized: '+94712345678', display: '+94 71 234 5678' });

  assert.equal(normalizeSriLankanPhone('12345'), null);
  assert.equal(normalizeSriLankanPhone('0000000000'), null);

  // In-memory store for HTTP route tests
  const store: StoredCustomer[] = [];
  const linkedCustomerIds = new Set<string>();

  function matchesFilter(
    item: StoredCustomer,
    filter: Record<string, unknown>,
  ): boolean {
    if (filter.isArchived === false && item.isArchived) return false;
    if (Array.isArray(filter.$or)) {
      const anyMatch = (filter.$or as Record<string, unknown>[]).some((cond) => {
        if (cond.fullName instanceof RegExp) return cond.fullName.test(item.fullName);
        if (cond.phone instanceof RegExp) return cond.phone.test(item.phone);
        if (cond.phoneDisplay instanceof RegExp)
          return cond.phoneDisplay.test(item.phoneDisplay);
        if (typeof cond.phone === 'string') return item.phone === cond.phone;
        return false;
      });
      if (!anyMatch) return false;
    }
    return true;
  }

  Customer.countDocuments = ((filter: Record<string, unknown> = {}) =>
    Promise.resolve(
      store.filter((c) => matchesFilter(c, filter)).length,
    )) as unknown as typeof Customer.countDocuments;

  Customer.find = ((filter: Record<string, unknown> = {}) => {
    const matched = store.filter((c) => matchesFilter(c, filter));
    let skipCount = 0;
    let limitCount = matched.length;
    const chain = {
      sort: () => chain,
      skip: (n: number) => {
        skipCount = n;
        return chain;
      },
      limit: (n: number) => {
        limitCount = n;
        return chain;
      },
      lean: async () => matched.slice(skipCount, skipCount + limitCount),
    };
    return chain;
  }) as unknown as typeof Customer.find;

  Customer.findById = ((id: string) => {
    const found = store.find((c) => c._id.toString() === id) ?? null;
    const promise = Promise.resolve(found);
    return Object.assign(promise, {
      lean: async () => found,
    });
  }) as unknown as typeof Customer.findById;

  Customer.create = (async (doc: Partial<StoredCustomer>) => {
    const now = new Date();
    const record: StoredCustomer = {
      _id: new mongoose.Types.ObjectId(),
      fullName: doc.fullName ?? '',
      phone: doc.phone ?? '',
      phoneDisplay: doc.phoneDisplay ?? doc.phone ?? '',
      email: doc.email,
      address: doc.address,
      registerDate: doc.registerDate ?? now,
      notificationPreferences: doc.notificationPreferences ?? {
        sms: true,
        whatsapp: false,
        email: false,
        preferredChannel: 'sms',
      },
      consent: doc.consent ?? { status: 'pending' },
      isArchived: false,
      createdAt: now,
      updatedAt: now,
      save: async () => {
        record.updatedAt = new Date();
        return record;
      },
    };
    store.unshift(record);
    return record;
  }) as unknown as typeof Customer.create;

  Customer.deleteOne = (async (query: { _id?: string }) => {
    const idx = store.findIndex((c) => c._id.toString() === String(query._id));
    if (idx >= 0) store.splice(idx, 1);
    return { deletedCount: idx >= 0 ? 1 : 0 };
  }) as unknown as typeof Customer.deleteOne;

  CustomerACUnit.aggregate = (async () => []) as unknown as typeof CustomerACUnit.aggregate;
  CustomerACUnit.countDocuments = ((query: { customer?: string }) =>
    Promise.resolve(
      linkedCustomerIds.has(String(query.customer)) ? 1 : 0,
    )) as unknown as typeof CustomerACUnit.countDocuments;
  ServiceRecord.countDocuments = (() =>
    Promise.resolve(0)) as unknown as typeof ServiceRecord.countDocuments;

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
    // Unauthenticated request blocked
    const unauth = await fetch(`${baseUrl}/api/customers`);
    assert.equal(unauth.status, 401);

    // Invalid phone rejected
    const badPhoneRes = await fetch(`${baseUrl}/api/customers`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ fullName: 'Kasun Perera', phone: '123' }),
    });
    assert.equal(badPhoneRes.status, 400);

    // Create customer (optional email/address omitted)
    const createRes = await fetch(`${baseUrl}/api/customers`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        fullName: 'Kasun Perera',
        phone: '0771234567',
        notificationPreferences: {
          sms: true,
          whatsapp: true,
          email: false,
          preferredChannel: 'whatsapp',
        },
        consentStatus: 'granted',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as { customer: StoredCustomer };
    assert.equal(createdBody.customer.phone, '+94771234567');
    assert.equal(createdBody.customer.phoneDisplay, '+94 77 123 4567');
    assert.equal(createdBody.customer.consent.status, 'granted');
    assert.ok(createdBody.customer.consent.grantedAt);

    const customerId = createdBody.customer._id.toString();

    // Search by phone & name + pagination
    const searchRes = await fetch(
      `${baseUrl}/api/customers?q=0771234567&page=1&limit=10`,
      { headers: authHeaders },
    );
    assert.equal(searchRes.status, 200);
    const searchBody = (await searchRes.json()) as {
      items: StoredCustomer[];
      pagination: { totalItems: number };
    };
    assert.equal(searchBody.items.length, 1);
    assert.equal(searchBody.pagination.totalItems, 1);

    // View one
    const oneRes = await fetch(`${baseUrl}/api/customers/${customerId}`, {
      headers: authHeaders,
    });
    assert.equal(oneRes.status, 200);

    // Update customer
    const updateRes = await fetch(`${baseUrl}/api/customers/${customerId}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        fullName: 'Kasun Perera Updated',
        phone: '+94 77 123 4567',
        email: 'kasun@example.com',
        address: 'Colombo 07',
        consentStatus: 'revoked',
      }),
    });
    assert.equal(updateRes.status, 200);
    const updateBody = (await updateRes.json()) as { customer: StoredCustomer };
    assert.equal(updateBody.customer.fullName, 'Kasun Perera Updated');
    assert.equal(updateBody.customer.consent.status, 'revoked');
    assert.ok(updateBody.customer.consent.revokedAt);

    // Linked customer: permanent delete blocked (409), archive succeeds (200)
    linkedCustomerIds.add(customerId);
    const blockedDeleteRes = await fetch(`${baseUrl}/api/customers/${customerId}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(blockedDeleteRes.status, 409);

    const archiveRes = await fetch(
      `${baseUrl}/api/customers/${customerId}?archive=true`,
      { method: 'DELETE', headers: authHeaders },
    );
    assert.equal(archiveRes.status, 200);
    const archiveBody = (await archiveRes.json()) as { action: string };
    assert.equal(archiveBody.action, 'archived');

    // Create unlinked customer -> permanent delete succeeds (200)
    const create2Res = await fetch(`${baseUrl}/api/customers`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ fullName: 'Nimali Silva', phone: '0719876543' }),
    });
    const create2Body = (await create2Res.json()) as { customer: StoredCustomer };
    const id2 = create2Body.customer._id.toString();

    const hardDeleteRes = await fetch(`${baseUrl}/api/customers/${id2}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(hardDeleteRes.status, 200);
    const hardDeleteBody = (await hardDeleteRes.json()) as { action: string };
    assert.equal(hardDeleteBody.action, 'deleted');

    console.log('All Phase 5 customer API & Sri Lankan phone tests passed.');
  } finally {
    server.close();
  }
}

runCustomerTests().catch((error) => {
  console.error('Customer tests failed:', error);
  process.exit(1);
});
