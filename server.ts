import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import {
  detectAndTranslateChunk,
  formatGeminiError,
  splitTextIntoChunks,
  translateChunk,
} from './server/translator.ts';
import {
  detectSupportedFileKind,
  parseUploadedFile,
} from './server/fileParser.ts';
import { findLanguageByCode } from './src/shared/languages.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB max upload
  },
});

function writeNdjson(res: Response, payload: Record<string, unknown>) {
  if (!res.writableEnded) {
    res.write(`${JSON.stringify(payload)}\n`);
  }
}

function resolveLanguageName(codeOrName: string): string {
  const byCode = findLanguageByCode(codeOrName);
  return byCode ? byCode.name : codeOrName;
}

async function runChunkedTranslationStream(params: {
  text: string;
  sourceLang: string;
  targetLang: string;
  preDetectedLanguage?: string;
  res: Response;
  req: Request;
}) {
  const { text, sourceLang, targetLang, preDetectedLanguage, res } = params;
  let aborted = false;
  res.on('close', () => {
    if (!res.writableFinished) {
      aborted = true;
    }
  });

  const targetName = resolveLanguageName(targetLang);
  const isAuto = sourceLang === 'auto' || sourceLang === 'Auto Detect';
  let resolvedSourceName = isAuto ? 'Auto Detect' : resolveLanguageName(sourceLang);
  let detectedLanguage = preDetectedLanguage;
  let isMixedLanguage = false;

  const chunks = splitTextIntoChunks(text, 3500);
  const totalChunks = chunks.length;

  const needsDetect = isAuto && (!preDetectedLanguage || preDetectedLanguage === 'Unknown');

  if (isAuto && preDetectedLanguage && preDetectedLanguage !== 'Unknown') {
    detectedLanguage = preDetectedLanguage;
    resolvedSourceName = preDetectedLanguage;
  }

  writeNdjson(res, {
    type: 'meta',
    detectedLanguage: detectedLanguage ?? (isAuto ? null : resolvedSourceName),
    isMixedLanguage,
    totalChunks,
  });

  if (aborted) return;

  const translatedParts: string[] = [];
  let previousTail = '';

  for (let i = 0; i < totalChunks; i++) {
    if (aborted) return;

    const currentChunk = chunks[i];
    let translatedChunk: string;

    if (i === 0 && needsDetect) {
      const result = await detectAndTranslateChunk({
        chunk: currentChunk.text,
        targetLanguage: targetName,
        chunkIndex: i,
        totalChunks,
      });
      detectedLanguage = result.detectedLanguage;
      isMixedLanguage = result.isMixedLanguage;
      resolvedSourceName = result.detectedLanguage;
      translatedChunk = result.translatedText;
      if (!aborted) {
        writeNdjson(res, {
          type: 'meta',
          detectedLanguage,
          isMixedLanguage,
          totalChunks,
        });
      }
    } else {
      translatedChunk = await translateChunk({
        chunk: currentChunk.text,
        sourceLanguage: resolvedSourceName,
        targetLanguage: targetName,
        previousContext: previousTail,
        chunkIndex: i,
        totalChunks,
      });
    }

    if (aborted) return;

    translatedParts.push(translatedChunk + currentChunk.separatorAfter);
    previousTail = currentChunk.text.slice(-280);

    writeNdjson(res, {
      type: 'chunk',
      index: i,
      totalChunks,
      translatedChunk,
      separatorAfter: currentChunk.separatorAfter,
    });
  }

  writeNdjson(res, {
    type: 'done',
    detectedLanguage: detectedLanguage ?? resolvedSourceName,
    isMixedLanguage,
    totalChunks,
    fullTranslation: translatedParts.join(''),
  });
}

