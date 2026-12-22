import { Router } from 'express';
import mongoose from 'mongoose';
import { requireOwnerAuth } from '../middleware/requireOwnerAuth.js';
import { Customer } from '../models/Customer.js';
import { CustomerACUnit, type ACType } from '../models/CustomerACUnit.js';
import { ServiceRecord } from '../models/ServiceRecord.js';

export const acUnitRouter = Router();

acUnitRouter.use(requireOwnerAuth);

const VALID_AC_TYPES: ACType[] = [
  'split',
  'inverter',
  'window',
  'cassette',
  'ductable',
  'vrf',
  'other',
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface ParsedACUnitInput {
  customerId: string;
  brand: string;
  modelName: string;
  acType: ACType;
  btuCapacity: number;
  priceCapacity: number;
  serialNumber?: string;
  installationLocation?: string;
  notes?: string;
}

function parseACUnitPayload(
  body: Record<string, unknown>,
): { data?: ParsedACUnitInput; error?: string } {
  const customerId =
    typeof body.customerId === 'string'
      ? body.customerId.trim()
      : typeof body.customer === 'string'
        ? body.customer.trim()
        : '';

  if (!mongoose.isValidObjectId(customerId)) {
    return { error: 'Please select a valid customer.' };
  }

  const brand = typeof body.brand === 'string' ? body.brand.trim() : '';
  if (!brand) {
    return { error: 'AC brand is required.' };
  }

  const modelName =
    typeof body.modelName === 'string' ? body.modelName.trim() : '';
  if (!modelName) {
    return { error: 'AC model is required.' };
  }

  const rawType =
    typeof body.acType === 'string' ? body.acType.trim().toLowerCase() : 'split';
  if (!VALID_AC_TYPES.includes(rawType as ACType)) {
    return { error: 'Please select a valid AC type.' };
  }

  const btuCapacity = Number(body.btuCapacity);
  if (!Number.isInteger(btuCapacity) || btuCapacity < 3000) {
    return {
      error: 'BTU capacity must be a whole number of at least 3000.',
    };
  }

  let priceCapacity = 0;
  if (
    body.priceCapacityRs !== undefined &&
    body.priceCapacityRs !== null &&
    String(body.priceCapacityRs).trim() !== ''
  ) {
    const rawPrice = Number(body.priceCapacityRs);
    if (!Number.isFinite(rawPrice) || rawPrice < 0) {
      return {
        error: 'Price capacity (Rs.) must be a valid non-negative number.',
      };
    }
    priceCapacity = Math.round(rawPrice * 100);
  }

  const serialNumber =
    typeof body.serialNumber === 'string'
      ? body.serialNumber.trim() || undefined
      : undefined;

  const installationLocation =
    typeof body.installationLocation === 'string'
      ? body.installationLocation.trim() || undefined
      : undefined;

  const notes =
    typeof body.notes === 'string' ? body.notes.trim() || undefined : undefined;

  return {
    data: {
      customerId,
      brand,
      modelName,
      acType: rawType as ACType,
      btuCapacity,
      priceCapacity,
      serialNumber,
      installationLocation,
      notes,
    },
  };
}

/**
 * GET /api/ac-units?q=&customerId=&includeArchived=false&page=1&limit=10
 */
acUnitRouter.get('/', async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const customerId =
      typeof req.query.customerId === 'string'
        ? req.query.customerId.trim()
        : '';
    const includeArchived = req.query.includeArchived === 'true';
    const page = Math.max(
      1,
      Number.parseInt(String(req.query.page ?? '1'), 10) || 1,
    );
    const limit = Math.min(
      50,
      Math.max(1, Number.parseInt(String(req.query.limit ?? '10'), 10) || 10),
    );

    const filter: Record<string, unknown> = includeArchived
      ? {}
      : { isArchived: false };

    if (customerId) {
      if (!mongoose.isValidObjectId(customerId)) {
        res.status(400).json({ error: 'Invalid customer filter ID.' });
        return;
      }
      filter.customer = new mongoose.Types.ObjectId(customerId);
    }

    if (q) {
      const regex = new RegExp(escapeRegex(q), 'i');
      const matchingCustomers = await Customer.find({
        $or: [{ fullName: regex }, { phone: regex }, { phoneDisplay: regex }],
      })
        .select('_id')
        .lean();

      const matchingCustomerIds = matchingCustomers.map((c) => c._id);

      const orConditions: Record<string, unknown>[] = [
        { brand: regex },
        { modelName: regex },
        { serialNumber: regex },
      ];
      if (matchingCustomerIds.length > 0) {
        orConditions.push({ customer: { $in: matchingCustomerIds } });
      }
      filter.$or = orConditions;
    }

    const totalItems = await CustomerACUnit.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const safePage = Math.min(page, totalPages);

    const items = await CustomerACUnit.find(filter)
      .populate('customer', 'fullName phone phoneDisplay')
      .sort({ createdAt: -1 })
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
    res.status(500).json({ error: 'Unable to load customer AC units.' });
  }
});

/**
 * GET /api/ac-units/:id
 */
acUnitRouter.get('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid AC unit ID.' });
    return;
  }

  try {
    const acUnit = await CustomerACUnit.findById(id)
      .populate('customer', 'fullName phone phoneDisplay')
      .lean();

    if (!acUnit) {
      res.status(404).json({ error: 'AC unit not found.' });
      return;
    }

    const linkedServicesCount = await ServiceRecord.countDocuments({
      customerACUnit: id,
    });

    res.json({ acUnit, linkedServicesCount });
  } catch {
    res.status(500).json({ error: 'Unable to load AC unit details.' });
  }
});

