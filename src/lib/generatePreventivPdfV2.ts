import { PDFDocument, PDFFont, PDFImage, PDFPage, rgb, RGB, popGraphicsState, pushGraphicsState, rectangle, clip, endPath } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { PreventivLang, PREVENTIV_STRINGS, PreventivStrings, PreventivReserveOverrides, applyPreventivOverrides } from "./preventivTranslations";

export interface QuoteItemV2 {
  section: string;
  service: string;
  qty: string;
  unit_price: string;
  total: string;
  discountEnabled?: boolean;
  discountType?: "percent" | "fixed";
  discountValue?: string;
}

export interface PreventivDataV2 {
  clinicName: string;
  clinicPhone?: string | null;
  patientName: string;
  operatorName: string;
  date: string;
  validUntil?: string | null;
  items: QuoteItemV2[];
  currency?: string;
  language?: PreventivLang;
  treatmentPlanLabel?: string;
  reserveOverrides?: Partial<Record<PreventivLang, PreventivReserveOverrides>>;
  depositAmount?: number;
  depositDeduct?: number;
}

function discountedTotal(it: QuoteItemV2): number {
  const base = Number(String(it.total).replace(/[^0-9.-]/g, "")) || 0;
  if (!it.discountEnabled || !it.discountValue) return base;
  const dv = Number(String(it.discountValue).replace(",", ".")) || 0;
  if (it.discountType === "fixed") return Math.max(0, base - dv);
  return Math.max(0, base - (base * dv) / 100);
}

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 42;

const NAVY = rgb(0.055, 0.165, 0.322);
const TEAL = rgb(0.102, 0.522, 0.467);
const TEAL_DARK = rgb(0.078, 0.408, 0.365);
const INK = rgb(0.1, 0.1, 0.1);
const MUTED = rgb(0.4, 0.42, 0.45);
const LINE = rgb(0.85, 0.87, 0.89);
const ICE = rgb(0.91, 0.95, 0.96);
const WHITE = rgb(1, 1, 1);
const AMBER_BORDER = rgb(0.87, 0.62, 0.18);
const AMBER_BG = rgb(1, 0.96, 0.87);
const AMBER_TEXT = rgb(0.5, 0.32, 0.04);
const GREEN_BG = rgb(0.902, 0.957, 0.918);
const GREEN = rgb(0.114, 0.478, 0.298);
const BOX_BG = rgb(0.965, 0.972, 0.984);
const BOX_BORDER = rgb(0.78, 0.84, 0.92);

const CURRENCY_SYMBOLS: Record<string, string> = { EUR: "€", GBP: "£" };

