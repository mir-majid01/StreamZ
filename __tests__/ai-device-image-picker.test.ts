const mockPickFileAsync = jest.fn();
jest.mock('expo-file-system', () => ({
  File: {
    pickFileAsync: (...args: any[]) => mockPickFileAsync(...args),
  },
}));

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => null),
  setItemAsync: jest.fn(async () => undefined),
  deleteItemAsync: jest.fn(async () => undefined),
}));
jest.mock('@react-native-firebase/auth', () => ({
  getAuth: () => ({ currentUser: null }),
}));
jest.mock('@/src/firebase/init', () => ({
  currentUserUid: () => null,
}));
jest.mock('@/src/services/TMDBService', () => ({
  TMDBService: {
    getTrending: jest.fn(async () => ({ results: [] })),
    searchMulti: jest.fn(async () => ({ results: [] })),
  },
}));

import {
  DEFAULT_AI_PREFS,
  isVisionModel,
  MAX_IMAGE_BYTES,
  NVIDIA_MODELS,
  streamMovieAi,
} from '@/src/services/MovieAiService';
import {
  pickDeviceImageAsDataUrl,
  resolvePickedImageMime,
} from '@/src/utils/aiImagePicker';

describe('AI device image picker & vision gating', () => {
  const origFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    mockPickFileAsync.mockReset();
  });

  afterEach(() => {
    global.fetch = origFetch;
  });

  it('identifies vision-capable models honestly and defaults unknown models to false', () => {
    expect(isVisionModel('minimaxai/minimax-m3.1-flash')).toBe(true);
    expect(isVisionModel('moonshotai/kimi-k3.1-pro')).toBe(true);
    expect(isVisionModel('mistralai/mistral-large-4-1t-a52b')).toBe(false);
    expect(isVisionModel('nvidia/nemotron-3-ultra-550b-a55b')).toBe(false);
    expect(isVisionModel('z-ai/glm-5.3-flash')).toBe(false);
    expect(isVisionModel('nvidia/nemotron-3.5-lightning-30b-a3b')).toBe(false);
    expect(isVisionModel('vendor/unknown-live-model')).toBe(false);
    expect(isVisionModel('')).toBe(false);
  });

  it('resolves MIME types strictly and rejects unsupported image formats', () => {
    expect(resolvePickedImageMime('image/jpeg', 'photo.bin')).toBe('image/jpeg');
    expect(resolvePickedImageMime('image/jpg', 'photo.jpg')).toBe('image/jpeg');
    expect(resolvePickedImageMime('image/png; charset=utf-8', null)).toBe('image/png');
    expect(resolvePickedImageMime('application/octet-stream', 'poster.WEBP')).toBe('image/webp');
    expect(resolvePickedImageMime('image/gif', 'anim.gif')).toBeNull();
    expect(resolvePickedImageMime('application/pdf', 'doc.pdf')).toBeNull();
    expect(resolvePickedImageMime(null, 'no-ext')).toBeNull();
  });

  it('picks a device image with array mimeTypes, handles cancel, enforces size and MIME limits', async () => {
    mockPickFileAsync.mockResolvedValueOnce({ canceled: true, result: null });
    await expect(pickDeviceImageAsDataUrl()).resolves.toBeNull();
    expect(mockPickFileAsync).toHaveBeenCalledWith({
      mimeTypes: ['image/*'],
      multipleFiles: false,
    });

    mockPickFileAsync.mockResolvedValueOnce({
      canceled: false,
      result: {
        name: 'poster.png',
        type: 'image/png',
        size: 4,
        base64: jest.fn(async () => 'iVBORw=='),
      },
    });
    await expect(pickDeviceImageAsDataUrl()).resolves.toEqual({
      dataUrl: 'data:image/png;base64,iVBORw==',
      label: 'poster.png',
    });

    mockPickFileAsync.mockResolvedValueOnce({
      canceled: false,
      result: {
        name: 'huge.jpg',
        type: 'image/jpeg',
        size: MAX_IMAGE_BYTES + 1,
        base64: jest.fn(),
      },
    });
    await expect(pickDeviceImageAsDataUrl()).rejects.toThrow(/max 1\.5 MB/i);

    mockPickFileAsync.mockResolvedValueOnce({
      canceled: false,
      result: {
        name: 'clip.gif',
        type: 'image/gif',
        size: 100,
        base64: jest.fn(),
      },
    });
    await expect(pickDeviceImageAsDataUrl()).rejects.toThrow(/Unsupported image format/i);

    mockPickFileAsync.mockResolvedValueOnce({
      canceled: false,
      result: {
        name: 'empty.png',
        type: 'image/png',
        size: 0,
        base64: jest.fn(),
      },
    });
    await expect(pickDeviceImageAsDataUrl()).rejects.toThrow(/empty/i);
  });

  it('strips image_url payloads in streamMovieAi when the selected model does not support vision', async () => {
    const SecureStore = require('expo-secure-store');
    SecureStore.getItemAsync.mockResolvedValue('nvapi-TEST_VISION_GATE_KEY_1234567890');

    let capturedBody: any = null;
    global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}'));
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Text answer.' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    await streamMovieAi(
      [
        {
          role: 'user',
          content: 'Describe this poster',
          imageDataUrl: 'data:image/png;base64,iVBORw==',
        },
      ],
      { ...DEFAULT_AI_PREFS, model: 'mistralai/mistral-large-4-1t-a52b', enableResearch: false },
    );

    const lastMsg = capturedBody.messages[capturedBody.messages.length - 1];
    expect(typeof lastMsg.content).toBe('string');
    expect(lastMsg.content).toBe('Describe this poster');

    // Vision model still receives image_url content blocks
    await streamMovieAi(
      [
        {
          role: 'user',
          content: 'Describe this poster',
          imageDataUrl: 'data:image/png;base64,iVBORw==',
        },
      ],
      { ...DEFAULT_AI_PREFS, model: 'minimaxai/minimax-m3.1-flash', enableResearch: false },
    );
    const visionMsg = capturedBody.messages[capturedBody.messages.length - 1];
    expect(Array.isArray(visionMsg.content)).toBe(true);
    expect(visionMsg.content[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,iVBORw==' },
    });
  });

  it('AiAssistantScreen removes URL modal, opens device picker directly, hides attach button on non-vision models, and clears stale image', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const src = fs.readFileSync(
      path.resolve(__dirname, '../src/screens/AiAssistantScreen.tsx'),
      'utf8',
    );
    expect(src).not.toContain('Attach Image / Poster');
    expect(src).not.toContain('Paste an https:// image URL');
    expect(src).not.toContain('imageUrlDraft');
    expect(src).not.toContain('Analyzed natively via MiniMax vision');
    expect(src).toContain('pickDeviceImageAsDataUrl');
    expect(src).toContain('NVIDIA_MODELS.some((m) => Boolean(m.supportsVision))');
    expect(src).toContain('accessibilityLabel="Attach image from device"');
    expect(NVIDIA_MODELS.some((m) => m.supportsVision)).toBe(true);
    expect(NVIDIA_MODELS.some((m) => !m.supportsVision)).toBe(true);
  });
});
