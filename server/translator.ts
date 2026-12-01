import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.1-flash-lite';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'Gemini API key is not configured. Please add GEMINI_API_KEY in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractErrorDetail(raw: string): string {
  try {
    const jsonStart = raw.indexOf('{');
    if (jsonStart !== -1) {
      const parsed = JSON.parse(raw.slice(jsonStart)) as {
        error?: { message?: string };
      };
      if (parsed.error?.message) {
        return parsed.error.message.replace(/\s+/g, ' ').trim();
      }
    }
  } catch {
    // Fall back to raw message
  }
  return raw;
}

export function formatGeminiError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  console.error('[LexisFlow Gemini Error]:', raw);
  const lower = raw.toLowerCase();
  const detail = extractErrorDetail(raw);

  if (lower.includes('gemini_api_key') || lower.includes('not configured')) {
    return 'Gemini API key is not configured. Please add GEMINI_API_KEY in Settings > Secrets.';
  }
  if (
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    lower.includes('403')
  ) {
    return `Gemini API authentication failed: ${detail}. Please verify your GEMINI_API_KEY in Settings > Secrets.`;
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    if (lower.includes('per day') || lower.includes('perday') || lower.includes('free_tier_requests')) {
      return `Daily free-tier Gemini API quota reached (${detail}). Please try again later or configure a billing-enabled API key in Settings > Secrets.`;
    }
    return `Gemini API rate limit reached: ${detail}. Please wait a moment and try again.`;
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return `The requested Gemini model is unavailable: ${detail}`;
  }
  if (lower.includes('503') || lower.includes('502') || lower.includes('unavailable')) {
    return 'Gemini translation service is temporarily busy (503). Please try again in a few seconds.';
  }
  if (lower.includes('500') || lower.includes('internal')) {
    return 'Gemini server encountered a temporary internal error (500). Please try again.';
  }
  if (lower.includes('400') || lower.includes('invalid_argument')) {
    return `Invalid translation request (400): ${detail}`;
  }
  return detail || 'An unexpected error occurred during translation.';
}

function isQuotaOrModelFallbackError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('404') ||
    msg.includes('not_found')
  );
}

function isDailyQuotaExhausted(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('per day') ||
    msg.includes('perday') ||
    msg.includes('free_tier_requests') ||
    msg.includes('daily')
  );
}

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (isDailyQuotaExhausted(err)) {
        throw err;
      }

      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      // Never retry permanent client/auth/model errors
      if (
        msg.includes('400') ||
        msg.includes('invalid_argument') ||
        msg.includes('401') ||
        msg.includes('403') ||
        msg.includes('permission_denied') ||
        msg.includes('api_key_invalid') ||
        msg.includes('404') ||
        msg.includes('not_found')
      ) {
        throw err;
      }

      const isTransient =
        msg.includes('503') ||
        msg.includes('502') ||
        msg.includes('504') ||
        msg.includes('500') ||
        msg.includes('unavailable') ||
        msg.includes('timeout') ||
        msg.includes('etimedout') ||
        msg.includes('econnreset') ||
        msg.includes('fetch failed') ||
        (msg.includes('429') && !isDailyQuotaExhausted(err));

      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }

      const delayMs = 700 * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

let primaryCooldownUntil = 0;

function getThinkingLevelForModel(model: string): ThinkingLevel {
  return model === FALLBACK_MODEL ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW;
}

async function callModelWithFallback<T>(
  runWithModel: (model: string) => Promise<T>
): Promise<T> {
  if (Date.now() < primaryCooldownUntil) {
    return await withRetry(() => runWithModel(FALLBACK_MODEL));
  }

  try {
    return await withRetry(() => runWithModel(PRIMARY_MODEL));
  } catch (primaryErr) {
    if (!isQuotaOrModelFallbackError(primaryErr)) {
      throw primaryErr;
    }
    if (isDailyQuotaExhausted(primaryErr)) {
      primaryCooldownUntil = Date.now() + 5 * 60 * 1000;
    }
    console.warn(
      `[LexisFlow] Primary model (${PRIMARY_MODEL}) unavailable/quota-limited, falling back to ${FALLBACK_MODEL}.`
    );
    return await withRetry(() => runWithModel(FALLBACK_MODEL));
  }
}

