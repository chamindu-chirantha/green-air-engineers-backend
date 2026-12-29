import { Router } from 'express';
import mongoose from 'mongoose';
import { requireOwnerAuth } from '../middleware/requireOwnerAuth.js';
import { Customer } from '../models/Customer.js';
import { CustomerACUnit } from '../models/CustomerACUnit.js';
import { Reminder } from '../models/Reminder.js';
import {
  ServiceRecord,
  type ServiceStatus,
  type ServiceType,
} from '../models/ServiceRecord.js';
import { scheduleRemindersForService } from '../services/reminderService.js';
import {
  addCalendarMonthsUtc,
  formatUtcDateIso,
  parseUtcDateOnly,
} from '../utils/serviceDates.js';

export const serviceRouter = Router();

serviceRouter.use(requireOwnerAuth);

const VALID_SERVICE_TYPES: ServiceType[] = [
  'general_service',
  'deep_cleaning',
  'gas_refill',
  'repair',
  'installation',
  'other',
  'routine_service',
  'uninstallation',
  'inspection',
];

const VALID_STATUSES: ServiceStatus[] = [
  'scheduled',
  'in_progress',
  'completed',
  'cancelled',
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toMinorUnits(value: unknown): number | null {
  if (value === undefined || value === null || String(value).trim() === '') {
    return 0;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

interface ParsedServicePayload {
  customerId: string;
  customerACUnitId: string;
  serviceDate: Date;
  nextServiceDate: Date;
  serviceType: ServiceType;
  problemDescription?: string;
  workPerformed: string;
  partsCharge: number;
  labourCharge: number;
  discount: number;
  total: number;
  notes?: string;
  status: ServiceStatus;
}

function parseServicePayload(
  body: Record<string, unknown>,
): { data?: ParsedServicePayload; error?: string } {
  const customerId =
    typeof body.customerId === 'string' ? body.customerId.trim() : '';
  if (!mongoose.isValidObjectId(customerId)) {
    return { error: 'Please select a valid customer.' };
  }

  const customerACUnitId =
    typeof body.customerACUnitId === 'string'
      ? body.customerACUnitId.trim()
      : '';
  if (!mongoose.isValidObjectId(customerACUnitId)) {
    return { error: 'Please select a valid AC unit.' };
  }

  const serviceDate = parseUtcDateOnly(
    typeof body.serviceDate === 'string' ? body.serviceDate : '',
  );
  if (!serviceDate) {
    return { error: 'Please provide a valid service date.' };
  }

  // Backend is the source of truth: default nextServiceDate = +4 calendar months
  let nextServiceDate: Date;
  if (
    typeof body.nextServiceDate === 'string' &&
    body.nextServiceDate.trim() !== ''
  ) {
    const parsedNext = parseUtcDateOnly(body.nextServiceDate);
    if (!parsedNext) {
      return { error: 'Next service date is invalid.' };
    }
    nextServiceDate = parsedNext;
  } else {
    nextServiceDate = addCalendarMonthsUtc(serviceDate, 4);
  }

  const rawType =
    typeof body.serviceType === 'string'
      ? body.serviceType.trim()
      : 'general_service';
  if (!VALID_SERVICE_TYPES.includes(rawType as ServiceType)) {
    return { error: 'Please select a valid service type.' };
  }

  const workPerformed =
    typeof body.workPerformed === 'string' ? body.workPerformed.trim() : '';
  if (!workPerformed) {
    return { error: 'Work performed description is required.' };
  }

  const problemDescription =
    typeof body.problemDescription === 'string'
      ? body.problemDescription.trim() || undefined
      : undefined;

  const partsCharge = toMinorUnits(body.partsChargeRs);
  if (partsCharge === null) {
    return { error: 'Parts charge (Rs.) must be a non-negative number.' };
  }

  const labourCharge = toMinorUnits(body.labourChargeRs);
  if (labourCharge === null) {
    return { error: 'Labour charge (Rs.) must be a non-negative number.' };
  }

  const discount = toMinorUnits(body.discountRs);
  if (discount === null) {
    return { error: 'Discount (Rs.) must be a non-negative number.' };
  }

  const gross = partsCharge + labourCharge;
  if (discount > gross) {
    return { error: 'Discount cannot exceed parts + labour charges.' };
  }

  const total = Math.max(0, gross - discount);

  const rawStatus =
    typeof body.status === 'string' ? body.status.trim() : 'completed';
  if (!VALID_STATUSES.includes(rawStatus as ServiceStatus)) {
    return { error: 'Invalid service status.' };
  }

  const notes =
    typeof body.notes === 'string' ? body.notes.trim() || undefined : undefined;

  return {
    data: {
      customerId,
      customerACUnitId,
      serviceDate,
      nextServiceDate,
      serviceType: rawType as ServiceType,
      problemDescription,
      workPerformed,
      partsCharge,
      labourCharge,
      discount,
      total,
      notes,
      status: rawStatus as ServiceStatus,
    },
  };
}

/**
 * GET /api/services/suggest-next-date?serviceDate=YYYY-MM-DD
 * Backend source of truth for +4 calendar months suggestion.
 */
serviceRouter.get('/suggest-next-date', (req, res) => {
  const raw =
    typeof req.query.serviceDate === 'string' ? req.query.serviceDate : '';
  const parsed = parseUtcDateOnly(raw);
  if (!parsed) {
    res.status(400).json({ error: 'Please provide a valid serviceDate.' });
    return;
  }
  const nextDate = addCalendarMonthsUtc(parsed, 4);
  res.json({
    serviceDate: formatUtcDateIso(parsed),
    nextServiceDate: formatUtcDateIso(nextDate),
  });
});

/**
 * GET /api/services?q=&customerId=&customerACUnitId=&serviceType=&fromDate=&toDate=&status=&page=1&limit=10
 */
serviceRouter.get('/', async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const customerId =
      typeof req.query.customerId === 'string'
        ? req.query.customerId.trim()
        : '';
    const customerACUnitId =
      typeof req.query.customerACUnitId === 'string'
        ? req.query.customerACUnitId.trim()
        : '';
    const serviceType =
      typeof req.query.serviceType === 'string'
        ? req.query.serviceType.trim()
        : '';
    const status =
      typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const fromDateRaw =
      typeof req.query.fromDate === 'string' ? req.query.fromDate.trim() : '';
    const toDateRaw =
      typeof req.query.toDate === 'string' ? req.query.toDate.trim() : '';

    const page = Math.max(
      1,
      Number.parseInt(String(req.query.page ?? '1'), 10) || 1,
    );
    const limit = Math.min(
      50,
      Math.max(1, Number.parseInt(String(req.query.limit ?? '10'), 10) || 10),
    );

    const filter: Record<string, unknown> = {};

    if (customerId) {
      if (!mongoose.isValidObjectId(customerId)) {
        res.status(400).json({ error: 'Invalid customerId filter.' });
        return;
      }
      filter.customer = new mongoose.Types.ObjectId(customerId);
    }

    if (customerACUnitId) {
      if (!mongoose.isValidObjectId(customerACUnitId)) {
        res.status(400).json({ error: 'Invalid customerACUnitId filter.' });
        return;
      }
      filter.customerACUnit = new mongoose.Types.ObjectId(customerACUnitId);
    }

    if (
      serviceType &&
      VALID_SERVICE_TYPES.includes(serviceType as ServiceType)
    ) {
      filter.serviceType = serviceType;
    }

    if (status && VALID_STATUSES.includes(status as ServiceStatus)) {
      filter.status = status;
    }

    if (fromDateRaw || toDateRaw) {
      const dateRange: Record<string, Date> = {};
      if (fromDateRaw) {
        const start = parseUtcDateOnly(fromDateRaw);
        if (start) dateRange.$gte = start;
      }
      if (toDateRaw) {
        const end = parseUtcDateOnly(toDateRaw);
        if (end) {
          end.setUTCHours(23, 59, 59, 999);
          dateRange.$lte = end;
        }
      }
      if (Object.keys(dateRange).length > 0) {
        filter.serviceDate = dateRange;
      }
    }

    if (q) {
      const regex = new RegExp(escapeRegex(q), 'i');
      const [matchingCustomers, matchingUnits] = await Promise.all([
        Customer.find({
          $or: [{ fullName: regex }, { phone: regex }, { phoneDisplay: regex }],
        })
          .select('_id')
          .lean(),
        CustomerACUnit.find({
          $or: [{ brand: regex }, { modelName: regex }, { serialNumber: regex }],
        })
          .select('_id')
          .lean(),
      ]);

      const orConditions: Record<string, unknown>[] = [
        { problemDescription: regex },
        { workPerformed: regex },
        { notes: regex },
      ];
      if (matchingCustomers.length > 0) {
        orConditions.push({
          customer: { $in: matchingCustomers.map((c) => c._id) },
        });
      }
      if (matchingUnits.length > 0) {
        orConditions.push({
          customerACUnit: { $in: matchingUnits.map((u) => u._id) },
        });
      }
      filter.$or = orConditions;
    }

    const totalItems = await ServiceRecord.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const safePage = Math.min(page, totalPages);

    const items = await ServiceRecord.find(filter)
      .populate('customer', 'fullName phone phoneDisplay')
      .populate('customerACUnit', 'brand modelName acType serialNumber')
      .sort({ serviceDate: -1, createdAt: -1 })
      .skip((safePage - 1) * limit)
      .limit(limit)
      .lean();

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
    res.status(500).json({ error: 'Unable to load service records.' });
  }
});

/**
 * GET /api/services/:id
 */
serviceRouter.get('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid service record ID.' });
    return;
  }

  try {
    const serviceRecord = await ServiceRecord.findById(id)
      .populate('customer', 'fullName phone phoneDisplay')
      .populate('customerACUnit', 'brand modelName acType serialNumber')
      .lean();

    if (!serviceRecord) {
      res.status(404).json({ error: 'Service record not found.' });
      return;
    }
    res.json({ serviceRecord });
  } catch {
    res.status(500).json({ error: 'Unable to load service record.' });
  }
});

