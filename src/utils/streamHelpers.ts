export interface StreamEvent {
  type: 'status' | 'extracted' | 'meta' | 'chunk' | 'done' | 'no_text' | 'error';
  stage?: string;
  message?: string;
  kind?: string;
  extractedText?: string;
  unreadableNotice?: string | null;
  pageCount?: number | null;
  usedOcr?: boolean;
  detectedLanguage?: string | null;
  isMixedLanguage?: boolean;
  totalChunks?: number;
  index?: number;
  translatedChunk?: string;
  separatorAfter?: string;
  fullTranslation?: string;
}

export async function consumeNdjsonStream(
  response: Response,
  onEvent: (event: StreamEvent) => void
): Promise<void> {
  if (!response.ok) {
    let errorMessage = `Request failed (${response.status})`;
    try {
      const json = (await response.json()) as { error?: string };
      if (json.error) errorMessage = json.error;
    } catch {
      // Ignore JSON parse error on non-JSON error responses
    }
    throw new Error(errorMessage);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('Streaming response body is unavailable.');
  }

  const decoder = new TextDecoder();
  let buffer = '';

  const parseEventLine = (line: string): StreamEvent => {
    try {
      return JSON.parse(line) as StreamEvent;
    } catch {
      throw new Error('Received an invalid response from the translation server. Please try again.');
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      onEvent(parseEventLine(line));
    }
  }

  const remaining = buffer.trim();
  if (remaining) {
    onEvent(parseEventLine(remaining));
  }
}

export function countWordsAndChars(text: string): { words: number; chars: number } {
  const chars = text.length;
  const trimmed = text.trim();
  if (!trimmed) {
    return { words: 0, chars: 0 };
  }
  const words = trimmed.split(/\s+/).length;
  return { words, chars };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function downloadTextFile(
  content: string,
  baseName: string,
  extension: 'txt' | 'md'
): void {
  const sanitized = baseName.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'translation';
  const filename = `${sanitized}.${extension}`;
  const mime = extension === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