function safeParseJson<T>(rawText: string | undefined): T {
  const cleaned = (rawText ?? '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned || '{}') as T;
}

export interface TextChunk {
  text: string;
  separatorAfter: string;
}

/**
 * Splits arbitrarily long text into translation-safe chunks without dropping
 * any whitespace, paragraph breaks, list items, or characters.
 */
export function splitTextIntoChunks(input: string, maxChars = 3500): TextChunk[] {
  if (!input) return [];
  if (input.length <= maxChars) {
    return [{ text: input, separatorAfter: '' }];
  }

  const chunks: TextChunk[] = [];
  const paragraphTokens = input.split(/(\n{2,})/);
  let currentBuffer = '';

  const flushBuffer = (separatorAfter: string) => {
    if (currentBuffer.length > 0) {
      chunks.push({ text: currentBuffer, separatorAfter });
      currentBuffer = '';
    } else if (separatorAfter.length > 0 && chunks.length > 0) {
      chunks[chunks.length - 1].separatorAfter += separatorAfter;
    } else if (separatorAfter.length > 0) {
      chunks.push({ text: '', separatorAfter });
    }
  };

  const pushLargeSegment = (segment: string, trailingSep: string) => {
    const lineTokens = segment.split(/(\n)/);
    let lineBuffer = '';

    const pushOverlongLine = (line: string, lineSep: string) => {
      const parts = line.split(/(\s+)/);
      let partBuffer = '';
      for (let k = 0; k < parts.length; k += 2) {
        const word = parts[k] ?? '';
        const ws = parts[k + 1] ?? '';
        if (word.length > maxChars) {
          if (partBuffer.length > 0) {
            chunks.push({ text: partBuffer, separatorAfter: '' });
            partBuffer = '';
          }
          for (let pos = 0; pos < word.length; pos += maxChars) {
            const slice = word.slice(pos, pos + maxChars);
            const isLastSlice = pos + maxChars >= word.length;
            chunks.push({
              text: slice,
              separatorAfter: isLastSlice ? ws : '',
            });
          }
          continue;
        }
        if (partBuffer.length + word.length + ws.length > maxChars && partBuffer.length > 0) {
          chunks.push({ text: partBuffer, separatorAfter: '' });
          partBuffer = word + ws;
        } else {
          partBuffer += word + ws;
        }
      }
      if (partBuffer.length > 0) {
        chunks.push({ text: partBuffer, separatorAfter: lineSep });
      } else if (lineSep && chunks.length > 0) {
        chunks[chunks.length - 1].separatorAfter += lineSep;
      }
    };

    for (let j = 0; j < lineTokens.length; j += 2) {
      const line = lineTokens[j] ?? '';
      const lineSep = lineTokens[j + 1] ?? (j + 2 >= lineTokens.length ? trailingSep : '');

      if (line.length > maxChars) {
        if (lineBuffer.length > 0) {
          chunks.push({ text: lineBuffer, separatorAfter: '' });
          lineBuffer = '';
        }
        pushOverlongLine(line, lineSep);
        continue;
      }

      if (lineBuffer.length + line.length + lineSep.length > maxChars && lineBuffer.length > 0) {
        chunks.push({ text: lineBuffer, separatorAfter: '' });
        lineBuffer = line + lineSep;
      } else {
        lineBuffer += line + lineSep;
      }
    }

    if (lineBuffer.length > 0) {
      chunks.push({ text: lineBuffer, separatorAfter: '' });
    }
  };

  for (let i = 0; i < paragraphTokens.length; i += 2) {
    const para = paragraphTokens[i] ?? '';
    const sep = paragraphTokens[i + 1] ?? '';

    if (para.length > maxChars) {
      flushBuffer('');
      pushLargeSegment(para, sep);
      continue;
    }

    if (currentBuffer.length > 0 && currentBuffer.length + para.length + sep.length > maxChars) {
      chunks.push({ text: currentBuffer, separatorAfter: '' });
      currentBuffer = para + sep;
    } else {
      currentBuffer += para + sep;
    }
  }

  if (currentBuffer.length > 0) {
    chunks.push({ text: currentBuffer, separatorAfter: '' });
  }

  return chunks;
}

function buildTranslatorSystemInstruction(sourceDesc: string, targetLanguage: string): string {
  return [
    `You are an expert native-level human translator translating into ${targetLanguage}.`,
    `Source language context: ${sourceDesc}.`,
    `Strict fidelity rules:`,
    `1. Translate the ENTIRE text completely and faithfully. NEVER summarize, shorten, skip sentences, abridge, censor, or omit any content.`,
    `2. Translate naturally, idiomatically, and fluently like an educated native speaker of ${targetLanguage}—never robotic word-for-word translation.`,
    `3. Preserve the original meaning, context, tone, register, and emotional nuance (formal, academic, poetic, casual, urgent, humorous, etc.).`,
    `4. If the source contains slang, internet abbreviations, idioms, or informal/conversational/social-media language, translate it into natural, authentic conversational ${targetLanguage} with equivalent tone.`,
    `5. CRITICAL FOR MIXED-LANGUAGE INPUT: If a sentence or passage mixes two or more languages (such as English + Spanish, Spanglish, Hinglish, etc.), comprehend the complete meaning across ALL languages and translate EVERY word and clause from ALL languages into ${targetLanguage}. Never leave any foreign phrase or secondary-language clause untranslated.`,
    `6. Preserve formatting structure: paragraph breaks, line breaks, headings, markdown markers, bulleted/numbered lists, indentation, emojis, URLs, numbers, and punctuation.`,
    `7. If page markers like "--- Page 1 ---" appear, keep the page markers intact in order (you may translate "Page" into ${targetLanguage} or keep "--- Page N ---") and translate every line on every page.`,
  ].join('\n');
}

export interface AutoDetectAndTranslateResult {
  detectedLanguage: string;
  isMixedLanguage: boolean;
  translatedText: string;
}

/**
 * Combines language detection and chunk translation into a single API call
 * to save quota and reduce latency when Auto Detect is active.
 */
export async function detectAndTranslateChunk(options: {
  chunk: string;
  targetLanguage: string;
  chunkIndex: number;
  totalChunks: number;
}): Promise<AutoDetectAndTranslateResult> {
  const { chunk, targetLanguage, chunkIndex, totalChunks } = options;

  if (!chunk.trim()) {
    return {
      detectedLanguage: 'Unknown',
      isMixedLanguage: false,
      translatedText: chunk,
    };
  }

  const ai = getAiClient();
  const systemInstruction = buildTranslatorSystemInstruction(
    'automatically detected source language(s) in the text',
    targetLanguage
  );

  const partLabel =
    totalChunks > 1 ? `[PART ${chunkIndex + 1} OF ${totalChunks} — TRANSLATE EVERYTHING BELOW]\n` : '';

  const response = await callModelWithFallback((model) =>
    ai.models.generateContent({
      model,
      contents: `${partLabel}${chunk}`,
      config: {
        systemInstruction: `${systemInstruction}\n8. Return JSON containing detectedLanguage (English name of the detected source language, or combined names if mixed), isMixedLanguage (boolean), and translatedText (the complete translation with exact formatting preserved).`,
        thinkingConfig: { thinkingLevel: getThinkingLevelForModel(model) },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            detectedLanguage: {
              type: Type.STRING,
              description: 'Primary source language name in English, e.g. English, Spanish, Japanese.',
            },
            isMixedLanguage: {
              type: Type.BOOLEAN,
              description: 'True if multiple languages appear in the input.',
            },
            translatedText: {
              type: Type.STRING,
              description: 'The complete, unabridged translation preserving all formatting and line breaks.',
            },
          },
          required: ['detectedLanguage', 'isMixedLanguage', 'translatedText'],
        },
      },
    })
  );

  const parsed = safeParseJson<Partial<AutoDetectAndTranslateResult>>(response.text);
  const translated = parsed.translatedText ?? '';

  if (!translated && chunk.trim().length > 0) {
    const finishReason = response.candidates?.[0]?.finishReason;
    throw new Error(
      finishReason
        ? `Translation returned empty output (reason: ${finishReason}).`
        : 'The translation model returned an empty response. Please try again.'
    );
  }

  return {
    detectedLanguage: parsed.detectedLanguage?.trim() || 'Detected automatically',
    isMixedLanguage: Boolean(parsed.isMixedLanguage),
    translatedText: translated,
  };
}

