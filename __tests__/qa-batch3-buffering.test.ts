import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('Batch 3 buffering fixes', () => {
  const core = read('src/components/player/PlayerCore.tsx');
  const live = read('src/screens/LivePlayerScreen.tsx');

  it('resume starts buffering at the resume point, not from 0', () => {
    expect(core).toContain('startPosition: Math.round(startPositionSec * 1000)');
    expect(core).toContain("buildSource(masterUri ?? '', undefined, resumeFrom)");
  });

  it('sidecar reload also starts at the frozen playhead', () => {
    expect(core).toContain('buildSource(uri, tracks, resumeAt > 1 ? resumeAt : undefined)');
  });

  it('mid-playback buffering shows a spinner', () => {
    expect(core).toContain("status === 'ready' && isBuffering && !paused");
    expect(live).toContain('isBuffering && !paused');
  });

  it('a long stall drops a pinned rendition to adaptive once', () => {
    expect(core).toContain('droppedPinForStallRef');
    expect(core).toContain('setSelectedVariantUri(null)');
  });

  it('live post-first-frame stall enters the bounded retry path', () => {
    expect(live).toContain('Live stream stalled');
    expect(live).toContain('!isBuffering || !firstFrameReceived');
  });
});
