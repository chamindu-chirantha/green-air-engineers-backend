import { Router } from 'express';
import mongoose from 'mongoose';
import { requireOwnerAuth } from '../middleware/requireOwnerAuth.js';
import { Customer } from '../models/Customer.js';
import { CustomerACUnit } from '../models/CustomerACUnit.js';
import {
  Invoice,
  type IInvoiceItem,
  type IPaymentTerms,
  type InvoiceStatus,
} from '../models/Invoice.js';
import { generateInvoicePdfBuffer } from '../utils/invoicePdf.js';
import { OFFICIAL_SHOP_DETAILS } from '../utils/quotationPdf.js';
import { parseUtcDateOnly } from '../utils/serviceDates.js';

export const invoiceRouter = Router();

invoiceRouter.use(requireOwnerAuth);

const VALID_STATUSES: InvoiceStatus[] = ['draft', 'issued', 'paid', 'void'];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toMinorUnits(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.round(value * 100);
}

async function generateUniqueInvoiceNumber(date: Date): Promise<string> {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const prefix = `GAE-INV-${yyyy}${mm}${dd}`;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const suffix = String(Math.floor(1000 + Math.random() * 9000));
    const candidate = `${prefix}-${suffix}`;
    const exists = await Invoice.exists({ invoiceNumber: candidate });
    if (!exists) return candidate;
  }
  return `${prefix}-${Date.now().toString().slice(-6)}`;
}

async function generateUniqueJobNumber(date: Date): Promise<string> {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const prefix = `GAE-JOB-${yyyy}${mm}${dd}`;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const suffix = String(Math.floor(1000 + Math.random() * 9000));
    const candidate = `${prefix}-${suffix}`;
    const exists = await Invoice.exists({ jobNumber: candidate });
    if (!exists) return candidate;
  }
  return `${prefix}-${Date.now().toString().slice(-6)}`;
}

interface ParsedInvoicePayload {
  customerId: string;
  customerACUnitId?: string;
  invoiceNumber?: string;
  jobNumber?: string;
  invoiceDate: Date;
  items: IInvoiceItem[];
  warrantyPeriod?: string;
  paymentTerms?: IPaymentTerms;
  status: InvoiceStatus;
  notes?: string;
}

function parseInvoicePayload(
  body: Record<string, unknown>,
): { data?: ParsedInvoicePayload; error?: string } {
  const customerId =
    typeof body.customerId === 'string' ? body.customerId.trim() : '';
  if (!mongoose.isValidObjectId(customerId)) {
    return { error: 'Please select a valid customer.' };
  }

  let customerACUnitId: string | undefined;
  if (
    typeof body.customerACUnitId === 'string' &&
    body.customerACUnitId.trim() !== ''
  ) {
    const trimmedUnit = body.customerACUnitId.trim();
    if (!mongoose.isValidObjectId(trimmedUnit)) {
      return { error: 'Invalid AC unit selection.' };
    }
    customerACUnitId = trimmedUnit;
  }

  const invoiceDate = parseUtcDateOnly(
    typeof body.invoiceDate === 'string' ? body.invoiceDate : '',
  );
  if (!invoiceDate) {
    return { error: 'Please provide a valid invoice date.' };
  }

  const invoiceNumber =
    typeof body.invoiceNumber === 'string' && body.invoiceNumber.trim()
      ? body.invoiceNumber.trim()
      : undefined;

  const jobNumber =
    typeof body.jobNumber === 'string' && body.jobNumber.trim()
      ? body.jobNumber.trim()
      : undefined;

  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0) {
    return { error: 'Please add at least one invoice item.' };
  }

  const items: IInvoiceItem[] = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const row = rawItems[i] as Record<string, unknown>;
    const description =
      typeof row?.description === 'string' ? row.description.trim() : '';
    const quantity = Number(row?.quantity);
    const unitPriceMinor = toMinorUnits(
      Number(row?.priceRs ?? row?.unitPriceRs),
    );

    if (!description) {
      return { error: `Item row ${i + 1}: description is required.` };
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return {
        error: `Item row ${i + 1}: quantity must be greater than 0.`,
      };
    }
    if (unitPriceMinor === null) {
      return {
        error: `Item row ${i + 1}: price (Rs.) must be a valid non-negative number.`,
      };
    }

    items.push({
      description,
      quantity,
      unitPrice: unitPriceMinor,
      lineTotal: Math.round(quantity * unitPriceMinor),
    });
  }

  const warrantyPeriod =
    typeof body.warrantyPeriod === 'string'
      ? body.warrantyPeriod.trim() || undefined
      : undefined;

  const rawPt =
    typeof body.paymentTerms === 'object' && body.paymentTerms !== null
      ? (body.paymentTerms as Record<string, unknown>)
      : undefined;

  const paymentTerms: IPaymentTerms | undefined = rawPt
    ? {
        instructions:
          typeof rawPt.instructions === 'string'
            ? rawPt.instructions.trim() || undefined
            : undefined,
        bankName:
          typeof rawPt.bankName === 'string'
            ? rawPt.bankName.trim() || undefined
            : undefined,
        accountHolderName:
          typeof rawPt.accountHolderName === 'string'
            ? rawPt.accountHolderName.trim() || undefined
            : undefined,
        accountNumber:
          typeof rawPt.accountNumber === 'string'
            ? rawPt.accountNumber.trim() || undefined
            : undefined,
        additionalInfo:
          typeof rawPt.additionalInfo === 'string'
            ? rawPt.additionalInfo.trim() || undefined
            : undefined,
      }
    : undefined;

  const rawStatus =
    typeof body.status === 'string' ? body.status.trim() : 'issued';
  if (!VALID_STATUSES.includes(rawStatus as InvoiceStatus)) {
    return { error: 'Invalid invoice status.' };
  }

  const notes =
    typeof body.notes === 'string' ? body.notes.trim() || undefined : undefined;

  return {
    data: {
      customerId,
      customerACUnitId,
      invoiceNumber,
      jobNumber,
      invoiceDate,
      items,
      warrantyPeriod,
      paymentTerms,
      status: rawStatus as InvoiceStatus,
      notes,
    },
  };
}