/**
 * POST /api/services
 */
serviceRouter.post('/', async (req, res) => {
  const parsed = parseServicePayload(
    (req.body ?? {}) as Record<string, unknown>,
  );
  if (parsed.error || !parsed.data) {
    res.status(400).json({ error: parsed.error ?? 'Invalid service payload.' });
    return;
  }

  try {
    const [customer, acUnit] = await Promise.all([
      Customer.findById(parsed.data.customerId).lean(),
      CustomerACUnit.findById(parsed.data.customerACUnitId).lean(),
    ]);

    if (!customer) {
      res.status(404).json({ error: 'Selected customer does not exist.' });
      return;
    }
    if (!acUnit) {
      res.status(404).json({ error: 'Selected AC unit does not exist.' });
      return;
    }
    if (acUnit.customer.toString() !== customer._id.toString()) {
      res.status(400).json({
        error: 'Selected AC unit does not belong to the selected customer.',
      });
      return;
    }

    const created = await ServiceRecord.create({
      customer: customer._id,
      customerACUnit: acUnit._id,
      serviceDate: parsed.data.serviceDate,
      nextServiceDate: parsed.data.nextServiceDate,
      serviceType: parsed.data.serviceType,
      problemDescription: parsed.data.problemDescription,
      workPerformed: parsed.data.workPerformed,
      partsCharge: parsed.data.partsCharge,
      labourCharge: parsed.data.labourCharge,
      discount: parsed.data.discount,
      total: parsed.data.total,
      notes: parsed.data.notes,
      status: parsed.data.status,
    });

    await scheduleRemindersForService(created, customer);

    const populated = await ServiceRecord.findById(created._id)
      .populate('customer', 'fullName phone phoneDisplay')
      .populate('customerACUnit', 'brand modelName acType serialNumber')
      .lean();

    res.status(201).json({ serviceRecord: populated ?? created });
  } catch {
    res.status(500).json({ error: 'Unable to save service record.' });
  }
});

