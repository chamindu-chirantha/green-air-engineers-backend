import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'ac-unit-test-secret-key-32-chars-min';
}

import { app } from '../app.js';
import { Customer } from '../models/Customer.js';
import { CustomerACUnit } from '../models/CustomerACUnit.js';
import { ServiceRecord } from '../models/ServiceRecord.js';
import { signOwnerToken } from '../utils/auth.js';

interface StoredACUnit {
  _id: mongoose.Types.ObjectId;
  customer: mongoose.Types.ObjectId;
  brand: string;
  modelName: string;
  acType: string;
  btuCapacity: number;
  priceCapacity: number;
  serialNumber?: string;
  installationLocation?: string;
  notes?: string;
  isArchived: boolean;
  archivedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
  save: () => Promise<StoredACUnit>;
}

async function runAcUnitTests(): Promise<void> {
  const customerId = new mongoose.Types.ObjectId();
  const nonExistentCustomerId = new mongoose.Types.ObjectId();
  const mockCustomer = {
    _id: customerId,
    fullName: 'Dilshan Fernando',
    phone: '+94771112222',
    phoneDisplay: '+94 77 111 2222',
  };

  const store: StoredACUnit[] = [];
  const linkedUnitIds = new Set<string>();

  Customer.findById = ((id: string) => {
    const found = id === customerId.toString() ? mockCustomer : null;
    const promise = Promise.resolve(found);
    return Object.assign(promise, { lean: async () => found });
  }) as unknown as typeof Customer.findById;

  Customer.find = ((filter: Record<string, unknown> = {}) => {
    const matched = Array.isArray(filter.$or)
      ? [mockCustomer].filter((c) =>
          (filter.$or as Record<string, unknown>[]).some((cond) => {
            if (cond.fullName instanceof RegExp) return cond.fullName.test(c.fullName);
            if (cond.phone instanceof RegExp) return cond.phone.test(c.phone);
            if (cond.phoneDisplay instanceof RegExp)
              return cond.phoneDisplay.test(c.phoneDisplay);
            return false;
          }),
        )
      : [mockCustomer];
    const chain = {
      select: () => chain,
      lean: async () => matched,
    };
    return chain;
  }) as unknown as typeof Customer.find;

  function matchesUnit(
    unit: StoredACUnit,
    filter: Record<string, unknown>,
  ): boolean {
    if (filter.isArchived === false && unit.isArchived) return false;
    if (filter.customer && unit.customer.toString() !== String(filter.customer)) {
      return false;
    }
    if (Array.isArray(filter.$or)) {
      const ok = (filter.$or as Record<string, unknown>[]).some((cond) => {
        if (cond.brand instanceof RegExp) return cond.brand.test(unit.brand);
        if (cond.modelName instanceof RegExp)
          return cond.modelName.test(unit.modelName);
        if (cond.serialNumber instanceof RegExp)
          return Boolean(unit.serialNumber && cond.serialNumber.test(unit.serialNumber));
        if (
          cond.customer &&
          typeof cond.customer === 'object' &&
          '$in' in cond.customer
        ) {
          const ids = (cond.customer as { $in: mongoose.Types.ObjectId[] }).$in;
          return ids.some((id) => id.toString() === unit.customer.toString());
        }
        return false;
      });
      if (!ok) return false;
    }
    return true;
  }

  function withCustomerPopulate(unit: StoredACUnit) {
    return {
      ...unit,
      customer: mockCustomer,
    };
  }

  CustomerACUnit.countDocuments = ((filter: Record<string, unknown> = {}) =>
    Promise.resolve(
      store.filter((u) => matchesUnit(u, filter)).length,
    )) as unknown as typeof CustomerACUnit.countDocuments;

  CustomerACUnit.find = ((filter: Record<string, unknown> = {}) => {
    const matched = store.filter((u) => matchesUnit(u, filter));
    const chain = {
      populate: () => chain,
      sort: () => chain,
      skip: () => chain,
      limit: () => chain,
      lean: async () => matched.map(withCustomerPopulate),
    };
    return chain;
  }) as unknown as typeof CustomerACUnit.find;

  CustomerACUnit.findById = ((id: unknown) => {
    const idStr = String(id);
    const found = store.find((u) => u._id.toString() === idStr) ?? null;
    const promise = Promise.resolve(found);
    return Object.assign(promise, {
      populate: () => ({
        lean: async () => (found ? withCustomerPopulate(found) : null),
      }),
      lean: async () => found,
    });
  }) as unknown as typeof CustomerACUnit.findById;

  CustomerACUnit.create = (async (doc: Partial<StoredACUnit>) => {
    const now = new Date();
    const record: StoredACUnit = {
      _id: new mongoose.Types.ObjectId(),
      customer: doc.customer as mongoose.Types.ObjectId,
      brand: doc.brand ?? '',
      modelName: doc.modelName ?? '',
      acType: doc.acType ?? 'split',
      btuCapacity: doc.btuCapacity ?? 12000,
      priceCapacity: doc.priceCapacity ?? 0,
      serialNumber: doc.serialNumber,
      installationLocation: doc.installationLocation,
      notes: doc.notes,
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
  }) as unknown as typeof CustomerACUnit.create;

  CustomerACUnit.deleteOne = (async (query: { _id?: string }) => {
    const idx = store.findIndex((u) => u._id.toString() === String(query._id));
    if (idx >= 0) store.splice(idx, 1);
    return { deletedCount: idx >= 0 ? 1 : 0 };
  }) as unknown as typeof CustomerACUnit.deleteOne;

  ServiceRecord.countDocuments = ((query: { customerACUnit?: string }) =>
    Promise.resolve(
      linkedUnitIds.has(String(query.customerACUnit)) ? 1 : 0,
    )) as unknown as typeof ServiceRecord.countDocuments;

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
    const unauth = await fetch(`${baseUrl}/api/ac-units`);
    assert.equal(unauth.status, 401);

    // 2. Non-existent customer rejected
    const invalidCustomerRes = await fetch(`${baseUrl}/api/ac-units`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: nonExistentCustomerId.toString(),
        brand: 'Daikin',
        modelName: 'FTKF50',
        acType: 'inverter',
        btuCapacity: 18000,
      }),
    });
    assert.equal(invalidCustomerRes.status, 404);

    // 3. Create multiple AC units for the same customer
    const unit1Res = await fetch(`${baseUrl}/api/ac-units`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerId.toString(),
        brand: 'Daikin',
        modelName: 'FTKF50UV',
        acType: 'inverter',
        btuCapacity: 18000,
        priceCapacityRs: 245000,
        serialNumber: 'DK-99881',
        installationLocation: 'Master Bedroom',
        notes: 'Installed on 2nd floor',
      }),
    });
    assert.equal(unit1Res.status, 201);
    const unit1Body = (await unit1Res.json()) as {
      acUnit: { _id: string; customer: { fullName: string }; priceCapacity: number };
    };
    assert.equal(unit1Body.acUnit.customer.fullName, 'Dilshan Fernando');
    assert.equal(unit1Body.acUnit.priceCapacity, 24500000);

    const unit2Res = await fetch(`${baseUrl}/api/ac-units`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerId.toString(),
        brand: 'LG',
        modelName: 'DualCool-12',
        acType: 'split',
        btuCapacity: 12000,
        serialNumber: 'LG-4455',
        installationLocation: 'Living Room',
      }),
    });
    assert.equal(unit2Res.status, 201);

    // 4. List for customer returns both units
    const byCustomerRes = await fetch(
      `${baseUrl}/api/ac-units?customerId=${customerId.toString()}`,
      { headers: authHeaders },
    );
    assert.equal(byCustomerRes.status, 200);
    const byCustomerBody = (await byCustomerRes.json()) as {
      items: unknown[];
      pagination: { totalItems: number };
    };
    assert.equal(byCustomerBody.items.length, 2);

    // 5. Search by serial number & customer name
    const searchSerial = await fetch(`${baseUrl}/api/ac-units?q=DK-99881`, {
      headers: authHeaders,
    });
    const searchSerialBody = (await searchSerial.json()) as { items: unknown[] };
    assert.equal(searchSerialBody.items.length, 1);

    const searchCustomer = await fetch(`${baseUrl}/api/ac-units?q=Dilshan`, {
      headers: authHeaders,
    });
    const searchCustomerBody = (await searchCustomer.json()) as { items: unknown[] };
    assert.equal(searchCustomerBody.items.length, 2);

    // 6. Edit AC unit
    const unit1Id = unit1Body.acUnit._id.toString();
    const editRes = await fetch(`${baseUrl}/api/ac-units/${unit1Id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerId.toString(),
        brand: 'Daikin',
        modelName: 'FTKF60UV',
        acType: 'inverter',
        btuCapacity: 24000,
        priceCapacityRs: 295000,
        serialNumber: 'DK-99881',
        installationLocation: 'Hall',
      }),
    });
    assert.equal(editRes.status, 200);
    const editBody = (await editRes.json()) as {
      acUnit: { modelName: string; btuCapacity: number };
    };
    assert.equal(editBody.acUnit.modelName, 'FTKF60UV');
    assert.equal(editBody.acUnit.btuCapacity, 24000);

    // 7. Linked service record blocks permanent delete (409), allows archive
    linkedUnitIds.add(unit1Id);
    const blockedDel = await fetch(`${baseUrl}/api/ac-units/${unit1Id}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(blockedDel.status, 409);

    const archiveRes = await fetch(
      `${baseUrl}/api/ac-units/${unit1Id}?archive=true`,
      { method: 'DELETE', headers: authHeaders },
    );
    assert.equal(archiveRes.status, 200);

    console.log('All Phase 6 Customer AC Unit API tests passed.');
  } finally {
    server.close();
  }
}

runAcUnitTests().catch((error) => {
  console.error('AC Unit tests failed:', error);
  process.exit(1);
});
