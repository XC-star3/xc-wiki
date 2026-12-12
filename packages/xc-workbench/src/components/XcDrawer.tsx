import React, { useCallback, useEffect, useId, useRef } from 'react';

export interface XcDrawerProps {
  open: boolean;
  side?: 'left' | 'right';
  title: string;
  eyebrow?: string;
  widthCss?: string;
  onClose: () => void;
  onRequestClose?: () => boolean;
  headerExtra?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}

/**
 * Native <dialog> horizontal scroll-snap drawer following Modern Web Guidance:
 * - Uses showModal() (no role="dialog" or aria-modal).
 * - Horizontal CSS scroll-snap mandatory with 100svh sheet.
 * - Scroll-driven backdrop animation with JS scroll fallback.
 * - scroll-initial-target: nearest with double-rAF jump-scroll fallback.
 * - IntersectionObserver (root: dialog) as the source of truth for open/closed state.
 */
export const XcDrawer: React.FC<XcDrawerProps> = ({
  open,
  side = 'right',
  title,
  eyebrow,
  widthCss,
  onClose,
  onRequestClose,
  headerExtra,
  children,
  className,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const isOpenStateRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const onRequestCloseRef = useRef(onRequestClose);
  onCloseRef.current = onClose;
  onRequestCloseRef.current = onRequestClose;

  const getClosedScrollLeft = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return 0;
    return side === 'left' ? Math.max(0, scroller.scrollWidth - scroller.clientWidth) : 0;
  }, [side]);

  const getOpenScrollLeft = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return 0;
    return side === 'left' ? 0 : Math.max(0, scroller.scrollWidth - scroller.clientWidth);
  }, [side]);

  const requestSlideClose = useCallback(() => {
    if (onRequestCloseRef.current && !onRequestCloseRef.current()) {
      return;
    }
    const scroller = scrollerRef.current;
    if (!scroller) {
      dialogRef.current?.close();
      return;
    }
    scroller.scrollTo({ left: getClosedScrollLeft(), behavior: 'auto' });
  }, [getClosedScrollLeft]);

  // Open / close synchronization
  useEffect(() => {
    const dialog = dialogRef.current;
    const scroller = scrollerRef.current;
    if (!dialog || !scroller) return;

    let cancelled = false;

    const openDrawer = async () => {
      if (!dialog.open) {
        dialog.showModal();
      }
      if (!CSS.supports('scroll-initial-target', 'nearest')) {
        scroller.scrollTo({ left: getClosedScrollLeft(), behavior: 'instant' as ScrollBehavior });
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
      }
      if (!cancelled && dialog.open) {
        scroller.scrollTo({ left: getOpenScrollLeft(), behavior: 'auto' });
      }
    };

    if (open && !dialog.open) {
      void openDrawer();
    } else if (!open && dialog.open) {
      scroller.scrollTo({ left: getClosedScrollLeft(), behavior: 'auto' });
    }

    return () => {
      cancelled = true;
    };
  }, [open, getClosedScrollLeft, getOpenScrollLeft]);

  // IntersectionObserver + scroll backdrop fallback + click/cancel dismissal
  useEffect(() => {
    const dialog = dialogRef.current;
    const scroller = scrollerRef.current;
    const sheet = sheetRef.current;
    if (!dialog || !scroller || !sheet) return;

    const visibleThreshold = Math.min(0.05, 1 / Math.max(1, window.innerWidth));
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        if (entry.intersectionRatio < visibleThreshold && dialog.open && isOpenStateRef.current) {
          isOpenStateRef.current = false;
          dialog.close();
          onCloseRef.current();
        } else if (entry.intersectionRatio >= visibleThreshold) {
          isOpenStateRef.current = true;
        }
      },
      { root: dialog, threshold: [visibleThreshold, 1] },
    );
    observer.observe(sheet);

    const supportsScrollTimeline = CSS.supports('animation-timeline: scroll()');
    const onScroll = () => {
      if (supportsScrollTimeline) return;
      const width = Math.max(1, sheet.offsetWidth);
      const ratio =
        side === 'left'
          ? 1 - scroller.scrollLeft / width
          : scroller.scrollLeft / width;
      dialog.style.setProperty('--drawer-backdrop', String(Math.max(0, Math.min(1, ratio))));
    };
    if (!supportsScrollTimeline) {
      scroller.addEventListener('scroll', onScroll, { passive: true });
    }

    const onDialogClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && !sheet.contains(target)) {
        requestSlideClose();
      }
    };

    const onCancel = (event: Event) => {
      if (event.cancelable) {
        event.preventDefault();
        requestSlideClose();
      }
    };

    const onNativeClose = () => {
      isOpenStateRef.current = false;
      dialog.returnValue = '';
      onCloseRef.current();
    };

    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onNativeClose);

    return () => {
      observer.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      dialog.removeEventListener('click', onDialogClick);
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onNativeClose);
    };
  }, [side, requestSlideClose]);

  const inlineStyle = widthCss
    ? ({ '--xc-drawer-width': widthCss } as React.CSSProperties)
    : undefined;

  return (
    <dialog
      ref={dialogRef}
      className={`xc-drawer xc-drawer--${side}${className ? ` ${className}` : ''}`}
      aria-labelledby={titleId}
      style={inlineStyle}
    >
      <div ref={scrollerRef} className="xc-drawer__scroller">
        <section ref={sheetRef} className="xc-drawer__sheet">
          <header className="xc-drawer__header">
            <div style={{ minWidth: 0 }}>
              {eyebrow ? (
                <p className="xc-eyebrow" style={{ color: 'var(--xc-command-muted)' }}>
                  {eyebrow}
                </p>
              ) : null}
              <h1
                id={titleId}
                style={{
                  margin: 0,
                  fontSize: '16px',
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {title}
              </h1>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {headerExtra}
              <button
                type="button"
                className="xc-btn xc-btn--chrome xc-btn--compact"
                aria-label={`关闭${title}`}
                onClick={requestSlideClose}
                autoFocus
              >
                关闭
              </button>
            </div>
          </header>
          <div className="xc-drawer__body">{children}</div>
        </section>
      </div>
    </dialog>
  );
};