async function handleUpdateService(
  id: string,
  body: Record<string, unknown>,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  if (!mongoose.isValidObjectId(id)) {
    return { status: 400, payload: { error: 'Invalid service record ID.' } };
  }

  const parsed = parseServicePayload(body);
  if (parsed.error || !parsed.data) {
    return {
      status: 400,
      payload: { error: parsed.error ?? 'Invalid service payload.' },
    };
  }

  const existing = await ServiceRecord.findById(id);
  if (!existing) {
    return { status: 404, payload: { error: 'Service record not found.' } };
  }

  const [customer, acUnit] = await Promise.all([
    Customer.findById(parsed.data.customerId).lean(),
    CustomerACUnit.findById(parsed.data.customerACUnitId).lean(),
  ]);

  if (!customer) {
    return {
      status: 404,
      payload: { error: 'Selected customer does not exist.' },
    };
  }
  if (!acUnit) {
    return {
      status: 404,
      payload: { error: 'Selected AC unit does not exist.' },
    };
  }
  if (acUnit.customer.toString() !== customer._id.toString()) {
    return {
      status: 400,
      payload: {
        error: 'Selected AC unit does not belong to the selected customer.',
      },
    };
  }

  existing.customer = customer._id;
  existing.customerACUnit = acUnit._id;
  existing.serviceDate = parsed.data.serviceDate;
  existing.nextServiceDate = parsed.data.nextServiceDate;
  existing.serviceType = parsed.data.serviceType;
  existing.problemDescription = parsed.data.problemDescription;
  existing.workPerformed = parsed.data.workPerformed;
  existing.partsCharge = parsed.data.partsCharge;
  existing.labourCharge = parsed.data.labourCharge;
  existing.discount = parsed.data.discount;
  existing.total = parsed.data.total;
  existing.notes = parsed.data.notes;
  existing.status = parsed.data.status;

  await existing.save();

  await scheduleRemindersForService(existing, customer);

  const populated = await ServiceRecord.findById(existing._id)
    .populate('customer', 'fullName phone phoneDisplay')
    .populate('customerACUnit', 'brand modelName acType serialNumber')
    .lean();

  return { status: 200, payload: { serviceRecord: populated ?? existing } };
}

serviceRouter.patch('/:id', async (req, res) => {
  try {
    const result = await handleUpdateService(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.payload);
  } catch {
    res.status(500).json({ error: 'Unable to update service record.' });
  }
});

serviceRouter.put('/:id', async (req, res) => {
  try {
    const result = await handleUpdateService(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.payload);
  } catch {
    res.status(500).json({ error: 'Unable to update service record.' });
  }
});

/**
 * DELETE /api/services/:id
 */
serviceRouter.delete('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid service record ID.' });
    return;
  }

  try {
    const deleted = await ServiceRecord.findByIdAndDelete(id);
    if (!deleted) {
      res.status(404).json({ error: 'Service record not found.' });
      return;
    }
    await Reminder.updateMany(
      {
        serviceRecord: deleted._id,
        status: { $in: ['pending', 'failed'] },
      },
      { status: 'cancelled' },
    );
    res.json({ message: 'Service record deleted successfully.' });
  } catch {
    res.status(500).json({ error: 'Unable to delete service record.' });
  }
});
