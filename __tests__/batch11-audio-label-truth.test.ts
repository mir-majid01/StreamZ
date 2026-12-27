/**
 * Batch 11 investigator C — audio label truth (QA115).
 *
 * Device: Doraemon S1E2 via ScreenScape playing Hindi audio, drawer
 * showed a selected "English · AAC · 128 kbps" track row, "Preferred
 * audio: English", and no verified dubs. Batch 7 labelled source
 * claims "(claimed)", but the Stream audio tracks section asserted the
 * native track's own title/language tag as fact — and ScreenScape is a
 * WebView server with no active Streamflix source, so no claim row
 * existed to label. The muxer's tag was the whole assertion, and wrong.
 *
 * Rule: a single muxed track's language name is bare only when the
 * source's proven codes corroborate it; otherwise "(claimed)" +
 * "language not confirmed". No replacement guess (never "Hindi"
 * because a server leans Hindi). Preferred-audio must not imply a
 * match that is only claimed.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  describeAudioTrackOption,
  enrichAudioTrackOptions,
  preferredAudioNotice,
  toAudioTrackOptions,
} from "@/src/utils/audioTracks";
import type { AudioTrack } from "react-native-video";

const ROOT = resolve(__dirname, "..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

const track = (over: Partial<AudioTrack> & { index: number }): AudioTrack => ({
  title: undefined,
  language: undefined,
  bitrate: undefined,
  type: undefined,
  selected: undefined,
  ...over,
});

describe("QA115: single muxed track, no proven language", () => {
  it("English-tagged sole track is claimed, never bare English", () => {
    // The exact QA115 shape: one selected AAC 128 kbps track tagged en,
    // no active source / no proven codes (WebView server).
    const [option] = toAudioTrackOptions([
      track({
        index: 0,
        language: "en",
        type: "audio/mp4a-latm",
        bitrate: 128_000,
        selected: true,
      }),
    ]);
    const display = describeAudioTrackOption(option, {
      trackCount: 1,
      provenLanguageCodes: [],
    });
    expect(display.label).toBe("English (claimed)");
    expect(display.label).not.toBe("English");
    expect(display.note).toBe("language not confirmed");
    expect(display.languageConfirmed).toBe(false);
    expect(display.languageCode).toBe("en");
    // Quality evidence is untouched — only the language claim is gated.
    expect(option.quality).toBe("AAC · 128 kbps");
  });

  it("title-named sole track keeps its title, still claimed", () => {
    const [option] = toAudioTrackOptions([
      track({ index: 0, title: "English", language: "und" }),
    ]);
    const display = describeAudioTrackOption(option, { trackCount: 1 });
    expect(display.label).toBe("English (claimed)");
    expect(display.note).toBe("language not confirmed");
  });

  it("a language-matched single HLS rendition does not prove it either", () => {
    // Manifest LANGUAGE="en" on the only rendition is the same muxer
    // assertion; enrich matching must not upgrade it to fact.
    const [option] = enrichAudioTrackOptions(
      [track({ index: 0, language: "eng", selected: true })],
      [
        {
          groupId: "aud",
          name: "English",
          language: "en",
          uri: "https://x/en.m3u8",
          isDefault: true,
          autoselect: true,
        },
      ],
    );
    const display = describeAudioTrackOption(option, {
      trackCount: 1,
      provenLanguageCodes: [],
    });
    expect(display.label).toBe("English (claimed)");
    expect(display.languageConfirmed).toBe(false);
  });

  it("untagged sole track says language not confirmed, invents nothing", () => {
    const [option] = toAudioTrackOptions([
      track({ index: 0, title: "Track 1", language: "und", selected: true }),
    ]);
    const display = describeAudioTrackOption(option, { trackCount: 1 });
    expect(display.label).toBe("Track 1");
    expect(display.note).toBe("language not confirmed");
    expect(display.languageCode).toBeUndefined();
    expect(display.languageConfirmed).toBe(false);
  });

  it("does not substitute a Hindi guess for an unproven English claim", () => {
    const [option] = toAudioTrackOptions([
      track({ index: 0, language: "en", selected: true }),
    ]);
    const display = describeAudioTrackOption(option, { trackCount: 1 });
    expect(display.label).not.toMatch(/Hindi/);
  });
});

describe("proven and multi-track labels stay bare", () => {
  it("sole track corroborated by proven codes is bare English", () => {
    const [option] = toAudioTrackOptions([
      track({ index: 0, language: "en", selected: true }),
    ]);
    const display = describeAudioTrackOption(option, {
      trackCount: 1,
      provenLanguageCodes: ["en"],
    });
    expect(display.label).toBe("English");
    expect(display.note).toBeUndefined();
    expect(display.languageConfirmed).toBe(true);
  });

  it("sole track contradicted by proven codes is claimed", () => {
    const [option] = toAudioTrackOptions([
      track({ index: 0, language: "en", selected: true }),
    ]);
    const display = describeAudioTrackOption(option, {
      trackCount: 1,
      provenLanguageCodes: ["hi"],
    });
    expect(display.label).toBe("English (claimed)");
    expect(display.languageConfirmed).toBe(false);
  });

  it("multi-track tags remain bare choice labels without inspected proof", () => {
    const options = toAudioTrackOptions([
      track({ index: 0, language: "hi", selected: true }),
      track({ index: 1, language: "en" }),
    ]);
    const displays = options.map((option) =>
      describeAudioTrackOption(option, { trackCount: options.length }),
    );
    expect(displays.map((d) => d.label)).toEqual(["Hindi", "English"]);
    expect(displays.every((d) => d.languageConfirmed)).toBe(true);
  });

  it("multi-track label outside inspected proven codes is claimed", () => {
    const options = toAudioTrackOptions([
      track({ index: 0, language: "hi", selected: true }),
      track({ index: 1, language: "en" }),
    ]);
    const displays = options.map((option) =>
      describeAudioTrackOption(option, {
        trackCount: options.length,
        provenLanguageCodes: ["hi"],
      }),
    );
    expect(displays.map((d) => d.label)).toEqual([
      "Hindi",
      "English (claimed)",
    ]);
  });
});

describe("preferred audio line must not imply an unproven match", () => {
  const claimedEnglish = describeAudioTrackOption(
    toAudioTrackOptions([track({ index: 0, language: "en", selected: true })])[0],
    { trackCount: 1 },
  );
  const provenEnglish = describeAudioTrackOption(
    toAudioTrackOptions([track({ index: 0, language: "en", selected: true })])[0],
    { trackCount: 1, provenLanguageCodes: ["en"] },
  );
  const provenHindi = describeAudioTrackOption(
    toAudioTrackOptions([track({ index: 0, language: "hi", selected: true })])[0],
    { trackCount: 1, provenLanguageCodes: ["hi"] },
  );

  it("claimed match is flagged not confirmed (QA115)", () => {
    expect(preferredAudioNotice("en", claimedEnglish)).toBe(
      "Preferred audio: English — language not confirmed on this stream",
    );
  });

  it("confirmed match stays bare", () => {
    expect(preferredAudioNotice("en", provenEnglish)).toBe(
      "Preferred audio: English",
    );
  });

  it("confirmed different language says not playing", () => {
    expect(preferredAudioNotice("en", provenHindi)).toBe(
      "Preferred audio: English — not playing",
    );
  });

  it("no known playing track is not confirmed; unset preference is silent", () => {
    expect(preferredAudioNotice("hi", undefined)).toContain(
      "language not confirmed",
    );
    expect(preferredAudioNotice("", provenEnglish)).toBeNull();
    expect(preferredAudioNotice(undefined, provenEnglish)).toBeNull();
  });
});

describe("drawer + player wiring", () => {
  it("drawer labels tracks and preferred line through the gate", () => {
    const drawer = read("src/components/player/PlayerSettingsDrawer.tsx");
    expect(drawer).toContain("describeAudioTrackOption(track, {");
    expect(drawer).toContain("preferredAudioNotice(");
    expect(drawer).toContain("'language not confirmed'");
    // The old bypass: any non-generic track label asserted as proven.
    expect(drawer).not.toContain("provenTrackLabel");
    expect(drawer).not.toContain(
      "Preferred audio: {getAudioLanguageLabel(preferredAudioLanguage)}",
    );
  });

  it("manual pick remembers only a confirmed language", () => {
    const core = read("src/components/player/PlayerCore.tsx");
    expect(core).toContain("display?.languageConfirmed ? display.languageCode : undefined");
    expect(core).not.toContain("rememberTitleLanguage(item.media_type, item.id, proven?.languageCode)");
  });
});
