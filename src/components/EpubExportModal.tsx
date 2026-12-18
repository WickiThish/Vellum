import { useState } from 'react';
import { CheckCircle2, Download, X } from 'lucide-react';
import type { ParsedEpubBook } from '../lib/epubEngine';
import {
  exportEpubToVectorPdf,
  exportStyledEpub,
  triggerFileDownload,
  type EpubExportProgress,
} from '../lib/epubExporter';
import { PAPER_PRESETS, type TransformSettings } from '../lib/presets';

type EpubOutputFormat = 'epub' | 'pdf';

interface EpubExportModalProps {
  book: ParsedEpubBook;
  originalBytes: Uint8Array;
  fileName: string;
  settings: TransformSettings;
  onClose: () => void;
}

export function EpubExportModal({
  book,
  originalBytes,
  fileName,
  settings,
  onClose,
}: EpubExportModalProps) {
  const [format, setFormat] = useState<EpubOutputFormat>('epub');
  const [progress, setProgress] = useState<EpubExportProgress | null>(null);
  const [doneFileName, setDoneFileName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const preset = PAPER_PRESETS[settings.presetId] ?? PAPER_PRESETS['true-dark'];
  const isExporting = progress !== null && !doneFileName;

  async function handleExport() {
    setError(null);
    setDoneFileName(null);
    setProgress({
      current: 1,
      total: Math.max(1, book.chapters.length),
      label: format === 'epub' ? 'Styling EPUB chapters…' : 'Converting EPUB to Vector PDF…',
    });

    try {
      if (format === 'epub') {
        const result = await exportStyledEpub(
          originalBytes,
          settings,
          fileName,
          (p) => setProgress(p)
        );
        triggerFileDownload(result.bytes, result.fileName, 'application/epub+zip');
        setDoneFileName(result.fileName);
      } else {
        const result = await exportEpubToVectorPdf(
          book,
          settings,
          fileName,
          (p) => setProgress(p)
        );
        triggerFileDownload(result.bytes, result.fileName, 'application/pdf');
        setDoneFileName(result.fileName);
      }
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : 'Could not export EPUB.');
      setProgress(null);
    }
  }

  const pct = progress
    ? Math.round((progress.current / Math.max(1, progress.total)) * 100)
    : 0;

  return (
    <div className="modal-backdrop" role="presentation" onClick={isExporting ? undefined : onClose}>
      <div
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="epub-export-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="epub-export-title">Export / Convert EPUB</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={isExporting}
            aria-label="Close export dialog"
          >
            <X size={17} />
          </button>
        </div>

        <p className="modal-desc">
          Export <strong>{book.title}</strong> ({book.chapters.length}{' '}
          {book.chapters.length === 1 ? 'chapter' : 'chapters'}) styled in{' '}
          <strong>{preset.name}</strong> as either an EPUB or a searchable True Vector PDF.
        </p>

        <div className="export-summary">
          <span
            className="preset-swatch preset-swatch--lg"
            style={{ backgroundColor: preset.paperHex, borderColor: preset.inkHex }}
          >
            <span className="preset-swatch-ink" style={{ backgroundColor: preset.inkHex }} />
          </span>
          <div>
            <div className="export-summary-title">{preset.name}</div>
            <div className="export-summary-sub">
              {preset.paperHex} background · {preset.inkHex} ink · Un-inverted images
            </div>
          </div>
        </div>

        <fieldset className="quality-fieldset" disabled={isExporting}>
          <legend className="section-label">Output Format</legend>
          <div className="quality-options">
            <label className="quality-option">
              <input
                type="radio"
                name="epub-output-format"
                value="epub"
                checked={format === 'epub'}
                onChange={() => setFormat('epub')}
              />
              <div>
                <div className="quality-title">Styled EPUB (.epub)</div>
                <div className="quality-sub">
                  Injects Vellum theme CSS into the EPUB. Keeps reflowable text and original images.
                </div>
              </div>
            </label>
            <label className="quality-option">
              <input
                type="radio"
                name="epub-output-format"
                value="pdf"
                checked={format === 'pdf'}
                onChange={() => setFormat('pdf')}
              />
              <div>
                <div className="quality-title">True Vector PDF (.pdf)</div>
                <div className="quality-sub">
                  Converts chapters into a cleanly typeset, searchable PDF in {preset.name} mode.
                </div>
              </div>
            </label>
          </div>
        </fieldset>

        {isExporting && progress && (
          <div className="export-progress" aria-live="polite">
            <div className="export-progress-row">
              <span>{progress.label}</span>
              <span>{pct}%</span>
            </div>
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${pct}%` }} />
            </div>
          </div>
        )}

        {doneFileName && (
          <div className="export-success" role="status">
            <CheckCircle2 size={18} aria-hidden="true" />
            <span>
              Saved <strong>{doneFileName}</strong>
            </span>
          </div>
        )}

        {error && (
          <p className="dropzone-error" role="alert">
            {error}
          </p>
        )}

        <div className="modal-actions">
          <button
            type="button"
            className="btn btn--secondary"
            onClick={onClose}
            disabled={isExporting}
          >
            {doneFileName ? 'Done' : 'Cancel'}
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={handleExport}
            disabled={isExporting}
          >
            <Download size={16} aria-hidden="true" />
            {isExporting
              ? 'Exporting…'
              : doneFileName
                ? 'Download Again'
                : format === 'epub'
                  ? 'Download EPUB'
                  : 'Download PDF'}
          </button>
        </div>
      </div>
    </div>
  );
}
