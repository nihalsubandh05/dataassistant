import pdf from 'pdf-parse/lib/pdf-parse.js';
import { UnsupportedFileError } from './parseFile.js';

/** File extensions we treat as unstructured documents (retrieval, not queries). */
export const DOCUMENT_EXTENSIONS = ['pdf', 'md', 'markdown'] as const;

export function extensionOf(filename: string): string {
  return filename.toLowerCase().split('.').pop() ?? '';
}

/** True when an uploaded file should be ingested as a document, not a table. */
export function isDocumentFile(filename: string): boolean {
  return (DOCUMENT_EXTENSIONS as readonly string[]).includes(extensionOf(filename));
}

export interface ExtractedDocument {
  text: string;
  pageCount: number;
}

/** Extract plain text from a document buffer (PDF today; Markdown/text passthrough). */
export async function extractDocumentText(
  filename: string,
  buffer: Buffer,
): Promise<ExtractedDocument> {
  const ext = extensionOf(filename);
  if (ext === 'pdf') {
    const parsed = await pdf(buffer);
    return { text: parsed.text ?? '', pageCount: parsed.numpages ?? 0 };
  }
  if (ext === 'md' || ext === 'markdown') {
    return { text: buffer.toString('utf8'), pageCount: 0 };
  }
  throw new UnsupportedFileError(`"${ext}" is not a supported document type.`);
}

export interface TextChunk {
  ordinal: number;
  content: string;
  page: number | null;
}

/**
 * Split document text into overlapping passages for embedding. Paragraph-aware:
 * packs whole paragraphs up to `maxChars`, carrying a small tail of overlap so a
 * fact that straddles a boundary is still retrievable. A single oversized
 * paragraph is hard-split. Page tracking is best-effort (null for now).
 */
export function chunkText(
  text: string,
  opts: { maxChars?: number; overlap?: number } = {},
): TextChunk[] {
  const maxChars = opts.maxChars ?? 1200;
  const overlap = opts.overlap ?? 200;
  const clean = text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];

  const paragraphs = clean.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let buf = '';

  const flush = () => {
    const t = buf.trim();
    if (t) chunks.push(t);
  };

  for (const para of paragraphs) {
    // A paragraph bigger than one chunk: flush, then hard-split it.
    if (para.length > maxChars) {
      flush();
      buf = '';
      const step = Math.max(1, maxChars - overlap);
      for (let i = 0; i < para.length; i += step) chunks.push(para.slice(i, i + maxChars));
      continue;
    }
    if (buf && buf.length + para.length + 2 > maxChars) {
      flush();
      buf = overlap > 0 ? buf.slice(-overlap) : '';
    }
    buf += (buf ? '\n\n' : '') + para;
  }
  flush();

  return chunks.map((content, ordinal) => ({ ordinal, content, page: null }));
}