export interface TranslateChunkOptions {
  chunk: string;
  sourceLanguage: string;
  targetLanguage: string;
  previousContext?: string;
  chunkIndex: number;
  totalChunks: number;
}

export async function translateChunk(options: TranslateChunkOptions): Promise<string> {
  const {
    chunk,
    sourceLanguage,
    targetLanguage,
    previousContext,
    chunkIndex,
    totalChunks,
  } = options;

  if (!chunk.trim()) {
    return chunk;
  }

  const ai = getAiClient();

  const sourceDesc =
    sourceLanguage === 'Auto Detect' || sourceLanguage === 'auto'
      ? 'the automatically detected source language(s) in the text'
      : sourceLanguage;

  const systemInstruction = `${buildTranslatorSystemInstruction(sourceDesc, targetLanguage)}\n8. Output ONLY the translated text itself. Do not add commentary, preambles, footnotes, explanations, or surrounding quotes.`;

  const contextSection =
    previousContext && chunkIndex > 0
      ? `[CONTINUITY CONTEXT FROM PREVIOUS PART — DO NOT RE-TRANSLATE THIS SECTION, USE ONLY FOR TONE/TERMINOLOGY/PRONOUN CONSISTENCY]\n${previousContext}\n[END CONTINUITY CONTEXT]\n\n`
      : '';

  const partLabel =
    totalChunks > 1 ? `[PART ${chunkIndex + 1} OF ${totalChunks} — TRANSLATE EVERYTHING BELOW]\n` : '';

  const prompt = `${contextSection}${partLabel}${chunk}`;

  const response = await callModelWithFallback((model) =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: getThinkingLevelForModel(model) },
      },
    })
  );

  const output = response.text ?? '';
  if (!output && chunk.trim().length > 0) {
    const finishReason = response.candidates?.[0]?.finishReason;
    throw new Error(
      finishReason
        ? `Translation returned empty output (reason: ${finishReason}).`
        : 'The translation model returned an empty response. Please try again.'
    );
  }
  return output;
}

