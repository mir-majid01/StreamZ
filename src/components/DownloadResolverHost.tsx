import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  WebViewScraper,
  type ExtractedStream,
} from '@/src/components/player/WebViewScraper';
import {
  DownloadService,
  type ResolveRequest,
  type ResolvedStream,
} from '@/src/services/DownloadService';
import { StreamflixService } from '@/src/services/StreamflixService';
import {
  FLIXQUEST_SERVER_PREFIX,
  FlixQuestService,
} from '@/src/services/FlixQuestService';

/**
 * Off-screen harness that lets `DownloadService` resolve a stream URL by
 * mounting a `WebViewScraper` on demand.
 *
 * The service exposes a resolver contract:
 *
 *   type Resolver = (req: ResolveRequest) => Promise<ResolvedStream>
 *
 * On mount we register a resolver that, when called, kicks a React state
 * update to render a single `WebViewScraper` with the requested params.
 * When the scraper resolves (or errors) we settle the pending promise and
 * unmount the WebView so subsequent calls start clean.
 */
export const DownloadResolverHost = () => {
  const [job, setJob] = useState<ResolveRequest | null>(null);
  const requestSeqRef = useRef(0);
  const pendingRef = useRef<{
    seq: number;
    resolve: (value: ResolvedStream) => void;
    reject: (reason: unknown) => void;
  } | null>(null);

  useEffect(() => {
    const resolver = (req: ResolveRequest) => {
      if (req.server.resolver === 'streamflix') {
        return StreamflixService.resolve({
          tmdbId: req.tmdbId,
          mediaType: req.type,
          season: req.season,
          episode: req.episode,
          title: req.title,
          imdbId: req.imdbId,
          isAnime: req.isAnime,
        }).then((resolved) => {
          if (!resolved) throw new Error('Streamflix: no stream found');
          return {
            videoUrl: resolved.uri,
            isWebM: false,
            headers: resolved.headers,
          };
        });
      }
      if (req.server.resolver === 'flixquest') {
        return FlixQuestService.resolve({
          providerId:
            req.server.scraperProviderId ||
            req.server.id.replace(FLIXQUEST_SERVER_PREFIX, ''),
          tmdbId: req.tmdbId,
          mediaType: req.type,
          season: req.season,
          episode: req.episode,
          full: true,
        }).then((resolved) => {
          if (!resolved) throw new Error('FlixQuest: no stream found');
          return {
            videoUrl: resolved.uri,
            isWebM: false,
            headers: resolved.headers,
          };
        });
      }
      return new Promise<ResolvedStream>((resolve, reject) => {
        if (pendingRef.current) {
          pendingRef.current.reject(new Error('Superseded by new download request'));
          pendingRef.current = null;
        }
        const seq = ++requestSeqRef.current;
        pendingRef.current = { seq, resolve, reject };
        setJob(req);
      });
    };

    DownloadService.setResolver(resolver);
    void DownloadService.hydrate();

    return () => {
      DownloadService.setResolver(null);
      // Reject any pending promise on unmount.
      if (pendingRef.current) {
        pendingRef.current.reject(new Error('Resolver unmounted'));
        pendingRef.current = null;
      }
    };
  }, []);

  if (!job) return null;

  const activeSeq = pendingRef.current?.seq ?? 0;

  const handleExtracted = (stream: ExtractedStream) => {
    const pending = pendingRef.current;
    if (!pending || pending.seq !== activeSeq) return;
    pendingRef.current = null;
    setJob(null);
    pending.resolve(stream);
  };

  const handleError = (message: string) => {
    const pending = pendingRef.current;
    if (!pending || pending.seq !== activeSeq) return;
    pendingRef.current = null;
    setJob(null);
    pending.reject(new Error(message));
  };

  return (
    <View style={styles.hidden} pointerEvents="none">
      <WebViewScraper
        key={activeSeq}
        server={job.server}
        tmdbId={job.tmdbId}
        imdbId={job.imdbId}
        type={job.type}
        season={job.season}
        episode={job.episode}
        title={job.title}
        timeoutSeconds={job.server.scraperTimeoutSeconds}
        onDataExtracted={handleExtracted}
        onError={handleError}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  // Full-size (not 1x1) so the inner WebViewScraper's own full-size hidden
  // style isn't clipped down by this wrapper — see the comment on
  // `WebViewScraper`'s `styles.hidden` for why a tiny viewport can make some
  // ad-supported embeds silently refuse to serve the real video request.
  hidden: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0,
  },
});