function money(v: string | number, currency: string) {
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^0-9.,-]/g, "").replace(",", "."));
  if (!isFinite(n)) return String(v);
  const symbol = CURRENCY_SYMBOLS[currency] ?? `${currency} `;
  return `${symbol} ${n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

interface FontSet { latin: PDFFont; latinBold: PDFFont; hebrew: PDFFont; hebrewBold: PDFFont }

function isHebrewCodePoint(cp: number): boolean {
  return cp >= 0x0591 && cp <= 0x05f4;
}

function splitScriptRuns(str: string): { text: string; hebrew: boolean }[] {
  if (!str) return [];
  const runs: { text: string; hebrew: boolean }[] = [];
  let cur = "";
  let curHebrew: boolean | null = null;
  for (const ch of str) {
    const heb = isHebrewCodePoint(ch.codePointAt(0) ?? 0);
    if (curHebrew === null || heb === curHebrew) { cur += ch; curHebrew = heb; }
    else { runs.push({ text: cur, hebrew: curHebrew }); cur = ch; curHebrew = heb; }
  }
  if (cur) runs.push({ text: cur, hebrew: curHebrew ?? false });
  return runs;
}

function fontFor(fonts: FontSet, hebrew: boolean, bold: boolean): PDFFont {
  if (hebrew) return bold ? fonts.hebrewBold : fonts.hebrew;
  return bold ? fonts.latinBold : fonts.latin;
}

function widthOfMixedText(str: string, fonts: FontSet, size: number, bold: boolean): number {
  let w = 0;
  for (const run of splitScriptRuns(str)) w += fontFor(fonts, run.hebrew, bold).widthOfTextAtSize(run.text, size);
  return w;
}

interface Token { text: string; bold: boolean }

function tokenize(line: string): Token[] {
  const tokens: Token[] = [];
  const parts = line.split(/(\*\*[^*]+\*\*)/g).filter(Boolean);
  for (const part of parts) {
    if (part.startsWith("**") && part.endsWith("**")) tokens.push({ text: part.slice(2, -2), bold: true });
    else tokens.push({ text: part, bold: false });
  }
  return tokens;
}

function wrapTokens(tokens: Token[], fonts: FontSet, size: number, maxW: number): Token[][] {
  const words: Token[] = [];
  for (const tok of tokens) {
    const parts = tok.text.split(/(\s+)/).filter((s) => s.length);
    for (const p of parts) words.push({ text: p, bold: tok.bold });
  }
  const lines: Token[][] = [];
  let cur: Token[] = [];
  let curW = 0;
  for (const word of words) {
    if (/^\s+$/.test(word.text) && cur.length === 0) continue;
    const w = widthOfMixedText(word.text, fonts, size, word.bold);
    if (curW + w > maxW && cur.length) {
      while (cur.length && /^\s+$/.test(cur[cur.length - 1].text)) cur.pop();
      lines.push(cur); cur = []; curW = 0;
      if (/^\s+$/.test(word.text)) continue;
    }
    cur.push(word); curW += w;
  }
  if (cur.length) { while (cur.length && /^\s+$/.test(cur[cur.length - 1].text)) cur.pop(); lines.push(cur); }
  return lines.length ? lines : [[]];
}

class Writer {
  doc!: PDFDocument;
  page!: PDFPage;
  fonts!: FontSet;
  y = PAGE_H - MARGIN;

  async init() {
    this.doc = await PDFDocument.create();
    this.doc.registerFontkit(fontkit);
    const [latinReg, latinBold, hebReg, hebBold] = await Promise.all([
      fetch("/fonts/NotoSans-Regular.ttf").then((r) => r.arrayBuffer()),
      fetch("/fonts/NotoSans-Bold.ttf").then((r) => r.arrayBuffer()),
      fetch("/fonts/NotoSansHebrew-Regular.ttf").then((r) => r.arrayBuffer()),
      fetch("/fonts/NotoSansHebrew-Bold.ttf").then((r) => r.arrayBuffer()),
    ]);
    this.fonts = {
      latin: await this.doc.embedFont(latinReg),
      latinBold: await this.doc.embedFont(latinBold),
      hebrew: await this.doc.embedFont(hebReg),
      hebrewBold: await this.doc.embedFont(hebBold),
    };
    this.newPage();
  }

  widthOfText(str: string, size: number, bold = false): number {
    return widthOfMixedText(str, this.fonts, size, bold);
  }

  newPage() {
    this.page = this.doc.addPage([PAGE_W, PAGE_H]);
    this.y = PAGE_H - MARGIN;
  }

  ensureSpace(h: number) {
    if (this.y - h < MARGIN + 40) this.newPage();
  }

  text(str: string, x: number, size: number, opts: { bold?: boolean; color?: RGB } = {}) {
    let cx = x;
    for (const run of splitScriptRuns(str)) {
      const font = fontFor(this.fonts, run.hebrew, opts.bold ?? false);
      this.page.drawText(run.text, { x: cx, y: this.y, size, font, color: opts.color ?? INK });
      cx += font.widthOfTextAtSize(run.text, size);
    }
  }

  textAt(str: string, x: number, y: number, size: number, opts: { bold?: boolean; color?: RGB } = {}) {
    let cx = x;
    for (const run of splitScriptRuns(str)) {
      const font = fontFor(this.fonts, run.hebrew, opts.bold ?? false);
      this.page.drawText(run.text, { x: cx, y, size, font, color: opts.color ?? INK });
      cx += font.widthOfTextAtSize(run.text, size);
    }
  }

  textRight(str: string, rightX: number, size: number, opts: { bold?: boolean; color?: RGB } = {}) {
    const w = widthOfMixedText(str, this.fonts, size, opts.bold ?? false);
    this.text(str, rightX - w, size, opts);
  }

  textAtRight(str: string, rightX: number, y: number, size: number, opts: { bold?: boolean; color?: RGB } = {}) {
    const w = widthOfMixedText(str, this.fonts, size, opts.bold ?? false);
    this.textAt(str, rightX - w, y, size, opts);
  }

  textCenter(str: string, centerX: number, size: number, opts: { bold?: boolean; color?: RGB } = {}) {
    const w = widthOfMixedText(str, this.fonts, size, opts.bold ?? false);
    this.text(str, centerX - w / 2, size, opts);
  }

  rect(x: number, y: number, w: number, h: number, color: RGB, border?: { color: RGB; width: number }) {
    this.page.drawRectangle({ x, y, width: w, height: h, color, borderColor: border?.color, borderWidth: border?.width });
  }

  lineH(x1: number, x2: number, y: number, color = LINE, thickness = 0.75) {
    this.page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness, color });
  }

  /** Draws an image covering exactly the given box (crops to fill, like CSS object-fit:cover). */
  drawImageCover(image: PDFImage, x: number, topY: number, w: number, h: number) {
    const scale = Math.max(w / image.width, h / image.height);
    const iw = image.width * scale;
    const ih = image.height * scale;
    const ix = x - (iw - w) / 2;
    const iy = topY - h - (ih - h) / 2;
    this.page.pushOperators(pushGraphicsState(), rectangle(x, topY - h, w, h), clip(), endPath());
    this.page.drawImage(image, { x: ix, y: iy, width: iw, height: ih });
    this.page.pushOperators(popGraphicsState());
  }

  /** Draws the whole image within the given box, uncropped (like CSS object-fit:contain), centered. */
  drawImageContain(image: PDFImage, x: number, topY: number, w: number, h: number, bg: RGB = WHITE) {
    this.rect(x, topY - h, w, h, bg);
    const scale = Math.min(w / image.width, h / image.height);
    const iw = image.width * scale;
    const ih = image.height * scale;
    const ix = x + (w - iw) / 2;
    const iy = topY - h + (h - ih) / 2;
    this.page.pushOperators(pushGraphicsState(), rectangle(x, topY - h, w, h), clip(), endPath());
    this.page.drawImage(image, { x: ix, y: iy, width: iw, height: ih });
    this.page.pushOperators(popGraphicsState());
  }

  drawTokenLine(tokens: Token[], x: number, size: number, color: RGB) {
    let cx = x;
    for (const tok of tokens) {
      for (const run of splitScriptRuns(tok.text)) {
        const font = fontFor(this.fonts, run.hebrew, tok.bold);
        this.page.drawText(run.text, { x: cx, y: this.y, size, font, color });
        cx += font.widthOfTextAtSize(run.text, size);
      }
    }
  }
}

async function embedImageFromUrl(doc: PDFDocument, url: string): Promise<PDFImage | null> {
  try {
    const bytes = await fetch(url).then((r) => r.arrayBuffer());
    if (/\.png$/i.test(url)) return await doc.embedPng(bytes);
    return await doc.embedJpg(bytes);
  } catch {
    return null;
  }
}

export async function generatePreventivPdfV2(data: PreventivDataV2): Promise<Uint8Array> {
  const w = new Writer();
  await w.init();
  const currency = data.currency ?? "EUR";
  const contentW = PAGE_W - MARGIN * 2;
  const lang = data.language ?? "en";
  const t = applyPreventivOverrides(PREVENTIV_STRINGS[lang], data.reserveOverrides?.[lang]);
  const depositAmount = data.depositAmount ?? 100;
  const depositDeduct = data.depositDeduct ?? 50;

  const [logoImg, coverPhoto, teamPhoto, doctorImg1, doctorImg2, svcImplants, svcVeneers, svcWhitening, beforeImg, afterImg] = await Promise.all([
    embedImageFromUrl(w.doc, "/preventiv-logo.png"),
    embedImageFromUrl(w.doc, "/preventiv-hero.jpg"),
    embedImageFromUrl(w.doc, "/preventiv-interior.jpg"),
    embedImageFromUrl(w.doc, "/doctor-ajla-basha.jpg"),
    embedImageFromUrl(w.doc, "/doctor-ibrisa-basha.jpg"),
    embedImageFromUrl(w.doc, "/preventiv-svc-implants.png"),
    embedImageFromUrl(w.doc, "/preventiv-svc-veneers.png"),
    embedImageFromUrl(w.doc, "/preventiv-svc-whitening.jpeg"),
    embedImageFromUrl(w.doc, "/preventiv-before1.jpg"),
    embedImageFromUrl(w.doc, "/preventiv-after1.jpg"),
  ]);

  // ══════════════════════ PAGE 1 — COVER ══════════════════════
  w.rect(0, 0, PAGE_W, PAGE_H, ICE);

  if (logoImg) {
    const lw = 140;
    const lh = (logoImg.height / logoImg.width) * lw;
    w.page.drawImage(logoImg, { x: (PAGE_W - lw) / 2, y: PAGE_H - 44 - lh, width: lw, height: lh });
  }

  const fieldsY = PAGE_H - 118;
  const fCenterLeft = PAGE_W / 2 - 110;
  const fCenterRight = PAGE_W / 2 + 110;
  w.textAt(t.patient, fCenterLeft - w.widthOfText(t.patient, 10, true) / 2, fieldsY + 24, 10, { bold: true, color: TEAL_DARK });
  w.textAt(data.patientName || "—", fCenterLeft - w.widthOfText(data.patientName || "—", 15, true) / 2, fieldsY, 15, { bold: true, color: NAVY });
  w.lineH(fCenterLeft - 85, fCenterLeft + 85, fieldsY - 10, NAVY, 1.4);

  const preparedLabel = "Prepared by";
  w.textAt(preparedLabel, fCenterRight - w.widthOfText(preparedLabel, 10, true) / 2, fieldsY + 24, 10, { bold: true, color: TEAL_DARK });
  w.textAt(data.operatorName || "—", fCenterRight - w.widthOfText(data.operatorName || "—", 15, true) / 2, fieldsY, 15, { bold: true, color: NAVY });
  w.lineH(fCenterRight - 85, fCenterRight + 85, fieldsY - 10, NAVY, 1.4);

  // circular plane-icon divider badge between the two fields
  const badgeCx = PAGE_W / 2;
  const badgeCy = fieldsY + 8;
  w.page.drawCircle({ x: badgeCx, y: badgeCy, size: 23, color: ICE });
  w.page.drawSvgPath(
    "M21 16v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V9l-8 5v2l8-2.5V19l-2.5 1.8V22l3.5-1 3.5 1v-1.2L12 19v-5.5z",
    { x: badgeCx - 11, y: badgeCy + 11, scale: 0.95, color: NAVY },
  );

  const ruleW = 60;
  const wordmarkCy = fieldsY - 90;
  w.lineH(badgeCx - ruleW / 2, badgeCx + ruleW / 2, wordmarkCy + 46, TEAL_DARK, 2);
  w.textAt(t.quote, badgeCx - w.widthOfText(t.quote, 52, true) / 2, wordmarkCy - 4, 52, { bold: true, color: NAVY });
  w.lineH(badgeCx - ruleW / 2, badgeCx + ruleW / 2, wordmarkCy - 30, TEAL_DARK, 2);
  const subLabel = "Your personalised treatment plan";
  w.textAt(subLabel, badgeCx - w.widthOfText(subLabel, 11, false) / 2, wordmarkCy - 52, 11, { color: MUTED });

  // full-width cover photo filling the rest of the page
  const photoTop = wordmarkCy - 80;
  const photoH = photoTop - 190;
  if (coverPhoto) w.drawImageCover(coverPhoto, 0, photoTop, PAGE_W, photoH);
  else w.rect(0, photoTop - photoH, PAGE_W, photoH, NAVY);

  // floating "treatment plan" card
  const planLabel = t.quote === "QUOTE" ? "TREATMENT PLAN" : "PIANO DI TRATTAMENTO";
  const cardW = 320;
  const cardH = 76;
  const cardX = (PAGE_W - cardW) / 2;
  const cardTop = photoTop - photoH + 150;
  w.rect(cardX, cardTop - cardH, cardW, cardH, WHITE, { color: LINE, width: 1 });
  w.textAt(planLabel, cardX + (cardW - w.widthOfText(planLabel, 9, true)) / 2, cardTop - 22, 9, { bold: true, color: MUTED });
  const planText = data.treatmentPlanLabel || "Personalised dental treatment";
  const planSize = w.widthOfText(planText, 14, true) > cardW - 30 ? 11.5 : 14;
  w.textAt(planText, cardX + (cardW - w.widthOfText(planText, planSize, true)) / 2, cardTop - 50, planSize, { bold: true, color: NAVY });

  // footer row
  w.lineH(MARGIN, MARGIN + 40, 110, NAVY, 2);
  w.textAt((data.clinicName || "AURAVITA CLINIC").toUpperCase(), MARGIN, 88, 11, { bold: true, color: NAVY });
  w.textAt("Tirana, Albania", MARGIN, 72, 10, { color: MUTED });
  const quoteNoStr = `Quote no. Q-${new Date().getFullYear()}`;
  w.textAtRight(quoteNoStr, PAGE_W - MARGIN, 92, 9, { color: MUTED });
  const metaStr = `Issued ${data.date}${data.validUntil ? ` · Valid until ${data.validUntil}` : ""}`;
  w.textAtRight(metaStr, PAGE_W - MARGIN, 78, 9, { color: MUTED });

  // ══════════════════════ PAGE 2 — PRICING ══════════════════════
  w.newPage();
  w.rect(0, PAGE_H - 70, PAGE_W, 70, ICE);
  if (logoImg) {
    const lw = 92;
    const lh = (logoImg.height / logoImg.width) * lw;
    w.page.drawImage(logoImg, { x: MARGIN, y: PAGE_H - 35 - lh / 2, width: lw, height: lh });
  }
  w.textAtRight(t.quote, PAGE_W - MARGIN, PAGE_H - 46, 22, { bold: true, color: NAVY });

  const stripTop = PAGE_H - 70;
  const stripH = 56;
  w.rect(0, stripTop - stripH, PAGE_W, stripH, NAVY);
  const col1X = MARGIN;
  const col2X = PAGE_W / 2 - 60;
  const col3X = PAGE_W - MARGIN - 140;
  w.textAt(t.patient, col1X, stripTop - 20, 9, { bold: true, color: rgb(0.75, 0.82, 0.92) });
  w.textAt(data.patientName || "—", col1X, stripTop - 38, 13, { bold: true, color: WHITE });
  w.textAt(t.date, col2X, stripTop - 20, 9, { bold: true, color: rgb(0.75, 0.82, 0.92) });
  w.textAt(data.date, col2X, stripTop - 38, 13, { bold: true, color: WHITE });
  if (data.clinicPhone) {
    w.textAt("CONTACT", col3X, stripTop - 20, 9, { bold: true, color: rgb(0.75, 0.82, 0.92) });
    w.textAt(data.clinicPhone, col3X, stripTop - 38, 13, { bold: true, color: WHITE });
  }

  w.y = stripTop - stripH - 30;

  const hasDiscounts = data.items.some((it) => it.discountEnabled && it.discountValue);
  const ROW_FONT = 12.5;
  const HEADER_FONT = 10.5;
  const COL_PAD = 10;
  const MIN_SERVICE_W = 150;

  let qtyW = Math.max(40, w.widthOfText(t.qty, HEADER_FONT, true) + COL_PAD);
  let priceW = Math.max(75, w.widthOfText(t.price, HEADER_FONT, true) + COL_PAD);
  let discountW = hasDiscounts ? Math.max(70, w.widthOfText(t.discount, HEADER_FONT, true) + COL_PAD) : 0;
  let totalW = Math.max(85, w.widthOfText(t.total, HEADER_FONT, true) + COL_PAD);

  const TABLE_RIGHT_PAD = 6;
  const colService = MARGIN;
  const colTotalRight = MARGIN + contentW - TABLE_RIGHT_PAD;
  const numericColsW = qtyW + priceW + discountW + totalW;
  const availableForCols = contentW - TABLE_RIGHT_PAD - MIN_SERVICE_W - 8;
  if (numericColsW > availableForCols && availableForCols > 0) {
    const scale = availableForCols / numericColsW;
    qtyW *= scale; priceW *= scale; discountW *= scale; totalW *= scale;
  }
  const colDiscountRight = colTotalRight - totalW;
  const colUnitRight = hasDiscounts ? colDiscountRight - discountW : colTotalRight - totalW;
  const colQtyRight = colUnitRight - priceW;

  const sections: { name: string; items: QuoteItemV2[] }[] = [];
  for (const it of data.items) {
    const key = it.section || t.defaultSectionName;
    let sec = sections.find((s) => s.name === key);
    if (!sec) { sec = { name: key, items: [] }; sections.push(sec); }
    sec.items.push(it);
  }

  w.text(sections[0]?.name || t.defaultSectionName, MARGIN, 13, { bold: true, color: NAVY });
  w.y -= 18;
  w.lineH(MARGIN, PAGE_W - MARGIN, w.y, TEAL, 1.4);
  w.y -= 18;
  w.text(t.service, colService, HEADER_FONT, { bold: true, color: TEAL_DARK });
  w.textRight(t.qty, colQtyRight, HEADER_FONT, { bold: true, color: TEAL_DARK });
  w.textRight(t.price, colUnitRight, HEADER_FONT, { bold: true, color: TEAL_DARK });
  if (hasDiscounts) w.textRight(t.discount, colDiscountRight, HEADER_FONT, { bold: true, color: TEAL_DARK });
  w.textRight(t.total, colTotalRight, HEADER_FONT, { bold: true, color: TEAL_DARK });
  w.y -= 10;
  w.lineH(MARGIN, PAGE_W - MARGIN, w.y, LINE, 0.75);
  w.y -= 20;

  let grandTotal = 0;
  for (const sec of sections) {
    for (const it of sec.items) {
      w.ensureSpace(34);
      const rowTotal = discountedTotal(it);
      const discLabel = !it.discountEnabled || !it.discountValue ? "" :
        it.discountType === "fixed" ? `-${money(it.discountValue, currency)}` : `-${it.discountValue}%`;
      w.text(it.service, colService, ROW_FONT, { bold: true });
      w.textRight(it.qty || "1", colQtyRight, ROW_FONT);
      w.textRight(money(it.unit_price, currency), colUnitRight, ROW_FONT);
      if (discLabel) w.textRight(discLabel, colDiscountRight, ROW_FONT, { color: TEAL_DARK });
      w.textRight(money(rowTotal, currency), colTotalRight, ROW_FONT, { bold: true });
      grandTotal += rowTotal;
      w.y -= 14;
      w.lineH(MARGIN, PAGE_W - MARGIN, w.y, LINE, 0.5);
      w.y -= 20;
    }
  }

  w.y -= 4;
  const totalLabelW = w.widthOfText(t.total, 16, true);
  w.text(t.total, colTotalRight - totalLabelW - 110, 16, { bold: true, color: NAVY });
  w.textRight(money(grandTotal, currency), colTotalRight, 20, { bold: true, color: NAVY });
  w.y -= 36;

  // ── Reserve your treatment / deposit box ──
  drawReservePromo(w, t, currency, contentW, depositAmount, depositDeduct);

  w.y -= 18;
  const splitH = 56;
  w.ensureSpace(splitH + 70);
  const splitY = w.y;
  const splitGap = 12;
  const splitW = (contentW - splitGap) / 2;
  w.rect(MARGIN, splitY - splitH, splitW, splitH, ICE);
  w.rect(MARGIN + splitW + splitGap, splitY - splitH, splitW, splitH, ICE);
  const firstDue = Math.max(0, grandTotal - depositDeduct) * 0.7;
  const secondDue = Math.max(0, grandTotal - depositDeduct - firstDue);
  w.textAt("First treatment — payment due", MARGIN + 14, splitY - 20, 9.5, { color: MUTED });
  w.textAt(money(firstDue, currency), MARGIN + 14, splitY - 38, 14, { bold: true, color: TEAL_DARK });
  w.textAt("Second treatment — payment due", MARGIN + splitW + splitGap + 14, splitY - 20, 9.5, { color: MUTED });
  w.textAt(money(secondDue, currency), MARGIN + splitW + splitGap + 14, splitY - 38, 14, { bold: true, color: NAVY });
  w.y = splitY - splitH - 24;

  w.lineH(MARGIN, PAGE_W - MARGIN, 60, LINE, 0.75);
  w.textAt(`Quote no. Q-${new Date().getFullYear()}`, MARGIN, 44, 9, { color: MUTED });
  const validStr = "This quote is valid for 30 days. Contact us today to secure your appointment.";
  w.textAtRight(validStr, PAGE_W - MARGIN, 44, 9, { color: MUTED });

  // ══════════════════════ PAGE 3 — TEAM & GUARANTEE ══════════════════════
  w.newPage();
  const headH3 = 110;
  w.rect(0, PAGE_H - headH3, PAGE_W, headH3, NAVY);
  w.lineH(MARGIN, MARGIN + 28, PAGE_H - 34, TEAL, 2);
  w.textAt((data.clinicName || "AURAVITA CLINIC").toUpperCase(), MARGIN, PAGE_H - 48, 10, { bold: true, color: TEAL });
  w.textAt("Our team", MARGIN, PAGE_H - 78, 26, { bold: true, color: WHITE });
  w.textAt("Professionals and specialists by your side.", MARGIN, PAGE_H - 98, 11, { color: rgb(0.8, 0.86, 0.93) });

  const photoTop3 = PAGE_H - headH3;
  const photoH3 = 190;
  if (teamPhoto) w.drawImageCover(teamPhoto, 0, photoTop3, PAGE_W, photoH3);
  w.y = photoTop3 - photoH3 - 24;

  w.lineH(MARGIN, MARGIN + 24, w.y, TEAL, 2);
  w.y -= 15;
  w.text("OUR DOCTORS", MARGIN, 10, { bold: true, color: TEAL_DARK });
  w.y -= 20;
  w.text("The professionals who take care of you", MARGIN, 17, { bold: true, color: NAVY });
  w.y -= 20;
  const introLines = wrapPlain("Experienced, internationally trained dentists focused on safe and natural-looking results.", w.fonts, 10, contentW);
  for (const line of introLines) { w.text(line, MARGIN, 10, { color: MUTED }); w.y -= 14; }
  w.y -= 10;

  const DOCTORS = [
    { name: "Ajla Basha", role: "Dentist", photo: doctorImg1 },
    { name: "Ibrisa Basha", role: "Dentist", photo: doctorImg2 },
  ];
  const docGap = 20;
  const docColW = (contentW - docGap) / 2;
  const docPhotoH = 170;
  const docPhotoW = docPhotoH * 0.78;
  const docCardTop = w.y;
  for (let i = 0; i < DOCTORS.length; i++) {
    const colX = MARGIN + i * (docColW + docGap);
    const dx = colX + (docColW - docPhotoW) / 2;
    w.rect(dx, docCardTop - docPhotoH, docPhotoW, docPhotoH, WHITE, { color: LINE, width: 1 });
    if (DOCTORS[i].photo) w.drawImageCover(DOCTORS[i].photo!, dx + 1, docCardTop - 1, docPhotoW - 2, docPhotoH - 2);
    w.textAt(DOCTORS[i].name, colX + docColW / 2 - w.widthOfText(DOCTORS[i].name, 13, true) / 2, docCardTop - docPhotoH - 18, 13, { bold: true, color: NAVY });
    w.textAt(DOCTORS[i].role, colX + docColW / 2 - w.widthOfText(DOCTORS[i].role, 10, false) / 2, docCardTop - docPhotoH - 34, 10, { color: TEAL_DARK });
  }
  w.y = docCardTop - docPhotoH - 44;

  w.lineH(MARGIN, PAGE_W - MARGIN, w.y, LINE, 0.75);
  w.y -= 20;

  const GUARANTEE_ITEMS = [
    { title: "Guarantee", body: "Every treatment carries a 5-year guarantee, covering a replacement procedure in full, at the clinic's expense." },
    { title: "Safety & hygiene", body: "We follow international clinical protocols and ISO 9001 hygiene standards throughout your treatment." },
    { title: "Your stay", body: "Airport transfers are included, and an English-speaking companion is available throughout your time in Tirana." },
    { title: "Payment", body: "We accept cash, card payment and bank transfer. Please inform your bank in advance if paying by international transfer." },
  ];
  const gGap = 24;
  const gColW = (contentW - gGap) / 2;
  const gTop = w.y;
  let gLeftY = gTop;
  let gRightY = gTop;
  GUARANTEE_ITEMS.forEach((item, i) => {
    const isLeft = i % 2 === 0;
    const gx = isLeft ? MARGIN : MARGIN + gColW + gGap;
    let y = isLeft ? gLeftY : gRightY;
    w.y = y;
    w.lineH(gx, gx + 18, w.y, NAVY, 2);
    w.y -= 14;
    w.text(item.title, gx, 12, { bold: true, color: NAVY });
    w.y -= 18;
    const lines = wrapPlain(item.body, w.fonts, 9.5, gColW);
    for (const line of lines) { w.text(line, gx, 9.5, { color: MUTED }); w.y -= 14; }
    y = w.y - 16;
    if (isLeft) gLeftY = y; else gRightY = y;
  });
  w.y = Math.min(gLeftY, gRightY);

  w.rect(0, 0, PAGE_W, 40, NAVY);
  w.textAt(`${(data.clinicName || "AURAVITA CLINIC").toUpperCase()}  |  Tirana, Albania`, MARGIN, 16, 9, { bold: true, color: WHITE });
  w.textAtRight("auravitaclinic.al", PAGE_W - MARGIN, 16, 9, { color: rgb(0.7, 0.85, 0.82) });

  // ══════════════════════ PAGE 4 — SERVICES & RESULTS ══════════════════════
  w.newPage();
  const headH4 = 110;
  w.rect(0, PAGE_H - headH4, PAGE_W, headH4, NAVY);
  w.lineH(MARGIN, MARGIN + 28, PAGE_H - 34, TEAL, 2);
  w.textAt((data.clinicName || "AURAVITA CLINIC").toUpperCase(), MARGIN, PAGE_H - 48, 10, { bold: true, color: TEAL });
  w.textAt("Our services", MARGIN, PAGE_H - 78, 26, { bold: true, color: WHITE });
  w.textAt("Complete solutions for every dental need.", MARGIN, PAGE_H - 98, 11, { color: rgb(0.8, 0.86, 0.93) });

  w.y = PAGE_H - headH4 - 24;

  // photo collage: one big implant photo on the left, veneers + whitening stacked on the right
  const collageTop = w.y;
  const collageH = 160;
  const collageGap = 10;
  const collageLeftW = (contentW - collageGap) * 0.55;
  const collageRightW = contentW - collageGap - collageLeftW;
  const collageHalfH = (collageH - collageGap) / 2;
  if (svcImplants) w.drawImageCover(svcImplants, MARGIN, collageTop, collageLeftW, collageH);
  if (svcVeneers) w.drawImageCover(svcVeneers, MARGIN + collageLeftW + collageGap, collageTop, collageRightW, collageHalfH);
  if (svcWhitening) w.drawImageCover(svcWhitening, MARGIN + collageLeftW + collageGap, collageTop - collageHalfH - collageGap, collageRightW, collageHalfH);
  w.y = collageTop - collageH - 20;

  const SERVICES = [
    { name: "All-on-6 implants", price: "From " + money(4800, currency) },
    { name: "Dental crowns", price: "From " + money(120, currency) },
    { name: "All-on-4 implants", price: "From " + money(3500, currency) },
    { name: "Teeth whitening", price: money(150, currency) + " – " + money(300, currency) },
    { name: "Dental veneers", price: "From " + money(200, currency) },
    { name: "Smile makeover", price: "Custom plan" },
  ];

  const svcGap = 18;
  const svcColW = (contentW - svcGap) / 2;
  const svcRowH = 40;
  const svcTop = w.y;
  for (let i = 0; i < SERVICES.length; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const sx = MARGIN + col * (svcColW + svcGap);
    const sy = svcTop - row * (svcRowH + 8);
    w.rect(sx, sy - svcRowH, svcColW, svcRowH, WHITE, { color: LINE, width: 1 });
    w.textAt(SERVICES[i].name, sx + 14, sy - 17, 11, { bold: true, color: NAVY });
    w.textAt(SERVICES[i].price, sx + 14, sy - 31, 9.5, { color: TEAL_DARK, bold: true });
  }
  w.y = svcTop - 3 * (svcRowH + 8) - 10;

  w.lineH(MARGIN, PAGE_W - MARGIN, w.y, LINE, 0.75);
  w.y -= 18;
  w.text("OUR RESULTS", MARGIN, 10, { bold: true, color: TEAL_DARK });
  w.y -= 20;
  w.text("Visible, natural transformations", MARGIN, 16, { bold: true, color: NAVY });
  w.y -= 20;

  const baTop = w.y;
  const baH = 190;
  const baHalfW = (contentW - 2) / 2;
  if (beforeImg) {
    w.drawImageContain(beforeImg, MARGIN, baTop, baHalfW, baH, ICE);
    const beforeTag = "BEFORE";
    w.rect(MARGIN + 8, baTop - baH + 8, w.widthOfText(beforeTag, 9, true) + 16, 20, NAVY);
    w.textAt(beforeTag, MARGIN + 16, baTop - baH + 14, 9, { bold: true, color: WHITE });
  } else {
    w.rect(MARGIN, baTop - baH, baHalfW, baH, ICE);
  }
  if (afterImg) {
    w.drawImageContain(afterImg, MARGIN + baHalfW + 2, baTop, baHalfW, baH, ICE);
    const afterTag = "AFTER";
    const afterTagW = w.widthOfText(afterTag, 9, true) + 16;
    w.rect(MARGIN + contentW - afterTagW - 8, baTop - baH + 8, afterTagW, 20, TEAL_DARK);
    w.textAt(afterTag, MARGIN + contentW - afterTagW, baTop - baH + 14, 9, { bold: true, color: WHITE });
  } else {
    w.rect(MARGIN + baHalfW + 2, baTop - baH, baHalfW, baH, ICE);
  }
  w.y = Math.max(baTop - baH - 24, 100);

  w.lineH(MARGIN, PAGE_W - MARGIN, w.y, LINE, 0.75);
  w.y -= 20;
  const closingLine = "\u201cEvery smile starts with a personalised treatment plan and close attention to detail.\u201d";
  const closingSize = w.widthOfText(closingLine, 14, true) > contentW ? 12 : 14;
  w.text(closingLine, MARGIN, closingSize, { bold: true, color: NAVY });

  w.rect(0, 0, PAGE_W, 40, NAVY);
  w.textAt(`${(data.clinicName || "AURAVITA CLINIC").toUpperCase()}  |  Tirana, Albania`, MARGIN, 16, 9, { bold: true, color: WHITE });
  w.textAtRight("auravitaclinic.al", PAGE_W - MARGIN, 16, 9, { color: rgb(0.7, 0.85, 0.82) });

  return w.doc.save();
}

function wrapPlain(text: string, fonts: FontSet, size: number, maxW: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (widthOfMixedText(candidate, fonts, size, false) <= maxW) cur = candidate;
    else { if (cur) lines.push(cur); cur = word; }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawReservePromo(w: Writer, t: PreventivStrings, currency: string, contentW: number, depositAmount: number, depositDeduct: number) {
  const PAD = 16;
  const COL_GAP = 18;
  const RIGHT_W = 160;
  const leftW = contentW - PAD * 2 - COL_GAP - RIGHT_W;

  const BODY_SIZE = 10.5;
  const LEAD = 15;
  const AMBER_SIZE = 9.5;
  const AMBER_LEAD = 13;

  const bullets = t.depositBullets.map((b) => b.replace("{amount}", money(depositDeduct, currency)));
  const bulletWrapped = bullets.map((b) => wrapTokens(tokenize(b), w.fonts, BODY_SIZE, leftW - 14));
  const amberLines = wrapTokens(tokenize(`**${t.limitedTimeLabel}** ${t.limitedTimeText}`), w.fonts, AMBER_SIZE, contentW - PAD * 2 - 20);

  const headerH = 14 + 14 + 14;
  const leftColH = 20 + bulletWrapped.reduce((sum, lines) => sum + lines.length * LEAD + 4, 0);
  const rightColH = 16 + 24 + 16 + t.paymentMethods.length * 13 + 8;
  const bodyH = Math.max(leftColH, rightColH);
  const amberBoxH = 16 + amberLines.length * AMBER_LEAD;
  const totalH = PAD + headerH + bodyH + 14 + amberBoxH + PAD;

  w.ensureSpace(totalH + 10);
  const boxTop = w.y;
  const boxX = MARGIN;

  w.rect(boxX, boxTop - totalH, contentW, totalH, BOX_BG, { color: BOX_BORDER, width: 1 });

  w.textAt(t.reserveTitle, boxX + contentW / 2 - w.widthOfText(t.reserveTitle, 14, true) / 2, boxTop - PAD - 14, 14, { bold: true, color: NAVY });
  w.textAt(t.reserveSubtitle, boxX + contentW / 2 - w.widthOfText(t.reserveSubtitle, 10, false) / 2, boxTop - PAD - 30, 10, { color: MUTED });
  w.lineH(boxX + PAD, boxX + contentW - PAD, boxTop - PAD - 40, LINE, 0.75);

  const colTop = boxTop - PAD - 40 - 18;
  const leftX = boxX + PAD;
  w.y = colTop;
  w.text(t.depositIntro, leftX, BODY_SIZE, { bold: true, color: INK });
  w.y -= 18;
  for (const lines of bulletWrapped) {
    lines.forEach((line, i) => {
      if (i === 0) {
        w.page.drawSvgPath("M1 5l3 3 6-7", {
          x: leftX, y: w.y + BODY_SIZE * 0.78, scale: 0.85,
          borderColor: TEAL_DARK, borderWidth: 1.6,
        });
      }
      w.drawTokenLine(line, leftX + 13, BODY_SIZE, INK);
      w.y -= LEAD;
    });
    w.y -= 4;
  }

  const rightX = leftX + leftW + COL_GAP;
  const rightTop = colTop;
  w.rect(rightX, rightTop - rightColH, RIGHT_W, rightColH, NAVY);
  const labelStr = (t.depositAmountLabel || "Deposit amount").toUpperCase();
  w.textAt(labelStr, rightX + (RIGHT_W - w.widthOfText(labelStr, 9, true)) / 2, rightTop - 18, 9, { bold: true, color: rgb(0.7, 0.85, 0.82) });
  const amountStr = money(depositAmount, currency);
  w.textAt(amountStr, rightX + (RIGHT_W - w.widthOfText(amountStr, 20, true)) / 2, rightTop - 42, 20, { bold: true, color: TEAL });
  let py = rightTop - 58;
  const methodsStr = t.paymentMethods.join(" · ");
  const methodLines = wrapPlain(methodsStr, w.fonts, 8.5, RIGHT_W - 16);
  for (const line of methodLines) {
    w.textAt(line, rightX + (RIGHT_W - w.widthOfText(line, 8.5)) / 2, py, 8.5, { color: rgb(0.85, 0.9, 0.95) });
    py -= 12;
  }

  const amberTop = colTop - bodyH - 14;
  w.rect(leftX, amberTop - amberBoxH, contentW - PAD * 2, amberBoxH, AMBER_BG, { color: AMBER_BORDER, width: 1 });
  w.y = amberTop - 13;
  for (const line of amberLines) {
    w.drawTokenLine(line, leftX + 10, AMBER_SIZE, AMBER_TEXT);
    w.y -= AMBER_LEAD;
  }

  w.y = boxTop - totalH - 10;
}
