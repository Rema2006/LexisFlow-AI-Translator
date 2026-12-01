import { useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  ClipboardPaste,
  Copy,
  Download,
  Loader2,
  Square,
  Trash2,
} from 'lucide-react';
import { LanguageSelector } from './LanguageSelector';
import { findLanguageByCode, findLanguageByName } from '../shared/languages';
import {
  consumeNdjsonStream,
  countWordsAndChars,
  downloadTextFile,
} from '../utils/streamHelpers';
import type { HistoryEntry } from './TranslationHistory';

interface TextTranslatorProps {
  sourceLang: string;
  targetLang: string;
  sourceText: string;
  translatedText: string;
  detectedLanguage: string | null;
  onSourceLangChange: (code: string) => void;
  onTargetLangChange: (code: string) => void;
  onSourceTextChange: (value: string) => void;
  onTranslatedTextChange: (value: string) => void;
  onDetectedLanguageChange: (lang: string | null) => void;
  onAddHistory: (entry: HistoryEntry) => void;
}

export function TextTranslator({
  sourceLang,
  targetLang,
  sourceText,
  translatedText,
  detectedLanguage,
  onSourceLangChange,
  onTargetLangChange,
  onSourceTextChange,
  onTranslatedTextChange,
  onDetectedLanguageChange,
  onAddHistory,
}: TextTranslatorProps) {
  const [isTranslating, setIsTranslating] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [isMixed, setIsMixed] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pasteFeedback, setPasteFeedback] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const sourceStats = countWordsAndChars(sourceText);
  const targetStats = countWordsAndChars(translatedText);
  const targetLangOption = findLanguageByCode(targetLang);

  const detectedMatch = detectedLanguage ? findLanguageByName(detectedLanguage) : undefined;
  const canSwap = sourceLang !== 'auto' || Boolean(detectedMatch);

  const handleSwapLanguages = () => {
    if (!canSwap || isTranslating) return;

    if (sourceLang === 'auto' && detectedMatch) {
      const oldTarget = targetLang;
      onSourceLangChange(oldTarget);
      onTargetLangChange(detectedMatch.code);
      onDetectedLanguageChange(null);
    } else {
      const oldSource = sourceLang;
      onSourceLangChange(targetLang);
      onTargetLangChange(oldSource);
    }

    if (translatedText.trim()) {
      const prevSource = sourceText;
      onSourceTextChange(translatedText);
      onTranslatedTextChange(prevSource);
    }
    setErrorMsg(null);
  };

  const handlePaste = async () => {
    setPasteFeedback(null);
    if (!navigator.clipboard?.readText) {
      setPasteFeedback('Clipboard paste is unavailable in this browser. Use Ctrl+V / Cmd+V.');
      return;
    }
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText) {
        setPasteFeedback('Clipboard is empty.');
        return;
      }
      onSourceTextChange(clipText);
      setErrorMsg(null);
    } catch {
      setPasteFeedback('Clipboard permission blocked. Press Ctrl+V / Cmd+V directly in the box.');
    }
  };

  const handleClear = () => {
    if (isTranslating) {
      abortRef.current?.abort();
      setIsTranslating(false);
    }
    onSourceTextChange('');
    onTranslatedTextChange('');
    onDetectedLanguageChange(null);
    setProgress(null);
    setIsMixed(false);
    setErrorMsg(null);
    setPasteFeedback(null);
  };

  const handleStop = () => {
    abortRef.current?.abort();
    setIsTranslating(false);
    setProgress(null);
  };

  const handleTranslate = async () => {
    if (!sourceText.trim()) {
      setErrorMsg('Please enter or paste text to translate.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsTranslating(true);
    setErrorMsg(null);
    setPasteFeedback(null);
    onTranslatedTextChange('');
    onDetectedLanguageChange(null);
    setIsMixed(false);
    setProgress({ current: 0, total: 1 });

    let accumulated = '';
    let latestDetected: string | null = null;
    let streamCompleted = false;

    try {
      const response = await fetch('/api/translate/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: sourceText,
          sourceLang,
          targetLang,
        }),
        signal: controller.signal,
      });

      await consumeNdjsonStream(response, (event) => {
        if (event.type === 'meta') {
          if (event.detectedLanguage && sourceLang === 'auto') {
            latestDetected = event.detectedLanguage;
            onDetectedLanguageChange(event.detectedLanguage);
          }
          setIsMixed(Boolean(event.isMixedLanguage));
          setProgress({ current: 0, total: event.totalChunks ?? 1 });
        } else if (event.type === 'chunk') {
          const piece = (event.translatedChunk ?? '') + (event.separatorAfter ?? '');
          accumulated += piece;
          onTranslatedTextChange(accumulated);
          setProgress({
            current: (event.index ?? 0) + 1,
            total: event.totalChunks ?? 1,
          });
        } else if (event.type === 'done') {
          streamCompleted = true;
          const finalOut = event.fullTranslation ?? accumulated;
          onTranslatedTextChange(finalOut);
          if (event.detectedLanguage && sourceLang === 'auto') {
            latestDetected = event.detectedLanguage;
            onDetectedLanguageChange(event.detectedLanguage);
          }
          onAddHistory({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            mode: 'text',
            sourceLang,
            detectedLanguage: latestDetected ?? undefined,
            targetLang,
            sourceText,
            translatedText: finalOut,
            createdAt: Date.now(),
          });
        } else if (event.type === 'error') {
          throw new Error(event.message || 'Translation failed.');
        }
      });

      if (!streamCompleted) {
        throw new Error('The translation stream ended unexpectedly before completing. Please try again.');
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : 'Translation failed. Please try again.');
    } finally {
      setIsTranslating(false);
      setProgress(null);
    }
  };

  const handleCopy = async () => {
    if (!translatedText) return;
    try {
      await navigator.clipboard.writeText(translatedText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setErrorMsg('Unable to copy automatically. Select the translated text and copy manually.');
    }
  };

  const handleDownload = (ext: 'txt' | 'md') => {
    if (!translatedText) return;
    const langSlug = (targetLangOption?.name ?? targetLang).toLowerCase();
    downloadTextFile(translatedText, `translation-${langSlug}`, ext);
  };

  return (
    <div className="space-y-4">
      {/* Language Selector & Primary Translate Bar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr_auto] gap-3 items-end">
          <LanguageSelector
            id="text-source-lang"
            label="Source Language"
            value={sourceLang}
            onChange={(code) => {
              onSourceLangChange(code);
              onDetectedLanguageChange(null);
            }}
            includeAutoDetect
            disabled={isTranslating}
          />

          <div className="flex justify-center">
            <button
              type="button"
              onClick={handleSwapLanguages}
              disabled={!canSwap || isTranslating}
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
            id="text-target-lang"
            label="Target Language"
            value={targetLang}
            onChange={onTargetLangChange}
            disabled={isTranslating}
          />

          <div className="flex items-center gap-2">
            {isTranslating ? (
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
                onClick={handleTranslate}
                disabled={!sourceText.trim()}
                className="w-full md:w-auto min-h-[44px] px-6 py-2.5 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 transition-colors"
              >
                Translate
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Error Message Banner */}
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

      {/* Dual-Pane Source & Translation Editor */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
        {/* Source Pane */}
        <div className="flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                Original Text
              </span>
              {sourceLang === 'auto' && detectedLanguage && (
                <>
                  <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                    ·
                  </span>
                  <span className="text-blue-700 dark:text-blue-400 font-medium">
                    Detected: {detectedLanguage}
                    {isMixed ? ' (Mixed)' : ''}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handlePaste}
                disabled={isTranslating}
                className="px-3 py-1.5 min-h-[36px] inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Paste
              </button>
              <button
                type="button"
                onClick={handleClear}
                disabled={!sourceText && !translatedText}
                className="px-3 py-1.5 min-h-[36px] inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Clear
              </button>
            </div>
          </div>

          {pasteFeedback && (
            <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-900/60 text-xs text-amber-800 dark:text-amber-200">
              {pasteFeedback}
            </div>
          )}

          <textarea
            dir="auto"
            value={sourceText}
            onChange={(e) => onSourceTextChange(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && sourceText.trim() && !isTranslating) {
                e.preventDefault();
                handleTranslate();
              }
            }}
            placeholder="Enter or paste any text—single words, slang, social posts, mixed-language notes, emails, stories, or full multi-page articles. No character limit."
            aria-label="Original text to translate"
            rows={5}
            className="flex-1 w-full min-h-[150px] lg:min-h-[190px] p-4 bg-transparent text-[15px] leading-relaxed text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none resize-y translator-scroll"
          />

          <div className="px-4 py-2.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-mono-nums">
              {sourceStats.words.toLocaleString()} words · {sourceStats.chars.toLocaleString()} characters
            </span>
            <span className="hidden sm:inline">Ctrl+Enter to translate</span>
          </div>
        </div>

        {/* Translation Pane */}
        <div className="flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                Translation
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
                onClick={handleCopy}
                disabled={!translatedText}
                className="px-3 py-1.5 min-h-[36px] inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
              >
                {copied ? (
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
                title="Download as TXT"
                className="px-3 py-1.5 min-h-[36px] inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                .txt
              </button>

              <button
                type="button"
                onClick={() => handleDownload('md')}
                disabled={!translatedText}
                title="Download as Markdown"
                className="px-3 py-1.5 min-h-[36px] inline-flex items-center gap-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                .md
              </button>
            </div>
          </div>

          {isTranslating && (
            <div className="px-4 py-2.5 border-b border-slate-200/80 dark:border-slate-800 bg-blue-50/70 dark:bg-blue-950/30 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-medium text-blue-700 dark:text-blue-300">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>
                  {progress && progress.total > 1
                    ? `Translating part ${Math.min(progress.current + 1, progress.total)} of ${progress.total}...`
                    : 'Translating full content...'}
                </span>
              </div>
              {progress && progress.total > 1 && (
                <span className="font-mono-nums text-xs text-blue-700 dark:text-blue-300">
                  {Math.round((progress.current / progress.total) * 100)}%
                </span>
              )}
            </div>
          )}

          <div
            dir={targetLangOption?.rtl ? 'rtl' : 'auto'}
            aria-live="polite"
            className="flex-1 min-h-[150px] lg:min-h-[190px] max-h-[680px] overflow-y-auto p-4 text-[15px] leading-relaxed text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words translator-scroll"
          >
            {translatedText ? (
              translatedText
            ) : isTranslating ? (
              <div className="space-y-3 pt-1">
                <div className="h-4 w-11/12 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
                <div className="h-4 w-9/12 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
                <div className="h-4 w-10/12 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
              </div>
            ) : (
              <span className="text-slate-400 dark:text-slate-500">
                Complete translation will appear here with original formatting, paragraphs, lists, and tone preserved.
              </span>
            )}
          </div>

          <div className="px-4 py-2.5 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span className="font-mono-nums">
              {targetStats.words.toLocaleString()} words · {targetStats.chars.toLocaleString()} characters
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
