/**
 * Dub evidence model: alive ≠ language-proven.
 *
 * A source can be reachable ("alive": probe ok/uncertain) while its claimed
 * language is pure provider assertion — the Batch 7 bug was a muxed,
 * untagged Hindi track playing under a Nova/Vidrock "English" claim, with
 * the drawer repeating the claim as fact. Everything language-facing reads
 * evidence through here:
 *
 * - `alive` — the stream responds. Earns a tappable row, never a label.
 * - proven codes / `dubOptions` — languages the stream itself declared
 *   (HLS `#EXT-X-MEDIA:TYPE=AUDIO` renditions). Earns the bare label and
 *   the ranking primary bonus.
 * - claim-only — provider said a language, nothing confirmed it. Labelled
 *   "(claimed)" + "language not confirmed", gets the patient selection
 *   budget, never the bonus, and is never remembered as proof (an explicit
 *   user pick of one remembers *intent* only).
 */
import type { HlsAudioRendition } from "@/src/utils/hlsVariants";
import {
  languageLabelFor,
  normalizeLanguageTag,
  provenLanguageCodesOf,
  type DubRenditionOption,
  type RankableSource,
} from "@/src/utils/sourceRanking";

export type { DubRenditionOption };

/** Structural minimum the evidence helpers read. */
export interface DubEvidenceSource {
  readonly id: string;
  readonly name?: string;
  readonly language?: string;
  readonly alive?: boolean;
  /** Legacy drawer/download spelling of `alive`. */
  readonly verified?: boolean;
  readonly languageProven?: boolean;
  readonly provenLanguageCodes?: readonly string[];
  readonly dubOptions?: readonly DubRenditionOption[];
  readonly languageContradicted?: boolean;
}

export const isAlive = (source: DubEvidenceSource): boolean =>
  Boolean(source.alive || source.verified);

export const provenCodesOf = (source: DubEvidenceSource): string[] =>
  provenLanguageCodesOf(source as RankableSource);

export const isProvenFor = (
  source: DubEvidenceSource,
  code: string,
): boolean => {
  const wanted = normalizeLanguageTag(code);
  return Boolean(wanted && provenCodesOf(source).includes(wanted));
};

/** Any source in the pool stream-declares `code` (subtitle-fallback gate). */
export const hasProvenDub = (
  sources: readonly DubEvidenceSource[],
  code: string,
): boolean => sources.some((s) => isProvenFor(s, code));

/**
 * Per-rendition language options from an inspected HLS master. Hindi +
 * English renditions yield two options — the old code collapsed a
 * multi-audio master to its first non-English label and tagged the whole
 * source with it. Renditions with no readable language are skipped: an
 * untagged rendition is not evidence for any language.
 */
export const dubOptionsFromRenditions = (
  renditions: readonly HlsAudioRendition[],
): DubRenditionOption[] => {
  const byCode = new Map<string, DubRenditionOption>();
  for (const rendition of renditions) {
    const code =
      normalizeLanguageTag(rendition.language) ??
      normalizeLanguageTag(rendition.name);
    if (!code) continue;
    const existing = byCode.get(code);
    // Keep the DEFAULT rendition as the bound one when duplicates exist.
    if (existing && (existing.isDefault || !rendition.isDefault)) continue;
    byCode.set(code, {
      languageCode: code,
      label: languageLabelFor(code) ?? code,
      isDefault: rendition.isDefault,
      renditionName: rendition.name,
      ...(rendition.uri ? { renditionUri: rendition.uri } : {}),
      ...(rendition.groupId ? { groupId: rendition.groupId } : {}),
    });
  }
  return [...byCode.values()];
};

/**
 * Evidence fields for one probed-alive entry, given the renditions its
 * master declared (empty when uninspected / not HLS / no audio group).
 * `languageProven` is about the *claimed* language (or, undeclared, about
 * having any proven option); `languageContradicted` means renditions were
 * seen and the claim is not among them.
 */
export const evidenceForProbedSource = (
  source: { language?: string },
  renditions: readonly HlsAudioRendition[],
): {
  alive: true;
  languageProven: boolean;
  provenLanguageCodes: string[];
  dubOptions: DubRenditionOption[];
  languageContradicted: boolean;
} => {
  const dubOptions = dubOptionsFromRenditions(renditions);
  const provenLanguageCodes = dubOptions.map((o) => o.languageCode);
  const claimed = normalizeLanguageTag(source.language);
  return {
    alive: true,
    languageProven: claimed
      ? provenLanguageCodes.includes(claimed)
      : provenLanguageCodes.length > 0,
    provenLanguageCodes,
    dubOptions,
    languageContradicted: Boolean(
      claimed &&
      provenLanguageCodes.length > 0 &&
      !provenLanguageCodes.includes(claimed),
    ),
  };
};

/**
 * Which sources dub discovery probes.
 *
 * Declared-language candidates and extractor stubs with alternates all go
 * in. Undeclared HLS sources are inspected for embedded multi-audio too —
 * including FlixQuest, which the old first-4 slice and the screen-level
 * early return excluded — but capped per extractor (round-robin) so one
 * provider's mirror farm cannot crowd out every other extractor.
 */
export const DUB_DISCOVERY_PER_EXTRACTOR_CAP = 2;
export const DUB_DISCOVERY_UNDECLARED_CAP = 8;

export const selectDubDiscoveryCandidates = <
  T extends {
    id?: string;
    language?: string;
    uri: string;
    kind: string;
    extractor: string;
    alternateSources?: readonly unknown[];
    skipDubProbe?: boolean;
  },
