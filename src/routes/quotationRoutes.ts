import { Router } from 'express';
import mongoose from 'mongoose';
import { requireOwnerAuth } from '../middleware/requireOwnerAuth.js';
import { Customer } from '../models/Customer.js';
import {
  Quotation,
  type IQuotationExtraCharge,
  type IQuotationItem,
  type QuotationStatus,
} from '../models/Quotation.js';
import {
  OFFICIAL_SHOP_DETAILS,
  generateQuotationPdfBuffer,
} from '../utils/quotationPdf.js';

export const quotationRouter = Router();

quotationRouter.use(requireOwnerAuth);

const VALID_STATUSES: QuotationStatus[] = [
  'draft',
  'sent',
  'accepted',
  'rejected',
  'expired',
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toMinorUnits(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.round(value * 100);
}

async function generateUniqueQuotationNumber(date: Date): Promise<string> {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const prefix = `GAE-QUO-${yyyy}${mm}${dd}`;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const suffix = String(Math.floor(1000 + Math.random() * 9000));
    const candidate = `${prefix}-${suffix}`;
    const exists = await Quotation.exists({ quotationNumber: candidate });
    if (!exists) {
      return candidate;
    }
  }
  return `${prefix}-${Date.now().toString().slice(-6)}`;
}

interface ParsedQuotationPayload {
  customerId: string;
  subject: string;
  quotationDate: Date;
  items: IQuotationItem[];
  extraCharges: IQuotationExtraCharge[];
  warrantyPeriod?: string;
  termsAndConditions?: string;
  status: QuotationStatus;
  notes?: string;
}

function parseQuotationPayload(
  body: Record<string, unknown>,
): { data?: ParsedQuotationPayload; error?: string } {
  const customerId =
    typeof body.customerId === 'string' ? body.customerId.trim() : '';
  if (!mongoose.isValidObjectId(customerId)) {
    return { error: 'Please select a valid customer.' };
  }

  const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
  if (subject.length < 3 || subject.length > 200) {
    return { error: 'Quotation subject must be between 3 and 200 characters.' };
  }

  const rawDate =
    typeof body.quotationDate === 'string' ? body.quotationDate.trim() : '';
  const quotationDate = rawDate ? new Date(rawDate) : new Date();
  if (Number.isNaN(quotationDate.getTime())) {
    return { error: 'Please provide a valid quotation date.' };
  }

  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0) {
    return { error: 'Please add at least one quotation item.' };
  }

  const items: IQuotationItem[] = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const row = rawItems[i] as Record<string, unknown>;
    const description =
      typeof row?.description === 'string' ? row.description.trim() : '';
    const quantity = Number(row?.quantity);
    const unitPriceMinor = toMinorUnits(Number(row?.rateRs ?? row?.unitPriceRs));

    if (!description) {
      return { error: `Item row ${i + 1}: description is required.` };
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
      return {
        error: `Item row ${i + 1}: quantity must be a whole number of at least 1.`,
      };
    }
    if (unitPriceMinor === null) {
      return {
        error: `Item row ${i + 1}: rate (Rs.) must be a valid non-negative number.`,
      };
    }

    items.push({
      description,
      quantity,
      unitPrice: unitPriceMinor,
      lineTotal: quantity * unitPriceMinor,
    });
  }

  const rawExtras = Array.isArray(body.extraCharges) ? body.extraCharges : [];
  const extraCharges: IQuotationExtraCharge[] = [];
  for (let i = 0; i < rawExtras.length; i += 1) {
    const row = rawExtras[i] as Record<string, unknown>;
    const description =
      typeof row?.description === 'string' ? row.description.trim() : '';
    const amountMinor = toMinorUnits(Number(row?.amountRs));

    if (!description) {
      return { error: `Extra charge row ${i + 1}: description is required.` };
    }
    if (amountMinor === null) {
      return {
        error: `Extra charge row ${i + 1}: amount (Rs.) must be a valid non-negative number.`,
      };
    }
    extraCharges.push({ description, amount: amountMinor });
  }

  const warrantyPeriod =
    typeof body.warrantyPeriod === 'string'
      ? body.warrantyPeriod.trim() || undefined
      : undefined;

  const termsAndConditions =
    typeof body.termsAndConditions === 'string'
      ? body.termsAndConditions.trim() || undefined
      : undefined;

  const rawStatus =
    typeof body.status === 'string' ? body.status.trim() : 'draft';
  if (!VALID_STATUSES.includes(rawStatus as QuotationStatus)) {
    return { error: 'Invalid quotation status.' };
  }

  const notes =
    typeof body.notes === 'string' ? body.notes.trim() || undefined : undefined;

  return {
    data: {
      customerId,
      subject,
      quotationDate,
      items,
      extraCharges,
      warrantyPeriod,
      termsAndConditions,
      status: rawStatus as QuotationStatus,
      notes,
    },
  };
}

