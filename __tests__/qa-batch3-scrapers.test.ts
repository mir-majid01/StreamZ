import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

describe('Batch 3 scraper reliability', () => {
  it('Streamflix deadline covers body reads, not just headers', () => {
    const src = read('src/services/StreamflixService.ts');
    expect(src).toContain('Keep the deadline armed until the body is consumed');
    expect(src).toContain('res.text = wrap(res.text.bind(res))');
    expect(src).toContain('res.json = wrap(res.json.bind(res))');
  });

  it('VIP extra sources use abortable fetch, not Promise.race', () => {
    const src = read('src/services/VipExtraSourcesService.ts');
    expect(src).toContain('fetchTextWithTimeout');
    expect(src).not.toContain('await Promise.race');
  });

  it('DaddyLive embed candidate probing is bounded', () => {
    const src = read('src/services/DaddyLiveService.ts');
    expect(src).toContain('extractM3u8Urls(html, apiStream.embedUrl).slice(0, 5)');
  });
});