export interface MediaExtractionResult {
  hasReadableText: boolean;
  detectedLanguage: string;
  extractedText: string;
  unreadableNotice?: string;
}

export async function extractTextFromImage(
  buffer: Buffer,
  mimeType: string,
  sourceLanguageHint?: string
): Promise<MediaExtractionResult> {
  if (!buffer || buffer.length === 0) {
    throw new Error('The uploaded image file is empty (0 bytes).');
  }

  const base64Data = buffer.toString('base64');
  if (base64Data.length > 20 * 1024 * 1024) {
    throw new Error(
      'This image is too large to send to the AI service even after encoding. Please upload an image under 15 MB.'
    );
  }

  const ai = getAiClient();
  const languageHintText =
    sourceLanguageHint &&
    sourceLanguageHint !== 'Auto Detect' &&
    sourceLanguageHint !== 'auto'
      ? `The expected language in the image is ${sourceLanguageHint}.`
      : 'Automatically detect the language(s) in the image.';

  const ocrPrompt = [
    'Perform complete, high-precision OCR on this image (screenshot, poster, note, document, chat message, or photo).',
    languageHintText,
    'Extract ALL visible readable text in natural reading order across all sections (top-to-bottom, left-to-right, respecting columns, UI panels, captions, headings, paragraphs, bullet lists, tables, and chat bubbles).',
    'Do NOT translate, summarize, paraphrase, or skip any readable text. Transcribe the exact original text verbatim in its original language(s).',
    'Preserve paragraph order, line breaks, headings, emojis, and punctuation as faithfully as possible.',
    'If any portion of the text is too blurry, out of focus, cropped, or obscured to read reliably, NEVER guess or invent words: place `[unreadable]` at that spot and explain clearly in `unreadableNotice` which part/section could not be read.',
    'If the image contains NO readable text at all (e.g. a plain photo with no words or completely unreadable blur), set hasReadableText to false, extractedText to "", and explain in unreadableNotice if the text was too blurry to read.',
  ].join(' ');

  const response = await callModelWithFallback((model) =>
    ai.models.generateContent({
      model,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: base64Data,
            },
          },
          {
            text: ocrPrompt,
          },
        ],
      },
      config: {
        thinkingConfig: { thinkingLevel: getThinkingLevelForModel(model) },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            hasReadableText: {
              type: Type.BOOLEAN,
              description: 'True if any readable text exists in the image, false otherwise.',
            },
            detectedLanguage: {
              type: Type.STRING,
              description: 'Primary language name of the extracted text in English, or "None" if no text.',
            },
            extractedText: {
              type: Type.STRING,
              description: 'All extracted text verbatim, preserving structure, emojis, and line breaks.',
            },
            unreadableNotice: {
              type: Type.STRING,
              description: 'If any text was too blurry or obscured to read, describe which section/text could not be read; otherwise empty string.',
            },
          },
          required: ['hasReadableText', 'detectedLanguage', 'extractedText'],
        },
      },
    })
  );

  const rawText = response.text;
  if (!rawText || !rawText.trim()) {
    const finishReason = response.candidates?.[0]?.finishReason;
    throw new Error(
      finishReason
        ? `Image text extraction returned no output (reason: ${finishReason}).`
        : 'Image text extraction returned an empty response. Please try again.'
    );
  }

  let parsed: Partial<MediaExtractionResult>;
  try {
    parsed = safeParseJson<Partial<MediaExtractionResult>>(rawText);
  } catch {
    // Fallback if model returned plain text or truncated JSON: run plain-text OCR without JSON wrapper
    const plainResponse = await callModelWithFallback((model) =>
      ai.models.generateContent({
        model,
        contents: {
          parts: [
            { inlineData: { mimeType, data: base64Data } },
            {
              text: `${languageHintText} Extract ALL readable text from this image verbatim in reading order, preserving paragraphs, emojis, and punctuation. Do not translate or summarize. If nothing is readable, reply with exactly: NO_READABLE_TEXT`,
            },
          ],
        },
        config: {
          thinkingConfig: { thinkingLevel: getThinkingLevelForModel(model) },
        },
      })
    );
    const plain = (plainResponse.text ?? '').trim();
    if (!plain || plain === 'NO_READABLE_TEXT') {
      return {
        hasReadableText: false,
        detectedLanguage: 'Unknown',
        extractedText: '',
      };
    }
    return {
      hasReadableText: true,
      detectedLanguage: 'Unknown',
      extractedText: plain,
    };
  }

  const extracted = (parsed.extractedText ?? '').trim();
  const unreadableNotice = parsed.unreadableNotice?.trim() || undefined;

  return {
    hasReadableText: Boolean(parsed.hasReadableText && extracted.length > 0),
    detectedLanguage: parsed.detectedLanguage?.trim() || 'Unknown',
    extractedText: extracted,
    unreadableNotice,
  };
}

