'use client';

import { Star } from 'lucide-react';

/** Read-only 1-5 stars; renders nothing without a rating. */
export function RatingDisplay({ rating, size = 'sm' }: { rating: number | null | undefined; size?: 'sm' | 'xs' }) {
  if (rating == null) return null;
  const cls = size === 'xs' ? 'h-3 w-3' : 'h-4 w-4';
  return (
    <span className="inline-flex items-center gap-0.5" role="img" aria-label={`My rating ${rating} of 5`} title={`My rating ${rating} of 5`}>
      {[1, 2, 3, 4, 5].map(i => (
        <Star key={i} aria-hidden className={`${cls} ${i <= rating ? 'fill-amber-400 text-amber-400' : 'text-gray-300'}`} />
      ))}
    </span>
  );
}

/**
 * 1-5 star input: a radio group, so arrow keys move the rating and Space / Enter
 * select the focused star. Clicking the chosen star again (mouse or touch) clears
 * it; so does the Clear button, which sits outside the group.
 */
export function RatingInput({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  return (
    <div className="flex items-center gap-1">
      <div role="radiogroup" aria-label="My rating" className="flex items-center gap-1"
        onKeyDown={(e) => {
          const group = e.currentTarget;
          const go = (v: number | null) => {
            e.preventDefault();
            onChange(v);
            // keep focus on the chosen star (roving tab stop)
            requestAnimationFrame(() => group.querySelectorAll<HTMLButtonElement>('[role=radio]')[(v ?? 1) - 1]?.focus());
          };
          if (e.key === 'ArrowRight' || e.key === 'ArrowUp') go(Math.min(5, (value ?? 0) + 1));
          if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') go(value && value > 1 ? value - 1 : null);
        }}>
        {[1, 2, 3, 4, 5].map(i => (
          <button key={i} type="button" role="radio" aria-checked={value === i} aria-label={`${i} star${i > 1 ? 's' : ''}`}
            tabIndex={(value ?? 1) === i ? 0 : -1}
            // e.detail is 0 for a keyboard press: that only selects
            onClick={(e) => onChange(value === i && e.detail > 0 ? null : i)}
            className="rounded p-1 outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
            <Star className={`h-7 w-7 ${value != null && i <= value ? 'fill-amber-400 text-amber-400' : 'text-gray-300 hover:text-amber-300'}`} />
          </button>
        ))}
      </div>
      {value != null && (
        <button type="button" onClick={() => onChange(null)} className="ml-2 text-xs text-gray-500 underline hover:text-gray-700">
          Clear
        </button>
      )}
    </div>
  );
}
