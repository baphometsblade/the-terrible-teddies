import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync, readdirSync } from 'fs';
import { resolve } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/supabaseClient', () => ({
  supabase: { rpc: vi.fn(), auth: { signOut: vi.fn() } },
}));
vi.mock('@/utils/analytics', () => ({
  default: { reset: vi.fn() },
  dropQueuedAnalytics: vi.fn(),
  initializePostHog: vi.fn(),
}));
vi.mock('@/lib/productEvents', () => ({ armWebVitals: vi.fn() }));

import AccountData from './AccountData';
import { supabase } from '@/utils/supabaseClient';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// The sentence above the Download button says what the download holds. It is
// checked against the function that makes the download: every top-level
// section export_my_data hands back (read from the newest migration that
// defines it) has to be named in the sentence or listed here as one it leaves
// to the title, so a section added to the export cannot go unmentioned, and
// one removed cannot stay promised.
const MIGRATIONS = resolve(__dirname, '../../supabase/migrations');

const exportSections = () => {
  const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
  const defining = files.filter((name) => /FUNCTION\s+public\.export_my_data\s*\(/i.test(readFileSync(resolve(MIGRATIONS, name), 'utf8')));
  const body = readFileSync(resolve(MIGRATIONS, defining[defining.length - 1]), 'utf8')
    .replace(/--.*$/gm, '');
  const start = body.lastIndexOf('RETURN pg_catalog.jsonb_build_object(');
  const block = body.slice(start, body.indexOf(');', start));
  return [...block.matchAll(/^\s+'([a-z_]+)',/gm)].map((match) => match[1]);
};

// What the sentence says for each section of the download.
const NAMED = {
  player: /\bprofile\b/,
  save: /\bsave\b/,
  gems: /\bgems\b/,
  purchases: /\bpayments\b/,
  social: /\bpals\b/,
  ladder: /\bladder\b/,
  pvp: /\bbrawl\b/,
  replays: /\bbrawl\b/,
  notifications: /\bnotification settings\b/,
  packs: /\bpacks\b/,
  rewards: /\brewards\b/,
};
// The download's own bookkeeping, the sign-in address and the note that
// explains what was left out: no promise to make about them.
const UNNAMED = ['exported_at', 'email', 'account', 'left_out'];

let host;
let root;

beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const sentence = async () => {
  await act(async () => { root.render(<AccountData />); });
  return host.querySelector('section p').textContent.replace(/\s+/g, ' ').trim();
};

describe('the account data sentence', () => {
  it('says what the download holds, whose names it shows and what it leaves out', async () => {
    const text = await sentence();
    expect(text).toMatch(/^Download what this account has stored: /);
    expect(text).toContain('Other players show by name only');
    expect(text).toMatch(/keys and codes are left out/);
  });

  it('still says what deleting does, and that payment records stay', async () => {
    const text = await sentence();
    expect(text).toContain('Deleting removes the profile and the cloud save.');
    expect(text).toContain('Payment records stay, with the account taken off them.');
    expect(text).toContain('The game on this device is cleared too.');
  });

  it('names every section the download has, and promises none it does not', async () => {
    const sections = exportSections();
    expect(sections.length).toBeGreaterThanOrEqual(10);
    const unknown = sections.filter((key) => !(key in NAMED) && !UNNAMED.includes(key));
    expect(unknown, 'a section of the download the sentence does not account for').toEqual([]);
    const missing = Object.keys(NAMED).filter((key) => !sections.includes(key));
    expect(missing, 'a section the sentence names that the download no longer has').toEqual([]);

    const text = await sentence();
    for (const [key, words] of Object.entries(NAMED)) {
      expect(text, `the sentence does not name ${key}`).toMatch(words);
    }
  });

  it('is a plain statement, with nothing shouted', async () => {
    expect(await sentence()).not.toMatch(/!/);
  });
});

// The page ships when the work is merged and the SQL when the owner applies it,
// so for a while the download can be shorter than the sentence promises. The
// line after a download says which parts this copy does not hold.
describe('the line after a download', () => {
  const READY = 'Your copy is ready. A file download has started, and the same text is below.';
  // What the server that predates the complete export answers with.
  const OLD_SERVER = {
    exported_at: '2026-12-12T09:00:00Z',
    email: 'a@example.test',
    player: { username: 'QA Bear' },
    save: null,
    gems: { gems: 12, total_purchased: 0 },
    purchases: [],
  };
  const realCreateObjectURL = URL.createObjectURL;
  const realRevokeObjectURL = URL.revokeObjectURL;
  const realAnchorClick = HTMLAnchorElement.prototype.click;

  beforeEach(() => {
    vi.mocked(supabase.rpc).mockReset();
    URL.createObjectURL = () => 'blob:copy';
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = () => {};
  });

  afterEach(() => {
    URL.createObjectURL = realCreateObjectURL;
    URL.revokeObjectURL = realRevokeObjectURL;
    HTMLAnchorElement.prototype.click = realAnchorClick;
  });

  const download = async (data) => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data, error: null });
    await act(async () => { root.render(<AccountData />); });
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Download my data');
    await act(async () => { button.click(); });
    return host.querySelector('[role="status"]').textContent.replace(/\s+/g, ' ').trim();
  };

  // A copy with every section the newest export_my_data returns, none of them
  // holding anything: a section the account has nothing in is still held.
  const complete = () => Object.fromEntries(exportSections().map((key) => [key, key === 'exported_at' ? '2026-12-12T09:00:00Z' : null]));

  it('names what an older server leaves out, in the words of the sentence above', async () => {
    const line = await download(OLD_SERVER);
    expect(line).toBe(
      `${READY} This copy does not hold pals, ladder and brawl history, packs, rewards and notification settings, which the server cannot hand over yet.`,
    );
    // Every part it lists is one the sentence promised.
    const promised = await sentence();
    for (const words of ['pals', 'ladder and brawl history', 'packs', 'rewards', 'notification settings']) {
      expect(promised).toContain(words);
    }
  });

  it('says nothing more when the copy holds every section the export has, empty or not', async () => {
    expect(await download(complete())).toBe(READY);
  });

  it('names a single missing section by its words, and a part is short if any of its sections is', async () => {
    const data = complete();
    delete data.replays;
    expect(await download(data)).toBe(`${READY} This copy does not hold ladder and brawl history, which the server cannot hand over yet.`);
  });

  it('is not a shouted line', async () => {
    expect(await download(OLD_SERVER)).not.toMatch(/!/);
  });
});