/**
 * GET /api/invoices?q=&fromDate=&toDate=&status=&page=1&limit=10
 */
invoiceRouter.get('/', async (req, res) => {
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
        { invoiceNumber: regex },
        { jobNumber: regex },
        { 'customerSnapshot.fullName': regex },
        { 'customerSnapshot.phone': regex },
      ];
    }

    if (statusRaw && VALID_STATUSES.includes(statusRaw as InvoiceStatus)) {
      filter.status = statusRaw;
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
        filter.invoiceDate = dateRange;
      }
    }

    const totalItems = await Invoice.countDocuments(filter);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));
    const safePage = Math.min(page, totalPages);

    const items = await Invoice.find(filter)
      .sort({ invoiceDate: -1, createdAt: -1 })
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
    res.status(500).json({ error: 'Unable to load invoices.' });
  }
});

/**
 * GET /api/invoices/:id
 */
invoiceRouter.get('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid invoice ID.' });
    return;
  }

  try {
    const invoice = await Invoice.findById(id).lean();
    if (!invoice) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    res.json({ invoice });
  } catch {
    res.status(500).json({ error: 'Unable to load invoice.' });
  }
});

/**
 * GET /api/invoices/:id/pdf
 */
invoiceRouter.get('/:id/pdf', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid invoice ID.' });
    return;
  }

  try {
    const invoice = await Invoice.findById(id).lean();
    if (!invoice) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }

    const pdfBuffer = await generateInvoicePdfBuffer(invoice);
    const disposition =
      req.query.inline === 'true' ? 'inline' : 'attachment';

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${invoice.invoiceNumber}.pdf"`,
    );
    res.setHeader('Content-Length', String(pdfBuffer.length));
    res.send(pdfBuffer);
  } catch {
    res.status(500).json({ error: 'Unable to generate invoice PDF.' });
  }
});

/**
 * POST /api/invoices
 */
