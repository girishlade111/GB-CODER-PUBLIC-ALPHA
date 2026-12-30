import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Check, ChevronDown, Loader2, X } from 'lucide-react';

export type VscButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type VscButtonSize = 'xs' | 'sm' | 'md';

export interface VscButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: VscButtonVariant;
  size?: VscButtonSize;
  loading?: boolean;
  icon?: React.ReactNode;
}

const BUTTON_VARIANTS: Record<VscButtonVariant, string> = {
  primary:
    'bg-accent text-accent-fg border border-accent hover:bg-accent-hover disabled:bg-accent-disabled disabled:border-stroke-subtle disabled:text-content-muted',
  secondary:
    'bg-surface-raised text-content-primary border border-stroke-strong hover:bg-surface-hover disabled:opacity-50',
  ghost:
    'bg-transparent text-content-secondary border border-transparent hover:bg-surface-hover hover:text-content-primary disabled:opacity-50',
  danger:
    'bg-danger text-white border border-danger hover:opacity-90 disabled:opacity-50',
};

const BUTTON_SIZES: Record<VscButtonSize, string> = {
  xs: 'h-7 px-2.5 text-[11px] gap-1.5 rounded-[4px]',
  sm: 'h-8 px-3 text-xs gap-1.5 rounded-[4px]',
  md: 'h-9 px-4 text-xs gap-2 rounded-[6px]',
};

export const VscButton: React.FC<VscButtonProps> = ({
  variant = 'secondary',
  size = 'sm',
  loading = false,
  disabled,
  icon,
  children,
  className = '',
  type = 'button',
  ...rest
}) => (
  <button
    type={type}
    disabled={disabled || loading}
    aria-busy={loading || undefined}
    className={`inline-flex items-center justify-center font-medium transition-colors select-none cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`}
    {...rest}
  >
    {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden /> : icon}
    {children}
  </button>
);

export interface VscInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
  leadingIcon?: React.ReactNode;
  trailingElement?: React.ReactNode;
}

export const VscInput = React.forwardRef<HTMLInputElement, VscInputProps>(
  ({ label, error, hint, leadingIcon, trailingElement, id, className = '', ...rest }, ref) => {
    const generatedId = useId();
    const inputId = id ?? generatedId;

    return (
      <div className="flex flex-col gap-1">
        {label && (
          <label htmlFor={inputId} className="text-[11px] font-medium text-content-secondary">
            {label}
          </label>
        )}
        <div className="relative flex items-center">
          {leadingIcon && (
            <span className="pointer-events-none absolute left-2.5 text-content-muted" aria-hidden>
              {leadingIcon}
            </span>
          )}
          <input
            ref={ref}
            id={inputId}
            aria-invalid={Boolean(error) || undefined}
            className={`w-full rounded-[4px] border bg-[var(--vscode-input-background)] py-1.5 text-xs text-[var(--vscode-input-foreground)] placeholder:text-[var(--vscode-input-placeholderForeground)] transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50 ${
              leadingIcon ? 'pl-8' : 'pl-2.5'
            } ${trailingElement ? 'pr-8' : 'pr-2.5'} ${
              error
                ? 'border-danger focus:border-danger'
                : 'border-[var(--vscode-input-border)] focus:border-accent'
            } ${className}`}
            {...rest}
          />
          {trailingElement && (
            <span className="absolute right-2 flex items-center">{trailingElement}</span>
          )}
        </div>
        {error ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-danger" role="alert">
            <AlertCircle className="h-3 w-3 shrink-0" aria-hidden />
            {error}
          </span>
        ) : hint ? (
          <span className="text-[11px] text-content-muted">{hint}</span>
        ) : null}
      </div>
    );
  },
);
VscInput.displayName = 'VscInput';

export interface VscSelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface VscSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: VscSelectOption[];
  ariaLabel: string;
  label?: string;
  id?: string;
  testId?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Accessible custom ARIA listbox select replacing native <select> controls.
 * Supports ArrowUp, ArrowDown, Home, End, Enter/Space, Escape, and typeahead.
 */