/**
 * GET /api/quotations?q=&fromDate=&toDate=&status=&page=1&limit=10
 */
quotationRouter.get('/', async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const fromDateRaw =
      typeof req.query.fromDate === 'string' ? req.query.fromDate.trim() : '';
    const toDateRaw =
      typeof req.query.toDate === 'string' ? req.query.toDate.trim() : '';
    const statusRaw =
      typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const page = Math.max(
      1,
      Number.parseInt(String(req.query.page ?? '1'), 10) || 1,
    );
    const limit = Math.min(
      50,
      Math.max(1, Number.parseInt(String(req.query.limit ?? '10'), 10) || 10),
    );

    const filter: Record<string, unknown> = {};

    if (q) {
      const regex = new RegExp(escapeRegex(q), 'i');
      filter.$or = [
        { quotationNumber: regex },
        { subject: regex },
        { 'customerSnapshot.fullName': regex },
        { 'customerSnapshot.phone': regex },
      ];
    }

    if (statusRaw && VALID_STATUSES.includes(statusRaw as QuotationStatus)) {
      filter.status = statusRaw;
    }

    if (fromDateRaw || toDateRaw) {
      const dateRange: Record<string, Date> = {};
      if (fromDateRaw) {
        const start = new Date(fromDateRaw);
        if (!Number.isNaN(start.getTime())) {
          start.setHours(0, 0, 0, 0);
          dateRange.$gte = start;
        }
      }
      if (toDateRaw) {
        const end = new Date(toDateRaw);
        if (!Number.isNaN(end.getTime())) {
          end.setHours(23, 59, 59, 999);
          dateRange.$lte = end;
        }
      }
      if (Object.keys(dateRange).length > 0) {
        filter.quotationDate = dateRange;
      }
    }

    const totalItems = await Quotation.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const safePage = Math.min(page, totalPages);

    const items = await Quotation.find(filter)
      .sort({ quotationDate: -1, createdAt: -1 })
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
    res.status(500).json({ error: 'Unable to load quotations.' });
  }
});

/**
 * GET /api/quotations/:id
 */
quotationRouter.get('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid quotation ID.' });
    return;
  }

  try {
    const quotation = await Quotation.findById(id).lean();
    if (!quotation) {
      res.status(404).json({ error: 'Quotation not found.' });
      return;
    }
    res.json({ quotation });
  } catch {
    res.status(500).json({ error: 'Unable to load quotation.' });
  }
});

/**
 * GET /api/quotations/:id/pdf
 */
quotationRouter.get('/:id/pdf', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid quotation ID.' });
    return;
  }

  try {
    const quotation = await Quotation.findById(id).lean();
    if (!quotation) {
      res.status(404).json({ error: 'Quotation not found.' });
      return;
    }

    const pdfBuffer = await generateQuotationPdfBuffer(quotation);
    const disposition =
      req.query.inline === 'true' ? 'inline' : 'attachment';

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${quotation.quotationNumber}.pdf"`,
    );
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.send(pdfBuffer);
  } catch {
    res.status(500).json({ error: 'Unable to generate quotation PDF.' });
  }
});

/**
 * POST /api/quotations
 */
