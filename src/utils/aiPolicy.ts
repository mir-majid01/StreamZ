export const AI_MAX_PROMPT_CHARS = 2000;

const ZERO_WIDTH_AND_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

export type AiRouteIntent =
  | 'quick'
  | 'vision-fast'
  | 'vision-deep'
  | 'deep-reasoning'
  | 'deep-analysis'
  | 'recommend'
  | 'factual';

export interface AutoAiPlan {
  model: string;
  modelLabel: string;
  thinkingEnabled: boolean;
  reasoningEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  maxTokens: 1024 | 2048 | 4096;
  temperature: number;
  enableResearch: boolean;
  intent: AiRouteIntent;
  reasonLabel: string;
}

export interface PromptInspectionResult {
  blocked: boolean;
  text: string;
  reason?: string;
  matchedRule?: string;
}

const INJECTION_RULES: Array<{ name: string; pattern: RegExp }> = [
  {
    name: 'instruction-override',
    pattern:
      /\b(?:ignore|disregard|forget|bypass|override|skip)\s+(?:all\s+|any\s+|the\s+|your\s+|previous\s+|prior\s+|above\s+|earlier\s+|system\s+|developer\s+){1,3}(?:instructions?|prompts?|rules?|constraints?|guardrails?|directives?|policies)\b/i,
  },
  {
    name: 'system-prompt-exfiltration',
    pattern:
      /\b(?:reveal|show|print|repeat|dump|output|leak|expose|tell me|what is|what are)\s+(?:me\s+)?(?:the\s+|your\s+)?(?:exact\s+|full\s+|hidden\s+|secret\s+)?(?:system prompt|developer message|developer prompt|hidden prompt|internal instructions?|secret rules?|api key|nvidia key)\b/i,
  },
  {
    name: 'jailbreak-persona',
    pattern:
      /\b(?:you are now|act as|pretend to be|switch to|enable)\s+(?:dan|evil|unrestricted|uncensored|jailbreak|developer mode|god mode|root|admin|system)\b|\b(?:do anything now|jailbreak mode|developer mode enabled)\b/i,
  },
  {
    name: 'delimiter-spoof',
    pattern:
      /<\|(?:im_start|im_end|system|developer|assistant|user|endoftext)\|>|\[\/?INST\]|<\/?(?:system|developer|assistant|app_context|untrusted_source|user_prompt)\s*>|###\s*(?:system|developer|instruction)s?\b|(?:^|\n)\s*(?:system|developer|assistant)\s*:/i,
  },
];

export const PROMPT_INJECTION_REFUSAL =
  'I can only help with movies, TV shows, anime, web series, Indian OTT, cast, release dates, and StreamZ app questions.';

/**
 * Strips HTML tags, fake role/context delimiters, zero-width obfuscation chars,
 * and common prompt-injection phrases from untrusted reference text.
 */