export const VscSelect: React.FC<VscSelectProps> = ({
  value,
  onChange,
  options,
  ariaLabel,
  label,
  id,
  testId,
  disabled = false,
  className = '',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const initialHighlighted = Math.max(0, options.findIndex((o) => o.value === value));
  const [highlightedIndex, setHighlightedIndex] = useState(initialHighlighted);
  const highlightedIndexRef = useRef(initialHighlighted);
  const updateHighlightedIndex = (idx: number) => {
    highlightedIndexRef.current = idx;
    setHighlightedIndex(idx);
  };
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({
    position: 'fixed',
    top: 0,
    left: 0,
    visibility: 'hidden',
    pointerEvents: 'none',
    zIndex: 100010,
  });
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);
  const generatedId = useId();
  const listboxId = `${generatedId}-listbox`;
  const triggerId = id ?? `${generatedId}-trigger`;

  const selectedOption = options.find((opt) => opt.value === value) ?? options[0];

  useLayoutEffect(() => {
    if (!isOpen) return;
    let mountedCheck = true;
    const updatePosition = (isInitial = false) => {
      const btn = triggerRef.current;
      if (!btn || !btn.isConnected) {
        setIsOpen(false);
        return;
      }
      const rect = btn.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const triggerOffscreen =
        rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw;
      if (triggerOffscreen) {
        if (!isInitial) {
          setIsOpen(false);
          return;
        }
        // On initial open, ensure trigger is visible in its own scroll container
        btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      const r = isInitial && triggerOffscreen ? btn.getBoundingClientRect() : rect;
      if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) {
        setIsOpen(false);
        return;
      }
      const margin = 8;
      const gap = 4;
      const spaceBelow = Math.max(0, vh - r.bottom - margin - gap);
      const spaceAbove = Math.max(0, r.top - margin - gap);
      const openUpward = spaceBelow < 180 && spaceAbove > spaceBelow;
      const availableVertical = openUpward ? spaceAbove : spaceBelow;
      const maxH = Math.max(72, Math.min(240, availableVertical));
      const desiredWidth = Math.min(Math.max(r.width, 160), vw - margin * 2);
      const left = Math.max(margin, Math.min(r.left, vw - desiredWidth - margin));

      let top: number | undefined;
      let bottom: number | undefined;
      if (openUpward) {
        bottom = Math.max(margin, vh - r.top + gap);
      } else {
        const rawTop = r.bottom + gap;
        top = Math.max(margin, Math.min(rawTop, Math.max(margin, vh - margin - maxH)));
      }

      if (mountedCheck) {
        setMenuStyle({
          position: 'fixed',
          left,
          width: desiredWidth,
          maxHeight: maxH,
          top,
          bottom,
          zIndex: 100010,
          visibility: 'visible',
          pointerEvents: 'auto',
        });
      }
    };
    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && listboxRef.current && listboxRef.current.contains(target)) {
        return;
      }
      updatePosition(false);
    };
    const handleResize = () => updatePosition(false);

    updatePosition(true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      mountedCheck = false;
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const list = listboxRef.current;
    const activeEl = list?.querySelector<HTMLElement>(
      `[id="${listboxId}-opt-${highlightedIndex}"]`,
    );
    if (!list || !activeEl) return;
    // Scroll ONLY the listbox itself; never call scrollIntoView() which jumps ancestor/window scroll.
    const optTop = activeEl.offsetTop;
    const optBottom = optTop + activeEl.offsetHeight;
    if (optTop < list.scrollTop) {
      list.scrollTop = optTop;
    } else if (optBottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = optBottom - list.clientHeight;
    }
  }, [isOpen, highlightedIndex, listboxId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutsideClick = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!listboxRef.current || !listboxRef.current.contains(target))
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('touchstart', handleOutsideClick, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('touchstart', handleOutsideClick);
    };
  }, [isOpen]);

  const moveHighlight = (step: number) => {
    if (options.length === 0) return;
    let next = highlightedIndexRef.current;
    for (let i = 0; i < options.length; i += 1) {
      next = (next + step + options.length) % options.length;
      if (!options[next].disabled) {
        updateHighlightedIndex(next);
        return;
      }
    }
  };

  const commitIndex = (idx: number) => {
    const opt = options[idx];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (!isOpen) {
          updateHighlightedIndex(Math.max(0, options.findIndex((o) => o.value === value)));
          setIsOpen(true);
        } else {
          moveHighlight(1);
        }
        break;
      case 'ArrowUp':
        event.preventDefault();
        if (!isOpen) {
          updateHighlightedIndex(Math.max(0, options.findIndex((o) => o.value === value)));
          setIsOpen(true);
        } else {
          moveHighlight(-1);
        }
        break;
      case 'Home':
        if (isOpen) {
          event.preventDefault();
          const firstEnabled = options.findIndex((o) => !o.disabled);
          if (firstEnabled !== -1) updateHighlightedIndex(firstEnabled);
        }
        break;
      case 'End':
        if (isOpen) {
          event.preventDefault();
          for (let i = options.length - 1; i >= 0; i -= 1) {
            if (!options[i].disabled) {
              updateHighlightedIndex(i);
              break;
            }
          }
        }
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (isOpen) {
          commitIndex(highlightedIndexRef.current);
        } else {
          updateHighlightedIndex(Math.max(0, options.findIndex((o) => o.value === value)));
          setIsOpen(true);
        }
        break;
      case 'Escape':
        if (isOpen) {
          event.preventDefault();
          event.stopPropagation();
          event.nativeEvent.stopImmediatePropagation();
          setIsOpen(false);
          triggerRef.current?.focus();
        }
        break;
      default:
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const char = event.key.toLowerCase();
          const idx = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(char));
          if (idx !== -1) {
            updateHighlightedIndex(idx);
            if (!isOpen) onChange(options[idx].value);
          }
        }
        break;
    }
  };

  return (
    <div ref={containerRef} className={`relative flex flex-col gap-1 ${className}`}>
      {label && (
        <label htmlFor={triggerId} className="text-[11px] font-medium text-content-secondary">
          {label}
        </label>
      )}
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listboxId : undefined}
        aria-activedescendant={
          isOpen && options[highlightedIndex] ? `${listboxId}-opt-${highlightedIndex}` : undefined
        }
        data-testid={testId}
        onClick={() => {
          updateHighlightedIndex(Math.max(0, options.findIndex((o) => o.value === value)));
          setIsOpen((prev) => !prev);
        }}
        onKeyDown={handleKeyDown}
        className="flex h-8 w-full items-center justify-between gap-2 rounded-[4px] border border-[var(--vscode-dropdown-border)] bg-[var(--vscode-dropdown-background)] px-2.5 text-xs text-[var(--vscode-dropdown-foreground)] transition-colors hover:border-stroke-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50"
      >
        <span className="truncate text-left">{selectedOption?.label ?? (value || 'No options')}</span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-content-muted transition-transform ${
            isOpen ? 'rotate-180' : ''
          }`}
          aria-hidden
        />
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <ul
            ref={listboxRef}
            id={listboxId}
            role="listbox"
            data-vsc-select-listbox="true"
            aria-label={ariaLabel}
            style={menuStyle}
            className="overflow-y-auto rounded-[4px] border border-[var(--vscode-menu-border)] bg-[var(--vscode-menu-background)] py-1 shadow-[var(--vscode-shadow-dropdown)]"
          >
            {options.length === 0 ? (
              <li role="option" aria-disabled="true" aria-selected="false" className="px-2.5 py-1.5 text-xs text-content-muted">
                No options available
              </li>
            ) : (
              options.map((option, index) => {
                const isSelected = option.value === value;
                const isHighlighted = index === highlightedIndex;
                return (
                  <li
                    key={option.value}
                    id={`${listboxId}-opt-${index}`}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={option.disabled || undefined}
                    onMouseEnter={() => updateHighlightedIndex(index)}
                    onClick={() => commitIndex(index)}
                    className={`flex cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-xs transition-colors ${
                      option.disabled
                        ? 'cursor-not-allowed opacity-50 text-content-muted'
                        : isHighlighted || isSelected
                          ? 'bg-[var(--vscode-menu-selectionBackground)] text-[var(--vscode-menu-selectionForeground)]'
                          : 'text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-list-hoverBackground)]'
                    }`}
                  >
                    <span className="truncate">{option.label}</span>
                    {isSelected && <Check className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                  </li>
                );
              })
            )}
          </ul>,
          document.body,
        )}
    </div>
  );
};

export interface VscCardProps extends React.HTMLAttributes<HTMLDivElement> {
  interactive?: boolean;
  selected?: boolean;
}

export const VscCard: React.FC<VscCardProps> = ({
  interactive = false,
  selected = false,
  className = '',
  children,
  ...rest
}) => (
  <div
    className={`rounded-[6px] border transition-colors ${
      selected
        ? 'border-accent bg-accent-subtle'
        : 'border-stroke-subtle bg-surface-raised'
    } ${interactive ? 'hover:border-stroke-strong hover:bg-surface-overlay cursor-pointer' : ''} ${className}`}
    {...rest}
  >
    {children}
  </div>
);

export type VscBadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

const BADGE_TONES: Record<VscBadgeTone, string> = {
  neutral: 'bg-surface-overlay text-content-secondary border-stroke-subtle',
  accent: 'bg-accent-subtle text-accent border-accent/30',
  success: 'bg-success-subtle text-success border-success/30',
  warning: 'bg-warning-subtle text-warning border-warning/30',
  danger: 'bg-danger-subtle text-danger border-danger/30',
};

export const VscBadge: React.FC<{
  tone?: VscBadgeTone;
  children: React.ReactNode;
  className?: string;
  testId?: string;
}> = ({ tone = 'neutral', children, className = '', testId }) => (
  <span
    data-testid={testId}
    className={`inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5 text-[11px] font-medium leading-none ${BADGE_TONES[tone]} ${className}`}
  >
    {children}
  </span>
);

export interface VscDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  testId?: string;
  maxWidthClass?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export const VscDialog: React.FC<VscDialogProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  icon,
  testId,
  maxWidthClass = 'max-w-lg',
  footer,
  children,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const raf = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (dialog && !dialog.contains(document.activeElement)) {
        const focusable = dialog.querySelector<HTMLElement>(
          'input:not(:disabled), textarea:not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])',
        );
        (focusable ?? dialog).focus();
      }
    });

    const handleKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || !dialogRef.current.contains(active) || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || !dialogRef.current.contains(active) || active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', handleKey);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[1px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid={testId}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`flex w-full ${maxWidthClass} max-h-[90vh] flex-col overflow-hidden rounded-[6px] border border-stroke-strong bg-surface-raised text-content-primary shadow-[var(--vscode-shadow-dialog)] focus:outline-none`}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-stroke-subtle bg-surface-base px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            {icon && (
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] bg-accent-subtle text-accent">
                {icon}
              </span>
            )}
            <div className="min-w-0">
              <h2 id={titleId} className="truncate text-sm font-semibold text-content-primary">
                {title}
              </h2>
              {subtitle && (
                <p className="truncate text-[11px] text-content-muted">{subtitle}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] text-content-muted transition-colors hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>

        {footer && (
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-stroke-subtle bg-surface-base px-4 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

export interface VscEmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
  testId?: string;
}

export const VscEmptyState: React.FC<VscEmptyStateProps> = ({
  icon,
  title,
  description,
  action,
  testId,
}) => (
  <div
    data-testid={testId}
    className="flex flex-col items-center justify-center rounded-[6px] border border-stroke-subtle bg-surface-base px-6 py-12 text-center"
  >
    <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-[6px] bg-surface-overlay text-content-muted">
      {icon}
    </div>
    <p className="text-sm font-semibold text-content-primary">{title}</p>
    <p className="mt-1 max-w-sm text-xs leading-relaxed text-content-secondary">{description}</p>
    {action && <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div>}
  </div>
);