/**
 * POST /api/ac-units
 */
acUnitRouter.post('/', async (req, res) => {
  const parsed = parseACUnitPayload((req.body ?? {}) as Record<string, unknown>);
  if (parsed.error || !parsed.data) {
    res.status(400).json({ error: parsed.error ?? 'Invalid AC unit data.' });
    return;
  }

  try {
    const customer = await Customer.findById(parsed.data.customerId).lean();
    if (!customer) {
      res.status(404).json({
        error: 'Selected customer does not exist. Cannot attach AC unit.',
      });
      return;
    }

    const created = await CustomerACUnit.create({
      customer: customer._id,
      brand: parsed.data.brand,
      modelName: parsed.data.modelName,
      acType: parsed.data.acType,
      btuCapacity: parsed.data.btuCapacity,
      priceCapacity: parsed.data.priceCapacity,
      serialNumber: parsed.data.serialNumber,
      installationLocation: parsed.data.installationLocation,
      notes: parsed.data.notes,
    });

    const populated = await CustomerACUnit.findById(created._id)
      .populate('customer', 'fullName phone phoneDisplay')
      .lean();

    res.status(201).json({ acUnit: populated ?? created });
  } catch {
    res.status(500).json({ error: 'Unable to create AC unit.' });
  }
});

async function handleUpdateACUnit(
  id: string,
  body: Record<string, unknown>,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  if (!mongoose.isValidObjectId(id)) {
    return { status: 400, payload: { error: 'Invalid AC unit ID.' } };
  }

  const parsed = parseACUnitPayload(body);
  if (parsed.error || !parsed.data) {
    return {
      status: 400,
      payload: { error: parsed.error ?? 'Invalid AC unit data.' },
    };
  }

  const existing = await CustomerACUnit.findById(id);
  if (!existing) {
    return { status: 404, payload: { error: 'AC unit not found.' } };
  }

  const customer = await Customer.findById(parsed.data.customerId).lean();
  if (!customer) {
    return {
      status: 404,
      payload: {
        error: 'Selected customer does not exist. Cannot attach AC unit.',
      },
    };
  }

  existing.customer = customer._id;
  existing.brand = parsed.data.brand;
  existing.modelName = parsed.data.modelName;
  existing.acType = parsed.data.acType;
  existing.btuCapacity = parsed.data.btuCapacity;
  existing.priceCapacity = parsed.data.priceCapacity;
  existing.serialNumber = parsed.data.serialNumber;
  existing.installationLocation = parsed.data.installationLocation;
  existing.notes = parsed.data.notes;

  await existing.save();

  const populated = await CustomerACUnit.findById(existing._id)
    .populate('customer', 'fullName phone phoneDisplay')
    .lean();

  return { status: 200, payload: { acUnit: populated ?? existing } };
}

acUnitRouter.patch('/:id', async (req, res) => {
  try {
    const result = await handleUpdateACUnit(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.payload);
  } catch {
    res.status(500).json({ error: 'Unable to update AC unit.' });
  }
});

acUnitRouter.put('/:id', async (req, res) => {
  try {
    const result = await handleUpdateACUnit(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.payload);
  } catch {
    res.status(500).json({ error: 'Unable to update AC unit.' });
  }
});

/**
 * DELETE /api/ac-units/:id
 * Safe delete/archive:
 * - Permanently deletes when 0 service records are linked.
 * - Returns 409 when service history exists unless ?archive=true.
 */
acUnitRouter.delete('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid AC unit ID.' });
    return;
  }

  try {
    const unit = await CustomerACUnit.findById(id);
    if (!unit) {
      res.status(404).json({ error: 'AC unit not found.' });
      return;
    }

    const linkedServicesCount = await ServiceRecord.countDocuments({
      customerACUnit: id,
    });

    if (linkedServicesCount === 0) {
      await CustomerACUnit.deleteOne({ _id: id });
      res.json({
        action: 'deleted',
        message: 'AC unit permanently deleted.',
      });
      return;
    }

    if (req.query.archive === 'true') {
      unit.isArchived = true;
      unit.archivedAt = new Date();
      await unit.save();
      res.json({
        action: 'archived',
        message: 'AC unit archived safely because service history exists.',
        acUnit: unit,
      });
      return;
    }

    res.status(409).json({
      error:
        'This AC unit has linked service history and cannot be permanently deleted. Archive instead.',
      canArchive: true,
      linkedServicesCount,
    });
  } catch {
    res.status(500).json({ error: 'Unable to delete or archive AC unit.' });
  }
});

/**
 * POST /api/ac-units/:id/restore
 */
acUnitRouter.post('/:id/restore', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid AC unit ID.' });
    return;
  }

  try {
    const unit = await CustomerACUnit.findByIdAndUpdate(
      id,
      { isArchived: false, $unset: { archivedAt: 1 } },
      { new: true },
    )
      .populate('customer', 'fullName phone phoneDisplay')
      .lean();

    if (!unit) {
      res.status(404).json({ error: 'AC unit not found.' });
      return;
    }

    res.json({ acUnit: unit });
  } catch {
    res.status(500).json({ error: 'Unable to restore AC unit.' });
  }
});
