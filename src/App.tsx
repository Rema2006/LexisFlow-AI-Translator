import { useEffect, useState } from 'react';
import { Globe, Image as ImageIcon, Moon, Sun } from 'lucide-react';
import { TextTranslator } from './components/TextTranslator';
import { FileTranslator } from './components/FileTranslator';
import { TranslationHistory, type HistoryEntry } from './components/TranslationHistory';

type WorkspaceMode = 'text' | 'file';

const HISTORY_STORAGE_KEY = 'lexisflow_translation_history_v1';
const THEME_STORAGE_KEY = 'lexisflow_theme_v1';

function loadSavedHistory(): HistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    } catch {
      return false;
    }
  });

  const [mode, setMode] = useState<WorkspaceMode>('text');
  const [sourceLang, setSourceLang] = useState<string>('auto');
  const [targetLang, setTargetLang] = useState<string>('es');

  const [sourceText, setSourceText] = useState<string>('');
  const [translatedText, setTranslatedText] = useState<string>('');
  const [detectedLanguage, setDetectedLanguage] = useState<string | null>(null);

  const [history, setHistory] = useState<HistoryEntry[]>(loadSavedHistory);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, darkMode ? 'dark' : 'light');
    } catch {
      // Ignore storage quota errors
    }
  }, [darkMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history.slice(0, 20)));
    } catch {
      // Ignore storage quota errors
    }
  }, [history]);

  const handleAddHistory = (entry: HistoryEntry) => {
    setHistory((prev) => [entry, ...prev].slice(0, 20));
  };

  const handleRestoreHistory = (entry: HistoryEntry) => {
    setMode('text');
    setSourceLang(entry.sourceLang);
    setTargetLang(entry.targetLang);
    setSourceText(entry.sourceText);
    setTranslatedText(entry.translatedText);
    setDetectedLanguage(entry.detectedLanguage ?? null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDeleteHistory = (id: string) => {
    setHistory((prev) => prev.filter((item) => item.id !== id));
  };

  const handleClearHistory = () => {
    setHistory([]);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors">
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm">
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          <a
            href="#workbench"
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            LexisFlow
          </a>

          <nav
            aria-label="Primary"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300"
          >
            <a
              href="#workbench"
              onClick={() => setMode('text')}
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Text Translator
            </a>
            <a
              href="#workbench"
              onClick={() => setMode('file')}
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Files &amp; OCR
            </a>
            <a
              href="#history"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              History
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
              className="px-3.5 py-2 min-h-[40px] inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0 transition-colors"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              <span>{darkMode ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-12">
        {/* Workbench Section */}
        <section id="workbench" className="space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="max-w-2xl">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 [text-wrap:balance]">
                AI Language Translator
              </h1>
            </div>

            {/* Segmented Mode Switcher */}
            <div
              role="tablist"
              aria-label="Translation input mode"
              className="grid grid-cols-2 sm:inline-flex items-center gap-1 p-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900 w-full sm:w-auto shrink-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'text'}
                onClick={() => setMode('text')}
                className={`min-w-0 px-2.5 sm:px-4 py-2 min-h-[40px] inline-flex items-center justify-center gap-1.5 sm:gap-2 rounded-lg text-xs sm:text-sm font-medium whitespace-nowrap transition-colors ${
                  mode === 'text'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Globe className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                <span className="truncate">Text &amp; Long Content</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'file'}
                onClick={() => setMode('file')}
                className={`min-w-0 px-2.5 sm:px-4 py-2 min-h-[40px] inline-flex items-center justify-center gap-1.5 sm:gap-2 rounded-lg text-xs sm:text-sm font-medium whitespace-nowrap transition-colors ${
                  mode === 'file'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                <span className="truncate">Images &amp; Documents</span>
              </button>
            </div>
          </div>

          {mode === 'text' ? (
            <TextTranslator
              sourceLang={sourceLang}
              targetLang={targetLang}
              sourceText={sourceText}
              translatedText={translatedText}
              detectedLanguage={detectedLanguage}
              onSourceLangChange={setSourceLang}
              onTargetLangChange={setTargetLang}
              onSourceTextChange={setSourceText}
              onTranslatedTextChange={setTranslatedText}
              onDetectedLanguageChange={setDetectedLanguage}
              onAddHistory={handleAddHistory}
            />
          ) : (
            <FileTranslator
              sourceLang={sourceLang}
              targetLang={targetLang}
              onSourceLangChange={setSourceLang}
              onTargetLangChange={setTargetLang}
              onAddHistory={handleAddHistory}
            />
          )}
        </section>

        {/* Recent Translations History */}
        <TranslationHistory
          entries={history}
          onRestore={handleRestoreHistory}
          onDelete={handleDeleteHistory}
          onClearAll={handleClearHistory}
        />
      </main>

      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 py-6 mt-12">
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
          <span>LexisFlow AI Translator</span>
          <div className="flex items-center gap-4">
            <a
              href="#workbench"
              onClick={() => setMode('text')}
              className="hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
            >
              Text Translator
            </a>
            <a
              href="#workbench"
              onClick={() => setMode('file')}
              className="hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
            >
              Document &amp; Image OCR
            </a>
            <a
              href="#history"
              className="hover:text-slate-900 dark:hover:text-slate-200 transition-colors"
            >
              History
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
