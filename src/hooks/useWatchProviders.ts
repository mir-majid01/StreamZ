import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ACTIVE_STREAMING_PROVIDERS,
  type StreamingProvider,
  type StreamingProviderId,
} from '@/src/config/streamingProviders';
import { useCatalogRegion } from '@/src/hooks/useCatalogRegion';
import { TMDBService } from '@/src/services/TMDBService';
import {
  resolveProviderForRegion,
  type ResolvedProvider,
} from '@/src/services/providerDiscovery';
import type { WatchProviderEntry } from '@/src/types';

interface WatchProvidersState {
  loading: boolean;
  error: string | null;
  primaryEntries: WatchProviderEntry[];
  indiaEntries: WatchProviderEntry[];
}

const dedupeEntries = (entries: WatchProviderEntry[]): WatchProviderEntry[] => {
  const seen = new Set<number>();
  const out: WatchProviderEntry[] = [];
  for (const e of entries) {
    if (seen.has(e.provider_id)) continue;
    seen.add(e.provider_id);
    out.push(e);
  }
  return out;
};

/**
 * Loads live TMDB `/watch/providers` entries for the user's catalog region
 * (plus `IN` fallback so Indian and regional platforms resolve accurately
 * regardless of global region selection) and merges them onto the local
 * provider registry. Cached automatically by `tmdbMetadataCache` (10 min TTL).
 */
export const useWatchProviders = () => {
  const { region } = useCatalogRegion();
  const [reloadTick, setReloadTick] = useState(0);
  const [state, setState] = useState<WatchProvidersState>({
    loading: true,
    error: null,
    primaryEntries: [],
    indiaEntries: [],
  });

  useEffect(() => {
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true, error: null }));

    const load = async () => {
      try {
        const needsIndiaFallback = region !== 'IN';
        const [moviePrimary, tvPrimary, movieIn, tvIn] = await Promise.all([
          TMDBService.getWatchProviders('movie', region),
          TMDBService.getWatchProviders('tv', region),
          needsIndiaFallback
            ? TMDBService.getWatchProviders('movie', 'IN').catch(() => ({ results: [] }))
            : Promise.resolve({ results: [] }),
          needsIndiaFallback
            ? TMDBService.getWatchProviders('tv', 'IN').catch(() => ({ results: [] }))
            : Promise.resolve({ results: [] }),
        ]);

        if (cancelled) return;
        const primary = dedupeEntries([
          ...(moviePrimary.results ?? []),
          ...(tvPrimary.results ?? []),
        ]);
        const india = needsIndiaFallback
          ? dedupeEntries([...(movieIn.results ?? []), ...(tvIn.results ?? [])])
          : primary;

        setState({
          loading: false,
          error: null,
          primaryEntries: primary,
          indiaEntries: india,
        });
      } catch (err) {
        if (cancelled) return;
        setState({
          loading: false,
          error:
            err instanceof Error
              ? err.message
              : 'Could not sync live platform metadata.',
          primaryEntries: [],
          indiaEntries: [],
        });
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [region, reloadTick]);

  const resolvedMap = useMemo(() => {
    const map = new Map<StreamingProviderId, ResolvedProvider>();
    for (const provider of ACTIVE_STREAMING_PROVIDERS) {
      map.set(
        provider.id,
        resolveProviderForRegion(
          provider,
          region,
          state.primaryEntries,
          region === 'IN' ? [] : state.indiaEntries,
          'IN',
        ),
      );
    }
    return map;
  }, [region, state.primaryEntries, state.indiaEntries]);

  const resolve = useCallback(
    (provider: StreamingProvider): ResolvedProvider =>
      resolvedMap.get(provider.id) ?? {
        provider,
        tmdbProviderId: provider.fallbackTmdbIds[0],
        queryRegion: provider.defaultRegion ?? region,
        tmdbVerified: false,
      },
    [resolvedMap, region],
  );

  const retry = useCallback(() => setReloadTick((t) => t + 1), []);

  return {
    region,
    loading: state.loading,
    error: state.error,
    resolvedMap,
    resolve,
    retry,
  };
};
