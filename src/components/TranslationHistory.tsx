import { useState } from 'react';
import { ArrowUpRight, Check, Copy, Trash2 } from 'lucide-react';
import { findLanguageByCode } from '../shared/languages';

export interface HistoryEntry {
  id: string;
  mode: 'text' | 'file';
  fileName?: string;
  sourceLang: string;
  detectedLanguage?: string;
  targetLang: string;
  sourceText: string;
  translatedText: string;
  createdAt: number;
}

interface TranslationHistoryProps {
  entries: HistoryEntry[];
  onRestore: (entry: HistoryEntry) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
}

export function TranslationHistory({
  entries,
  onRestore,
  onDelete,
  onClearAll,
}: TranslationHistoryProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (entry: HistoryEntry) => {
    try {
      await navigator.clipboard.writeText(entry.translatedText);
      setCopiedId(entry.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === entry.id ? null : prev)), 1800);
    } catch {
      // Clipboard fallback ignored silently if blocked
    }
  };

  return (
    <section
      id="history"
      aria-labelledby="history-heading"
      className="pt-8 border-t border-slate-200 dark:border-slate-800"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
        <div>
          <h2
            id="history-heading"
            className="text-lg font-semibold text-slate-900 dark:text-slate-100"
          >
            Recent Translations
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Saved locally in your browser for quick recall and export.
          </p>
        </div>

        {entries.length > 0 && (
          <button
            type="button"
            onClick={onClearAll}
            className="px-3.5 py-2 min-h-[40px] inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear History
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 py-10 text-center">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            No translation history yet
          </p>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Completed text and document translations will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 divide-y divide-slate-200 dark:divide-slate-800 overflow-hidden">
          {entries.map((entry) => {
            const sourceLabel =
              entry.sourceLang === 'auto'
                ? entry.detectedLanguage
                  ? `Auto (${entry.detectedLanguage})`
                  : 'Auto Detect'
                : findLanguageByCode(entry.sourceLang)?.name ?? entry.sourceLang;
            const targetLabel = findLanguageByCode(entry.targetLang)?.name ?? entry.targetLang;
            const dateStr = new Intl.DateTimeFormat(undefined, {
              month: 'short',
              day: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            }).format(new Date(entry.createdAt));

            return (
              <div
                key={entry.id}
                className="p-4 sm:px-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      {sourceLabel} → {targetLabel}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{entry.mode === 'file' ? entry.fileName ?? 'Document' : 'Text'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-nums">{dateStr}</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <p
                      dir="auto"
                      className="text-slate-600 dark:text-slate-300 line-clamp-2"
                    >
                      {entry.sourceText}
                    </p>
                    <p
                      dir="auto"
                      className="text-slate-900 dark:text-slate-100 font-medium line-clamp-2"
                    >
                      {entry.translatedText}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onRestore(entry)}
                    className="px-3 py-2 min-h-[40px] inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 transition-colors"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5" />
                    Load
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCopy(entry)}
                    aria-label="Copy translation"
                    className="px-3 py-2 min-h-[40px] inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 transition-colors"
                  >
                    {copiedId === entry.id ? (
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
                    onClick={() => onDelete(entry.id)}
                    aria-label="Delete history entry"
                    className="p-2 min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
