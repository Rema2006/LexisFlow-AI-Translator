import path from 'node:path';
import mammoth from 'mammoth';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  extractTextFromImage,
  extractTextFromScannedPdf,
} from './translator.ts';

export type SupportedFileKind = 'image' | 'pdf' | 'docx' | 'txt';

export interface ParsedFileResult {
  kind: SupportedFileKind;
  hasReadableText: boolean;
  extractedText: string;
  unreadableNotice?: string;
  detectedLanguage?: string;
  pageCount?: number;
  usedOcr?: boolean;
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const IMAGE_MIMES = new Set(['image/png', 'image/x-png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/webp']);

export function detectSupportedFileKind(
  originalName: string,
  mimeType: string
): SupportedFileKind | null {
  const ext = path.extname(originalName).toLowerCase();
  const mime = mimeType.toLowerCase();

  if (IMAGE_EXTENSIONS.has(ext) || IMAGE_MIMES.has(mime)) {
    return 'image';
  }
  if (ext === '.pdf' || mime === 'application/pdf') {
    return 'pdf';
  }
  if (
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return 'docx';
  }
  if (ext === '.txt' || mime === 'text/plain') {
    return 'txt';
  }
  return null;
}

function detectImageMimeFromBytes(buffer: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (buffer.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

function resolveImageMime(buffer: Buffer, originalName: string, mimeType: string): string {
  const byteMime = detectImageMimeFromBytes(buffer);
  if (byteMime) {
    return byteMime;
  }

  // If magic bytes didn't match PNG/JPEG/WEBP, check if it's an empty/corrupt/unsupported file
  if (buffer.length === 0) {
    throw new Error('The uploaded image file is empty (0 bytes).');
  }

  const headerAscii = buffer.subarray(0, 12).toString('ascii');
  if (headerAscii.startsWith('GIF8')) {
    throw new Error('GIF images are not supported. Please convert to PNG, JPG, JPEG, or WEBP.');
  }
  if (headerAscii.includes('ftyp')) {
    throw new Error('HEIC/AVIF images are not directly supported. Please upload PNG, JPG, JPEG, or WEBP.');
  }
  if (headerAscii.trimStart().startsWith('<svg') || headerAscii.trimStart().startsWith('<?xml')) {
    throw new Error('SVG vector files are not supported. Please export as PNG, JPG, JPEG, or WEBP.');
  }

  throw new Error(
    'This file does not appear to be a valid PNG, JPG, JPEG, or WEBP image. Please verify the file and try again.'
  );
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function convertMammothHtmlToStructuredText(html: string): string {
  let text = html;

  // Preserve ordered lists with numbering
  text = text.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_, inner: string) => {
    let idx = 1;
    return (
      '\n' +
      inner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (__, liContent: string) => {
        const prefix = `${idx++}. `;
        return `${prefix}${liContent.trim()}\n`;
      }) +
      '\n'
    );
  });

  // Preserve unordered lists with bullet markers
  text = text.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_, inner: string) => {
    return (
      '\n' +
      inner.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (__, liContent: string) => {
        return `- ${liContent.trim()}\n`;
      }) +
      '\n'
    );
  });

  // Headings get clear separation
  text = text.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, _lvl: string, content: string) => {
    return `\n\n${content.trim()}\n\n`;
  });

  // Table rows and cells
  text = text.replace(/<\/t[dh]>\s*<t[dh][^>]*>/gi, ' | ');
  text = text.replace(/<\/tr>/gi, '\n');

  // Paragraphs and line breaks
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/p>/gi, '\n\n');
  text = text.replace(/<\/div>/gi, '\n');

  // Strip remaining HTML tags safely
  text = text.replace(/<[^>]+>/g, '');
  text = decodeHtmlEntities(text);

  // Clean excessive blank lines while preserving paragraph structure
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function parseDocxBuffer(buffer: Buffer): Promise<ParsedFileResult> {
  const htmlResult = await mammoth.convertToHtml({ buffer });
  let structured = convertMammothHtmlToStructuredText(htmlResult.value || '');

  if (!structured) {
    const rawResult = await mammoth.extractRawText({ buffer });
    structured = (rawResult.value || '').replace(/\r\n/g, '\n').trim();
  }

  return {
    kind: 'docx',
    hasReadableText: structured.length > 0,
    extractedText: structured,
  };
}

