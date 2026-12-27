/**
 * Batch 7 part 2 (Bug B + dub architecture) regressions.
 *
 * The bug: a muxed untagged Hindi track playing while the drawer asserted
 * "English" from a Nova/Vidrock claim. The fix is an evidence split —
 * alive (probe ok/uncertain) is never language proof; only stream-declared
 * renditions/tracks earn the bare label and the ranking primary bonus.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildPreferredAudioOrder } from "@/src/utils/audioTracks";
import {
  buildDubRows,
  dubOptionsFromRenditions,
  evidenceForProbedSource,
  hasProvenDub,
  selectDubDiscoveryCandidates,
} from "@/src/utils/dubEvidence";
import { rankSources, type RankableSource } from "@/src/utils/sourceRanking";
import {
  findSubtitleTrackByLanguages,
  hindiSubtitleFallbackOrder,
  sortSubtitleTracksByLanguages,
} from "@/src/utils/subtitleSearch";
import {
  getTitleAudioLanguage,
  setTitleAudioLanguage,
} from "@/src/utils/audioMemory";
import { StreamflixService } from "@/src/services/StreamflixService";

const ROOT = resolve(__dirname, "..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

const rendition = (language: string, name: string, isDefault = false) => ({
  groupId: "aud",
  name,
  language,
  uri: `https://cdn.example/${language}.m3u8`,
  isDefault,
  autoselect: true,
});

describe("drawer dub rows: claim vs proven", () => {
  it("active claim-only source goes to Now playing, never Available", () => {
    const { available, nowPlayingClaim } = buildDubRows(
      [
        {
          id: "nova-en",
          name: "Nova",
          language: "English",
          verified: true, // alive only
        },
        {
          id: "hi-claim",
          name: "Vidrock",
          language: "Hindi",
          verified: true,
        },
      ],
      "nova-en",
    );
    expect(nowPlayingClaim?.label).toBe("English");
    expect(nowPlayingClaim?.claimed).toBe(true);
    expect(available.map((r) => r.sourceId)).toEqual(["hi-claim"]);
    expect(available[0].claimed).toBe(true);
    expect(available[0].languageProven).toBe(false);
  });

  it("proven Hindi+English renditions both list, bound with isDefault", () => {
    const { available, nowPlayingClaim } = buildDubRows(
      [
        {
          id: "multi",
          name: "Vidrock",
          language: "English",
          verified: true,
          languageProven: true,
          provenLanguageCodes: ["hi", "en"],
          dubOptions: dubOptionsFromRenditions([
            rendition("hi", "Hindi", true),
            rendition("en", "English"),
          ]),
        },
      ],
      "multi",
    );
    expect(nowPlayingClaim).toBeNull();
    expect(available.map((r) => r.label).sort()).toEqual(["English", "Hindi"]);
    expect(available.every((r) => !r.claimed && r.languageProven)).toBe(true);
    expect(available.find((r) => r.label === "Hindi")?.isDefault).toBe(true);
  });

  it("dead and contradicted claims are not offered", () => {
    const { available } = buildDubRows(
      [
        { id: "dead", name: "X", language: "Hindi", verified: false },
        {
          id: "contra",
          name: "Y",
          language: "English",
          verified: true,
          provenLanguageCodes: ["hi"],
          dubOptions: dubOptionsFromRenditions([
            rendition("hi", "Hindi", true),
          ]),
          languageContradicted: true,
        },
      ],
      null,
    );
    // Only the proven Hindi row survives; the contradicted English claim
    // and the dead Hindi stub do not.
    expect(available.map((r) => `${r.sourceId}:${r.label}`)).toEqual([
      "contra:Hindi",
    ]);
  });

  it("drawer header never asserts a claim", () => {
    const drawer = read("src/components/player/PlayerSettingsDrawer.tsx");
    expect(drawer).toContain("'language not stated'");
    expect(drawer).toContain("Now playing");
    expect(drawer).toContain("language not confirmed");
    expect(drawer).toContain("(claimed)");
    expect(drawer).not.toContain("declaredDubSources");
    expect(drawer).not.toContain(
      "`${formatAudioTrackLabel(activeSource.language)} (claimed)`",
    );
  });
});

describe("evidence split in probeLanguageDubs", () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
    StreamflixService.resetTransientCaches();
  });

  const masterWith = (mediaLines: string[]) =>
    [
      "#EXTM3U",
      ...mediaLines,
      '#EXT-X-STREAM-INF:BANDWIDTH=1000000,AUDIO="aud"',
      "child.m3u8",
      "",
    ].join("\n");
  const media = (name: string, lang: string, def = "NO") =>
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="${name}",LANGUAGE="${lang}",DEFAULT=${def},URI="${lang}.m3u8"`;

  const mockMaster = (masterUrl: string, manifest: string) => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === masterUrl) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/vnd.apple.mpegurl" },
          text: async () => manifest,
        };
      }
      if (url.endsWith(".m3u8")) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/vnd.apple.mpegurl" },
          text: async () => "#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST\n",
        };
      }
      return { ok: true, status: 206, body: { cancel: async () => {} } };
    }) as unknown as typeof fetch;
  };

  const source = (over: Record<string, unknown>) => ({
    id: "s1",
    name: "Nova",
    kind: "hls" as const,
    uri: "https://cdn.example/master.m3u8",
    headers: {},
    subtitles: [],
    extractor: "vidrock" as const,
    ...over,
  });

  it("declared master is inspected: Hindi+English both proven options", async () => {
    mockMaster(
      "https://cdn.example/master.m3u8",
      masterWith([media("Hindi", "hi", "YES"), media("English", "en")]),
    );
    const [hit] = await StreamflixService.probeLanguageDubs([
      source({ language: "English" }),
    ]);
    expect(hit.alive).toBe(true);
    expect(hit.languageProven).toBe(true);
    expect(hit.provenLanguageCodes?.sort()).toEqual(["en", "hi"]);
    expect(hit.dubOptions?.map((o) => o.label).sort()).toEqual([
      "English",
      "Hindi",
    ]);
    expect(
      hit.dubOptions?.find((o) => o.languageCode === "hi")?.isDefault,
    ).toBe(true);
    expect(
      hit.dubOptions?.find((o) => o.languageCode === "hi")?.renditionUri,
    ).toContain("hi.m3u8");
  });

  it("declared English master carrying only Hindi is contradicted, not proven", async () => {
    mockMaster(
      "https://cdn.example/master.m3u8",
      masterWith([media("Hindi", "hi", "YES")]),
    );
    const [hit] = await StreamflixService.probeLanguageDubs([
      source({ language: "English" }),
    ]);
    expect(hit.alive).toBe(true);
    expect(hit.languageProven).toBe(false);
    expect(hit.languageContradicted).toBe(true);
    expect(hit.provenLanguageCodes).toEqual(["hi"]);
  });

  it("undeclared multi-audio does not collapse to one non-English tag", async () => {
    mockMaster(
      "https://cdn.example/master.m3u8",
      masterWith([media("Hindi", "hi", "YES"), media("English", "en")]),
    );
    const [hit] = await StreamflixService.probeLanguageDubs([source({})]);
    expect(hit.language).toBeUndefined();
    expect(hit.dubOptions?.map((o) => o.languageCode).sort()).toEqual([
      "en",
      "hi",
    ]);
  });

  it("alive claim-only file is returned unproven", async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 206,
      headers: { get: () => "video/mp4" },
      body: { cancel: async () => {} },
    })) as unknown as typeof fetch;
    const [hit] = await StreamflixService.probeLanguageDubs([
      source({
        kind: "file",
        uri: "https://cdn.example/movie.mp4",
        language: "Hindi",
      }),
    ]);
    expect(hit.alive).toBe(true);
    expect(hit.languageProven).toBe(false);
    expect(hit.provenLanguageCodes).toEqual([]);
  });

  it("evidenceForProbedSource splits alive from proven", () => {
    const claimOnly = evidenceForProbedSource({ language: "English" }, []);
    expect(claimOnly.alive).toBe(true);
    expect(claimOnly.languageProven).toBe(false);
    const proven = evidenceForProbedSource({ language: "English" }, [
      rendition("hi", "Hindi", true),
      rendition("en", "English"),
    ]);
    expect(proven.languageProven).toBe(true);
    expect(proven.dubOptions).toHaveLength(2);
  });
});

describe("ranking: primary bonus is proven-only", () => {
  const make = (
    over: Partial<RankableSource> & { id: string },
  ): RankableSource => ({
    kind: "hls",
    uri: `https://cdn.example/${over.id}.m3u8`,
    extractor: "vidrock",
    subtitles: [],
    ...over,
  });

  it("alive claim-only Hindi gets no bonus over proven English", () => {
    const ranked = rankSources(
      [
        make({ id: "hi-claim", language: "Hindi", alive: true }),
        make({
          id: "en-proven",
          language: "English",
          alive: true,
          languageProven: true,
          provenLanguageCodes: ["en"],
        }),
      ],
      {
        preferredAudioLanguages: ["hi", "en"],
        aliveSourceIds: ["hi-claim", "en-proven"],
      },
    );
    const claim = ranked.find((r) => r.source.id === "hi-claim")!;
    expect(claim.score.audio.languageProven).toBe(false);
    expect(claim.score.audio.points).toBeLessThan(400);
  });

  it("proven Hindi (incl. multi-audio) earns the primary bonus", () => {
    const ranked = rankSources(
      [
        make({ id: "en-claim", language: "English", alive: true }),
        make({
          id: "multi",
          alive: true,
          provenLanguageCodes: ["hi", "en"],
          dubOptions: dubOptionsFromRenditions([
            rendition("hi", "Hindi", true),
            rendition("en", "English"),
          ]),
        }),
      ],
      { preferredAudioLanguages: ["hi", "en"] },
    );
    expect(ranked[0].source.id).toBe("multi");
    expect(ranked[0].score.audio.languageCode).toBe("hi");
    expect(ranked[0].score.audio.languageProven).toBe(true);
    expect(ranked[0].score.audio.points).toBe(650);
  });

  it("screens never inject the active source as verified", () => {
    const screen = read("src/screens/PlayerScreen.tsx");
    expect(screen).not.toContain(
      "...(activeStreamflixSourceId ? [activeStreamflixSourceId] : [])",
    );
    expect(screen).toContain(
      "verifiedSourceIds: [...languageProvenDubIdsRef.current]",
    );
  });
});

describe("wanted plumbing + audio memory intent", () => {
  it("buildPreferredAudioOrder('en') keeps Hindi second", () => {
    expect(buildPreferredAudioOrder("en")).toEqual(["en", "hi"]);
    expect(buildPreferredAudioOrder("hi")).toEqual(["hi", "en"]);
  });

  it("per-title memory beats global in both screens", () => {
    for (const file of [
      "src/screens/PlayerScreen.tsx",
      "src/screens/DetailScreen.tsx",
    ]) {
      const src = read(file);
      expect(src).toContain("getTitleLanguage(item.media_type, item.id) ??");
      expect(src).toContain("wantedAudioLanguage");
    }
    const screen = read("src/screens/PlayerScreen.tsx");
    expect(screen).not.toContain(
      "buildPreferredAudioOrder(\n            audioSettings.preferredLanguage,",
    );
  });

  it("explicit dub pick remembers intent; auto-play remembers nothing", () => {
    const screen = read("src/screens/PlayerScreen.tsx");
    const pick = screen.slice(
      screen.indexOf("const handleSelectStreamflixSource = useCallback("),
      screen.indexOf("// Discover and verify available audio dubs"),
    );
    expect(pick).toContain("rememberTitleLanguage(");
    expect(pick).toContain("never displayed as proof");
    const play = screen.slice(
      screen.indexOf("const playResolvedSource = useCallback("),
      screen.indexOf("// Late-joining web clients"),
    );
    expect(play).not.toContain("rememberTitleLanguage");
    // Intent store round-trips and ignores untagged/unknown codes.
    const store = setTitleAudioLanguage({}, "movie", 42, "Hindi");
    expect(getTitleAudioLanguage(store, "movie", 42)).toBe("hi");
    expect(setTitleAudioLanguage({}, "movie", 42, "und")).toEqual({});
    expect(setTitleAudioLanguage({}, "movie", 42, undefined)).toEqual({});
  });
});

describe("discovery coverage", () => {
  it("includes FlixQuest and caps per extractor, not first-4", () => {
    const mk = (id: string, extractor: string) => ({
      id,
      extractor,
      kind: "hls",
      uri: `https://cdn.example/${id}.m3u8`,
      language: undefined,
    });
    const sources = [
      mk("v1", "vidrock"),
      mk("v2", "vidrock"),
      mk("v3", "vidrock"),
      mk("v4", "vidrock"),
      mk("fq1", "flixquest"),
      mk("h1", "hexa"),
    ];
    const picked = selectDubDiscoveryCandidates(sources).map((s) => s.id);
    expect(picked).toContain("fq1");
    expect(picked).toContain("h1");
    expect(picked.filter((id) => id.startsWith("v"))).toHaveLength(2);
  });

  it("no FlixQuest early return in player or detail discovery", () => {
    const screen = read("src/screens/PlayerScreen.tsx");
    expect(screen).not.toContain("!source || usingFlixquest");
    const detail = read("src/screens/DetailScreen.tsx");
    expect(detail).not.toContain(
      "if (!isFlix) {\n            void StreamflixService.probeLanguageDubs",
    );
  });
});

describe("Hindi subtitle fallback", () => {
  const tracks = [
    { id: "en1", language: "en", display: "English" },
    { id: "hi1", language: "hi", display: "Hindi" },
    { id: "ja1", language: "ja", display: "Japanese" },
  ];

  it("applies only for wanted Hindi without a proven Hindi dub", () => {
    expect(
      hindiSubtitleFallbackOrder({
        wantedAudioLanguage: "hi",
        hasProvenHindiDub: false,
      }),
    ).toEqual(["hi", "en"]);
    expect(
      hindiSubtitleFallbackOrder({
        wantedAudioLanguage: "hi",
        hasProvenHindiDub: true,
      }),
    ).toBeNull();
    expect(
      hindiSubtitleFallbackOrder({
        wantedAudioLanguage: "en",
        hasProvenHindiDub: false,
      }),
    ).toBeNull();
    expect(hasProvenDub([{ id: "x", provenLanguageCodes: ["hi"] }], "hi")).toBe(
      true,
    );
  });

  it("sorts [hi, en] and auto-selects Hindi first", () => {
    expect(
      sortSubtitleTracksByLanguages(tracks, ["hi", "en"]).map((t) => t.id),
    ).toEqual(["hi1", "en1", "ja1"]);
    expect(findSubtitleTrackByLanguages(tracks, [], ["hi", "en"])?.id).toBe(
      "hi1",
    );
    expect(
      findSubtitleTrackByLanguages([tracks[0]], [], ["hi", "en"])?.id,
    ).toBe("en1");
  });

  it("never overrides explicit pick or Off (hook wiring)", () => {
    const hook = read("src/hooks/useSubtitles.ts");
    expect(hook).toContain("explicitPickRef");
    expect(hook).toContain("if (explicitPickRef.current.done) return;");
    const core = read("src/components/player/PlayerCore.tsx");
    expect(core).toContain("hindiSubtitleFallbackOrder({");
    expect(core).toContain("dubsLoading,");
  });
});