>(
  sources: readonly T[],
  opts?: { forceProbe?: boolean; prioritySourceId?: string | null },
): T[] => {
  const forceProbe = opts?.forceProbe === true;
  const prioritySourceId = opts?.prioritySourceId;
  const prioritize = (list: T[]): T[] => {
    if (!prioritySourceId) return list;
    const priority = sources.find(
      (s) =>
        s.id === prioritySourceId &&
        (forceProbe || !s.skipDubProbe) &&
        (Boolean(s.language?.trim()) ||
          Boolean(s.alternateSources?.length) ||
          (Boolean(s.uri) && s.kind === "hls")),
    );
    if (!priority) return list;
    return [priority, ...list.filter((s) => s !== priority)];
  };
  if (forceProbe) {
    return prioritize(
      sources.filter(
        (s) =>
          Boolean(s.language?.trim()) ||
          Boolean(s.alternateSources?.length) ||
          (Boolean(s.uri) && s.kind === "hls"),
      ),
    );
  }
  const declared = sources.filter(
    (s) =>
      !s.skipDubProbe &&
      (Boolean(s.language?.trim()) || Boolean(s.alternateSources?.length)),
  );
  const undeclaredHls = sources.filter(
    (s) =>
      !s.skipDubProbe &&
      !s.language?.trim() &&
      Boolean(s.uri) &&
      s.kind === "hls",
  );
  const byExtractor = new Map<string, T[]>();
  for (const source of undeclaredHls) {
    const bucket = byExtractor.get(source.extractor) ?? [];
    bucket.push(source);
    byExtractor.set(source.extractor, bucket);
  }
  const picked: T[] = [];
  for (
    let round = 0;
    round < DUB_DISCOVERY_PER_EXTRACTOR_CAP &&
    picked.length < DUB_DISCOVERY_UNDECLARED_CAP;
    round += 1
  ) {
    for (const bucket of byExtractor.values()) {
      if (picked.length >= DUB_DISCOVERY_UNDECLARED_CAP) break;
      if (bucket[round]) picked.push(bucket[round]);
    }
  }
  return prioritize([...declared, ...picked]);
};

export interface DubRow {
  key: string;
  sourceId: string;
  name: string;
  /** Bare language label; `claimed` says whether to suffix "(claimed)". */
  label: string;
  languageCode?: string;
  claimed: boolean;
  languageProven: boolean;
  isDefault?: boolean;
  active: boolean;
}

/**
 * Drawer rows for "Available language dubs" plus the active claim-only
 * source, which belongs in its own Now-playing line — never in Available,
 * where listing it asserted the claim the user was already hearing.
 *
 * Only alive sources are tappable rows. A source with proven renditions
 * expands to one row per language (Hindi and English both listed); a
 * claim with no matching proven rendition is one claim-only row. The
 * active source's proven rows stay (switching rendition intent), its
 * claim-only row does not.
 */
export const buildDubRows = (
  sources: readonly DubEvidenceSource[],
  activeSourceId?: string | null,
  activeAudioLanguageCode?: string | null,
): { available: DubRow[]; nowPlayingClaim: DubRow | null } => {
  const activeLangNorm = normalizeLanguageTag(activeAudioLanguageCode);
  const available: DubRow[] = [];
  let nowPlayingClaim: DubRow | null = null;
  for (const source of sources) {
    if (!isAlive(source)) continue;
    const isActiveSource = source.id === activeSourceId;
    const name = source.name ?? source.id;
    const provenOptions = (source.dubOptions ?? []).filter((o) =>
      normalizeLanguageTag(o.languageCode),
    );
    const provenCodes = provenCodesOf(source);
    const totalProvenCount = new Set([
      ...provenOptions.map((o) => normalizeLanguageTag(o.languageCode) as string),
      ...provenCodes,
    ]).size;
    const isRowActive = (code: string): boolean => {
      if (!isActiveSource) return false;
      if (activeLangNorm) return code === activeLangNorm;
      return totalProvenCount <= 1;
    };
    for (const option of provenOptions) {
      const code = normalizeLanguageTag(option.languageCode) as string;
      available.push({
        key: `${source.id}::audio:${code}`,
        sourceId: source.id,
        name,
        label: option.label || languageLabelFor(code) || code,
        languageCode: code,
        claimed: false,
        languageProven: true,
        isDefault: option.isDefault,
        active: isRowActive(code),
      });
    }
    // Proven codes without rendition detail (e.g. Tooniboy's verified
    // default Hindi track) still earn a bare row.
    for (const code of provenCodes) {
      if (
        provenOptions.some((o) => normalizeLanguageTag(o.languageCode) === code)
      ) {
        continue;
      }
      available.push({
        key: `${source.id}::audio:${code}`,
        sourceId: source.id,
        name,
        label: languageLabelFor(code) ?? code,
        languageCode: code,
        claimed: false,
        languageProven: true,
        active: isRowActive(code),
      });
    }
    const claimedCode = normalizeLanguageTag(source.language);
    if (claimedCode && !provenCodes.includes(claimedCode)) {
      const row: DubRow = {
        key: `${source.id}::claimed:${claimedCode}`,
        sourceId: source.id,
        name,
        label: languageLabelFor(claimedCode) ?? claimedCode,
        languageCode: claimedCode,
        claimed: true,
        languageProven: false,
        active: isActiveSource,
      };
      if (isActiveSource) {
        nowPlayingClaim = row;
      } else if (!source.languageContradicted) {
        // Contradicted claims (renditions seen, claim absent) are not
        // offered at all; uninspected claims are offered as claims.
        available.push(row);
      }
    }
  }
  available.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (a.languageProven !== b.languageProven) {
      return a.languageProven ? -1 : 1;
    }
    return 0;
  });
  return { available, nowPlayingClaim };
};