async function parsePdfBuffer(buffer: Buffer): Promise<ParsedFileResult> {
  const uint8 = new Uint8Array(buffer);
  const loadingTask = pdfjsLib.getDocument({
    data: uint8,
    verbosity: 0,
    useWorkerFetch: false,
    disableFontFace: true,
  });

  const pdfDoc = await loadingTask.promise;
  const numPages = pdfDoc.numPages;
  const pageTexts: string[] = [];

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const content = await page.getTextContent();

    const lines: string[] = [];
    let currentLine = '';
    let lastY: number | null = null;
    let lastXEnd: number | null = null;

    for (const rawItem of content.items) {
      if (!('str' in rawItem)) continue;
      const str = rawItem.str;
      const transform = rawItem.transform as number[] | undefined;
      const x = transform ? transform[4] : 0;
      const y = transform ? transform[5] : 0;
      const width = typeof rawItem.width === 'number' ? rawItem.width : 0;

      if (lastY !== null && Math.abs(y - lastY) > 4) {
        if (currentLine.trim()) {
          lines.push(currentLine.trimEnd());
        }
        // Larger vertical gap suggests a paragraph break
        if (Math.abs(y - lastY) > 16) {
          lines.push('');
        }
        currentLine = str;
      } else {
        if (currentLine.length > 0 && lastXEnd !== null && x - lastXEnd > 2 && !currentLine.endsWith(' ') && !str.startsWith(' ')) {
          currentLine += ' ';
        }
        currentLine += str;
      }

      if (rawItem.hasEOL) {
        if (currentLine.trim()) {
          lines.push(currentLine.trimEnd());
        }
        currentLine = '';
        lastY = null;
        lastXEnd = null;
      } else {
        lastY = y;
        lastXEnd = x + width;
      }
    }

    if (currentLine.trim()) {
      lines.push(currentLine.trimEnd());
    }

    const cleanedPage = lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (cleanedPage) {
      pageTexts.push(numPages > 1 ? `--- Page ${pageNum} ---\n\n${cleanedPage}` : cleanedPage);
    }
  }

  const combinedText = pageTexts.join('\n\n').trim();
  const meaningfulChars = combinedText.replace(/---\s*Page\s*\d+\s*---/g, '').trim().length;

  // Fallback to Gemini Vision OCR for scanned / image-only PDFs
  if (meaningfulChars < 20 && numPages > 0) {
    const ocrResult = await extractTextFromScannedPdf(buffer);
    return {
      kind: 'pdf',
      hasReadableText: ocrResult.hasReadableText,
      extractedText: ocrResult.extractedText,
      detectedLanguage: ocrResult.detectedLanguage,
      pageCount: numPages,
      usedOcr: true,
    };
  }

  return {
    kind: 'pdf',
    hasReadableText: meaningfulChars > 0,
    extractedText: combinedText,
    pageCount: numPages,
    usedOcr: false,
  };
}

function parseTxtBuffer(buffer: Buffer): ParsedFileResult {
  // Reject binary files disguised as .txt
  if (buffer.includes(0)) {
    throw new Error('This file appears to be binary rather than plain UTF-8 text.');
  }
  const text = buffer
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .trim();

  return {
    kind: 'txt',
    hasReadableText: text.length > 0,
    extractedText: text,
  };
}

export async function parseUploadedFile(
  buffer: Buffer,
  originalName: string,
  mimeType: string,
  sourceLanguageHint?: string
): Promise<ParsedFileResult> {
  const kind = detectSupportedFileKind(originalName, mimeType);
  if (!kind) {
    throw new Error(
      'Unsupported file format. Please upload PNG, JPG, JPEG, WEBP, PDF, DOCX, or TXT.'
    );
  }

  if (kind === 'image') {
    const resolvedMime = resolveImageMime(buffer, originalName, mimeType);
    const ocr = await extractTextFromImage(buffer, resolvedMime, sourceLanguageHint);
    return {
      kind: 'image',
      hasReadableText: ocr.hasReadableText,
      extractedText: ocr.extractedText,
      unreadableNotice: ocr.unreadableNotice,
      detectedLanguage: ocr.detectedLanguage,
      usedOcr: true,
    };
  }

  if (kind === 'pdf') {
    return parsePdfBuffer(buffer);
  }

  if (kind === 'docx') {
    return parseDocxBuffer(buffer);
  }

  return parseTxtBuffer(buffer);
}
