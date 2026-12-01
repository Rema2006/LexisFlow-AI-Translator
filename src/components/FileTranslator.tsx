import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  Copy,
  Download,
  FileText,
  Image as ImageIcon,
  Loader2,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { LanguageSelector } from './LanguageSelector';
import { findLanguageByCode, findLanguageByName } from '../shared/languages';
import {
  consumeNdjsonStream,
  countWordsAndChars,
  downloadTextFile,
  formatFileSize,
} from '../utils/streamHelpers';
import { optimizeImageForTranslation } from '../utils/imageOptimizer';
import type { HistoryEntry } from './TranslationHistory';

interface FileTranslatorProps {
  sourceLang: string;
  targetLang: string;
  onSourceLangChange: (code: string) => void;
  onTargetLangChange: (code: string) => void;
  onAddHistory: (entry: HistoryEntry) => void;
}

const ACCEPTED_EXTENSIONS = '.png,.jpg,.jpeg,.webp,.pdf,.docx,.txt';

function isImageFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    file.type.startsWith('image/') ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.webp')
  );
}

export function FileTranslator({
  sourceLang,
  targetLang,
  onSourceLangChange,
  onTargetLangChange,
  onAddHistory,
}: FileTranslatorProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [isProcessing, setIsProcessing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);

  const [extractedText, setExtractedText] = useState('');
  const [translatedText, setTranslatedText] = useState('');
  const [detectedLanguage, setDetectedLanguage] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [usedOcr, setUsedOcr] = useState(false);

  const [noTextNotice, setNoTextNotice] = useState<string | null>(null);
  const [unreadableNotice, setUnreadableNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const [copiedTrans, setCopiedTrans] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const targetLangOption = findLanguageByCode(targetLang);
  const detectedMatch = detectedLanguage ? findLanguageByName(detectedLanguage) : undefined;
  const canSwap = sourceLang !== 'auto' || Boolean(detectedMatch);

  const extractedStats = countWordsAndChars(extractedText);
  const translatedStats = countWordsAndChars(translatedText);

  const handleSelectFile = (file: File | null) => {
    if (!file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);

    setSelectedFile(file);
    setPreviewUrl(isImageFile(file) ? URL.createObjectURL(file) : null);
    setExtractedText('');
    setTranslatedText('');
    setDetectedLanguage(null);
    setPageCount(null);
    setUsedOcr(false);
    setNoTextNotice(null);
    setUnreadableNotice(null);
    setErrorMsg(null);
    setStatusMessage(null);
    setProgress(null);
  };

  const handleClear = () => {
    abortRef.current?.abort();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(null);
    setPreviewUrl(null);
    setExtractedText('');
    setTranslatedText('');
    setDetectedLanguage(null);
    setPageCount(null);
    setUsedOcr(false);
    setNoTextNotice(null);
    setUnreadableNotice(null);
    setErrorMsg(null);
    setStatusMessage(null);
    setProgress(null);
    setIsProcessing(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    setIsProcessing(false);
    setStatusMessage(null);
    setProgress(null);
  };

  const handleSwapLanguages = () => {
    if (!canSwap || isProcessing) return;
    if (sourceLang === 'auto' && detectedMatch) {
      const oldTarget = targetLang;
      onSourceLangChange(oldTarget);
      onTargetLangChange(detectedMatch.code);
      setDetectedLanguage(null);
    } else {
      const oldSource = sourceLang;
      onSourceLangChange(targetLang);
      onTargetLangChange(oldSource);
    }
  };

  const handleTranslateFile = async () => {
    if (!selectedFile) {
      setErrorMsg('Please choose an image, PDF, DOCX, or TXT file first.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsProcessing(true);
    setErrorMsg(null);
    setNoTextNotice(null);
    setUnreadableNotice(null);
    setExtractedText('');
    setTranslatedText('');
    setDetectedLanguage(null);
    setPageCount(null);
    setUsedOcr(false);
    setStatusMessage('Preparing file...');
    setProgress(null);

    let accumulated = '';
    let latestExtracted = '';
    let latestDetected: string | null = null;
    let streamCompleted = false;

    try {
      let fileToUpload = selectedFile;
      if (isImageFile(selectedFile)) {
        setStatusMessage('Preparing image for OCR...');
        fileToUpload = await optimizeImageForTranslation(selectedFile);
      }

      setStatusMessage('Uploading and analyzing file...');
      const formData = new FormData();
      formData.append('file', fileToUpload);
      formData.append('sourceLang', sourceLang);
      formData.append('targetLang', targetLang);

      const response = await fetch('/api/translate-file/stream', {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      });

      await consumeNdjsonStream(response, (event) => {
        if (event.type === 'status') {
          setStatusMessage(event.message ?? 'Processing file...');
        } else if (event.type === 'no_text') {
          streamCompleted = true;
          setNoTextNotice(event.message ?? 'No readable text was found in this file.');
          setStatusMessage(null);
        } else if (event.type === 'extracted') {
          latestExtracted = event.extractedText ?? '';
          setExtractedText(latestExtracted);
          setUnreadableNotice(event.unreadableNotice ?? null);
          setPageCount(event.pageCount ?? null);
          setUsedOcr(Boolean(event.usedOcr));
          if (event.detectedLanguage) {
            latestDetected = event.detectedLanguage;
            setDetectedLanguage(event.detectedLanguage);
          }
          setStatusMessage('Translating extracted content...');
        } else if (event.type === 'meta') {
          if (event.detectedLanguage && sourceLang === 'auto') {
            latestDetected = event.detectedLanguage;
            setDetectedLanguage(event.detectedLanguage);
          }
          setProgress({ current: 0, total: event.totalChunks ?? 1 });
        } else if (event.type === 'chunk') {
          const piece = (event.translatedChunk ?? '') + (event.separatorAfter ?? '');
          accumulated += piece;
          setTranslatedText(accumulated);
          setProgress({
            current: (event.index ?? 0) + 1,
            total: event.totalChunks ?? 1,
          });
        } else if (event.type === 'done') {
          streamCompleted = true;
          const finalOut = event.fullTranslation ?? accumulated;
          setTranslatedText(finalOut);
          if (event.detectedLanguage && sourceLang === 'auto') {
            latestDetected = event.detectedLanguage;
            setDetectedLanguage(event.detectedLanguage);
          }
          setStatusMessage(null);
          if (latestExtracted && finalOut) {
            onAddHistory({
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              mode: 'file',
              fileName: selectedFile.name,
              sourceLang,
              detectedLanguage: latestDetected ?? undefined,
              targetLang,
              sourceText: latestExtracted,
              translatedText: finalOut,
              createdAt: Date.now(),
            });
          }
        } else if (event.type === 'error') {
          throw new Error(event.message || 'File translation failed.');
        }
      });

      if (!streamCompleted) {
        throw new Error('File translation stream ended unexpectedly before completing. Please try again.');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : 'Failed to translate file.');
    } finally {
      setIsProcessing(false);
      setStatusMessage(null);
      setProgress(null);
    }
  };

  const handleCopy = async (text: string, which: 'origin' | 'trans') => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'origin') {
        setCopiedOrigin(true);
        window.setTimeout(() => setCopiedOrigin(false), 1800);
      } else {
        setCopiedTrans(true);
        window.setTimeout(() => setCopiedTrans(false), 1800);
      }
    } catch {
      setErrorMsg('Unable to copy automatically. Please copy the text manually.');
    }
  };

  const handleDownload = (ext: 'txt' | 'md') => {
    if (!translatedText) return;
    const rawStem = selectedFile?.name.replace(/\.[^.]+$/, '') || 'document';
    const langSlug = (targetLangOption?.name ?? targetLang).toLowerCase();
    downloadTextFile(translatedText, `${rawStem}-${langSlug}`, ext);
  };

  return (
    <div className="space-y-4">
      {/* Language Selector & Action Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr_auto] gap-3 items-end">
          <LanguageSelector
            id="file-source-lang"
            label="Source Language"
            value={sourceLang}
            onChange={(code) => {
              onSourceLangChange(code);
              setDetectedLanguage(null);
            }}
            includeAutoDetect
            disabled={isProcessing}
          />

          <div className="flex justify-center">
            <button
              type="button"
              onClick={handleSwapLanguages}
              disabled={!canSwap || isProcessing}
              title={
                canSwap
                  ? 'Swap source and target languages'
                  : 'Select a specific source language or translate first to swap'
              }
              aria-label="Swap languages"
              className="min-h-[44px] min-w-[44px] px-3 py-2 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ArrowLeftRight className="w-4 h-4" />
            </button>
          </div>

          <LanguageSelector
            id="file-target-lang"
            label="Target Language"
            value={targetLang}
            onChange={onTargetLangChange}
            disabled={isProcessing}
          />

          <div className="flex items-center gap-2">
            {isProcessing ? (
              <button
                type="button"
                onClick={handleStop}
                className="w-full md:w-auto min-h-[44px] px-5 py-2.5 inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-sm font-medium hover:bg-slate-800 dark:hover:bg-slate-200 whitespace-nowrap shrink-0 transition-colors"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={handleTranslateFile}
                disabled={!selectedFile}
                className="w-full md:w-auto min-h-[44px] px-6 py-2.5 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 transition-colors"
              >
                Translate File
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Drop Zone / Selected File Card */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!isProcessing) setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (isProcessing) return;
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) handleSelectFile(dropped);
        }}
        className={`rounded-xl border border-dashed transition-colors ${
          isDragging
            ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30'
            : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_EXTENSIONS}
          onChange={(e) => handleSelectFile(e.target.files?.[0] ?? null)}
          className="sr-only"
          id="translator-file-input"
        />

        {!selectedFile ? (
          <label
            htmlFor="translator-file-input"
            className="flex flex-col items-center justify-center text-center px-6 py-10 cursor-pointer"
          >
            <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 mb-3">
              <Upload className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Drop an image or document here, or click to browse
            </p>
            <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
              Supports PNG, JPG, JPEG, WEBP (AI OCR) · PDF (all pages) · DOCX · TXT · Max 25 MB
            </p>
          </label>
        ) : (
          <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt={selectedFile.name}
                  referrerPolicy="no-referrer"
                  className="w-16 h-16 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0 bg-slate-100 dark:bg-slate-800"
                />
              ) : (
                <div className="w-12 h-12 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
                  {isImageFile(selectedFile) ? (
                    <ImageIcon className="w-5 h-5" />
                  ) : (
                    <FileText className="w-5 h-5" />
                  )}
                </div>
              )}

              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {selectedFile.name}
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono-nums">
                  <span>{formatFileSize(selectedFile.size)}</span>
                  {pageCount !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        {pageCount} {pageCount === 1 ? 'page' : 'pages'}
                      </span>
                    </>
                  )}
                  {usedOcr && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>AI Vision OCR</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <label
                htmlFor="translator-file-input"
                className="px-3.5 py-2 min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
              >
                Replace File
              </label>
              <button
                type="button"
                onClick={handleClear}
                className="px-3.5 py-2 min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Processing Progress Banner */}
      {isProcessing && (
        <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50 dark:bg-blue-950/30 px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm font-medium text-blue-800 dark:text-blue-200">
            <Loader2 className="w-4 h-4 animate-spin shrink-0 text-blue-600 dark:text-blue-400" />
            <span>
              {progress && progress.total > 1
                ? `Translating part ${Math.min(progress.current + 1, progress.total)} of ${progress.total}...`
                : statusMessage || 'Processing file...'}
            </span>
          </div>
          {progress && progress.total > 1 && (
            <span className="font-mono-nums text-xs font-medium text-blue-700 dark:text-blue-300">
              {Math.round((progress.current / progress.total) * 100)}%
            </span>
          )}
        </div>
      )}

      {/* No Readable Text Notice */}
      {noTextNotice && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 px-4 py-4 flex items-start gap-3 text-sm text-amber-900 dark:text-amber-200"
        >
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="font-semibold">No readable text detected</p>
            <p className="mt-0.5 text-amber-800 dark:text-amber-300">{noTextNotice}</p>
          </div>
        </div>
      )}

      {/* Partial Blurry / Unreadable Section Notice */}
      {unreadableNotice && !noTextNotice && (
        <div
          role="status"
          className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 flex items-start gap-3 text-sm text-amber-900 dark:text-amber-200"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <div>
            <span className="font-semibold">Some text could not be read clearly: </span>
            <span className="text-amber-800 dark:text-amber-300">{unreadableNotice}</span>
          </div>
        </div>
      )}

      {/* Error Banner */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 px-4 py-3 flex items-start justify-between gap-3 text-sm text-red-800 dark:text-red-200"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-xs font-medium text-red-700 dark:text-red-300 hover:underline shrink-0"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Separate Original Extracted Text & Complete Translated Text Panels */}
      {(extractedText || translatedText || previewUrl) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
          {/* Extracted Original Text Pane */}
          <div className="flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                  Extracted Original Text
                </span>
                {detectedLanguage && (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                      ·
                    </span>
                    <span className="text-blue-700 dark:text-blue-400 font-medium">
                      Detected: {detectedLanguage}
                    </span>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => handleCopy(extractedText, 'origin')}
                disabled={!extractedText}
                className="px-3 py-1.5 min-h-[36px] inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
              >
                {copiedOrigin ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy Original
                  </>
                )}
              </button>
            </div>

            {previewUrl && (
              <div className="p-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex justify-center">
                <img
                  src={previewUrl}
                  alt={selectedFile?.name ?? 'Uploaded image preview'}
                  referrerPolicy="no-referrer"
                  className="max-h-56 w-auto rounded-lg object-contain border border-slate-200 dark:border-slate-800"
                />
              </div>
            )}

            <div
              dir="auto"
              className="flex-1 min-h-[150px] lg:min-h-[190px] max-h-[600px] overflow-y-auto p-4 text-[15px] leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words translator-scroll"
            >
              {extractedText ? (
                extractedText
              ) : (
                <span className="text-slate-400 dark:text-slate-500">
                  Click "Translate File" to extract all readable text from your uploaded file.
                </span>
              )}
            </div>

            <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 font-mono-nums">
              {extractedStats.words.toLocaleString()} words · {extractedStats.chars.toLocaleString()} characters
            </div>
          </div>

          {/* Translated Document Output Pane */}
          <div className="flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                  Translated Output
                </span>
                {targetLangOption && (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                      ·
                    </span>
                    <span className="text-slate-600 dark:text-slate-400 font-medium">
                      {targetLangOption.name}
                    </span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleCopy(translatedText, 'trans')}
                  disabled={!translatedText}
                  className="px-3 py-1.5 min-h-[36px] inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
                >
                  {copiedTrans ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => handleDownload('txt')}
                  disabled={!translatedText}
                  className="px-3 py-1.5 min-h-[36px] inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  .txt
                </button>

                <button
                  type="button"
                  onClick={() => handleDownload('md')}
                  disabled={!translatedText}
                  className="px-3 py-1.5 min-h-[36px] inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  .md
                </button>
              </div>
            </div>

            <div
              dir={targetLangOption?.rtl ? 'rtl' : 'auto'}
              aria-live="polite"
              className="flex-1 min-h-[150px] lg:min-h-[190px] max-h-[600px] overflow-y-auto p-4 text-[15px] leading-relaxed text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words translator-scroll"
            >
              {translatedText ? (
                translatedText
              ) : isProcessing ? (
                <div className="space-y-3 pt-1">
                  <div className="h-4 w-11/12 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
                  <div className="h-4 w-9/12 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
                  <div className="h-4 w-10/12 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
                </div>
              ) : (
                <span className="text-slate-400 dark:text-slate-500">
                  Complete translated document text will appear here once processing begins.
                </span>
              )}
            </div>

            <div className="px-4 py-2.5 border-t border-slate-200/80 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 font-mono-nums">
              {translatedStats.words.toLocaleString()} words · {translatedStats.chars.toLocaleString()} characters
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
