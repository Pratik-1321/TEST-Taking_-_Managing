import PDFDocument from 'pdfkit';

export function generateStudentResultPdfBuffer({ test, report }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageWidth = doc.page.width - 72;
    const navy = '#0b1733';
    const gold = '#c5922e';
    const ivory = '#fbf8f1';
    const border = '#e4ded0';
    const green = '#16794c';
    const red = '#c6362c';
    const muted = '#5d6778';

    // Top Header Banner
    doc.rect(36, 36, pageWidth, 72).fill(navy);
    doc.rect(36, 106, pageWidth, 3).fill(gold);

    doc
      .fillColor('#d4a138')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(String(test.instituteHeader || 'IMS AHMEDABAD · STUDENT RESULT').toUpperCase(), 50, 48);

    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(17)
      .text(`${report.studentName} — Result Card`, 50, 62, { width: pageWidth - 28 });

    doc
      .fillColor('#d6def0')
      .font('Helvetica')
      .fontSize(9.5)
      .text(`${test.title} · ${test.subtitle || ''} · +${test.positiveMarks} / -${test.negativeMarks}`, 50, 86, {
        width: pageWidth - 28,
      });

    // Metadata box
    let y = 120;
    doc.rect(36, y, pageWidth, 26).fillAndStroke(ivory, border);
    doc
      .fillColor('#161c26')
      .font('Helvetica')
      .fontSize(8.5)
      .text(
        `Mobile: ${report.whatsapp || '—'}   |   Batch: ${report.batch || '—'}   |   Email: ${report.email || '—'}   |   Submitted: ${String(report.submittedAt || '').slice(0, 19).replace('T', ' ')}`,
        46,
        y + 8,
        { width: pageWidth - 20 }
      );

    // KPI strip
    y += 36;
    const kpis = [
      { val: `${report.score} / ${report.maxScore}`, lbl: 'SCORE' },
      { val: `#${report.rank || '-'} / ${report.totalAppeared || 1}`, lbl: 'RANK' },
      { val: `${report.accuracy}%`, lbl: 'ACCURACY' },
      { val: `${report.correct} / ${report.wrong}`, lbl: 'CORRECT / WRONG' },
      { val: `${report.skipped}`, lbl: 'SKIPPED' },
    ];
    const kpiW = pageWidth / 5;
    kpis.forEach((k, idx) => {
      const x = 36 + idx * kpiW;
      doc.rect(x, y, kpiW - 4, 42).fillAndStroke(ivory, border);
      doc.fillColor('#102147').font('Helvetica-Bold').fontSize(12).text(k.val, x + 4, y + 8, {
        width: kpiW - 12,
        align: 'center',
      });
      doc.fillColor(muted).font('Helvetica-Bold').fontSize(7).text(k.lbl, x + 4, y + 26, {
        width: kpiW - 12,
        align: 'center',
      });
    });

    y += 56;
    doc.fillColor('#102147').font('Helvetica-Bold').fontSize(11).text('Question-by-Question Answer Sheet', 36, y);
    y += 18;

    const colW = [30, 175, 135, 135, pageWidth - 475];
    const drawTableHeader = (topY) => {
      doc.rect(36, topY, pageWidth, 22).fill(navy);
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8.5);
      const headers = ['#', 'Question / Word', 'Your Answer', 'Correct Answer', 'Marks'];
      let cx = 36;
      headers.forEach((h, i) => {
        doc.text(h, cx + 4, topY + 7, { width: colW[i] - 8, align: i === 0 || i === 4 ? 'center' : 'left' });
        cx += colW[i];
      });
      return topY + 22;
    };

    y = drawTableHeader(y);

    for (const item of report.breakdown) {
      const qText = item.word ? `${item.word}\n${item.prompt}` : item.prompt;
      const selText = item.selected ? `${item.selected}. ${item.options[item.selected] || ''}` : 'Skipped';
      const corrText = `${item.correct}. ${item.options[item.correct] || ''}`;
      const marksText = item.status === 'correct' ? `+${item.marks}` : `${item.marks}`;

      doc.font('Helvetica').fontSize(8);
      const h1 = doc.heightOfString(qText, { width: colW[1] - 8 });
      const h2 = doc.heightOfString(selText, { width: colW[2] - 8 });
      const h3 = doc.heightOfString(corrText, { width: colW[3] - 8 });
      const rowH = Math.max(20, Math.max(h1, h2, h3) + 10);

      if (y + rowH > doc.page.height - 42) {
        doc.addPage();
        y = drawTableHeader(36);
      }

      const bg = item.number % 2 === 1 ? '#ffffff' : '#faf8f3';
      doc.rect(36, y, pageWidth, rowH).fill(bg);
      doc.moveTo(36, y + rowH).lineTo(36 + pageWidth, y + rowH).strokeColor('#e8e2d5').lineWidth(0.5).stroke();

      let cx = 36;
      doc.fillColor('#161c26').font('Helvetica-Bold').fontSize(8).text(String(item.number), cx + 4, y + 5, {
        width: colW[0] - 8,
        align: 'center',
      });
      cx += colW[0];

      doc.fillColor('#161c26').font('Helvetica').fontSize(8).text(qText, cx + 4, y + 5, { width: colW[1] - 8 });
      cx += colW[1];

      doc
        .fillColor(item.selected ? '#161c26' : muted)
        .font('Helvetica')
        .fontSize(8)
        .text(selText, cx + 4, y + 5, { width: colW[2] - 8 });
      cx += colW[2];

      doc.fillColor(green).font('Helvetica-Bold').fontSize(8).text(corrText, cx + 4, y + 5, { width: colW[3] - 8 });
      cx += colW[3];

      doc
        .fillColor(item.status === 'correct' ? green : item.status === 'wrong' ? red : muted)
        .font('Helvetica-Bold')
        .fontSize(8)
        .text(marksText, cx + 4, y + 5, { width: colW[4] - 8, align: 'center' });

      y += rowH;
    }

    doc.end();
  });
}
