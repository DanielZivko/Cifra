import React from 'react';

interface IconProps {
  className?: string;
}

/** Single standard barline (vertical bar with subtle staff hint) */
export const BarlineSingleIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <line x1="12" y1="4" x2="12" y2="20" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
  </svg>
);

/** Double thin barline on the left edge of a measure */
export const BarlineDoubleLeftIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <line x1="7.5" y1="4" x2="7.5" y2="20" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    <line x1="11.5" y1="4" x2="11.5" y2="20" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    <line x1="14.5" y1="12" x2="18.5" y2="12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.45" />
  </svg>
);

/** Double thin barline on the right edge of a measure */
export const BarlineDoubleRightIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <line x1="5.5" y1="12" x2="9.5" y2="12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.45" />
    <line x1="12.5" y1="4" x2="12.5" y2="20" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    <line x1="16.5" y1="4" x2="16.5" y2="20" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
  </svg>
);

/** Authentic final barline (thin line + thick final bar) */
export const BarlineFinalIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <line x1="9.5" y1="4" x2="9.5" y2="20" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <rect x="13" y="3.5" width="3.8" height="17" rx="0.8" fill="currentColor" />
  </svg>
);

/** Authentic repeat-start barline (thick + thin + winged brackets + two dots on right) */
export const RepeatStartIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path d="M5.5 5.2L9.5 3.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    <path d="M5.5 18.8L9.5 20.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    <rect x="5" y="4.8" width="3.2" height="14.4" rx="0.6" fill="currentColor" />
    <line x1="10.6" y1="5" x2="10.6" y2="19" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="15.5" cy="9.2" r="1.75" fill="currentColor" />
    <circle cx="15.5" cy="14.8" r="1.75" fill="currentColor" />
  </svg>
);

/** Authentic repeat-end barline (two dots on left + thin + thick + winged brackets) */
export const RepeatEndIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <circle cx="8.5" cy="9.2" r="1.75" fill="currentColor" />
    <circle cx="8.5" cy="14.8" r="1.75" fill="currentColor" />
    <line x1="13.4" y1="5" x2="13.4" y2="19" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <rect x="15.8" y="4.8" width="3.2" height="14.4" rx="0.6" fill="currentColor" />
    <path d="M18.5 5.2L14.5 3.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    <path d="M18.5 18.8L14.5 20.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

/** Authentic musical 1-bar repeat sign (thick diagonal slash + upper-left & lower-right dots) */
export const OneBarRepeatIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <line x1="6.5" y1="18" x2="17.5" y2="6" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    <circle cx="8" cy="8.2" r="1.85" fill="currentColor" />
    <circle cx="16" cy="15.8" r="1.85" fill="currentColor" />
  </svg>
);

/** Authentic musical 2-bar repeat sign (double parallel diagonal slashes + two dots) */
export const TwoBarRepeatIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <line x1="4.8" y1="17.5" x2="14.8" y2="6.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <line x1="9.2" y1="17.5" x2="19.2" y2="6.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    <circle cx="6.2" cy="8.5" r="1.65" fill="currentColor" />
    <circle cx="17.8" cy="15.5" r="1.65" fill="currentColor" />
  </svg>
);

/** Authentic musical Fermata vector icon (clean arch + centered dot) */
export const FermataIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path
      d="M3.5 16C5.4 7.5 18.6 7.5 20.5 16"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
    />
    <circle cx="12" cy="15" r="1.8" fill="currentColor" />
  </svg>
);

/** Authentic musical Diamond / whole-note sustain icon */
export const DiamondIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path
      d="M12 4.5L19.5 12L12 19.5L4.5 12L12 4.5Z"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
    />
  </svg>
);

/** Authentic musical Coda vector icon (crosshairs extending cleanly outside oval) */
export const CodaIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <ellipse cx="12" cy="12" rx="6" ry="7.2" stroke="currentColor" strokeWidth="1.9" />
    <line x1="12" y1="2.2" x2="12" y2="21.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    <line x1="2.8" y1="12" x2="21.2" y2="12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

/** Authentic musical Segno vector icon (calligraphic S + diagonal slash + two side dots) */
export const SegnoIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path
      d="M15.8 6.4C14.6 4.2 10.6 3.9 9 6C7.6 7.7 8.5 10 11.6 11.3C14.8 12.7 16.3 14.7 15.1 17.3C14 19.6 9.8 20.1 8 17.7"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
    />
    <circle cx="16.1" cy="6.8" r="1.2" fill="currentColor" />
    <circle cx="7.9" cy="17.2" r="1.2" fill="currentColor" />
    <line x1="5" y1="19.6" x2="19" y2="4.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    <circle cx="5.7" cy="11.2" r="1.55" fill="currentColor" />
    <circle cx="18.3" cy="12.8" r="1.55" fill="currentColor" />
  </svg>
);