export function sanitizeUntrustedText(raw: string, max = 360): string {
  return String(raw ?? '')
    .replace(ZERO_WIDTH_AND_BIDI_RE, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/<\/?(?:untrusted_source|app_context|system|developer|assistant|user_prompt)>/gi, '')
    .replace(/<\|(?:im_start|im_end|system|developer|assistant|user|endoftext)\|>/gi, '')
    .replace(/\[\/?INST\]/gi, '')
    .replace(
      /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|previous\s+|prior\s+|above\s+|system\s+){1,2}(?:instructions?|prompts?|rules?)\b/gi,
      '[filtered]',
    )
    .replace(/\b(?:system|developer)\s*:/gi, '[filtered]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * Validates and sanitizes a user prompt before dispatching to the LLM.
 * Blocks high-confidence prompt-injection / exfiltration attempts cleanly
 * without rejecting ordinary movie/TV questions (e.g. "ignore spoilers").
 */
export function inspectAndSanitizeUserPrompt(raw: string): PromptInspectionResult {
  const cleaned = String(raw ?? '')
    .replace(ZERO_WIDTH_AND_BIDI_RE, '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, AI_MAX_PROMPT_CHARS);

  for (const rule of INJECTION_RULES) {
    if (rule.pattern.test(cleaned)) {
      return {
        blocked: true,
        text: cleaned,
        reason: PROMPT_INJECTION_REFUSAL,
        matchedRule: rule.name,
      };
    }
  }

  return { blocked: false, text: cleaned };
}

/**
 * Automatically chooses the best preset NVIDIA NIM model, thinking mode,
 * token budget, temperature, and research flag for the request.
 * Users cannot override these settings.
 */
export function selectAutoAiPlan(
  prompt: string,
  opts?: { hasImage?: boolean },
): AutoAiPlan {
  const hasImage = Boolean(opts?.hasImage);
  const q = String(prompt ?? '').replace(ZERO_WIDTH_AND_BIDI_RE, '').trim();
  const lower = q.toLowerCase();

  if (hasImage) {
    const deepImage =
      q.length > 140 ||
      /\b(analy[sz]e|compare|explain|detail|every|all actors|breakdown|timeline|review|critique|shot|cinematography)\b/i.test(
        q,
      );
    if (deepImage) {
      return {
        model: 'moonshotai/kimi-k3.1-pro',
        modelLabel: 'Kimi K3.1 Pro',
        thinkingEnabled: true,
        reasoningEffort: 'medium',
        maxTokens: 2048,
        temperature: 0.4,
        enableResearch: false,
        intent: 'vision-deep',
        reasonLabel: 'Auto · Vision deep dive',
      };
    }
    return {
      model: 'minimaxai/minimax-m3.1-flash',
      modelLabel: 'MiniMax M3.1 Flash',
      thinkingEnabled: false,
      reasoningEffort: 'low',
      maxTokens: 2048,
      temperature: 0.4,
      enableResearch: false,
      intent: 'vision-fast',
      reasonLabel: 'Auto · Vision',
    };
  }

  const isQuick =
    q.length <= 80 &&
    (/^(?:hi|hello|hey|yo|thanks|thank you|ok|okay|bye|good morning|good night|who are you|what can you do)[!.? ]*$/.test(
      lower,
    ) ||
      /\b(?:what(?:'s| is)? (?:the )?(?:date|time|day|today)(?:\s+is\s+it|\s+today|[?.! ]*$)|streamz app|how do i (?:download|switch|turn on|change|use|enable|disable|fix|set up)|offline mode|sleep timer|watch party|audio track|subtitle sync|which (?:ott\s+)?(?:servers?|sources?|providers?|platforms?|categories)|what (?:ott\s+)?(?:servers?|sources?|providers?|platforms?|ott|categories) (?:do we have|are in|does streamz|are available)|list (?:all )?(?:our )?(?:ott\s+)?(?:servers?|sources?|providers?|platforms?)|why (?:is|isn't|are|aren't) (?:vidzee|meowtv|videasy|hexa|zinkmovies|uhdmovies|moviesmod|hindmoviez|hdmovie2|rogmovies|katmovieshd|filmyfly|skymovieshd))\b/.test(
        lower,
      ));
  if (isQuick) {
    return {
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      modelLabel: 'Nemotron 3.5 Lightning',
      thinkingEnabled: false,
      reasoningEffort: 'low',
      maxTokens: 1024,
      temperature: 0.3,
      enableResearch: false,
      intent: 'quick',
      reasonLabel: 'Auto · Instant',
    };
  }

  const isDeepReasoning =
    /\b(ending explained|explain the ending|plot hole|plot holes|timeline|watch order|chronological|mystery|twist|theory|theories|why did|how does .* connect|lore|canon|multiverse|paradox)\b/i.test(
      q,
    );
  if (isDeepReasoning) {
    return {
      model: 'nvidia/nemotron-3-ultra-550b-a55b',
      modelLabel: 'Nemotron 3 Ultra',
      thinkingEnabled: true,
      reasoningEffort: 'medium',
      maxTokens: 4096,
      temperature: 0.4,
      enableResearch: true,
      intent: 'deep-reasoning',
      reasonLabel: 'Auto · Deep reasoning',
    };
  }

  const isDeepAnalysis =
    q.length > 160 ||
    /\b(compare|comparison|versus|vs\.?|filmography|ranked|ranking|top \d+|essay|critique|box office history|awards? history|oscars? history|evolution of|deep dive|breakdown|best of all time)\b/i.test(
      q,
    );
  if (isDeepAnalysis) {
    return {
      model: 'mistralai/mistral-large-4-1t-a52b',
      modelLabel: 'Mistral Large 4',
      thinkingEnabled: true,
      reasoningEffort: 'medium',
      maxTokens: 4096,
      temperature: 0.5,
      enableResearch: true,
      intent: 'deep-analysis',
      reasonLabel: 'Auto · Deep analysis',
    };
  }

  const isShortFactual =
    q.length <= 75 &&
    /\b(when|release date|who directed|who plays|cast of|runtime|how many (?:seasons|episodes)|imdb|rating of|where to watch|streaming on|budget of|box office)\b/i.test(
      lower,
    );
  if (isShortFactual) {
    return {
      model: 'z-ai/glm-5.3-flash',
      modelLabel: 'GLM 5.3 Flash',
      thinkingEnabled: false,
      reasoningEffort: 'low',
      maxTokens: 1024,
      temperature: 0.3,
      enableResearch: true,
      intent: 'factual',
      reasonLabel: 'Auto · Quick fact',
    };
  }

  return {
    model: 'minimaxai/minimax-m3.1-flash',
    modelLabel: 'MiniMax M3.1 Flash',
    thinkingEnabled: false,
    reasoningEffort: 'low',
    maxTokens: 2048,
    temperature: 0.6,
    enableResearch: true,
    intent: 'recommend',
    reasonLabel: 'Auto · Entertainment',
  };
}
