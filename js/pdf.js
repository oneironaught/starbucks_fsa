// Pure-JS binary PDF 1.4 generator (no external dependencies, works offline)

function toWinAnsiSafe(str) {
  return String(str ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2014/g, '--')
    .replace(/\u2013/g, '-')
    .replace(/\u2212/g, '-')
    .replace(/\u00B7/g, '|')
    .replace(/\u2022/g, '*')
    .replace(/\u00B0/g, ' deg ')
    .replace(/\u2265/g, '>=')
    .replace(/\u2264/g, '<=')
    .replace(/\u2192/g, '->')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pdfEsc(str) {
  return toWinAnsiSafe(str)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapText(text, maxChars) {
  const clean = toWinAnsiSafe(text);
  if (!clean) return [''];
  const words = clean.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function hexToRgbNorm(hex) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)}`;
}

export function generateAuditPdfBlob(snap, meta, quickItems = []) {
  const PAGE_W = 612;
  const PAGE_H = 792;
  const MARGIN = 40;
  const CONTENT_W = PAGE_W - MARGIN * 2;

  const pages = [];
  let ops = [];
  let y = PAGE_H - MARGIN;

  const pushPage = () => {
    if (ops.length) pages.push(ops.join('\n'));
    ops = [];
    y = PAGE_H - MARGIN;
  };

  const ensureSpace = (needed) => {
    if (y - needed < MARGIN + 24) {
      // Footer on current page
      drawText(MARGIN, 22, 'Starbucks Food Safety Self-Assessment', 8, false, '#6B726E');
      drawText(PAGE_W - MARGIN - 45, 22, `Page ${pages.length + 1}`, 8, false, '#6B726E');
      pushPage();
    }
  };

  const drawRect = (x, rectY, w, h, fillHex, strokeHex = null) => {
    if (fillHex) {
      ops.push(`${hexToRgbNorm(fillHex)} rg`);
      ops.push(`${x.toFixed(1)} ${rectY.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
    }
    if (strokeHex) {
      ops.push(`${hexToRgbNorm(strokeHex)} RG 0.6 w`);
      ops.push(`${x.toFixed(1)} ${rectY.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`);
    }
  };

  const drawText = (x, textY, text, size = 10, bold = false, colorHex = '#1E2421') => {
    ops.push(`${hexToRgbNorm(colorHex)} rg`);
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(1)} ${textY.toFixed(1)} Td (${pdfEsc(text)}) Tj ET`);
  };

  // Header Banner
  const modeTitle = snap.mode === 'quick' ? 'Quick Self-Audit (Critical & Major)' : 'Full Assessment (All 4 Sections)';
  drawRect(MARGIN, y - 54, CONTENT_W, 54, '#1E3932');
  drawText(MARGIN + 14, y - 22, 'STARBUCKS FOOD SAFETY', 14, true, '#FFFFFF');
  drawText(MARGIN + 14, y - 38, modeTitle, 9.5, false, '#D4E9E2');
  drawText(PAGE_W - MARGIN - 115, y - 24, `Store #${snap.info.store || '--'}`, 11, true, '#FFFFFF');
  drawText(PAGE_W - MARGIN - 115, y - 38, snap.info.date || '--', 9, false, '#D4E9E2');
  y -= 62;

  // Store Info Grid (2 rows x 3 cols)
  const infoRows = [
    [
      ['STORE NUMBER', snap.info.store || '--'],
      ['STORE MANAGER', snap.info.manager || '--'],
      ['ASSESSOR', [snap.info.assessor, snap.info.role].filter(Boolean).join(' / ') || '--'],
    ],
    [
      ['DATE', snap.info.date || '--'],
      ['TIME / SHIFT', snap.info.shift || [snap.info.start, snap.info.end].filter(Boolean).join(' - ') || '--'],
      ['ASSESSED', `${snap.answered} / ${snap.total}`],
    ],
  ];
  const colW = CONTENT_W / 3;
  infoRows.forEach((row) => {
    row.forEach(([lbl, val], ci) => {
      const cx = MARGIN + ci * colW;
      drawRect(cx, y - 30, colW, 30, '#FAF9F6', '#E2DFD7');
      drawText(cx + 8, y - 11, lbl, 7, true, '#5C6661');
      drawText(cx + 8, y - 23, toWinAnsiSafe(val).slice(0, 28), 9, true, '#1E2421');
    });
    y -= 30;
  });
  y -= 10;

  // Score Box
  drawRect(MARGIN, y - 52, CONTENT_W, 52, meta.color);
  drawText(MARGIN + 16, y - 33, `${snap.score}`, 26, true, '#FFFFFF');
  drawText(MARGIN + 74, y - 22, `${meta.label}`, 13, true, '#FFFFFF');
  drawText(
    MARGIN + 74,
    y - 38,
    `Score: ${snap.score} / 100 | -${snap.deductions} pts deducted | Critical: ${snap.critCount} | Major: ${snap.majCount}${snap.mode === 'full' ? ` | Minor: ${snap.minCount}` : ''}`,
    9,
    false,
    '#FFFFFF'
  );
  y -= 64;

  // Failed Standards Section
  ensureSpace(36);
  drawRect(MARGIN, y - 20, CONTENT_W, 20, '#1E3932');
  drawText(MARGIN + 10, y - 13, `FAILED STANDARDS SUMMARY (${snap.failed.length})`, 9.5, true, '#FFFFFF');
  y -= 24;

  if (snap.failed.length === 0) {
    ensureSpace(28);
    drawRect(MARGIN, y - 24, CONTENT_W, 24, '#ECF5F1', '#00754A');
    drawText(MARGIN + 12, y - 15, 'No findings recorded -- store is in full compliance.', 9.5, true, '#1E3932');
    y -= 32;
  } else {
    for (const f of snap.failed) {
      const titleLines = wrapText(`[${f.risk}] ${f.id} - ${f.title} (-${f.pts} pts)`, 78);
      const subLines = [];
      if (f.section) subLines.push(...wrapText(`Section: ${f.section}`, 82));
      (f.findings || []).forEach((sub) => subLines.push(...wrapText(`* ${sub}`, 80)));
      if (f.notes) subLines.push(...wrapText(`Note: ${f.notes}`, 80));

      const blockH = titleLines.length * 12 + subLines.length * 10 + 10;
      ensureSpace(blockH + 4);
      drawRect(MARGIN, y - blockH, CONTENT_W, blockH, '#FFF7F6', '#F5C2C0');
      let ty = y - 13;
      for (const tl of titleLines) {
        drawText(MARGIN + 8, ty, tl, 9, true, '#C62828');
        ty -= 12;
      }
      for (const sl of subLines) {
        drawText(MARGIN + 12, ty, sl, 8.2, false, '#1E2421');
        ty -= 10;
      }
      y -= blockH + 4;
    }
    y -= 6;
  }

  // Quick Audit Checklist Summary if applicable
  if (snap.mode === 'quick' && Array.isArray(snap.quickStatuses) && quickItems.length) {
    ensureSpace(40);
    drawRect(MARGIN, y - 20, CONTENT_W, 20, '#1E3932');
    drawText(MARGIN + 10, y - 13, 'COMPLETE QUICK SELF-AUDIT CHECKLIST', 9.5, true, '#FFFFFF');
    y -= 22;

    for (let idx = 0; idx < quickItems.length; idx++) {
      const item = quickItems[idx];
      const entry = snap.quickStatuses[idx] || [];
      const res = entry[1] || '--';
      const note = entry[2] || '';
      const labelLines = wrapText(`${item.id}  ${item.label}`, 72);
      const noteLines = note ? wrapText(`Note: ${note}`, 70) : [];
      const rowH = labelLines.length * 10.5 + noteLines.length * 9.5 + 8;
      ensureSpace(rowH);
      drawRect(MARGIN, y - rowH, CONTENT_W, rowH, res === 'FAIL' ? '#FFF7F6' : '#FFFFFF', '#E2DFD7');
      let ry = y - 11;
      for (const ll of labelLines) {
        drawText(MARGIN + 8, ry, ll, 8.3, res === 'FAIL', '#1E2421');
        ry -= 10.5;
      }
      for (const nl of noteLines) {
        drawText(MARGIN + 14, ry, nl, 7.8, false, '#1E3932');
        ry -= 9.5;
      }
      const resColor = res === 'PASS' ? '#00754A' : res === 'FAIL' ? '#C62828' : '#5C6661';
      drawText(PAGE_W - MARGIN - 42, y - 11, res, 8.3, true, resColor);
      y -= rowH;
    }
    y -= 10;
  }

  // Close the Gap Plan & Sign-Off
  const gapText = snap.info.closeGap ? snap.info.closeGap : 'No corrective actions noted.';
  const gapLines = wrapText(gapText, 82);
  const gapH = gapLines.length * 11 + 22;
  ensureSpace(gapH + 38);
  drawRect(MARGIN, y - gapH, CONTENT_W, gapH, '#FAF9F6', '#E2DFD7');
  drawText(MARGIN + 10, y - 13, 'CLOSE THE GAP PLAN', 8.5, true, '#1E3932');
  let gy = y - 26;
  for (const gl of gapLines) {
    drawText(MARGIN + 10, gy, gl, 8.8, false, '#1E2421');
    gy -= 11;
  }
  y -= gapH + 6;

  drawRect(MARGIN, y - 30, CONTENT_W * 0.66, 30, '#FFFFFF', '#E2DFD7');
  drawText(MARGIN + 8, y - 11, 'MANAGER SIGN-OFF', 7, true, '#5C6661');
  drawText(MARGIN + 8, y - 23, snap.info.signName || '--', 9, true, '#1E2421');
  drawRect(MARGIN + CONTENT_W * 0.66, y - 30, CONTENT_W * 0.34, 30, '#FFFFFF', '#E2DFD7');
  drawText(MARGIN + CONTENT_W * 0.66 + 8, y - 11, 'SIGN-OFF DATE', 7, true, '#5C6661');
  drawText(MARGIN + CONTENT_W * 0.66 + 8, y - 23, snap.info.signDate || '--', 9, true, '#1E2421');

  // Footer on final page
  drawText(MARGIN, 22, 'Starbucks Food Safety Self-Assessment', 8, false, '#6B726E');
  drawText(PAGE_W - MARGIN - 45, 22, `Page ${pages.length + 1}`, 8, false, '#6B726E');
  pushPage();

  // Assemble PDF 1.4 objects
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds = [];
  const pagesPlaceholderIdx = objects.length;
  objects.push(''); // placeholder for Pages dict

  for (const streamStr of pages) {
    const contentId = addObj(`<< /Length ${streamStr.length} >>\nstream\n${streamStr}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesPlaceholderIdx + 1} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[pagesPlaceholderIdx] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesPlaceholderIdx + 1} 0 R >>`);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  return new Blob([pdf], { type: 'application/pdf' });
}

export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}