describe('deleting the account', () => {
  const press = async (words) => {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === words);
    await act(async () => { button.click(); });
  };
  const deleteIt = async (answer) => {
    vi.mocked(supabase.rpc).mockResolvedValue(answer);
    await act(async () => { root.render(<AccountData />); });
    await press('Delete my account');
    await act(async () => {
      const field = host.querySelector('input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'DELETE');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await press('Delete the account');
  };

  beforeEach(() => {
    supabase.auth.signOut.mockReset().mockResolvedValue({ error: null });
    localStorage.setItem('terrible-teddies-storage', '{}');
    // jsdom does not navigate, and says so.
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('ends every session of the account, not this device\'s alone as Sign Out does', async () => {
    await deleteIt({ data: true, error: null });
    expect(supabase.rpc).toHaveBeenLastCalledWith('delete_my_account');
    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    // supabase-js's own scope when it is given none.
    expect(supabase.auth.signOut.mock.calls[0][0]?.scope ?? 'global').toBe('global');
    expect(localStorage.getItem('terrible-teddies-storage')).toBeNull();
  });

  it('that was refused signs nobody out and clears nothing', async () => {
    await deleteIt({ data: null, error: { message: 'canceling statement due to statement timeout', code: '57014' } });
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(localStorage.getItem('terrible-teddies-storage')).toBe('{}');
    expect(host.querySelector('[role="alert"]').textContent).toBe('The account was not deleted. Nothing was changed.');
  });

  it('that got no answer does not say that nothing was changed', async () => {
    await deleteIt({ data: null, error: { message: 'AbortError: The request timed out.', code: '' }, status: 0 });
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]').textContent).toBe('No answer from the server. Check before you try again.');
  });
});
