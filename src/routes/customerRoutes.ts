import { Router } from 'express';
import mongoose from 'mongoose';
import { requireOwnerAuth } from '../middleware/requireOwnerAuth.js';
import {
  Customer,
  type ConsentStatus,
  type ICustomer,
  type NotificationChannel,
} from '../models/Customer.js';
import { CustomerACUnit } from '../models/CustomerACUnit.js';
import { ServiceRecord } from '../models/ServiceRecord.js';
import { normalizeSriLankanPhone } from '../utils/phone.js';

export const customerRouter = Router();

customerRouter.use(requireOwnerAuth);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VALID_CHANNELS: NotificationChannel[] = ['sms', 'whatsapp', 'email'];
const VALID_CONSENT: ConsentStatus[] = ['granted', 'pending', 'revoked'];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface ParsedCustomerInput {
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
    preferredChannel: NotificationChannel;
  };
  consentStatus: ConsentStatus;
}

function parseCustomerPayload(
  body: Record<string, unknown>,
): { data?: ParsedCustomerInput; error?: string } {
  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  if (fullName.length < 2 || fullName.length > 120) {
    return { error: 'Full name must be between 2 and 120 characters.' };
  }

  const rawPhone = typeof body.phone === 'string' ? body.phone : '';
  const normalizedPhone = normalizeSriLankanPhone(rawPhone);
  if (!normalizedPhone) {
    return {
      error:
        'Please enter a valid Sri Lankan phone number (e.g. 077 123 4567 or +94 77 123 4567).',
    };
  }

  const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (rawEmail && !EMAIL_REGEX.test(rawEmail)) {
    return { error: 'Please provide a valid email address.' };
  }

  const rawAddress = typeof body.address === 'string' ? body.address.trim() : '';

  let registerDate = new Date();
  if (typeof body.registerDate === 'string' && body.registerDate.trim()) {
    const parsedDate = new Date(body.registerDate);
    if (Number.isNaN(parsedDate.getTime())) {
      return { error: 'Register date is invalid.' };
    }
    registerDate = parsedDate;
  }

  const prefs =
    typeof body.notificationPreferences === 'object' &&
    body.notificationPreferences !== null
      ? (body.notificationPreferences as Record<string, unknown>)
      : {};

  const sms = typeof prefs.sms === 'boolean' ? prefs.sms : true;
  const whatsapp = typeof prefs.whatsapp === 'boolean' ? prefs.whatsapp : false;
  const emailPref = typeof prefs.email === 'boolean' ? prefs.email : false;
  const preferredChannel =
    typeof prefs.preferredChannel === 'string' &&
    VALID_CHANNELS.includes(prefs.preferredChannel as NotificationChannel)
      ? (prefs.preferredChannel as NotificationChannel)
      : 'sms';

  const consentObj =
    typeof body.consent === 'object' && body.consent !== null
      ? (body.consent as Record<string, unknown>)
      : {};
  const rawConsentStatus =
    typeof body.consentStatus === 'string'
      ? body.consentStatus
      : typeof consentObj.status === 'string'
        ? consentObj.status
        : 'pending';

  if (!VALID_CONSENT.includes(rawConsentStatus as ConsentStatus)) {
    return { error: 'Invalid consent status.' };
  }

  return {
    data: {
      fullName,
      phone: normalizedPhone.normalized,
      phoneDisplay: normalizedPhone.display,
      email: rawEmail || undefined,
      address: rawAddress || undefined,
      registerDate,
      notificationPreferences: {
        sms,
        whatsapp,
        email: emailPref,
        preferredChannel,
      },
      consentStatus: rawConsentStatus as ConsentStatus,
    },
  };
}

function buildConsentUpdate(
  nextStatus: ConsentStatus,
  existing?: ICustomer['consent'],
): ICustomer['consent'] {
  const now = new Date();
  if (nextStatus === 'granted') {
    return {
      status: 'granted',
      grantedAt: existing?.status === 'granted' && existing.grantedAt ? existing.grantedAt : now,
      revokedAt: undefined,
    };
  }
  if (nextStatus === 'revoked') {
    return {
      status: 'revoked',
      grantedAt: existing?.grantedAt,
      revokedAt: existing?.status === 'revoked' && existing.revokedAt ? existing.revokedAt : now,
    };
  }
  return {
    status: 'pending',
    grantedAt: existing?.grantedAt,
    revokedAt: existing?.revokedAt,
  };
}

/**
 * GET /api/customers?q=&page=1&limit=10&includeArchived=false
 */
customerRouter.get('/', async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const page = Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1);
    const limit = Math.min(
      50,
      Math.max(1, Number.parseInt(String(req.query.limit ?? '10'), 10) || 10),
    );
    const includeArchived = req.query.includeArchived === 'true';

    const filter: Record<string, unknown> = includeArchived
      ? {}
      : { isArchived: false };

    if (q) {
      const regex = new RegExp(escapeRegex(q), 'i');
      const normalized = normalizeSriLankanPhone(q);
      const orConditions: Record<string, unknown>[] = [
        { fullName: regex },
        { phone: regex },
        { phoneDisplay: regex },
      ];
      if (normalized) {
        orConditions.push({ phone: normalized.normalized });
      }
      filter.$or = orConditions;
    }

    const totalItems = await Customer.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const safePage = Math.min(page, totalPages);

    const customers = await Customer.find(filter)
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * limit)
      .limit(limit)
      .lean();

    const customerIds = customers.map((c) => c._id);
    const unitCountsRaw =
      customerIds.length > 0
        ? await CustomerACUnit.aggregate<{ _id: mongoose.Types.ObjectId; count: number }>([
            { $match: { customer: { $in: customerIds } } },
            { $group: { _id: '$customer', count: { $sum: 1 } } },
          ])
        : [];

    const unitCountMap = new Map(
      unitCountsRaw.map((entry) => [entry._id.toString(), entry.count]),
    );

    const items = customers.map((c) => ({
      ...c,
      unitsCount: unitCountMap.get(c._id.toString()) ?? 0,
    }));

    res.json({
      items,
      pagination: {
        page: safePage,
        limit,
        totalItems,
        totalPages,
      },
    });
  } catch {
    res.status(500).json({ error: 'Unable to load customers.' });
  }
});