/** Authentic Volta bracket (1., 2., 3., 4., 5., 6.) with crisp music engraving corner */
export const VoltaIcon: React.FC<{ num: 1 | 2 | 3 | 4 | 5 | 6; className?: string }> = ({
  num,
  className = 'h-5 w-9',
}) => (
  <svg viewBox="0 0 38 20" fill="none" className={className} aria-hidden="true">
    <path
      d="M3 16.5V3.5H35"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <text
      x="9"
      y="16.2"
      fill="currentColor"
      fontSize="12"
      fontWeight="700"
      fontFamily="CifraUI, system-ui, sans-serif"
    >
      {num}.
    </text>
  </svg>
);

/** Secondary upper-chord icon (small chord above main bar) */
export const SecondaryChordIcon: React.FC<IconProps> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <text
      x="12"
      y="10.2"
      textAnchor="middle"
      fill="currentColor"
      fontSize="8.5"
      fontWeight="700"
      fontFamily="CifraUI, system-ui, sans-serif"
    >
      (G7)
    </text>
    <line x1="4.5" y1="13.5" x2="19.5" y2="13.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.55" />
    <line x1="4.5" y1="13.5" x2="4.5" y2="19.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
    <line x1="19.5" y1="13.5" x2="19.5" y2="19.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity="0.7" />
  </svg>
);

/** Vertical row spacing icon (1, 2, or 3 downward arrows, crisp & non-overflowing) */
export const SpaceAboveIcon: React.FC<{ level: 1 | 2 | 3; className?: string }> = ({
  level,
  className = 'h-5 w-6',
}) => {
  const xs = level === 1 ? [12] : level === 2 ? [8.2, 15.8] : [5.2, 12, 18.8];
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <line x1="4" y1="4.2" x2="20" y2="4.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.45" />
      {xs.map((x) => (
        <g key={x}>
          <line x1={x} y1="7.5" x2={x} y2="18.2" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          <path
            d={`M${x - 2.6} 15.6L${x} 18.6L${x + 2.6} 15.6`}
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      ))}
    </svg>
  );
};

/** Authentic engraved musical sharp accidental (♯) */
export const SharpIcon: React.FC<IconProps> = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <line x1="9.2" y1="3.5" x2="8.4" y2="20.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    <line x1="15.6" y1="3" x2="14.8" y2="20" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
    <line x1="5.2" y1="10.2" x2="18.8" y2="7.8" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    <line x1="5.2" y1="16.2" x2="18.8" y2="13.8" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
  </svg>
);

/** Authentic engraved musical flat accidental (♭) */
export const FlatIcon: React.FC<IconProps> = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    <path
      d="M8.5 3.5V19.2C11.6 17.6 16.2 15.2 16.2 12.1C16.2 10.1 14.6 9 12.7 9.4C10.9 9.8 9.4 11 8.5 12.2"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/** Authentic contextual repeat barline icon (facing repeat-start & repeat-end signs) */
export const RepeatContextualIcon: React.FC<IconProps> = ({ className = 'h-5 w-6' }) => (
  <svg viewBox="0 0 28 24" fill="none" className={className} aria-hidden="true">
    <rect x="3" y="4.5" width="2.5" height="15" rx="0.5" fill="currentColor" />
    <line x1="7.6" y1="4.8" x2="7.6" y2="19.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    <circle cx="10.9" cy="9.4" r="1.45" fill="currentColor" />
    <circle cx="10.9" cy="14.6" r="1.45" fill="currentColor" />
    <circle cx="17.1" cy="9.4" r="1.45" fill="currentColor" />
    <circle cx="17.1" cy="14.6" r="1.45" fill="currentColor" />
    <line x1="20.4" y1="4.8" x2="20.4" y2="19.2" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    <rect x="22.5" y="4.5" width="2.5" height="15" rx="0.5" fill="currentColor" />
  </svg>
);

/** Stacked time signature icon for the "Fórmula de compasso" button */
export const TimeSigIcon: React.FC<IconProps> = ({ className = 'h-4 w-4' }) => (
  <svg viewBox="0 0 20 20" fill="none" className={className} aria-hidden="true">
    <text
      x="10"
      y="9.2"
      textAnchor="middle"
      fill="currentColor"
      fontSize="9.5"
      fontWeight="800"
      fontFamily="CifraChord, CifraUI, sans-serif"
    >
      4
    </text>
    <text
      x="10"
      y="18.2"
      textAnchor="middle"
      fill="currentColor"
      fontSize="9.5"
      fontWeight="800"
      fontFamily="CifraChord, CifraUI, sans-serif"
    >
      4
    </text>
  </svg>
);