async function startServer() {
  const app = express();

  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    const key = process.env.GEMINI_API_KEY;
    res.json({
      ok: true,
      hasApiKey: Boolean(key && key !== 'MY_GEMINI_API_KEY'),
    });
  });

  app.post('/api/translate/stream', async (req: Request, res: Response) => {
    const { text, sourceLang, targetLang } = req.body as {
      text?: unknown;
      sourceLang?: unknown;
      targetLang?: unknown;
    };

    if (typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ error: 'Please enter some text to translate.' });
      return;
    }
    if (typeof targetLang !== 'string' || !targetLang.trim()) {
      res.status(400).json({ error: 'Please select a target language.' });
      return;
    }

    const safeSource = typeof sourceLang === 'string' && sourceLang.trim() ? sourceLang : 'auto';

    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    try {
      await runChunkedTranslationStream({
        text,
        sourceLang: safeSource,
        targetLang,
        res,
        req,
      });
    } catch (error) {
      writeNdjson(res, {
        type: 'error',
        message: formatGeminiError(error),
      });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.post('/api/translate-file/stream', (req: Request, res: Response) => {
    upload.single('file')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        const message =
          uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
            ? 'File exceeds the 25 MB size limit. Please upload a smaller file.'
            : uploadErr instanceof Error
              ? uploadErr.message
              : 'Failed to process the uploaded file.';
        res.status(400).json({ error: message });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Please select a file or image to translate.' });
        return;
      }

      const sourceLang = typeof req.body?.sourceLang === 'string' ? req.body.sourceLang : 'auto';
      const targetLang = typeof req.body?.targetLang === 'string' ? req.body.targetLang : '';

      if (!targetLang.trim()) {
        res.status(400).json({ error: 'Please select a target language.' });
        return;
      }

      const detectedKind = detectSupportedFileKind(file.originalname, file.mimetype);
      if (!detectedKind) {
        res.status(400).json({
          error:
            'Unsupported file format. Supported formats: PNG, JPG, JPEG, WEBP, PDF, DOCX, and TXT.',
        });
        return;
      }

      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();

      try {
        const stageLabel =
          detectedKind === 'image'
            ? 'Scanning image with AI OCR to extract all readable text...'
            : detectedKind === 'pdf'
              ? 'Reading PDF pages and extracting full document structure...'
              : detectedKind === 'docx'
                ? 'Extracting headings, lists, and paragraphs from DOCX...'
                : 'Reading text file contents...';

        writeNdjson(res, {
          type: 'status',
          stage: 'extracting',
          message: stageLabel,
        });

        const sourceHint =
          sourceLang === 'auto' || sourceLang === 'Auto Detect'
            ? undefined
            : resolveLanguageName(sourceLang);
        const parsed = await parseUploadedFile(
          file.buffer,
          file.originalname,
          file.mimetype,
          sourceHint
        );

        if (!parsed.hasReadableText || !parsed.extractedText.trim()) {
          const emptyMsg =
            parsed.kind === 'image'
              ? parsed.unreadableNotice ||
                'No readable text was found in this image. Please try a clearer image or one that contains visible text.'
              : `No readable text was found in this ${parsed.kind.toUpperCase()} file.`;

          writeNdjson(res, {
            type: 'no_text',
            kind: parsed.kind,
            message: emptyMsg,
          });
          res.end();
          return;
        }

        writeNdjson(res, {
          type: 'extracted',
          kind: parsed.kind,
          extractedText: parsed.extractedText,
          unreadableNotice: parsed.unreadableNotice ?? null,
          pageCount: parsed.pageCount ?? null,
          usedOcr: Boolean(parsed.usedOcr),
          detectedLanguage: parsed.detectedLanguage ?? null,
        });

        await runChunkedTranslationStream({
          text: parsed.extractedText,
          sourceLang,
          targetLang,
          preDetectedLanguage: parsed.detectedLanguage,
          res,
          req,
        });
      } catch (error) {
        writeNdjson(res, {
          type: 'error',
          message: formatGeminiError(error),
        });
      } finally {
        if (!res.writableEnded) {
          res.end();
        }
      }
    });
  });

  if (!IS_PRODUCTION) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LexisFlow server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
