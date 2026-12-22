// posthog-js and the scrubbers for what it sends and what it keeps on the
// device, loaded together by src/utils/analytics.js once the key and consent
// checks pass, so none of it is on the first paint.
export { default } from 'posthog-js';
export { scrubPostHogEvent, scrubStoredAddresses } from './posthogScrub.js';