invoiceRouter.post('/', async (req, res) => {
  const parsed = parseInvoicePayload(
    (req.body ?? {}) as Record<string, unknown>,
  );
  if (parsed.error || !parsed.data) {
    res.status(400).json({ error: parsed.error ?? 'Invalid invoice payload.' });
    return;
  }

  try {
    const customer = await Customer.findById(parsed.data.customerId).lean();
    if (!customer) {
      res.status(404).json({ error: 'Selected customer was not found.' });
      return;
    }

    if (parsed.data.customerACUnitId) {
      const unit = await CustomerACUnit.findById(
        parsed.data.customerACUnitId,
      ).lean();
      if (!unit) {
        res.status(404).json({ error: 'Selected AC unit was not found.' });
        return;
      }
      if (unit.customer.toString() !== customer._id.toString()) {
        res.status(400).json({
          error: 'Selected AC unit does not belong to the selected customer.',
        });
        return;
      }
    }

    const invoiceNumber =
      parsed.data.invoiceNumber ??
      (await generateUniqueInvoiceNumber(parsed.data.invoiceDate));

    const duplicate = await Invoice.exists({ invoiceNumber });
    if (duplicate) {
      res
        .status(409)
        .json({ error: 'An invoice with this invoice number already exists.' });
      return;
    }

    const jobNumber =
      parsed.data.jobNumber ??
      (await generateUniqueJobNumber(parsed.data.invoiceDate));

    const invoice = await Invoice.create({
      invoiceNumber,
      jobNumber,
      customer: customer._id,
      customerACUnit: parsed.data.customerACUnitId
        ? new mongoose.Types.ObjectId(parsed.data.customerACUnitId)
        : undefined,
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
      items: parsed.data.items,
      discount: 0,
      invoiceDate: parsed.data.invoiceDate,
      issuedAt: parsed.data.invoiceDate,
      warrantyPeriod: parsed.data.warrantyPeriod,
      paymentTerms: parsed.data.paymentTerms,
      status: parsed.data.status,
      notes: parsed.data.notes,
    });

    res.status(201).json({ invoice });
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 11000
    ) {
      res
        .status(409)
        .json({ error: 'An invoice with this invoice number already exists.' });
      return;
    }
    res.status(500).json({ error: 'Unable to create invoice.' });
  }
});

async function handleUpdateInvoice(
  id: string,
  body: Record<string, unknown>,
): Promise<{ status: number; payload: Record<string, unknown> }> {
  if (!mongoose.isValidObjectId(id)) {
    return { status: 400, payload: { error: 'Invalid invoice ID.' } };
  }

  const parsed = parseInvoicePayload(body);
  if (parsed.error || !parsed.data) {
    return {
      status: 400,
      payload: { error: parsed.error ?? 'Invalid invoice payload.' },
    };
  }

  const existing = await Invoice.findById(id);
  if (!existing) {
    return { status: 404, payload: { error: 'Invoice not found.' } };
  }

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

  if (parsed.data.customerACUnitId) {
    const unit = await CustomerACUnit.findById(
      parsed.data.customerACUnitId,
    ).lean();
    if (!unit) {
      return {
        status: 404,
        payload: { error: 'Selected AC unit was not found.' },
      };
    }
    if (unit.customer.toString() !== existing.customer.toString()) {
      return {
        status: 400,
        payload: {
          error: 'Selected AC unit does not belong to the selected customer.',
        },
      };
    }
    existing.customerACUnit = unit._id;
  } else {
    existing.customerACUnit = undefined;
  }

  if (
    parsed.data.invoiceNumber &&
    parsed.data.invoiceNumber !== existing.invoiceNumber
  ) {
    const dup = await Invoice.exists({
      invoiceNumber: parsed.data.invoiceNumber,
      _id: { $ne: existing._id },
    });
    if (dup) {
      return {
        status: 409,
        payload: { error: 'An invoice with this invoice number already exists.' },
      };
    }
    existing.invoiceNumber = parsed.data.invoiceNumber;
  }

  if (parsed.data.jobNumber) {
    existing.jobNumber = parsed.data.jobNumber;
  }

  existing.invoiceDate = parsed.data.invoiceDate;
  existing.issuedAt = parsed.data.invoiceDate;
  existing.items = parsed.data.items;
  existing.warrantyPeriod = parsed.data.warrantyPeriod;
  existing.paymentTerms = parsed.data.paymentTerms;
  existing.status = parsed.data.status;
  existing.notes = parsed.data.notes;

  await existing.save();
  return { status: 200, payload: { invoice: existing } };
}

invoiceRouter.patch('/:id', async (req, res) => {
  try {
    const result = await handleUpdateInvoice(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.payload);
  } catch {
    res.status(500).json({ error: 'Unable to update invoice.' });
  }
});

invoiceRouter.put('/:id', async (req, res) => {
  try {
    const result = await handleUpdateInvoice(
      req.params.id,
      (req.body ?? {}) as Record<string, unknown>,
    );
    res.status(result.status).json(result.payload);
  } catch {
    res.status(500).json({ error: 'Unable to update invoice.' });
  }
});

/**
 * DELETE /api/invoices/:id
 */
invoiceRouter.delete('/:id', async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ error: 'Invalid invoice ID.' });
    return;
  }

  try {
    const deleted = await Invoice.findByIdAndDelete(id);
    if (!deleted) {
      res.status(404).json({ error: 'Invoice not found.' });
      return;
    }
    res.json({ message: 'Invoice deleted successfully.' });
  } catch {
    res.status(500).json({ error: 'Unable to delete invoice.' });
  }
});
