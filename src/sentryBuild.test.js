// @vitest-environment node
// vite.config.js pulls esbuild, which refuses jsdom's TextEncoder.
import { describe, it, expect, vi } from 'vitest';
import { sentryBuildEnv, sentryUploadPlugins, sentryUploadSettings } from '../vite.config.js';

describe('the Sentry release and environment baked into the build', () => {
  it('uses the Vercel commit and environment', () => {
    const d = sentryBuildEnv({ VERCEL_GIT_COMMIT_SHA: 'abc123', VERCEL_ENV: 'production' });
    expect(d['import.meta.env.VITE_SENTRY_RELEASE']).toBe('"terrible-teddies@abc123"');
    expect(d['import.meta.env.VITE_SENTRY_ENVIRONMENT']).toBe('"production"');
    expect(d.__SENTRY_DEBUG__).toBe('false');
  });
  it('lets an explicit value win, and is empty off Vercel', () => {
    expect(sentryBuildEnv({ VITE_SENTRY_RELEASE: 'r1', VERCEL_GIT_COMMIT_SHA: 'x' })['import.meta.env.VITE_SENTRY_RELEASE']).toBe('"r1"');
    expect(sentryBuildEnv({})['import.meta.env.VITE_SENTRY_RELEASE']).toBe('""');
  });

  it('does not bake the auth token into the client', () => {
    const defined = sentryBuildEnv({
      SENTRY_AUTH_TOKEN: 'test-token',
      VERCEL_GIT_COMMIT_SHA: 'abc',
      VERCEL_ENV: 'production',
    });
    const text = JSON.stringify(defined);
    expect(text).not.toContain('test-token');
    expect(text).not.toContain('SENTRY_AUTH_TOKEN');
    expect(defined['import.meta.env.VITE_SENTRY_RELEASE']).toBe('"terrible-teddies@abc"');
  });
});

describe('source map upload', () => {
  it('does not construct the uploader unless SENTRY_AUTH_TOKEN is set', () => {
    const factory = vi.fn(() => [{ name: 'sentry-vite-plugin' }]);
    expect(sentryUploadSettings({})).toBeNull();
    expect(sentryUploadSettings({ SENTRY_AUTH_TOKEN: '   ' })).toBeNull();
    expect(sentryUploadPlugins({}, factory)).toEqual([]);
    expect(sentryUploadPlugins({ SENTRY_AUTH_TOKEN: '' }, factory)).toEqual([]);
    expect(factory).not.toHaveBeenCalled();
  });

  it('points the upload at the US org and deletes maps after a token is set', () => {
    const factory = vi.fn((settings) => [{ name: 'sentry-vite-plugin', settings }]);
    const plugins = sentryUploadPlugins({
      SENTRY_AUTH_TOKEN: 'test-token',
      VERCEL_GIT_COMMIT_SHA: 'abc123',
    }, factory);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(plugins).toHaveLength(1);
    const settings = factory.mock.calls[0][0];
    expect(settings.org).toBe('matrix-monster');
    expect(settings.project).toBe('terrible-teddies');
    expect(settings.url).toBe('https://us.sentry.io');
    expect(settings.telemetry).toBe(false);
    expect(settings.authToken).toBe('test-token');
    expect(settings.release).toEqual({ name: 'terrible-teddies@abc123', inject: false });
    expect(settings.sourcemaps.delete).toBe(true);
  });
});
