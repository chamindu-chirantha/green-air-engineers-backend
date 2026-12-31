import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { IInvoice } from '../models/Invoice.js';
import {
  OFFICIAL_SHOP_DETAILS,
  formatMinorUnitsToRs,
} from './quotationPdf.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TABLE_GREEN_FILL = '#A9D08E';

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

export function formatInvoiceDateMmDdYyyy(dateInput: Date | string): string {
  const date = new Date(dateInput);
  if (Number.isNaN(date.getTime())) return '';
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const yyyy = date.getUTCFullYear();
  return `${mm}/${dd}/${yyyy}`;
}

export function formatInvoiceQuantity(qty: number): string {
  if (Number.isInteger(qty)) {
    return String(qty).padStart(2, '0');
  }
  return String(qty);
}

/**
 * Generates an A4 portrait PDF matching the official GREEN AIR ENGINEERS
 * reference invoice layout (logo, side-by-side info boxes, green-shaded
 * columns and Total section, warranty, payment terms, and signature footer).
 */
export function generateInvoicePdfBuffer(
  invoice: Pick<
    IInvoice,
    | 'invoiceNumber'
    | 'jobNumber'
    | 'invoiceDate'
    | 'customerSnapshot'
    | 'shopSnapshot'
    | 'items'
    | 'total'
    | 'warrantyPeriod'
    | 'paymentTerms'
  >,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const shop = {
      shopName: invoice.shopSnapshot?.shopName || OFFICIAL_SHOP_DETAILS.shopName,
      address: invoice.shopSnapshot?.address || OFFICIAL_SHOP_DETAILS.address,
      phone: invoice.shopSnapshot?.phone || OFFICIAL_SHOP_DETAILS.phone,
      email: invoice.shopSnapshot?.email || OFFICIAL_SHOP_DETAILS.email,
    };

    const doc = new PDFDocument({
      size: 'A4',
      margin: 36,
      info: {
        Title: `Invoice ${invoice.invoiceNumber}`,
        Author: shop.shopName,
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;
    const leftMargin = 36;
    const rightMargin = 36;
    const contentWidth = pageWidth - leftMargin - rightMargin; // ~523pt

    // 1. Header: Logo (top-left) + Company Details
    const logoPath = resolveLogoPath();
    if (logoPath) {
      try {
        doc.image(logoPath, leftMargin, 24, { fit: [108, 76] });
      } catch {
        // Continue PDF generation even if logo file cannot be read
      }
    }

    const headerTextX = leftMargin + 114;
    const headerTextWidth = contentWidth - 114;

    doc
      .font('Helvetica-Bold')
      .fontSize(19)
      .fillColor('#000000')
      .text(shop.shopName, headerTextX, 32, {
        width: headerTextWidth,
        align: 'center',
        lineBreak: false,
      });

    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor('#000000')
      .text(shop.address, headerTextX, 56, {
        width: headerTextWidth,
        align: 'center',
        lineBreak: false,
      })
      .text(`Tel : ${shop.phone}`, headerTextX, 70, {
        width: headerTextWidth,
        align: 'center',
        lineBreak: false,
      });

    // Centered E-Mail line (avoids PDFKit continued+center drift)
    const emailLabel = 'E-Mail : ';
    const emailValue = shop.email;
    doc.font('Helvetica').fontSize(10);
    const labelWidth = doc.widthOfString(emailLabel);
    const emailWidth = doc.widthOfString(emailValue);
    const emailLineStartX =
      headerTextX + (headerTextWidth - (labelWidth + emailWidth)) / 2;

    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor('#000000')
      .text(emailLabel, emailLineStartX, 84, { lineBreak: false });

    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor('#087DB5')
      .text(emailValue, emailLineStartX + labelWidth, 84, {
        underline: true,
        lineBreak: false,
      });

    // Horizontal separator line
    const lineY = 108;
    doc
      .save()
      .lineWidth(1.5)
      .strokeColor('#000000')
      .moveTo(leftMargin, lineY)
      .lineTo(pageWidth - rightMargin, lineY)
      .stroke()
      .restore();

    // Centered INVOICE title
    doc
      .font('Helvetica-Bold')
      .fontSize(14)
      .fillColor('#000000')
      .text('INVOICE', leftMargin, lineY + 6, {
        width: contentWidth,
        align: 'center',
        lineBreak: false,
      });

    // 2. Customer & Invoice Info (two bordered boxes side by side)
    let y = lineY + 28;
    const leftBoxW = 240;
    const rightBoxW = 220;
    const rightBoxX = pageWidth - rightMargin - rightBoxW;

    const drawInfoBox = (
      x: number,
      startY: number,
      totalW: number,
      labelW: number,
      rows: Array<{ label: string; value: string }>,
    ): number => {
      let curY = startY;
      const valW = totalW - labelW;
      for (const row of rows) {
        const displayVal = row.value?.trim() || '—';
        doc.font('Helvetica-Bold').fontSize(9.5);
        const valHeight = doc.heightOfString(displayVal, {
          width: valW - 12,
        });
        const labelHeight = doc.heightOfString(row.label, {
          width: labelW - 12,
        });
        const contentH = Math.max(valHeight, labelHeight);
        const rowH = Math.max(22, contentH + 10);

        doc.save().lineWidth(1).strokeColor('#000000');
        doc.rect(x, curY, labelW, rowH).stroke();
        doc.rect(x + labelW, curY, valW, rowH).stroke();
        doc.restore();

        const labelY = curY + (rowH - labelHeight) / 2;
        const valY = curY + (rowH - valHeight) / 2;

        doc
          .font('Helvetica-Bold')
          .fontSize(9.5)
          .fillColor('#000000')
          .text(row.label, x + 6, labelY, {
            width: labelW - 12,
            align: 'left',
          });

        doc
          .font('Helvetica-Bold')
          .fontSize(9.5)
          .fillColor('#000000')
          .text(displayVal, x + labelW + 6, valY, {
            width: valW - 12,
            align: 'left',
          });

        curY += rowH;
      }
      return curY;
    };

    const leftEndY = drawInfoBox(leftMargin, y, leftBoxW, 66, [
      { label: 'Customer :', value: invoice.customerSnapshot.fullName },
      { label: 'Address :', value: invoice.customerSnapshot.address || '—' },
      { label: 'Contact :', value: invoice.customerSnapshot.phone },
    ]);

    const rightEndY = drawInfoBox(rightBoxX, y, rightBoxW, 74, [
      { label: 'Invoice No :', value: invoice.invoiceNumber },
      { label: 'Date :', value: formatInvoiceDateMmDdYyyy(invoice.invoiceDate) },
      { label: 'Job No :', value: invoice.jobNumber },
    ]);

    y = Math.max(leftEndY, rightEndY) + 18;

    // 3. Bordered Invoice Item Table (No | Description | Price (RS) | Qty | Total (Rs))
    const colNoW = 42;
    const colPriceW = 86;
    const colQtyW = 54;
    const colTotalW = 104;
    const colDescW = contentWidth - colNoW - colPriceW - colQtyW - colTotalW;

    const colX = {
      no: leftMargin,
      desc: leftMargin + colNoW,
      price: leftMargin + colNoW + colDescW,
      qty: leftMargin + colNoW + colDescW + colPriceW,
      total: leftMargin + colNoW + colDescW + colPriceW + colQtyW,
    };

    const drawTableHeader = () => {
      const headerH = 30;
      doc.save().lineWidth(1).strokeColor('#000000');
      doc.rect(colX.no, y, colNoW, headerH).stroke();
      doc.rect(colX.desc, y, colDescW, headerH).stroke();
      doc.rect(colX.price, y, colPriceW, headerH).stroke();
      doc.rect(colX.qty, y, colQtyW, headerH).stroke();
      doc.rect(colX.total, y, colTotalW, headerH).stroke();
      doc.restore();

      doc.font('Helvetica-Bold').fontSize(10).fillColor('#000000');
      const singleLineH = doc.heightOfString('No', { width: colNoW });
      const twoLineH = doc.heightOfString('Price\n(RS)', { width: colPriceW });

      doc.text('No', colX.no, y + (headerH - singleLineH) / 2, {
        width: colNoW,
        align: 'center',
        lineBreak: false,
      });
      doc.text('Description', colX.desc + 6, y + (headerH - singleLineH) / 2, {
        width: colDescW - 12,
        align: 'center',
        lineBreak: false,
      });
      doc.text('Price\n(RS)', colX.price, y + (headerH - twoLineH) / 2, {
        width: colPriceW,
        align: 'center',
      });
      doc.text('Qty', colX.qty, y + (headerH - singleLineH) / 2, {
        width: colQtyW,
        align: 'center',
        lineBreak: false,
      });
      doc.text('Total\n(Rs)', colX.total, y + (headerH - twoLineH) / 2, {
        width: colTotalW,
        align: 'center',
      });

      y += headerH;
    };

    drawTableHeader();

    invoice.items.forEach((item, index) => {
      const descText = item.description || ' ';
      doc.font('Helvetica-Bold').fontSize(9.5);
      const descHeight = doc.heightOfString(descText, {
        width: colDescW - 12,
      });
      const singleH = doc.heightOfString('00', { width: colNoW });
      const rowH = Math.max(24, descHeight + 10);

      if (y + rowH > pageHeight - 170) {
        doc.addPage();
        y = 42;
        drawTableHeader();
      }

      // Green shaded cells for No, Price, and Total; white for Description & Qty
      doc.save().lineWidth(0.9).strokeColor('#000000');
      doc
        .rect(colX.no, y, colNoW, rowH)
        .fillAndStroke(TABLE_GREEN_FILL, '#000000');
      doc.rect(colX.desc, y, colDescW, rowH).stroke();
      doc
        .rect(colX.price, y, colPriceW, rowH)
        .fillAndStroke(TABLE_GREEN_FILL, '#000000');
      doc.rect(colX.qty, y, colQtyW, rowH).stroke();
      doc
        .rect(colX.total, y, colTotalW, rowH)
        .fillAndStroke(TABLE_GREEN_FILL, '#000000');
      doc.restore();

      const descY = y + (rowH - descHeight) / 2;
      const centerY = y + (rowH - singleH) / 2;

      doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#000000');
      doc.text(String(index + 1).padStart(2, '0'), colX.no, centerY, {
        width: colNoW,
        align: 'center',
        lineBreak: false,
      });
      doc.text(descText, colX.desc + 6, descY, {
        width: colDescW - 12,
        align: 'left',
      });
      doc.text(formatMinorUnitsToRs(item.unitPrice), colX.price + 5, centerY, {
        width: colPriceW - 10,
        align: 'right',
        lineBreak: false,
      });
      doc.text(formatInvoiceQuantity(item.quantity), colX.qty + 4, centerY, {
        width: colQtyW - 8,
        align: 'center',
        lineBreak: false,
      });
      doc.text(formatMinorUnitsToRs(item.lineTotal), colX.total + 5, centerY, {
        width: colTotalW - 10,
        align: 'right',
        lineBreak: false,
      });

      y += rowH;
    });

    // 4. Green Total Section (Price + Qty columns merged, Total column)
    const totalBoxH = 64;
    if (y + totalBoxH + 130 > pageHeight - 30) {
      doc.addPage();
      y = 42;
    }

    const totalLabelW = colPriceW + colQtyW;
    doc.save().lineWidth(1).strokeColor('#000000');
    doc
      .rect(colX.price, y, totalLabelW, totalBoxH)
      .fillAndStroke(TABLE_GREEN_FILL, '#000000');
    doc
      .rect(colX.total, y, colTotalW, totalBoxH)
      .fillAndStroke(TABLE_GREEN_FILL, '#000000');
    doc.restore();

    doc.font('Helvetica-Bold').fontSize(13);
    const totalLabelH = doc.heightOfString('Total', { width: totalLabelW - 14 });
    const totalFormatted = formatMinorUnitsToRs(invoice.total);
    doc.font('Helvetica-Bold').fontSize(11);
    const totalValH = doc.heightOfString(totalFormatted, {
      width: colTotalW - 12,
    });

    doc
      .font('Helvetica-Bold')
      .fontSize(13)
      .fillColor('#000000')
      .text('Total', colX.price + 6, y + (totalBoxH - totalLabelH) / 2, {
        width: totalLabelW - 14,
        align: 'right',
        lineBreak: false,
      });

    doc
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor('#000000')
      .text(totalFormatted, colX.total + 6, y + (totalBoxH - totalValH) / 2, {
        width: colTotalW - 12,
        align: 'right',
        underline: true,
        lineBreak: false,
      });

    y += totalBoxH + 22;

    // 5. Warranty Period (left) & Payment Terms (right)
    const warrantyX = leftMargin + 20;
    const warrantyW = 220;
    const paymentX = leftMargin + contentWidth - 190;
    const paymentW = 190;

    doc
      .font('Helvetica-Bold')
      .fontSize(11.5)
      .fillColor('#000000')
      .text('Warranty Period :', warrantyX, y, {
        width: warrantyW,
        align: 'left',
      });

    doc
      .font('Helvetica-Bold')
      .fontSize(11.5)
      .fillColor('#000000')
      .text('Payment Terms :', paymentX, y, {
        width: paymentW,
        align: 'left',
      });

    const infoBodyY = y + 18;
    const warrantyText = invoice.warrantyPeriod?.trim() || 'No Warranty';
    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor('#000000')
      .text(warrantyText, warrantyX + 12, infoBodyY, {
        width: warrantyW - 12,
        align: 'left',
      });
    const warrantyEndY = infoBodyY + doc.heightOfString(warrantyText, {
      width: warrantyW - 12,
    });

    const pt = invoice.paymentTerms;
    const paymentLines: string[] = [];
    if (pt?.bankName) paymentLines.push(pt.bankName);
    if (pt?.accountNumber) paymentLines.push(pt.accountNumber);
    if (pt?.accountHolderName) paymentLines.push(pt.accountHolderName);
    if (pt?.instructions) paymentLines.push(pt.instructions);
    if (pt?.additionalInfo) paymentLines.push(pt.additionalInfo);

    let paymentEndY = infoBodyY;
    if (paymentLines.length > 0) {
      const paymentText = paymentLines.join('\n');
      doc
        .font('Helvetica')
        .fontSize(9.5)
        .fillColor('#000000')
        .text(paymentText, paymentX + 4, infoBodyY, {
          width: paymentW - 8,
          align: 'left',
        });
      paymentEndY = infoBodyY + doc.heightOfString(paymentText, {
        width: paymentW - 8,
      });
    }

    y = Math.max(warrantyEndY, paymentEndY) + 38;

    if (y + 85 > pageHeight - 28) {
      doc.addPage();
      y = 60;
    }

    // 6. Three Signature Areas + Footer Message
    const sigWidth = 130;
    const sigPositions = [
      { x: leftMargin, label: 'Customer Signature' },
      { x: leftMargin + (contentWidth - sigWidth) / 2, label: 'Customer Name' },
      {
        x: pageWidth - rightMargin - sigWidth,
        label: 'For Green Air Engineers',
      },
    ];

    const sigLineY = y;
    doc.save().lineWidth(0.8).strokeColor('#333333');
    for (const sig of sigPositions) {
      doc
        .moveTo(sig.x, sigLineY)
        .lineTo(sig.x + sigWidth, sigLineY)
        .stroke();
    }
    doc.restore();

    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#000000');
    for (const sig of sigPositions) {
      doc.text(sig.label, sig.x, sigLineY + 5, {
        width: sigWidth,
        align: 'center',
        lineBreak: false,
      });
    }

    const footerY = sigLineY + 38;
    doc
      .font('Helvetica-Bold')
      .fontSize(12)
      .fillColor('#000000')
      .text(
        'THANK YOU FOR CHOOSING GREEN AIR ENGINEERS(PVT)LTD.',
        leftMargin,
        footerY,
        { width: contentWidth, align: 'center', lineBreak: false },
      );

    doc.end();
  });
}