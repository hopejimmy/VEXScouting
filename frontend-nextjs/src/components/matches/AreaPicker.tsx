'use client';

// Area filter: North America (default) / all areas / a country, then a state or
// province. Counts come from the search's facets for the chosen dates.

import type { Facets } from '@/hooks/useEventSearch';
import type { AreaChoice } from '@/lib/matches';

const select = 'h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30';

export function AreaPicker({ effective, facets, onChange }: {
  effective: AreaChoice;           // what applies now (default: North America, or all with Near me)
  facets: Facets | undefined;
  onChange: (a: AreaChoice) => void;
}) {
  const countries = facets?.countries ?? [];
  const chosenCountry = effective.country;
  const hasCountry = !chosenCountry || countries.some(c => c.name === chosenCountry);
  const areaValue = chosenCountry ? `c:${chosenCountry}` : effective.area;
  const showRegions = !!chosenCountry || effective.area === 'NA';
  const regions = (facets?.regions ?? []).filter(r => !chosenCountry || r.country === chosenCountry);
  const hasRegion = !effective.region || regions.some(r => r.name === effective.region);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor="area">Area</label>
      <select id="area" className={select} value={areaValue}
        onChange={(ev) => {
          const v = ev.target.value;
          onChange(v.startsWith('c:') ? { area: 'all', country: v.slice(2), region: null } : { area: v as 'NA' | 'all', country: null, region: null });
        }}>
        <option value="NA">North America</option>
        <option value="all">All areas</option>
        <optgroup label="Countries">
          {!hasCountry && chosenCountry && <option value={`c:${chosenCountry}`}>{chosenCountry} (0)</option>}
          {countries.map(c => <option key={c.name} value={`c:${c.name}`}>{c.name} ({c.n})</option>)}
        </optgroup>
      </select>
      {showRegions && (
        <>
          <label className="sr-only" htmlFor="region">State or province</label>
          <select id="region" className={select} value={effective.region ?? ''}
            onChange={(ev) => onChange({ area: effective.area, country: effective.country, region: ev.target.value || null })}>
            <option value="">All states / provinces</option>
            {!hasRegion && effective.region && <option value={effective.region}>{effective.region} (0)</option>}
            {regions.map(r => <option key={`${r.country}:${r.name}`} value={r.name}>{r.name} ({r.n})</option>)}
          </select>
        </>
      )}
    </div>
  );
}
