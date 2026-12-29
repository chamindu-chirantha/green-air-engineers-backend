import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';

if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'services-test-secret-key-32-chars-min';
}

import { app } from '../app.js';
import { Customer } from '../models/Customer.js';
import { CustomerACUnit } from '../models/CustomerACUnit.js';
import { Reminder } from '../models/Reminder.js';
import { ServiceRecord } from '../models/ServiceRecord.js';
import { signOwnerToken } from '../utils/auth.js';
import {
  addCalendarMonthsUtc,
  formatUtcDateIso,
} from '../utils/serviceDates.js';

interface StoredService {
  _id: mongoose.Types.ObjectId;
  customer: mongoose.Types.ObjectId;
  customerACUnit: mongoose.Types.ObjectId;
  serviceDate: Date;
  nextServiceDate: Date;
  serviceType: string;
  problemDescription?: string;
  workPerformed: string;
  partsCharge: number;
  labourCharge: number;
  discount: number;
  total: number;
  notes?: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  save: () => Promise<StoredService>;
}

async function runServiceTests(): Promise<void> {
  // 1. Date calculation unit tests (including month-end & leap-year)
  assert.equal(
    formatUtcDateIso(addCalendarMonthsUtc('2026-12-17', 4)),
    '2027-04-17',
  );
  assert.equal(
    formatUtcDateIso(addCalendarMonthsUtc('2026-10-31', 4)),
    '2027-02-28',
  );
  assert.equal(
    formatUtcDateIso(addCalendarMonthsUtc('2023-10-31', 4)),
    '2024-02-29',
  );
  assert.equal(
    formatUtcDateIso(addCalendarMonthsUtc('2026-01-31', 4)),
    '2026-05-31',
  );
  assert.equal(
    formatUtcDateIso(addCalendarMonthsUtc('2026-05-31', 4)),
    '2026-09-30',
  );

  const customerAId = new mongoose.Types.ObjectId();
  const customerBId = new mongoose.Types.ObjectId();
  const unitAId = new mongoose.Types.ObjectId();
  const unitBId = new mongoose.Types.ObjectId();

  const mockCustomers = [
    {
      _id: customerAId,
      fullName: 'Nimal Perera',
      phone: '+94771234567',
      phoneDisplay: '+94 77 123 4567',
    },
    {
      _id: customerBId,
      fullName: 'Saman Silva',
      phone: '+94719998888',
      phoneDisplay: '+94 71 999 8888',
    },
  ];

  const mockUnits = [
    {
      _id: unitAId,
      customer: customerAId,
      brand: 'Daikin',
      modelName: 'FTKF50',
      acType: 'inverter',
      serialNumber: 'DK-01',
    },
    {
      _id: unitBId,
      customer: customerBId,
      brand: 'LG',
      modelName: 'DualCool',
      acType: 'split',
      serialNumber: 'LG-02',
    },
  ];

  const store: StoredService[] = [];

  Customer.findById = ((id: unknown) => {
    const found =
      mockCustomers.find((c) => c._id.toString() === String(id)) ?? null;
    const promise = Promise.resolve(found);
    return Object.assign(promise, { lean: async () => found });
  }) as unknown as typeof Customer.findById;

  CustomerACUnit.findById = ((id: unknown) => {
    const found = mockUnits.find((u) => u._id.toString() === String(id)) ?? null;
    const promise = Promise.resolve(found);
    return Object.assign(promise, { lean: async () => found });
  }) as unknown as typeof CustomerACUnit.findById;

  function matchesFilter(
    rec: StoredService,
    filter: Record<string, unknown>,
  ): boolean {
    if (filter.customer && rec.customer.toString() !== String(filter.customer)) {
      return false;
    }
    if (
      filter.customerACUnit &&
      rec.customerACUnit.toString() !== String(filter.customerACUnit)
    ) {
      return false;
    }
    if (filter.serviceType && rec.serviceType !== filter.serviceType) {
      return false;
    }
    if (
      filter.serviceDate &&
      typeof filter.serviceDate === 'object'
    ) {
      const range = filter.serviceDate as { $gte?: Date; $lte?: Date };
      if (range.$gte && rec.serviceDate < range.$gte) return false;
      if (range.$lte && rec.serviceDate > range.$lte) return false;
    }
    return true;
  }

  function withPopulate(rec: StoredService) {
    return {
      ...rec,
      customer:
        mockCustomers.find((c) => c._id.toString() === rec.customer.toString()) ??
        rec.customer,
      customerACUnit:
        mockUnits.find(
          (u) => u._id.toString() === rec.customerACUnit.toString(),
        ) ?? rec.customerACUnit,
    };
  }

  ServiceRecord.countDocuments = ((filter: Record<string, unknown> = {}) =>
    Promise.resolve(
      store.filter((r) => matchesFilter(r, filter)).length,
    )) as unknown as typeof ServiceRecord.countDocuments;

  ServiceRecord.find = ((filter: Record<string, unknown> = {}) => {
    const matched = store.filter((r) => matchesFilter(r, filter));
    const chain = {
      populate: () => chain,
      sort: () => chain,
      skip: () => chain,
      limit: () => chain,
      lean: async () => matched.map(withPopulate),
    };
    return chain;
  }) as unknown as typeof ServiceRecord.find;

  ServiceRecord.findById = ((id: unknown) => {
    const found = store.find((r) => r._id.toString() === String(id)) ?? null;
    const promise = Promise.resolve(found);
    const populateChain = {
      populate: () => ({
        lean: async () => (found ? withPopulate(found) : null),
      }),
    };
    return Object.assign(promise, {
      populate: () => populateChain,
      lean: async () => found,
    });
  }) as unknown as typeof ServiceRecord.findById;

  ServiceRecord.create = (async (doc: Partial<StoredService>) => {
    const now = new Date();
    const record: StoredService = {
      _id: new mongoose.Types.ObjectId(),
      customer: doc.customer as mongoose.Types.ObjectId,
      customerACUnit: doc.customerACUnit as mongoose.Types.ObjectId,
      serviceDate: doc.serviceDate ?? now,
      nextServiceDate: doc.nextServiceDate ?? now,
      serviceType: doc.serviceType ?? 'general_service',
      problemDescription: doc.problemDescription,
      workPerformed: doc.workPerformed ?? '',
      partsCharge: doc.partsCharge ?? 0,
      labourCharge: doc.labourCharge ?? 0,
      discount: doc.discount ?? 0,
      total: doc.total ?? 0,
      notes: doc.notes,
      status: doc.status ?? 'completed',
      createdAt: now,
      updatedAt: now,
      save: async () => {
        record.updatedAt = new Date();
        return record;
      },
    };
    store.unshift(record);
    return record;
  }) as unknown as typeof ServiceRecord.create;

  ServiceRecord.findByIdAndDelete = (async (id: unknown) => {
    const idx = store.findIndex((r) => r._id.toString() === String(id));
    if (idx < 0) return null;
    const [removed] = store.splice(idx, 1);
    return removed;
  }) as unknown as typeof ServiceRecord.findByIdAndDelete;

  Reminder.updateMany = (async () => ({ modifiedCount: 0 })) as unknown as typeof Reminder.updateMany;
  Reminder.findOne = (async () => null) as unknown as typeof Reminder.findOne;
  Reminder.create = (async (doc: Record<string, unknown>) => ({
    _id: new mongoose.Types.ObjectId(),
    ...doc,
  })) as unknown as typeof Reminder.create;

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
    // 2. Unauthenticated blocked
    const unauth = await fetch(`${baseUrl}/api/services`);
    assert.equal(unauth.status, 401);

    // 3. Suggest next service date endpoint
    const suggestRes = await fetch(
      `${baseUrl}/api/services/suggest-next-date?serviceDate=2026-12-17`,
      { headers: authHeaders },
    );
    assert.equal(suggestRes.status, 200);
    assert.deepEqual(await suggestRes.json(), {
      serviceDate: '2026-12-17',
      nextServiceDate: '2027-04-17',
    });

    // 4. Reject AC unit belonging to a different customer
    const wrongOwnerRes = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerAId.toString(),
        customerACUnitId: unitBId.toString(),
        serviceDate: '2026-12-17',
        serviceType: 'general_service',
        workPerformed: 'Cleaning',
      }),
    });
    assert.equal(wrongOwnerRes.status, 400);

    // 5. Reject discount > parts + labour
    const badDiscountRes = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerAId.toString(),
        customerACUnitId: unitAId.toString(),
        serviceDate: '2026-12-17',
        serviceType: 'repair',
        workPerformed: 'Capacitor replaced',
        partsChargeRs: 1000,
        labourChargeRs: 1500,
        discountRs: 3000,
      }),
    });
    assert.equal(badDiscountRes.status, 400);

    // 6. Create service without nextServiceDate -> backend computes +4 months (Oct 31 -> Feb 28)
    const createRes = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerAId.toString(),
        customerACUnitId: unitAId.toString(),
        serviceDate: '2026-10-31',
        serviceType: 'deep_cleaning',
        problemDescription: 'Low cooling',
        workPerformed: 'High pressure indoor & outdoor wash',
        partsChargeRs: 1500,
        labourChargeRs: 3500,
        discountRs: 500,
        notes: 'Filter cleaned',
        status: 'completed',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as {
      serviceRecord: StoredService;
    };
    assert.equal(
      new Date(createdBody.serviceRecord.nextServiceDate)
        .toISOString()
        .slice(0, 10),
      '2027-02-28',
    );
    assert.equal(createdBody.serviceRecord.total, 450000); // Rs. 4,500.00

    // 7. Create service with owner-edited nextServiceDate
    const createEditedRes = await fetch(`${baseUrl}/api/services`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerAId.toString(),
        customerACUnitId: unitAId.toString(),
        serviceDate: '2026-12-17',
        nextServiceDate: '2027-05-01',
        serviceType: 'gas_refill',
        workPerformed: 'R32 top-up',
        partsChargeRs: 7000,
        labourChargeRs: 1500,
        discountRs: 0,
      }),
    });
    assert.equal(createEditedRes.status, 201);
    const editedDateBody = (await createEditedRes.json()) as {
      serviceRecord: StoredService;
    };
    assert.equal(
      new Date(editedDateBody.serviceRecord.nextServiceDate)
        .toISOString()
        .slice(0, 10),
      '2027-05-01',
    );

    // 8. Filter by serviceType & customerId
    const filterRes = await fetch(
      `${baseUrl}/api/services?customerId=${customerAId.toString()}&serviceType=gas_refill`,
      { headers: authHeaders },
    );
    assert.equal(filterRes.status, 200);
    const filterBody = (await filterRes.json()) as { items: unknown[] };
    assert.equal(filterBody.items.length, 1);

    // 9. Update & delete
    const serviceId = createdBody.serviceRecord._id.toString();
    const updateRes = await fetch(`${baseUrl}/api/services/${serviceId}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        customerId: customerAId.toString(),
        customerACUnitId: unitAId.toString(),
        serviceDate: '2026-12-17',
        serviceType: 'general_service',
        workPerformed: 'Updated work',
        partsChargeRs: 1000,
        labourChargeRs: 2500,
        discountRs: 0,
        status: 'completed',
      }),
    });
    assert.equal(updateRes.status, 200);
    const updateBody = (await updateRes.json()) as {
      serviceRecord: StoredService;
    };
    assert.equal(updateBody.serviceRecord.total, 350000);
    assert.equal(
      new Date(updateBody.serviceRecord.nextServiceDate)
        .toISOString()
        .slice(0, 10),
      '2027-04-17',
    );

    const delRes = await fetch(`${baseUrl}/api/services/${serviceId}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert.equal(delRes.status, 200);

    console.log('All Phase 7 Service & Repair API & date tests passed.');
  } finally {
    server.close();
  }
}

runServiceTests().catch((error) => {
  console.error('Service tests failed:', error);
  process.exit(1);
});