export async function extractTextFromScannedPdf(buffer: Buffer): Promise<MediaExtractionResult> {
  const ai = getAiClient();
  const base64Data = buffer.toString('base64');

  const response = await callModelWithFallback((model) =>
    ai.models.generateContent({
      model,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: base64Data,
            },
          },
          {
            text: [
              'Extract ALL readable text from every page of this PDF document in exact page order.',
              'For multi-page documents, prefix each page with "--- Page N ---" on its own line.',
              'Preserve headings, paragraphs, bulleted/numbered lists, and reading order.',
              'Do NOT translate, summarize, or skip any content.',
              'If the PDF has no readable text at all (blank or completely unreadable), set hasReadableText to false and extractedText to an empty string.',
            ].join(' '),
          },
        ],
      },
      config: {
        thinkingConfig: { thinkingLevel: getThinkingLevelForModel(model) },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            hasReadableText: { type: Type.BOOLEAN },
            detectedLanguage: { type: Type.STRING },
            extractedText: { type: Type.STRING },
          },
          required: ['hasReadableText', 'detectedLanguage', 'extractedText'],
        },
      },
    })
  );

  const parsed = safeParseJson<Partial<MediaExtractionResult>>(response.text);
  const extracted = (parsed.extractedText ?? '').trim();

  return {
    hasReadableText: Boolean(parsed.hasReadableText && extracted.length > 0),
    detectedLanguage: parsed.detectedLanguage?.trim() || 'Unknown',
    extractedText: extracted,
  };
}
