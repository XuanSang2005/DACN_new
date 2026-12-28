import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const base = { LLM_BASE_URL: 'https://example.test/v1/', LLM_API_KEY: 'sk-SECRET-123', LLM_MODEL: 'kimi-k3' };

describe('llm loadConfig', () => {
  it('reads required variables and applies defaults', () => {
    expect(loadConfig(base)).toEqual({
      baseUrl: 'https://example.test/v1',
      apiKey: 'sk-SECRET-123',
      model: 'kimi-k3',
      timeoutMs: 180_000,
      maxRetries: 2,
      reasoningEffort: null,
      maxOutputTokens: 32768,
      maxCalls: 40,
    });
  });

  it('reads optional variables', () => {
    const config = loadConfig({ ...base, LLM_TIMEOUT_MS: '5000', LLM_MAX_RETRIES: '0', LLM_REASONING_EFFORT: 'low', LLM_MAX_CALLS: '3', LLM_MAX_OUTPUT_TOKENS: '8000' });
    expect(config).toMatchObject({ timeoutMs: 5000, maxRetries: 0, reasoningEffort: 'low', maxCalls: 3, maxOutputTokens: 8000 });
  });

  it('16. a missing required variable is named, values are never shown', () => {
    for (const name of ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL'] as const) {
      for (const value of [undefined, '', '  ']) {
        let message = '';
        try {
          loadConfig({ ...base, [name]: value });
        } catch (error) {
          message = (error as Error).message;
        }
        expect(message, name).toContain(name);
        expect(message).not.toContain('sk-SECRET-123');
        expect(message).not.toContain('example.test');
      }
    }
    expect(() => loadConfig({})).toThrow(/LLM_BASE_URL.*LLM_API_KEY.*LLM_MODEL/);
  });

  it('rejects invalid optional values by name', () => {
    expect(() => loadConfig({ ...base, LLM_TIMEOUT_MS: 'soon' })).toThrow(/LLM_TIMEOUT_MS/);
    expect(() => loadConfig({ ...base, LLM_MAX_RETRIES: '-1' })).toThrow(/LLM_MAX_RETRIES/);
    expect(() => loadConfig({ ...base, LLM_MAX_CALLS: '1.5' })).toThrow(/LLM_MAX_CALLS/);
    expect(() => loadConfig({ ...base, LLM_REASONING_EFFORT: 'medium' })).toThrow(/LLM_REASONING_EFFORT/);
    expect(() => loadConfig({ ...base, LLM_MAX_OUTPUT_TOKENS: '0' })).toThrow(/LLM_MAX_OUTPUT_TOKENS/);
  });

  it('refuses a context window that is not a number, instead of taking the default for it', () => {
    for (const value of ['8k', '32k', '1024', '16384.5']) {
      expect(() => loadConfig({ ...base, LLM_CONTEXT_TOKENS: value }), value).toThrow('Environment variable LLM_CONTEXT_TOKENS must be an integer >= 2048.');
    }
    for (const value of [undefined, '', ' 32768 ']) expect(() => loadConfig({ ...base, LLM_CONTEXT_TOKENS: value }), String(value)).not.toThrow();
  });
});
