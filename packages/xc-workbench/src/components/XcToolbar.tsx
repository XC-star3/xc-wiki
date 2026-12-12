import React, { useEffect, useId, useRef, useState } from 'react';

export interface XcToolbarItem {
  id: string;
  label: string;
  title?: string;
  icon?: React.ReactNode;
  iconOnly?: boolean;
  /** Provide boolean for stateful toggles (sets aria-pressed); omit for one-shot actions. */
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export interface XcToolbarGroup {
  id: string;
  label: string;
  items: XcToolbarItem[];
}

export interface XcToolbarProps {
  label: string;
  controlsId?: string;
  orientation?: 'horizontal' | 'vertical';
  groups: XcToolbarGroup[];
  statusMessage?: string;
  className?: string;
}

/**
 * Accessible toolbar following Modern Web Guidance:
 * - role="toolbar", role="group", role="separator"
 * - focusgroup="toolbar wrap" (or "toolbar wrap block") with JS roving-tabindex fallback
 *   installed ONLY when !('focusGroup' in HTMLElement.prototype).
 * - aria-pressed ONLY on stateful toggle buttons.
 * - aria-disabled="true" (instead of disabled) so controls stay arrow-reachable.
 * - External <p role="status"> live region outside the toolbar.
 * - title -> popover="hint" + interestfor upgrade ONLY when supported natively.
 */
export const XcToolbar: React.FC<XcToolbarProps> = ({
  label,
  controlsId,
  orientation = 'horizontal',
  groups,
  statusMessage = '',
  className,
}) => {
  const barRef = useRef<HTMLDivElement | null>(null);
  const [internalStatus, setInternalStatus] = useState('');
  const hintPrefix = useId().replace(/:/g, '');

  // Roving tabindex fallback ONLY when native focusgroup is unsupported
  useEffect(() => {
    const bar = barRef.current;
    if (!bar || 'focusGroup' in HTMLElement.prototype) return;

    const getItems = () =>
      Array.from(bar.querySelectorAll<HTMLButtonElement>('button.xc-toolbar__btn'));

    const syncInitial = () => {
      const items = getItems();
      const hasTabZero = items.some((b) => b.tabIndex === 0);
      if (!hasTabZero) {
        items.forEach((b, i) => {
          b.tabIndex = i === 0 ? 0 : -1;
        });
      }
    };
    syncInitial();

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const items = getItems();
      if (items.includes(target as HTMLButtonElement)) {
        items.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const vertical = bar.getAttribute('aria-orientation') === 'vertical';
      const rtl = getComputedStyle(bar).direction === 'rtl';
      const steps: Record<string, number> = vertical
        ? { ArrowDown: 1, ArrowUp: -1 }
        : { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 };

      const items = getItems();
      if (items.length === 0) return;

      const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
      let nextIndex = -1;

      if (e.key in steps) {
        const delta = steps[e.key] ?? 0;
        const start = currentIndex === -1 ? 0 : currentIndex;
        nextIndex = (start + delta + items.length) % items.length;
      } else if (e.key === 'Home') {
        nextIndex = 0;
      } else if (e.key === 'End') {
        nextIndex = items.length - 1;
      }

      if (nextIndex >= 0) {
        e.preventDefault();
        const target = items[nextIndex];
        if (target) {
          items.forEach((b) => {
            b.tabIndex = b === target ? 0 : -1;
          });
          target.focus();
        }
      }
    };

    bar.addEventListener('focusin', onFocusIn);
    bar.addEventListener('keydown', onKeyDown);
    return () => {
      bar.removeEventListener('focusin', onFocusIn);
      bar.removeEventListener('keydown', onKeyDown);
    };
  }, [groups]);

  // Upgrade title -> popover="hint" + interestfor ONLY when both are natively supported
  useEffect(() => {
    const bar = barRef.current;
    if (
      !bar ||
      !('interestForElement' in HTMLButtonElement.prototype) ||
      !CSS.supports('position-area', 'block-end')
    ) {
      return;
    }

    const createdHints: Array<{ tip: HTMLElement; btn: HTMLButtonElement; titleText: string; addedDescribedBy: boolean; addedLabelledBy: boolean }> = [];
    const buttons = bar.querySelectorAll<HTMLButtonElement>('button[title]');
    buttons.forEach((b, idx) => {
      const titleText = b.getAttribute('title');
      if (!titleText) return;
      const tip = document.createElement('div');
      tip.id = `xc-hint-${hintPrefix}-${idx}`;
      tip.className = 'xc-hint-popover';
      tip.textContent = titleText;
      tip.setAttribute('popover', 'hint');
      tip.setAttribute('data-orientation', orientation);

      let addedDescribedBy = false;
      let addedLabelledBy = false;
      const accessibleName = (b.getAttribute('aria-label') || b.textContent || '').trim();
      if (accessibleName && accessibleName !== titleText.trim()) {
        tip.setAttribute('role', 'tooltip');
        if (!b.hasAttribute('aria-describedby')) {
          b.setAttribute('aria-describedby', tip.id);
          addedDescribedBy = true;
        }
      } else if (!accessibleName) {
        b.setAttribute('aria-labelledby', tip.id);
        addedLabelledBy = true;
      }

      b.setAttribute('interestfor', tip.id);
      b.removeAttribute('title');
      document.body.appendChild(tip);
      createdHints.push({ tip, btn: b, titleText, addedDescribedBy, addedLabelledBy });
    });

    return () => {
      createdHints.forEach(({ tip, btn, titleText, addedDescribedBy, addedLabelledBy }) => {
        btn.setAttribute('title', titleText);
        btn.removeAttribute('interestfor');
        if (addedDescribedBy) btn.removeAttribute('aria-describedby');
        if (addedLabelledBy) btn.removeAttribute('aria-labelledby');
        tip.remove();
      });
    };
  }, [groups, orientation, hintPrefix]);

  const focusGroupAttr = orientation === 'vertical' ? 'toolbar wrap block' : 'toolbar wrap';
  const announced = statusMessage || internalStatus;

  return (
    <>
      <div
        ref={barRef}
        role="toolbar"
        aria-label={label}
        aria-controls={controlsId}
        aria-orientation={orientation === 'vertical' ? 'vertical' : undefined}
        className={`xc-toolbar${className ? ` ${className}` : ''}`}
        {...({ focusgroup: focusGroupAttr } as Record<string, string>)}
      >
        {groups.map((group, groupIndex) => (
          <React.Fragment key={group.id}>
            {groupIndex > 0 ? (
              <span
                role="separator"
                aria-orientation={orientation === 'vertical' ? 'horizontal' : 'vertical'}
                className="xc-toolbar__separator"
              />
            ) : null}
            <div role="group" aria-label={group.label} className="xc-toolbar__group">
              {group.items.map((item) => {
                const isToggle = item.pressed !== undefined;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="xc-toolbar__btn"
                    aria-label={item.iconOnly ? item.label : undefined}
                    aria-pressed={isToggle ? (item.pressed ? 'true' : 'false') : undefined}
                    aria-disabled={item.disabled ? 'true' : undefined}
                    title={item.title ?? (item.iconOnly ? item.label : undefined)}
                    onClick={() => {
                      if (item.disabled) return;
                      item.onClick();
                      if (!isToggle) {
                        setInternalStatus(item.label);
                      }
                    }}
                  >
                    {item.icon}
                    {!item.iconOnly ? <span>{item.label}</span> : null}
                  </button>
                );
              })}
            </div>
          </React.Fragment>
        ))}
      </div>
      <p role="status" className="xc-sr-status">
        {announced}
      </p>
    </>
  );
};
