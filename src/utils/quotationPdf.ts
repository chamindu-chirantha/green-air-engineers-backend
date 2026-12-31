import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { IQuotation } from '../models/Quotation.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const OFFICIAL_SHOP_DETAILS = {
  shopName: 'GREEN AIR ENGINEERS (PVT)LTD.',
  address: 'No.23/1A,Hikgahawatta Mawatha, Diuvlpitiya , Boralesgamuwa.',
  phone: '0766691729 / 0759643917',
  email: 'greenairengineer650@gmail.com',
  logoUrl: '/green-air-logo.jpg',
};

function resolveLogoPath(): string | null {
  const candidates = [
    path.resolve(__dirname, '../../assets/green-air-logo.jpg'),
    path.resolve(__dirname, '../../../frontend/public/green-air-logo.jpg'),
    path.resolve(process.cwd(), 'assets/green-air-logo.jpg'),
    path.resolve(process.cwd(), '../frontend/public/green-air-logo.jpg'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function getOrdinalSuffix(day: number): string {
  if (day >= 11 && day <= 13) return 'th';
  switch (day % 10) {
    case 1:
      return 'st';
    case 2:
      return 'nd';
    case 3:
      return 'rd';
    default:
      return 'th';
  }
}

export function formatReferenceQuotationDate(dateInput: Date | string): string {
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.getDate();
  const month = date.toLocaleString('en-US', { month: 'long' }).toUpperCase();
  const year = date.getFullYear();
  return `${day}${getOrdinalSuffix(day)}  ${month}  ${year}`;
}

export function formatMinorUnitsToRs(minorUnits: number): string {
  const amount = (minorUnits / 100).toFixed(2);
  const [intPart, decPart] = amount.split('.');
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${withCommas}.${decPart}`;
}

/**
 * Generates an A4 portrait PDF matching the official GREEN AIR ENGINEERS
 * quotation reference layout.
 */
export function generateQuotationPdfBuffer(
  quotation: Pick<
    IQuotation,
    | 'quotationNumber'
    | 'quotationDate'
    | 'subject'
    | 'customerSnapshot'
    | 'shopSnapshot'
    | 'items'
    | 'extraCharges'
    | 'subtotal'
    | 'extraChargesTotal'
    | 'total'
    | 'warrantyPeriod'
    | 'termsAndConditions'
  >,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 42,
      info: {
        Title: `Quotation ${quotation.quotationNumber}`,
        Author: OFFICIAL_SHOP_DETAILS.shopName,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;
    const leftMargin = 42;
    const rightMargin = 42;
    const contentWidth = pageWidth - leftMargin - rightMargin; // ~511pt

    // 1. Header: Logo (top-left) + Company Details (top-right/center)
    const logoPath = resolveLogoPath();
    if (logoPath) {
      try {
        doc.image(logoPath, leftMargin, 24, { fit: [108, 78] });
      } catch {
        // Continue PDF generation even if logo file cannot be read
      }
    }

    const headerTextX = leftMargin + 116;
    const headerTextWidth = contentWidth - 116;

    doc
      .font('Helvetica-Bold')
      .fontSize(19)
      .fillColor('#000000')
      .text(OFFICIAL_SHOP_DETAILS.shopName, headerTextX, 34, {
        width: headerTextWidth,
        align: 'center',
      });

    doc
      .font('Helvetica')
      .fontSize(10.5)
      .text(OFFICIAL_SHOP_DETAILS.address, headerTextX, 58, {
        width: headerTextWidth,
        align: 'center',
      })
      .text(`Tel : ${OFFICIAL_SHOP_DETAILS.phone}`, headerTextX, 73, {
        width: headerTextWidth,
        align: 'center',
      })
      .text(`E-Mail  ${OFFICIAL_SHOP_DETAILS.email}`, headerTextX, 88, {
        width: headerTextWidth,
        align: 'center',
      });

    // Horizontal separator line
    const lineY = 112;
    doc
      .save()
      .lineWidth(1.5)
      .strokeColor('#000000')
      .moveTo(leftMargin, lineY)
      .lineTo(pageWidth - rightMargin, lineY)
      .stroke()
      .restore();

    // 2. Quotation Date & Customer Info
    let y = lineY + 20;
    const formattedDate = formatReferenceQuotationDate(quotation.quotationDate);

    doc
      .font('Times-Roman')
      .fontSize(11.5)
      .fillColor('#000000')
      .text(formattedDate, leftMargin + 16, y);

    doc
      .font('Times-Roman')
      .fontSize(9.5)
      .fillColor('#333333')
      .text(`Quotation No: ${quotation.quotationNumber}`, leftMargin, y, {
        width: contentWidth,
        align: 'right',
      });

    y += 24;
    doc
      .font('Times-Roman')
      .fontSize(12)
      .fillColor('#000000')
      .text(`${quotation.customerSnapshot.fullName},`, leftMargin + 16, y);

    const contactParts: string[] = [];
    // if (quotation.customerSnapshot.phone) {
    //   contactParts.push(`Tel: ${quotation.customerSnapshot.phone}`);
    // }
    // if (quotation.customerSnapshot.address) {
    //   contactParts.push(quotation.customerSnapshot.address);
    // }
    // if (quotation.customerSnapshot.email) {
    //   contactParts.push(quotation.customerSnapshot.email);
    // }
    if (contactParts.length > 0) {
      y += 10;
      doc
        .font('Times-Roman')
        .fontSize(10)
        .fillColor('#222222')
        .text(contactParts.join('  |  '), leftMargin + 16, y, {
          width: contentWidth - 32,
        });
      y = doc.y + 8;
    } else {
      y += 30;
    }

    // 3. Bold Centered Subject + Intro Line
    doc
      .font('Helvetica-Bold')
      .fontSize(11.5)
      .fillColor('#000000')
      .text(quotation.subject.toUpperCase(), leftMargin, y, {
        width: contentWidth,
        align: 'center',
      });
    y = doc.y + 4;

    doc
      .font('Times-Roman')
      .fontSize(11.5)
      .text(
        'We refer to the inspection out by our technician and please find below our estimated cost.',
        leftMargin + 30,
        y,
        { width: contentWidth - 40 },
      );
    y = doc.y + 10;

    // 4. Bordered Quotation Table
    const tableX = leftMargin + 30;
    const tableWidth = contentWidth - 55; // ~456pt
    const colDescW = Math.round(tableWidth * 0.52);
    const colQtyW = Math.round(tableWidth * 0.13);
    const colRateW = Math.round(tableWidth * 0.17);
    const colTotalW = tableWidth - colDescW - colQtyW - colRateW;

    const colX = {
      desc: tableX,
      qty: tableX + colDescW,
      rate: tableX + colDescW + colQtyW,
      total: tableX + colDescW + colQtyW + colRateW,
    };

    const drawTableRow = (
      cells: {
        desc: string;
        qty?: string;
        rate?: string;
        total?: string;
      },
      options: {
        isHeader?: boolean;
        boldDesc?: boolean;
        boldTotal?: boolean;
        minHeight?: number;
      } = {},
    ) => {
      const {
        isHeader = false,
        boldDesc = false,
        boldTotal = false,
        minHeight = 26,
      } = options;

      doc.font(isHeader || boldDesc ? 'Times-Bold' : 'Times-Roman').fontSize(11);
      const descHeight = doc.heightOfString(cells.desc || ' ', {
        width: colDescW - 10,
      });
      const rowH = Math.max(minHeight, descHeight + 12);

      if (y + rowH > pageHeight - 130) {
        doc.addPage();
        y = 50;
      }

      // Draw cell borders
      doc.save().lineWidth(0.8).strokeColor('#000000');
      doc.rect(colX.desc, y, colDescW, rowH).stroke();
      doc.rect(colX.qty, y, colQtyW, rowH).stroke();
      doc.rect(colX.rate, y, colRateW, rowH).stroke();
      doc.rect(colX.total, y, colTotalW, rowH).stroke();
      doc.restore();

      const textY = y + 7;

      if (isHeader) {
        doc.font('Times-Roman').fontSize(12).fillColor('#000000');
        doc.text(cells.desc, colX.desc + 5, textY, {
          width: colDescW - 10,
          underline: true,
        });
        doc.text(cells.qty ?? '', colX.qty + 4, textY, {
          width: colQtyW - 8,
          align: 'center',
          underline: true,
        });
        doc.text(cells.rate ?? '', colX.rate + 4, textY, {
          width: colRateW - 8,
          align: 'center',
          underline: true,
        });
        doc.text(cells.total ?? '', colX.total + 4, textY, {
          width: colTotalW - 8,
          align: 'center',
          underline: true,
        });
      } else {
        doc
          .font(boldDesc ? 'Helvetica-Bold' : 'Times-Roman')
          .fontSize(10.5)
          .fillColor('#000000');
        doc.text(cells.desc, colX.desc + 5, textY, { width: colDescW - 10 });

        if (cells.qty) {
          doc.font('Times-Roman').fontSize(10.5).text(cells.qty, colX.qty + 4, textY, {
            width: colQtyW - 8,
            align: 'center',
          });
        }
        if (cells.rate) {
          doc.font('Times-Roman').fontSize(10.5).text(cells.rate, colX.rate + 4, textY, {
            width: colRateW - 8,
            align: 'right',
          });
        }
        if (cells.total) {
          doc
            .font(boldTotal ? 'Helvetica-Bold' : 'Times-Roman')
            .fontSize(10.5)
            .text(cells.total, colX.total + 4, textY, {
              width: colTotalW - 8,
              align: 'right',
            });
        }
      }

      y += rowH;
    };

    // Header row
    drawTableRow(
      {
        desc: 'Description',
        qty: 'Qty.',
        rate: 'Rate Rs.',
        total: 'Total Rs.',
      },
      { isHeader: true, minHeight: 32 },
    );

    // Item rows
    for (const item of quotation.items) {
      drawTableRow(
        {
          desc: item.description,
          qty: String(item.quantity).padStart(2, '0'),
          rate: formatMinorUnitsToRs(item.unitPrice),
          total: formatMinorUnitsToRs(item.lineTotal),
        },
        { minHeight: 25 },
      );
    }

    // Extra charges rows
    if (quotation.extraCharges && quotation.extraCharges.length > 0) {
      drawTableRow(
        { desc: 'EXTRA CHARGES' },
        { boldDesc: true, minHeight: 24 },
      );
      for (const extra of quotation.extraCharges) {
        drawTableRow(
          {
            desc: extra.description,
            total: formatMinorUnitsToRs(extra.amount),
          },
          { boldTotal: true, minHeight: 24 },
        );
      }
    }

    // Subtotal + Grand Total block (right columns bordered, matching reference bottom extension)
    const drawSummaryRow = (label: string, amountText: string, bold = false) => {
      const rowH = 22;
      if (y + rowH > pageHeight - 130) {
        doc.addPage();
        y = 50;
      }
      doc.save().lineWidth(0.8).strokeColor('#000000');
      doc.rect(colX.rate, y, colRateW, rowH).stroke();
      doc.rect(colX.total, y, colTotalW, rowH).stroke();
      doc.restore();

      doc
        .font(bold ? 'Helvetica-Bold' : 'Times-Roman')
        .fontSize(10.5)
        .fillColor('#000000')
        .text(label, colX.rate + 4, y + 6, {
          width: colRateW - 8,
          align: 'right',
        })
        .text(amountText, colX.total + 4, y + 6, {
          width: colTotalW - 8,
          align: 'right',
        });
      y += rowH;
    };

    if (quotation.extraCharges && quotation.extraCharges.length > 0) {
      drawSummaryRow('Subtotal', formatMinorUnitsToRs(quotation.subtotal));
      drawSummaryRow('Extra', formatMinorUnitsToRs(quotation.extraChargesTotal));
    }
    drawSummaryRow('Total Rs.', formatMinorUnitsToRs(quotation.total), true);

    // 5. Company Signature Area (bordered box)
    const sigBoxHeight = 70;
    if (y + sigBoxHeight + 70 > pageHeight - 36) {
      doc.addPage();
      y = 50;
    }

    doc.save().lineWidth(0.8).strokeColor('#000000');
    doc.rect(tableX, y, tableWidth, sigBoxHeight).stroke();
    doc.restore();

    doc
      .font('Times-Roman')
      .fontSize(11)
      .fillColor('#000000')
      .text('Green Air engineers', tableX + 6, y + 6)
      .text('..............................', tableX + 6, y + 40)
      .text('Manager', tableX + 6, y + 55);

    y += sigBoxHeight + 12;

    // 6. Editable Warranty Period + Terms & Condition
    if (quotation.warrantyPeriod && quotation.warrantyPeriod.trim()) {
      doc
        .font('Times-Bold')
        .fontSize(11)
        .fillColor('#000000')
        .text(`Warranty Period: `, leftMargin + 16, y, { continued: true })
        .font('Times-Roman')
        .text(quotation.warrantyPeriod.trim());
      y = doc.y + 8;
    }

    doc
      .font('Times-Bold')
      .fontSize(11)
      .fillColor('#000000')
      .text('Terms & Condition', leftMargin + 16, y);
    y = doc.y + 6;

    const termsText =
      quotation.termsAndConditions?.trim() ||
      'This Quotation valid for five days from the date of issue.';
    doc
      .font('Times-Roman')
      .fontSize(11)
      .fillColor('#000000')
      .text(termsText, leftMargin + 16, y, {
        width: contentWidth - 32,
      });

    doc.end();
  });
}
