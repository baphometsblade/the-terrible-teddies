// posthog-js and the scrubber its before_send runs, loaded together by
// src/utils/analytics.js once the key and consent checks pass, so neither is
// on the first paint.
export { default } from 'posthog-js';
export { scrubPostHogEvent } from './posthogScrub.js';
