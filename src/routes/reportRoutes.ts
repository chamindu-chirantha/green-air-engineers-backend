import { Router } from 'express';
import { requireOwnerAuth } from '../middleware/requireOwnerAuth.js';
import { Invoice } from '../models/Invoice.js';
import { Quotation } from '../models/Quotation.js';
import { ServiceRecord } from '../models/ServiceRecord.js';
import { parseUtcDateOnly } from '../utils/serviceDates.js';

export const reportRouter = Router();

reportRouter.use(requireOwnerAuth);

function buildDateRange(
  fromRaw: string,
  toRaw: string,
): Record<string, Date> | null {
  const range: Record<string, Date> = {};
  if (fromRaw) {
    const start = parseUtcDateOnly(fromRaw);
    if (start) range.$gte = start;
  }
  if (toRaw) {
    const end = parseUtcDateOnly(toRaw);
    if (end) {
      end.setUTCHours(23, 59, 59, 999);
      range.$lte = end;
    }
  }
  return Object.keys(range).length > 0 ? range : null;
}

/**
 * GET /api/reports/summary?fromDate=&toDate=
 */
reportRouter.get('/summary', async (req, res) => {
  try {
    const fromRaw =
      typeof req.query.fromDate === 'string' ? req.query.fromDate.trim() : '';
    const toRaw =
      typeof req.query.toDate === 'string' ? req.query.toDate.trim() : '';
    const dateRange = buildDateRange(fromRaw, toRaw);

    const serviceFilter: Record<string, unknown> = { status: 'completed' };
    if (dateRange) serviceFilter.serviceDate = dateRange;

    const invoiceBaseFilter: Record<string, unknown> = {
      status: { $ne: 'void' },
    };
    if (dateRange) invoiceBaseFilter.invoiceDate = dateRange;

    const quotationFilter: Record<string, unknown> = {};
    if (dateRange) quotationFilter.quotationDate = dateRange;

    const paidFilter: Record<string, unknown> = { status: 'paid' };
    if (dateRange) paidFilter.invoiceDate = dateRange;

    const upcomingPaymentFilter: Record<string, unknown> = {
      status: { $in: ['issued', 'draft'] },
    };
    if (dateRange) upcomingPaymentFilter.invoiceDate = dateRange;

    const [
      completedServicesCount,
      invoiceAgg,
      quotationAgg,
      paidInvoices,
      upcomingPaymentInvoices,
      monthlyInvoicesAgg,
      monthlyServicesAgg,
      serviceTypesAgg,
    ] = await Promise.all([
      ServiceRecord.countDocuments(serviceFilter),
      Invoice.aggregate<{ count: number; totalAmount: number }>([
        { $match: invoiceBaseFilter },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            totalAmount: { $sum: '$total' },
          },
        },
      ]),
      Quotation.aggregate<{ count: number; totalAmount: number }>([
        { $match: quotationFilter },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            totalAmount: { $sum: '$total' },
          },
        },
      ]),
      Invoice.find(paidFilter)
        .sort({ invoiceDate: -1, createdAt: -1 })
        .limit(100)
        .lean(),
      Invoice.find(upcomingPaymentFilter)
        .sort({ invoiceDate: -1, createdAt: -1 })
        .limit(100)
        .lean(),
      Invoice.aggregate<{ _id: string; totalAmount: number }>([
        { $match: invoiceBaseFilter },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m', date: '$invoiceDate' } },
            totalAmount: { $sum: '$total' },
          },
        },
        { $sort: { _id: 1 } },
        { $limit: 12 },
      ]),
      ServiceRecord.aggregate<{ _id: string; count: number }>([
        { $match: dateRange ? { serviceDate: dateRange } : {} },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m', date: '$serviceDate' } },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
        { $limit: 12 },
      ]),
      ServiceRecord.aggregate<{ _id: string; count: number }>([
        { $match: dateRange ? { serviceDate: dateRange } : {} },
        {
          $group: {
            _id: '$serviceType',
            count: { $sum: 1 },
          },
        },
        { $sort: { count: -1 } },
      ]),
    ]);

    const totalInvoicesCount = invoiceAgg[0]?.count ?? 0;
    const totalInvoicedAmount = invoiceAgg[0]?.totalAmount ?? 0;

    const totalQuotationsCount = quotationAgg[0]?.count ?? 0;
    const totalQuotedAmount = quotationAgg[0]?.totalAmount ?? 0;

    const paidInvoicesAmount = paidInvoices.reduce(
      (sum, inv) => sum + inv.total,
      0,
    );
    const upcomingPaymentAmount = upcomingPaymentInvoices.reduce(
      (sum, inv) => sum + inv.total,
      0,
    );

    const monthKeys = Array.from(
      new Set([
        ...monthlyInvoicesAgg.map((m) => m._id),
        ...monthlyServicesAgg.map((m) => m._id),
      ]),
    )
      .filter(Boolean)
      .sort()
      .slice(-6);

    const invByMonth = new Map(
      monthlyInvoicesAgg.map((m) => [m._id, m.totalAmount]),
    );
    const srvByMonth = new Map(
      monthlyServicesAgg.map((m) => [m._id, m.count]),
    );

    const monthlyTrend = monthKeys.map((ym) => {
      const [y, m] = ym.split('-').map(Number);
      const labelDate = new Date(Date.UTC(y, (m || 1) - 1, 1));
      const label = labelDate.toLocaleString('en-US', {
        month: 'short',
        year: '2-digit',
        timeZone: 'UTC',
      });
      return {
        month: ym,
        label,
        invoicedMinor: invByMonth.get(ym) ?? 0,
        servicesCount: srvByMonth.get(ym) ?? 0,
      };
    });

    res.json({
      summary: {
        completedServicesCount,
        totalInvoicesCount,
        totalInvoicedAmount,
        totalQuotationsCount,
        totalQuotedAmount,
        paidInvoicesCount: paidInvoices.length,
        paidInvoicesAmount,
        upcomingPaymentInvoicesCount: upcomingPaymentInvoices.length,
        upcomingPaymentAmount,
      },
      paidInvoices,
      upcomingPaymentInvoices,
      charts: {
        monthlyTrend,
        serviceTypes: serviceTypesAgg.map((entry) => ({
          type: entry._id || 'other',
          count: entry.count,
        })),
      },
    });
  } catch {
    res.status(500).json({ error: 'Unable to load reports summary.' });
  }
});
