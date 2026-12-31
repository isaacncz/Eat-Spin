import { useState, useRef, useEffect, memo, type ReactNode } from 'react';
import { Search, Star, MapPin, Navigation, X, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Restaurant } from '@/types';

// ---------------------------------------------------------------------------
// Popular quick-search chips
// ---------------------------------------------------------------------------

const PAGE_SIZE = 6;
const POPULAR_CHIPS = [
  { label: '🍲 Soup', query: 'soup' },
  { label: '☕ Coffee', query: 'coffee' },
  { label: '🍗 Chicken Rice', query: 'chicken rice' },
  { label: '🧋 Bubble Tea', query: 'bubble tea' },
  { label: '🍜 Laksa', query: 'laksa' },
  { label: '🍕 Pizza', query: 'pizza' },
  { label: '🍔 Burger', query: 'burger' },
  { label: '🍣 Sushi', query: 'sushi' },
];

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface CravingSearchProps {
  query: string;
  areaSearchAction?: ReactNode;
  distanceOrigin?: string;
  mallLabel?: string;
  onSearch: (text: string) => void;
  results: Restaurant[];
  isLoading: boolean;
  error: string | null;
  /** What the results were narrowed to, e.g. "Cafés" for "coffee". */
  matchLabel?: string;
  /** True when weaker matches follow the confident ones. */
  broadened?: boolean;
  recentSearches: string[];
  onLetsGo: (restaurant: Restaurant) => void;
  onClear: () => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function estimateWalkTime(distanceKm: number | undefined): string {
  if (distanceKm === undefined) return '';
  const roadKm = distanceKm * 1.4;
  const minutes = Math.round((roadKm / 5) * 60);
  if (minutes <= 1) return '~1 min walk';
  if (minutes <= 30) return `~${minutes} min walk`;
  const driveMin = Math.max(1, Math.round((roadKm / 30) * 60));
  return `~${driveMin} min drive`;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const CravingSearch = memo(function CravingSearch({
  query,
  areaSearchAction,
  onSearch: runSearch,
  results,
  isLoading,
  error,
  matchLabel,
  broadened = false,
  recentSearches,
  distanceOrigin,
  mallLabel,
  onLetsGo,
  onClear,
}: CravingSearchProps) {
  const [page, setPage] = useState(0);
  const resultHeading = useRef<HTMLParagraphElement>(null);
  const changePage = (next: number) => {
    setPage(next);
    resultHeading.current?.focus({ preventScroll: true });
    resultHeading.current?.scrollIntoView({ block: 'start' });
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const [isFocused, setIsFocused] = useState(false);
  const onSearch = (text: string) => { setPage(0); runSearch(text); };
  const showSuggestions = isFocused && !query && (recentSearches.length > 0);

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="w-full space-y-4">
      {/* ── Search bar ────────────────────────────────────────── */}
      <div className="sticky top-0 z-30 bg-arcade-yellow py-2">
        <label htmlFor="food-query" className="mb-1 block text-sm font-semibold text-brand-ink">Find food or a restaurant</label>
        <div className="relative">
        <Search
          size={18}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-eatspin-gray-2"
        />
        <input
          id="food-query"
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => onSearch(e.target.value)}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setTimeout(() => setIsFocused(false), 200)}
          placeholder="e.g. chicken rice, coffee, sushi"
          className="h-14 w-full rounded-2xl border-[3px] border-brand-ink bg-white pl-10 pr-12
                     text-base text-brand-black placeholder:text-eatspin-gray-2
                     focus:border-brand-orange focus:outline-none focus:ring-2 focus:ring-brand-orange/30
                     transition-all"
          aria-label="Search for food"
        />
        {query && (
          <button
            onClick={onClear}
            className="absolute right-1 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-xl text-eatspin-gray-2
                       hover:text-brand-black transition-colors"
            aria-label="Clear search"
          >
            <X size={16} />
          </button>
        )}
        {isLoading && (
          <Loader2
            size={16}
            className="absolute right-10 top-1/2 -translate-y-1/2 animate-spin text-brand-orange"
          />
        )}
      </div>

      </div>

      {/* ── Recent searches dropdown ──────────────────────────── */}
      {showSuggestions && (
        <div className="rounded-xl border-2 border-brand-ink bg-white p-3 shadow-lg">
          <p className="mb-2 text-xs font-medium text-eatspin-gray-2">Recent</p>
          <div className="flex flex-wrap gap-2">
            {recentSearches.map((s) => (
              <button
                key={s}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSearch(s)}
                className="rounded-full border-2 border-brand-ink px-3.5 py-2 text-xs
                           min-h-[44px] text-eatspin-gray-1 hover:border-brand-ink hover:text-brand-orange
                           transition-all"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── Popular chips (when no query) ─────────────────────── */}
      {!query && (
        <div>
          <p className="mb-2 text-xs font-medium text-eatspin-gray-2">Popular</p>
          <div className="flex flex-wrap gap-2">
            {POPULAR_CHIPS.map((chip) => (
              <button
                key={chip.query}
                onClick={() => onSearch(chip.query)}
                className="rounded-full border-2 border-brand-ink bg-white px-3.5 py-2.5
                           min-h-[44px] text-xs font-semibold text-eatspin-gray-1
                           hover:border-brand-ink hover:text-brand-orange
                           hover:scale-[1.04] active:scale-[0.97] transition-all"
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {areaSearchAction && query && <div className="flex justify-center">{areaSearchAction}</div>}

      {/* ── Error state ───────────────────────────────────────── */}
      {error && (
        <div className="rounded-xl bg-red-50 p-5 text-center">
          <p className="text-2xl">😵</p>
          <p className="mt-2 text-sm font-medium text-red-600">{error}</p>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => onSearch(query)}
          >
            🔄 Tap to retry
          </Button>
        </div>
      )}

      {/* ── Empty state ───────────────────────────────────────── */}
      {query.trim() && !isLoading && !error && results.length === 0 && (
        <div className="rounded-xl bg-gray-50 p-6 text-center">
          <p className="text-2xl">😕</p>
          <p className="mt-2 text-sm font-medium text-eatspin-gray-1">
            {mallLabel ? `No confirmed food matches for “${query}” inside ${mallLabel}` : `No food matches for “${query}” in this area`}
          </p>
          <p className="mt-1 text-xs text-eatspin-gray-2">
            {mallLabel ? 'Your search is still inside-only. Try another food, or choose Around this mall.' : 'Try a food or restaurant name, or choose another area.'}
          </p>
        </div>
      )}

      {/* ── Results grid ──────────────────────────────────────── */}
      {results.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <p ref={resultHeading} tabIndex={-1} className="scroll-mt-28 text-xs font-medium text-eatspin-gray-2">
              {results.length} place{results.length !== 1 ? 's' : ''} found
            </p>
            {matchLabel && (
              <span
                data-testid="search-match-label"
                className="max-w-full truncate rounded-full border-2 border-brand-ink bg-white px-2.5 py-0.5 text-xs font-semibold text-brand-ink"
              >
                {broadened ? `${matchLabel} first, then close matches` : `${matchLabel} only`}
              </span>
            )}
          </div>
          {results.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((r, i) => (
            <div
              key={r.id}
              className="animate-fade-in-up flex items-start gap-3 rounded-xl border-2 border-brand-ink
                         bg-white p-3 shadow-sm hover:shadow-md transition-shadow
                         hover:scale-[1.01] active:scale-[0.99]"
              style={{ animationDelay: `${i * 60}ms` }}
            >
              {/* Thumbnail */}
              {r.image && (
                <img
                  src={r.image}
                  alt={r.name}
                  className="h-20 w-20 flex-shrink-0 rounded-lg object-cover"
                  loading="lazy"
                />
              )}

              {/* Info */}
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-bold text-brand-black">
                  {r.name}
                </h3>

                {/* Rating + Price + Distance */}
                <div className="mt-1 flex items-center gap-2 text-xs text-eatspin-gray-1">
                  {r.rating > 0 && (
                    <span className="inline-flex items-center gap-0.5">
                      <Star size={12} className="text-[#FFD700] flex-shrink-0" />
                      <span className="font-semibold text-brand-black">{r.rating}</span>
                    </span>
                  )}
                  {r.priceRange && (
                    <>
                      <span className="text-eatspin-gray-3">·</span>
                      <span className="font-semibold text-brand-orange">{r.priceRange}</span>
                    </>
                  )}
                  {r.distance !== undefined && (
                    <>
                      <span className="text-eatspin-gray-3">·</span>
                      <span>{mallLabel ? `Inside ${mallLabel}` : distanceOrigin ? `${r.distance.toFixed(1)} km from ${distanceOrigin}` : estimateWalkTime(r.distance)}</span>
                    </>
                  )}
                </div>

                {/* Address */}
                <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-eatspin-gray-2">
                  <MapPin size={10} className="flex-shrink-0" />
                  {r.address}
                </p>

                {/* Action */}
                <Button
                  size="sm"
                  onClick={() => onLetsGo(r)}
                  className="mt-2 h-8 rounded-lg bg-brand-orange px-3 text-xs font-bold
                             text-white hover:bg-brand-orange/90"
                >
                  <Navigation size={12} className="mr-1" />
                  Let's go!
                </Button>
              </div>
            </div>
          ))}
          {results.length > PAGE_SIZE && (
            <div className="flex items-center justify-between gap-2">
              <Button variant="outline" disabled={!page} onClick={() => changePage(page - 1)}>Previous</Button>
              <span aria-live="polite" className="text-sm font-semibold">
                {page + 1} / {Math.ceil(results.length / PAGE_SIZE)}
              </span>
              <Button disabled={(page + 1) * PAGE_SIZE >= results.length} onClick={() => changePage(page + 1)}>Next places</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
