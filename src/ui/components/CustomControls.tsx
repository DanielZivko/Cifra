import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export interface AppSelectOption {
  value: string;
  label: string;
}

export interface AppSelectGroup {
  label?: string;
  columns?: 1 | 2 | 3 | 4;
  options: AppSelectOption[];
}

interface AppSelectProps {
  value: string;
  onChange: (value: string) => void;
  options?: AppSelectOption[];
  groups?: AppSelectGroup[];
  ariaLabel: string;
  title?: string;
  /** Optional override for the visible trigger label */
  displayLabel?: string;
  /** Opens menu above or below trigger */
  placement?: 'bottom' | 'top';
  /** Align menu to left or right edge of trigger */
  align?: 'left' | 'right';
  /** Minimum popover width in px */
  menuWidthClass?: string;
  /** Trigger styling classes */
  triggerClassName?: string;
  /** Optional leading icon/content inside the trigger */
  leading?: React.ReactNode;
  /** Show highlighted active state on trigger (e.g. amber when override active) */
  highlighted?: boolean;
  /** Optional custom test id */
  testId?: string;
}

/**
 * Custom Cifra-styled dropdown select replacing native OS/browser <select> controls.
 * Supports flat lists and multi-column grouped grids (keys, time signatures, etc.).
 */
export const AppSelect: React.FC<AppSelectProps> = ({
  value,
  onChange,
  options,
  groups,
  ariaLabel,
  title,
  displayLabel,
  placement = 'bottom',
  align = 'right',
  menuWidthClass = 'min-w-[168px]',
  triggerClassName,
  leading,
  highlighted = false,
  testId,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const allGroups: AppSelectGroup[] = groups ?? [{ columns: 1, options: options ?? [] }];
  const selectedOption = allGroups
    .flatMap((g) => g.options)
    .find((opt) => opt.value === value);

  const labelText = displayLabel ?? selectedOption?.label ?? value;

  const gridColsClass = (cols?: 1 | 2 | 3 | 4) => {
    switch (cols) {
      case 4:
        return 'grid grid-cols-4 gap-1';
      case 3:
        return 'grid grid-cols-3 gap-1';
      case 2:
        return 'grid grid-cols-2 gap-1';
      default:
        return 'flex flex-col gap-0.5';
    }
  };

  return (
    <div ref={rootRef} className="relative inline-flex max-w-full">
      <button
        type="button"
        data-testid={testId}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={title}
        onClick={() => setOpen((v) => !v)}
        className={
          triggerClassName ??
          `inline-flex items-center justify-between gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold outline-none transition cursor-pointer select-none ${
            highlighted
              ? 'bg-amber-400 text-neutral-950 ring-1 ring-amber-300/80 hover:bg-amber-300'
              : open
                ? 'bg-[#2c2c2c] text-amber-300 ring-1 ring-amber-400/70'
                : 'bg-[#262626] text-neutral-100 ring-1 ring-white/10 hover:bg-[#2f2f2f] hover:ring-white/20'
          }`
        }
      >
        <span className="inline-flex items-center gap-1.5 truncate">
          {leading}
          <span className="truncate">{labelText}</span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 transition-transform ${
            highlighted ? 'text-neutral-900/80' : 'text-neutral-400'
          } ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute z-50 ${menuWidthClass} max-h-[268px] overflow-y-auto rounded-xl bg-[#222222]/98 p-2 text-neutral-100 shadow-2xl ring-1 ring-white/15 backdrop-blur-md ${
            placement === 'top' ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]'
          } ${align === 'left' ? 'left-0' : 'right-0'}`}
        >
          <div className="space-y-2">
            {allGroups.map((group, gIdx) => {
              const isGrid = (group.columns ?? 1) > 1;
              return (
                <div key={group.label ?? gIdx}>
                  {group.label && (
                    <div className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                      {group.label}
                    </div>
                  )}
                  <div className={gridColsClass(group.columns)}>
                    {group.options.map((opt) => {
                      const isSelected = opt.value === value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          data-value={opt.value}
                          onClick={() => {
                            onChange(opt.value);
                            setOpen(false);
                          }}
                          className={`rounded-lg text-xs transition cursor-pointer ${
                            isGrid
                              ? 'px-1.5 py-1.5 text-center font-semibold'
                              : 'flex w-full items-center justify-between px-2.5 py-1.5 text-left font-medium'
                          } ${
                            isSelected
                              ? 'bg-amber-400 text-neutral-950 font-bold shadow-xs'
                              : 'bg-[#2d2d2d] text-neutral-100 hover:bg-amber-400/20 hover:text-amber-200'
                          }`}
                        >
                          <span className="truncate">{opt.label}</span>
                          {!isGrid && isSelected && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

interface AppSliderProps {
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Custom Cifra-styled range slider (amber filled progress track + sleek circular thumb,
 * zero native OS/browser chrome). Retains native range semantics for drag, touch & keyboard.
 */
export const AppSlider: React.FC<AppSliderProps> = ({
  min,
  max,
  step,
  value,
  onChange,
  ariaLabel,
  disabled = false,
  className = 'w-full',
}) => {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  return (
    <input
      type="range"
      aria-label={ariaLabel}
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(Number(e.target.value))}
      style={{ '--slider-pct': `${pct}%` } as React.CSSProperties}
      className={`cifra-slider disabled:opacity-40 disabled:cursor-not-allowed ${className}`}
    />
  );
};