/**
 * GET /api/customers/:id
 */
customerRouter.get('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid customer ID.' });
    return;
  }

  try {
    const customer = await Customer.findById(id).lean();
    if (!customer) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }

    const [linkedUnitsCount, linkedServicesCount] = await Promise.all([
      CustomerACUnit.countDocuments({ customer: id }),
      ServiceRecord.countDocuments({ customer: id }),
    ]);

    res.json({
      customer,
      linkedUnitsCount,
      linkedServicesCount,
    });
  } catch {
    res.status(500).json({ error: 'Unable to load customer details.' });
  }
});

/**
 * POST /api/customers
 */
customerRouter.post('/', async (req, res) => {
  const parsed = parseCustomerPayload((req.body ?? {}) as Record<string, unknown>);
  if (parsed.error || !parsed.data) {
    res.status(400).json({ error: parsed.error ?? 'Invalid customer payload.' });
    return;
  }

  try {
    const { consentStatus, ...rest } = parsed.data;
    const customer = await Customer.create({
      ...rest,
      consent: buildConsentUpdate(consentStatus),
    });

    res.status(201).json({ customer });
  } catch {
    res.status(500).json({ error: 'Unable to create customer.' });
  }
});

async function handleUpdateCustomer(
  id: string,
  body: Record<string, unknown>,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  if (!mongoose.isValidObjectId(id)) {
    return { status: 400, payload: { error: 'Invalid customer ID.' } };
  }

  const parsed = parseCustomerPayload(body);
  if (parsed.error || !parsed.data) {
    return {
      status: 400,
      payload: { error: parsed.error ?? 'Invalid customer payload.' },
    };
  }

  const existing = await Customer.findById(id);
  if (!existing) {
    return { status: 404, payload: { error: 'Customer not found.' } };
  }

  const { consentStatus, ...rest } = parsed.data;
  existing.fullName = rest.fullName;
  existing.phone = rest.phone;
  existing.phoneDisplay = rest.phoneDisplay;
  existing.email = rest.email;
  existing.address = rest.address;
  existing.registerDate = rest.registerDate;
  existing.notificationPreferences = rest.notificationPreferences;
  existing.consent = buildConsentUpdate(consentStatus, existing.consent);

  await existing.save();
  return { status: 200, payload: { customer: existing } };
}

customerRouter.patch('/:id', async (req, res) => {
  try {
    const result = await handleUpdateCustomer(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.payload);
  } catch {
    res.status(500).json({ error: 'Unable to update customer.' });
  }
});

customerRouter.put('/:id', async (req, res) => {
  try {
    const result = await handleUpdateCustomer(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.payload);
  } catch {
    res.status(500).json({ error: 'Unable to update customer.' });
  }
});

/**
 * DELETE /api/customers/:id
 * Safe delete/archive:
 * - Permanently deletes when the customer has 0 linked AC units and 0 service records.
 * - Blocks accidental permanent deletion with 409 when linked records exist,
 *   unless ?archive=true is passed to archive the customer safely.
 */
customerRouter.delete('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid customer ID.' });
    return;
  }

  try {
    const customer = await Customer.findById(id);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }

    const [linkedUnitsCount, linkedServicesCount] = await Promise.all([
      CustomerACUnit.countDocuments({ customer: id }),
      ServiceRecord.countDocuments({ customer: id }),
    ]);

    if (linkedUnitsCount === 0 && linkedServicesCount === 0) {
      await Customer.deleteOne({ _id: id });
      res.json({
        action: 'deleted',
        message: 'Customer permanently deleted.',
      });
      return;
    }

    if (req.query.archive === 'true') {
      customer.isArchived = true;
      customer.archivedAt = new Date();
      await customer.save();
      res.json({
        action: 'archived',
        message:
          'Customer archived safely because linked AC units or service history exist.',
        customer,
      });
      return;
    }

    res.status(409).json({
      error:
        'This customer has linked AC units or service history and cannot be permanently deleted. Archive instead to preserve history.',
      canArchive: true,
      linkedUnitsCount,
      linkedServicesCount,
    });
  } catch {
    res.status(500).json({ error: 'Unable to delete or archive customer.' });
  }
});

/**
 * POST /api/customers/:id/restore
 */
customerRouter.post('/:id/restore', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid customer ID.' });
    return;
  }

  try {
    const customer = await Customer.findByIdAndUpdate(
      id,
      { isArchived: false, $unset: { archivedAt: 1 } },
      { new: true },
    );
    if (!customer) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }
    res.json({ customer });
  } catch {
    res.status(500).json({ error: 'Unable to restore customer.' });
  }
});
