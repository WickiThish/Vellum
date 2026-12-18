import { useState } from 'react';
import { ChevronLeft, ChevronRight, List, X } from 'lucide-react';
import type { ParsedEpubBook } from '../lib/epubEngine';
import { PAPER_PRESETS, type TransformSettings } from '../lib/presets';

interface EpubReaderViewProps {
  book: ParsedEpubBook;
  currentChapter: number; // 1-based
  scale: number;
  settings: TransformSettings;
  focusMode: boolean;
  onSelectChapter: (chapterNum: number) => void;
  onTouchStart: (e: React.TouchEvent) => void;
  onTouchEnd: (e: React.TouchEvent) => void;
}

export function EpubReaderView({
  book,
  currentChapter,
  scale,
  settings,
  focusMode,
  onSelectChapter,
  onTouchStart,
  onTouchEnd,
}: EpubReaderViewProps) {
  const [tocOpen, setTocOpen] = useState(false);

  const preset = PAPER_PRESETS[settings.presetId] ?? PAPER_PRESETS['true-dark'];
  const chapter = book.chapters[currentChapter - 1] ?? book.chapters[0];
  const bgHex = settings.showOriginal ? '#FFFFFF' : preset.paperHex;
  const inkHex = settings.showOriginal ? '#141414' : preset.inkHex;
  const linkHex = settings.showOriginal
    ? '#1A4B8C'
    : preset.isDark
      ? '#8AB4F8'
      : '#1A4B8C';

  const fontSizePx = Math.max(13, Math.min(34, Math.round(18 * scale)));

  return (
    <>
      <main
        className={`reader-canvas epub-canvas ${focusMode ? 'reader-canvas--focus' : ''}`}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <article
          className="epub-sheet"
          style={
            {
              backgroundColor: bgHex,
              color: inkHex,
              fontSize: `${fontSizePx}px`,
              '--epub-link': linkHex,
            } as React.CSSProperties
          }
        >
          <div className="epub-chapter-header">
            <span className="epub-chapter-meta">
              {book.title}
              {book.author ? ` · ${book.author}` : ''}
            </span>
            <span className="epub-chapter-count">
              Chapter {currentChapter} of {book.chapters.length}
            </span>
          </div>

          <div
            className="epub-content"
            // HTML has been sanitized in epubEngine.ts (scripts/iframes/handlers stripped)
            dangerouslySetInnerHTML={{ __html: chapter?.html ?? '' }}
          />
        </article>
      </main>

      <nav className="paged-nav-bar" aria-label="Chapter navigation">
        <button
          type="button"
          className="paged-nav-btn"
          onClick={() => setTocOpen(true)}
          aria-label="Open chapters list"
          title="Chapters"
        >
          <List size={17} />
          <span>Chapters</span>
        </button>

        <button
          type="button"
          className="paged-nav-btn"
          disabled={currentChapter <= 1}
          onClick={() => onSelectChapter(currentChapter - 1)}
          aria-label="Previous chapter"
        >
          <ChevronLeft size={18} />
          <span>Prev</span>
        </button>

        <span className="paged-nav-status">
          {currentChapter} / {book.chapters.length}
        </span>

        <button
          type="button"
          className="paged-nav-btn"
          disabled={currentChapter >= book.chapters.length}
          onClick={() => onSelectChapter(currentChapter + 1)}
          aria-label="Next chapter"
        >
          <span>Next</span>
          <ChevronRight size={18} />
        </button>
      </nav>

      {tocOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setTocOpen(false)}
        >
          <aside
            className="modal-card toc-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Table of Contents"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h2>Chapters ({book.chapters.length})</h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setTocOpen(false)}
                aria-label="Close chapters list"
              >
                <X size={17} />
              </button>
            </div>

            <div className="toc-list">
              {book.chapters.map((ch) => {
                const active = ch.index === currentChapter;
                return (
                  <button
                    key={ch.id + ch.index}
                    type="button"
                    className={`toc-item ${active ? 'toc-item--active' : ''}`}
                    onClick={() => {
                      onSelectChapter(ch.index);
                      setTocOpen(false);
                    }}
                  >
                    <span className="toc-item-num">{ch.index}</span>
                    <span className="toc-item-title">{ch.title}</span>
                  </button>
                );
              })}
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
