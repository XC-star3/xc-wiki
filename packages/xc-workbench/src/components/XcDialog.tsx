import React, { useEffect, useId, useRef } from 'react';

let cachedSupportsDisplayTransition: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (cachedSupportsDisplayTransition !== undefined) {
    return cachedSupportsDisplayTransition;
  }
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedSupportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedSupportsDisplayTransition;
}

function supportsTopLayerExit(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      window.CSS?.supports?.('overlay', 'auto') &&
      canTransitionDisplay(),
  );
}

export async function closeDialogWithTransition(dialog: HTMLDialogElement): Promise<void> {
  if (!dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = typeof dialog.getAnimations === 'function' ? dialog.getAnimations({ subtree: true }) : [];
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise<void>((resolve) => setTimeout(resolve, 400)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }
  if (dialog.open) {
    dialog.close();
  }
}

export interface XcDialogProps {
  open: boolean;
  title: string;
  eyebrow?: string;
  closedBy?: 'any' | 'closerequest' | 'none';
  onClose: (returnValue: string) => void;
  onCancel?: (event: Event) => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}

/**
 * Native modal <dialog> wrapper following Modern Web Guidance:
 * - No role="dialog" or aria-modal (native showModal() provides them).
 * - Resets dialog.returnValue on close.
 * - Top-layer exit animation fallback via data-closing + getAnimations().
 */
export const XcDialog: React.FC<XcDialogProps> = ({
  open,
  title,
  eyebrow,
  closedBy = 'closerequest',
  onClose,
  onCancel,
  children,
  footer,
  className,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  const onCancelRef = useRef(onCancel);
  onCloseRef.current = onClose;
  onCancelRef.current = onCancel;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.removeAttribute('data-closing');
      dialog.showModal();
    } else if (!open && dialog.open) {
      void closeDialogWithTransition(dialog);
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      const value = dialog.returnValue;
      dialog.returnValue = '';
      dialog.removeAttribute('data-closing');
      onCloseRef.current(value);
    };

    const handleCancel = (event: Event) => {
      if (onCancelRef.current) {
        onCancelRef.current(event);
        if (event.defaultPrevented) return;
      }
      if (closedBy === 'none') {
        event.preventDefault();
        return;
      }
      if (event.cancelable) {
        event.preventDefault();
        void closeDialogWithTransition(dialog);
      }
    };

    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('cancel', handleCancel);

    // Progressive fallback for closedby="any" when closedBy is unsupported
    let cleanupOutside: (() => void) | undefined;
    if (closedBy === 'any' && !('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          void closeDialogWithTransition(dialog);
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onDown);
      dialog.addEventListener('pointerup', onUp);
      cleanupOutside = () => {
        dialog.removeEventListener('pointerdown', onDown);
        dialog.removeEventListener('pointerup', onUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('cancel', handleCancel);
      cleanupOutside?.();
    };
  }, [closedBy]);

  return (
    <dialog
      ref={dialogRef}
      className={`xc-dialog${className ? ` ${className}` : ''}`}
      aria-labelledby={titleId}
      {...({ closedby: closedBy } as Record<string, string>)}
    >
      <div className="xc-dialog__header">
        <div>
          {eyebrow ? <p className="xc-eyebrow">{eyebrow}</p> : null}
          <h1 id={titleId} className="xc-dialog__title">
            {title}
          </h1>
        </div>
        <button
          type="button"
          className="xc-btn xc-btn--outline xc-btn--compact"
          aria-label="Close dialog"
          onClick={() => {
            const d = dialogRef.current;
            if (d) void closeDialogWithTransition(d);
          }}
        >
          关闭
        </button>
      </div>
      <div className="xc-dialog__body">{children}</div>
      {footer ? <div className="xc-dialog__footer">{footer}</div> : null}
    </dialog>
  );
};

export interface XcConfirmDialogProps {
  open: boolean;
  title: string;
  eyebrow?: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const XcConfirmDialog: React.FC<XcConfirmDialogProps> = ({
  open,
  title,
  eyebrow = 'CONFIRMATION',
  message,
  confirmLabel,
  cancelLabel = '取消',
  danger = false,
  onConfirm,
  onCancel,
}) => {
  return (
    <XcDialog
      open={open}
      title={title}
      eyebrow={eyebrow}
      onClose={(val) => {
        if (val === 'confirm') {
          onConfirm();
        } else {
          onCancel();
        }
      }}
      footer={
        <>
          <form method="dialog" style={{ display: 'flex', gap: '8px' }}>
            <button
              type="submit"
              value="cancel"
              className="xc-btn xc-btn--outline"
              autoFocus
            >
              {cancelLabel}
            </button>
            <button
              type="submit"
              value="confirm"
              className={`xc-btn ${danger ? 'xc-btn--danger' : 'xc-btn--primary'}`}
            >
              {confirmLabel}
            </button>
          </form>
        </>
      }
    >
      <p style={{ margin: 0 }}>{message}</p>
    </XcDialog>
  );
};
