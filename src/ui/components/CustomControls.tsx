import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { useViewportClamp } from '../hooks/useViewportClamp';

function normalizeSearch(raw: string): string {
  return (raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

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
  /** Show a compact search bar inside the dropdown popover (great for long lists like Artists/Styles) */
  searchable?: boolean;
  /** Placeholder text for the dropdown search bar */
  searchPlaceholder?: string;
}

const MAX_SEARCHABLE_OPTIONS = 120;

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
  searchable = false,
  searchPlaceholder = 'Buscar...',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listboxRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useViewportClamp(listboxRef, open);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    if (searchable) {
      const t = setTimeout(() => searchInputRef.current?.focus(), 10);
      return () => clearTimeout(t);
    }
  }, [open, searchable]);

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

  const allGroups: AppSelectGroup[] = useMemo(
    () => groups ?? [{ columns: 1, options: options ?? [] }],
    [groups, options],
  );
  const selectedOption = useMemo(
    () => allGroups.flatMap((g) => g.options).find((opt) => opt.value === value),
    [allGroups, value],
  );

  const normalizedQuery = searchable ? normalizeSearch(query) : '';
  const { visibleGroups, totalMatched, hiddenCount } = useMemo(() => {
    if (!searchable) {
      return { visibleGroups: allGroups, totalMatched: 0, hiddenCount: 0 };
    }
    let matched = 0;
    let remainingBudget = MAX_SEARCHABLE_OPTIONS;
    const out: AppSelectGroup[] = [];

    for (const group of allGroups) {
      const filtered = normalizedQuery
        ? group.options.filter((opt) => normalizeSearch(opt.label).includes(normalizedQuery))
        : group.options;
      matched += filtered.length;
      if (filtered.length === 0 || remainingBudget <= 0) continue;
      const slice = filtered.slice(0, remainingBudget);
      remainingBudget -= slice.length;
      out.push({ ...group, options: slice });
    }

    return {
      visibleGroups: out,
      totalMatched: matched,
      hiddenCount: Math.max(0, matched - (MAX_SEARCHABLE_OPTIONS - remainingBudget)),
    };
  }, [allGroups, searchable, normalizedQuery]);

  const firstVisibleOption = visibleGroups[0]?.options[0];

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
          ref={listboxRef}
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute z-50 ${menuWidthClass} max-w-[calc(100vw-24px)] ${
            searchable
              ? 'flex flex-col max-h-[min(280px,55dvh)] overflow-hidden'
              : 'max-h-[min(268px,55dvh)] overflow-y-auto'
          } rounded-xl bg-[#222222]/98 p-2 text-neutral-100 shadow-2xl ring-1 ring-white/15 backdrop-blur-md ${
            placement === 'top' ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]'
          } ${align === 'left' ? 'left-0' : 'right-0'}`}
        >
          {searchable && (
            <div className="relative mb-1.5 shrink-0">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-neutral-400" />
              <input
                ref={searchInputRef}
                type="text"
                aria-label={searchPlaceholder}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && firstVisibleOption) {
                    e.preventDefault();
                    onChange(firstVisibleOption.value);
                    setOpen(false);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setOpen(false);
                  }
                }}
                placeholder={searchPlaceholder}
                className="w-full rounded-lg bg-[#2d2d2d] py-1 pl-6.5 pr-6 text-[11px] text-neutral-100 placeholder-neutral-500 outline-none ring-1 ring-white/10 focus:ring-amber-400/60"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Limpar busca"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}

          <div className={`space-y-2 ${searchable ? 'min-h-0 flex-1 overflow-y-auto pr-0.5' : ''}`}>
            {searchable && totalMatched === 0 ? (
              <div className="px-2 py-3 text-center text-[11px] italic text-neutral-500">
                Nenhum resultado
              </div>
            ) : (
              visibleGroups.map((group, gIdx) => {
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
                            className={`rounded-lg [@media(hover:none)]:min-h-[40px] text-xs transition cursor-pointer ${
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
              })
            )}
            {searchable && hiddenCount > 0 && (
              <div className="px-1.5 py-1 text-center text-[10px] text-neutral-400">
                +{hiddenCount} opções — digite para filtrar
              </div>
            )}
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
