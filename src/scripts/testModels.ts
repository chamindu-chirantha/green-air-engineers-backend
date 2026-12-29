import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
  connectDatabase,
  disconnectDatabase,
  getDatabaseHealth,
} from '../config/db.js';
import { env } from '../config/env.js';
import {
  Customer,
  CustomerACUnit,
  Invoice,
  NotificationLog,
  Owner,
  Quotation,
  Reminder,
  ServiceRecord,
  ShopSettings,
} from '../models/index.js';

async function runSchemaValidationTests(): Promise<void> {
  const ownerId = new mongoose.Types.ObjectId();
  const customerId = new mongoose.Types.ObjectId();
  const unitId = new mongoose.Types.ObjectId();
  const serviceId = new mongoose.Types.ObjectId();
  const reminderId = new mongoose.Types.ObjectId();

  // 1. Owner validation
  const validOwner = new Owner({
    _id: ownerId,
    name: 'Shop Owner',
    email: 'owner@greenairengineers.local',
    passwordHash: '$2b$12$examplehashedpasswordvalue1234567890',
  });
  await validOwner.validate();

  const invalidOwner = new Owner({
    name: 'A',
    email: 'not-an-email',
    passwordHash: 'short',
  });
  await assert.rejects(() => invalidOwner.validate());

  // 2. ShopSettings defaults (4 months, 3 days)
  const settings = new ShopSettings({
    shopName: 'GREEN AIR ENGINEERS',
    phone: '+91 98765 43210',
    email: 'shop@greenairengineers.local',
    address: 'Main Road, City',
  });
  await settings.validate();
  assert.equal(settings.defaultServiceIntervalMonths, 4);
  assert.equal(settings.reminderLeadDays, 3);

  // 3. Customer
  const customer = new Customer({
    _id: customerId,
    fullName: 'Aarav Sharma',
    phone: '+91 98765 00001',
    email: 'aarav@example.com',
    address: '12 Park Avenue',
    notificationPreferences: {
      sms: true,
      whatsapp: true,
      email: false,
      preferredChannel: 'whatsapp',
    },
    consent: {
      status: 'granted',
      grantedAt: new Date(),
    },
  });
  await customer.validate();

  // 4. CustomerACUnit (customer-owned only)
  const acUnit = new CustomerACUnit({
    _id: unitId,
    customer: customerId,
    brand: 'Daikin',
    modelName: 'FTKF50UV',
    acType: 'split',
    btuCapacity: 18000,
    serialNumber: 'SN-12345',
    installationLocation: 'Living Room',
  });
  await acUnit.validate();

  // 5. ServiceRecord + integer minor units money validation
  const serviceDate = new Date('2026-12-18T00:00:00.000Z');
  const nextServiceDate = new Date('2027-04-18T00:00:00.000Z');
  const serviceRecord = new ServiceRecord({
    _id: serviceId,
    customer: customerId,
    customerACUnit: unitId,
    serviceDate,
    serviceType: 'routine_service',
    workPerformed: 'Indoor coil jet wash and filter cleaning',
    partsCharge: 25000, // 250.00
    labourCharge: 75000, // 750.00
    discount: 10000, // 100.00
    total: 0, // computed in pre-validate
    nextServiceDate,
    status: 'completed',
  });
  await serviceRecord.validate();
  assert.equal(serviceRecord.total, 90000);

  const floatMoneyRecord = new ServiceRecord({
    customer: customerId,
    customerACUnit: unitId,
    serviceDate,
    serviceType: 'repair',
    workPerformed: 'Capacitor replacement',
    partsCharge: 125.5, // invalid float
    labourCharge: 50000,
    discount: 0,
    total: 0,
    nextServiceDate,
  });
  await assert.rejects(() => floatMoneyRecord.validate());

  // 6. Reminder & NotificationLog
  const reminder = new Reminder({
    _id: reminderId,
    serviceRecord: serviceId,
    customer: customerId,
    customerACUnit: unitId,
    nextServiceDate,
    dueDate: new Date('2027-04-15T00:00:00.000Z'),
    channel: 'in_app',
    status: 'pending',
    idempotencyKey: `rem:${serviceId.toString()}:2027-04-15:in_app`,
    attempts: 0,
  });
  await reminder.validate();

  const log = new NotificationLog({
    reminder: reminderId,
    channel: 'in_app',
    status: 'sent',
    providerMessageId: 'in-app-001',
  });
  await log.validate();

  // 7. Invoice & Quotation with historical snapshots
  const customerSnapshot = {
    customerId: customerId.toString(),
    fullName: customer.fullName,
    phone: customer.phone,
    email: customer.email,
    address: customer.address,
  };
  const shopSnapshot = {
    shopName: settings.shopName,
    logoUrl: settings.logoUrl,
    phone: settings.phone,
    email: settings.email,
    address: settings.address,
  };

  const invoice = new Invoice({
    invoiceNumber: 'GAE-INV-0001',
    jobNumber: 'GAE-JOB-0001',
    customer: customerId,
    serviceRecord: serviceId,
    customerSnapshot,
    shopSnapshot,
    items: [
      { description: 'Routine AC Service', quantity: 1, unitPrice: 75000, lineTotal: 0 },
      { description: 'Filter Mesh', quantity: 2, unitPrice: 12500, lineTotal: 0 },
    ],
    discount: 10000,
  });
  await invoice.validate();
  assert.equal(invoice.subtotal, 100000);
  assert.equal(invoice.total, 90000);

  const quotation = new Quotation({
    quotationNumber: 'GAE-QUO-0001',
    customer: customerId,
    customerSnapshot,
    shopSnapshot,
    items: [
      { description: '1.5 Ton Split AC Installation', quantity: 1, unitPrice: 250000, lineTotal: 0 },
    ],
    discount: 0,
  });
  await quotation.validate();
  assert.equal(quotation.subtotal, 250000);
  assert.equal(quotation.total, 250000);

  console.log('All 9 Mongoose model schema & money validation checks passed.');
}

async function runOptionalAtlasConnectionTest(): Promise<void> {
  if (!env.mongoUri) {
    console.log(
      'MONGODB_URI not set in backend/.env — skipping live MongoDB Atlas connection test.',
    );
    return;
  }

  await connectDatabase();
  const health = await getDatabaseHealth();
  assert.equal(health.status, 'connected');
  assert.equal(health.pingOk, true);
  console.log('Live MongoDB Atlas connection & ping check passed.');
  await disconnectDatabase();
}

async function main(): Promise<void> {
  await runSchemaValidationTests();
  await runOptionalAtlasConnectionTest();
}

main().catch(async (error) => {
  console.error('Model/DB test failed:', error);
  await disconnectDatabase().catch(() => undefined);
  process.exit(1);
});