quotationRouter.post('/', async (req, res) => {
  const parsed = parseQuotationPayload(
    (req.body ?? {}) as Record<string, unknown>,
  );
  if (parsed.error || !parsed.data) {
    res.status(400).json({ error: parsed.error ?? 'Invalid quotation data.' });
    return;
  }

  try {
    const customer = await Customer.findById(parsed.data.customerId).lean();
    if (!customer) {
      res.status(404).json({ error: 'Selected customer was not found.' });
      return;
    }

    const quotationNumber = await generateUniqueQuotationNumber(
      parsed.data.quotationDate,
    );

    const quotation = await Quotation.create({
      quotationNumber,
      customer: customer._id,
      customerSnapshot: {
        customerId: customer._id.toString(),
        fullName: customer.fullName,
        phone: customer.phoneDisplay || customer.phone,
        email: customer.email,
        address: customer.address,
      },
      shopSnapshot: {
        shopName: OFFICIAL_SHOP_DETAILS.shopName,
        logoUrl: OFFICIAL_SHOP_DETAILS.logoUrl,
        phone: OFFICIAL_SHOP_DETAILS.phone,
        email: OFFICIAL_SHOP_DETAILS.email,
        address: OFFICIAL_SHOP_DETAILS.address,
      },
      subject: parsed.data.subject,
      quotationDate: parsed.data.quotationDate,
      issuedAt: parsed.data.quotationDate,
      items: parsed.data.items,
      extraCharges: parsed.data.extraCharges,
      warrantyPeriod: parsed.data.warrantyPeriod,
      termsAndConditions: parsed.data.termsAndConditions,
      status: parsed.data.status,
      notes: parsed.data.notes,
    });

    res.status(201).json({ quotation });
  } catch {
    res.status(500).json({ error: 'Unable to create quotation.' });
  }
});

async function handleUpdateQuotation(
  id: string,
  body: Record<string, unknown>,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  if (!mongoose.isValidObjectId(id)) {
    return { status: 400, payload: { error: 'Invalid quotation ID.' } };
  }

  const parsed = parseQuotationPayload(body);
  if (parsed.error || !parsed.data) {
    return {
      status: 400,
      payload: { error: parsed.error ?? 'Invalid quotation data.' },
    };
  }

  const existing = await Quotation.findById(id);
  if (!existing) {
    return { status: 404, payload: { error: 'Quotation not found.' } };
  }

  // If customer changed, refresh snapshot from the newly selected customer;
  // otherwise preserve the historical snapshot recorded when the quotation was created.
  if (existing.customer.toString() !== parsed.data.customerId) {
    const customer = await Customer.findById(parsed.data.customerId).lean();
    if (!customer) {
      return {
        status: 404,
        payload: { error: 'Selected customer was not found.' },
      };
    }
    existing.customer = customer._id;
    existing.customerSnapshot = {
      customerId: customer._id.toString(),
      fullName: customer.fullName,
      phone: customer.phoneDisplay || customer.phone,
      email: customer.email,
      address: customer.address,
    };
  }

  existing.subject = parsed.data.subject;
  existing.quotationDate = parsed.data.quotationDate;
  existing.issuedAt = parsed.data.quotationDate;
  existing.items = parsed.data.items;
  existing.extraCharges = parsed.data.extraCharges;
  existing.warrantyPeriod = parsed.data.warrantyPeriod;
  existing.termsAndConditions = parsed.data.termsAndConditions;
  existing.status = parsed.data.status;
  existing.notes = parsed.data.notes;

  await existing.save();
  return { status: 200, payload: { quotation: existing } };
}

quotationRouter.patch('/:id', async (req, res) => {
  try {
    const result = await handleUpdateQuotation(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.payload);
  } catch {
    res.status(500).json({ error: 'Unable to update quotation.' });
  }
});

quotationRouter.put('/:id', async (req, res) => {
  try {
    const result = await handleUpdateQuotation(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.payload);
  } catch {
    res.status(500).json({ error: 'Unable to update quotation.' });
  }
});

/**
 * DELETE /api/quotations/:id
 */
quotationRouter.delete('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid quotation ID.' });
    return;
  }

  try {
    const deleted = await Quotation.findByIdAndDelete(id);
    if (!deleted) {
      res.status(404).json({ error: 'Quotation not found.' });
      return;
    }
    res.json({ message: 'Quotation deleted successfully.' });
  } catch {
    res.status(500).json({ error: 'Unable to delete quotation.' });
  }
});
