/**
 * setup.ts — runs before every backend test file (vitest.config.ts).
 *
 * Tests use the mock AI unless a test sets LLM_MODE itself (checkin.test.ts points the real
 * client at an address where nothing listens). env.ts already skips the local .env files under
 * vitest; this also covers a key exported in the shell, so no test can call a paid service.
 */
process.env.LLM_MODE = 'mock';
delete process.env.OPENAI_API_KEY;
