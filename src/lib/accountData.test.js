import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { latestFunction } from './migrationSql.js';
import {
  ACCOUNT_LIMITS, SLOW_DOWN_ANY, SLOW_DOWN_LINES, accountActionMessage,
} from './accountData.js';

// Where the game's own code is. __dirname, not import.meta.url: the tests run
// in jsdom, where that is an http address (migrationSql.js says the same).
const SRC = join(__dirname, '..');

// Every source file under src that is not a test or a probe, as a path.
const sourceFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  if (entry.isDirectory()) {
    return entry.name === 'node_modules' || /^__.*__$/.test(entry.name) ? [] : sourceFiles(path);
  }
  return /\.(?:js|jsx|ts|tsx)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name) ? [path] : [];
});

// The arguments of the call whose "(" stands at `open`, split at the commas
// that sit outside a string and a bracket. Whatever it cannot close comes back
// short, which the caller reads as a call that did not say what it asked.
const argumentsOf = (text, open) => {
  const args = [];
  let depth = 0;
  let quote = '';
  let from = open + 1;
  for (let at = open; at < text.length; at += 1) {
    const ch = text[at];
    if (quote) {
      if (ch === '\\') at += 1;
      else if (ch === quote) quote = '';
    } else if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
    } else if ('([{'.includes(ch)) {
      depth += 1;
    } else if (')]}'.includes(ch)) {
      depth -= 1;
      if (depth === 0) {
        const last = text.slice(from, at).trim();
        if (last) args.push(last);
        return args;
      }
    } else if (ch === ',' && depth === 1) {
      args.push(text.slice(from, at).trim());
      from = at + 1;
    }
  }
  return args;
};

// "slow down" is one answer for three different limits, and the screen used to
// say "Give it a minute" to all of them: a player who had downloaded their data
// three times in the hour was told to wait a minute and went on being refused
// for the best part of an hour. What each limit is is in check_rate_limit's
// table; the test reads it from the newest migration that defines it, and from
// the three functions that spend from it, so a retuned limit or a function
// moved to another key fails here rather than on a player.
const limitsInSql = () => {
  const body = latestFunction('check_rate_limit').body;
  const limit = (key) => {
    const found = new RegExp(`WHEN\\s+'${key}'\\s+THEN\\s+v_max\\s*:=\\s*(\\d+);\\s*v_window\\s*:=\\s*(\\d+)`).exec(body);
    expect(found, `check_rate_limit holds no limit for '${key}'`).not.toBeNull();
    return { tries: Number(found[1]), seconds: Number(found[2]) };
  };
  return {
    export: limit('data_export'),
    delete: limit('data_delete'),
    staff: limit('admin_stats'),
  };
};

const SPENDS = {
  export: ['export_my_data', 'data_export'],
  delete: ['delete_my_account', 'data_delete'],
  staff: ['admin_growth_stats', 'admin_stats'],
};

describe('the limits the account screens name', () => {
  it('are the ones check_rate_limit holds', () => {
    expect(ACCOUNT_LIMITS).toEqual(limitsInSql());
  });

  it('are spent by the functions the screens call, and refused with the words the client reads', () => {
    for (const [action, [name, key]] of Object.entries(SPENDS)) {
      const { body } = latestFunction(name);
      expect(body, `${name} no longer spends '${key}'`).toMatch(new RegExp(`check_rate_limit\\(\\s*'${key}'\\s*\\)`));
      // accountActionMessage knows the refusal by its code and its message.
      expect(body, `${name} no longer refuses with PT429 'slow down'`)
        .toMatch(/RAISE EXCEPTION 'slow down' USING ERRCODE = 'PT429'/);
      expect(SLOW_DOWN_LINES[action]).toEqual(expect.any(String));
    }
  });

  it('are said with the figure and the length of time the SQL holds', () => {
    const sql = limitsInSql();
    expect(sql.export.seconds).toBe(3600);
    expect(SLOW_DOWN_LINES.export).toMatch(new RegExp(`\\b${sql.export.tries} an hour\\b`));
    expect(SLOW_DOWN_LINES.export).toMatch(/wait up to an hour/i);
    expect(sql.delete.seconds).toBe(86400);
    expect(SLOW_DOWN_LINES.delete).toMatch(new RegExp(`\\b${sql.delete.tries} tries a day\\b`));
    expect(SLOW_DOWN_LINES.delete).toMatch(/wait up to a day/i);
    // The staff desk's window is a minute, which is what its line says.
    expect(sql.staff.seconds).toBe(60);
    expect(SLOW_DOWN_LINES.staff).toMatch(/\bminute\b/);
  });

  it('never promise a wait the window does not end within', () => {
    // A window runs from its first counted request and is fixed, so a refused
    // caller is free again at most one window's length later: "up to an hour"
    // is true of a download, and "a minute" was not. Each line's wait is the
    // window the SQL holds, in its own unit and no other.
    expect(SLOW_DOWN_LINES.export).not.toMatch(/\bminute\b/);
    expect(SLOW_DOWN_LINES.delete).not.toMatch(/\b(?:minute|hour)\b/);
    expect(SLOW_DOWN_LINES.staff).not.toMatch(/\b(?:hour|day)\b/);
  });
});

describe('accountActionMessage', () => {
  const slow = { code: 'PT429', message: 'slow down' };

  it('says what each thing that was asked is limited to', () => {
    expect(accountActionMessage(slow, 'nope', 'export')).toBe(SLOW_DOWN_LINES.export);
    expect(accountActionMessage(slow, 'nope', 'delete')).toBe(SLOW_DOWN_LINES.delete);
    expect(accountActionMessage(slow, 'nope', 'staff')).toBe(SLOW_DOWN_LINES.staff);
  });

  it('says only what is true of every limit when the caller does not say what it asked', () => {
    const line = accountActionMessage(slow, 'nope');
    expect(line).toBe(SLOW_DOWN_ANY);
    expect(line).not.toMatch(/\d|minute|hour|day|second/i);
    // The old line, for a limit that is not a minute long.
    expect(line).not.toMatch(/give it a minute/i);
    expect(accountActionMessage(slow, 'nope', 'something-else')).toBe(SLOW_DOWN_ANY);
    expect(accountActionMessage(slow, 'nope', 'constructor')).toBe(SLOW_DOWN_ANY);
  });

  it('knows a refusal by its message when the code did not come through', () => {
    expect(accountActionMessage({ message: 'slow down' }, 'nope', 'export')).toBe(SLOW_DOWN_LINES.export);
    expect(accountActionMessage({ message: 'SLOW DOWN please' }, 'nope')).toBe(SLOW_DOWN_ANY);
  });

  it('keeps its other answers', () => {
    expect(accountActionMessage({ code: 'PT401', message: 'x' }, 'nope', 'export')).toBe('Sign in, then try again.');
    expect(accountActionMessage({ message: 'not signed in' }, 'nope')).toBe('Sign in, then try again.');
    expect(accountActionMessage({ message: 'Failed to fetch' }, 'nope', 'export')).toMatch(/Nothing was changed/);
    expect(accountActionMessage(null, 'The copy did not come back.')).toBe('The copy did not come back.');
  });

  // The account may be gone, with only the answer lost on the way back.
  it('never says nothing was changed of a deletion nobody answered', () => {
    const fallback = 'The account was not deleted. Nothing was changed.';
    for (const error of [
      { code: '', message: 'TypeError: Failed to fetch' },
      { code: '', message: 'AbortError: The request timed out.' },
      { message: '<html>504 Gateway Time-out</html>' },
    ]) {
      expect(accountActionMessage(error, fallback, 'delete')).toBe('No answer from the server. Check before you try again.');
    }
    // The database gave up on it and rolled it back: it answered, and that is true.
    expect(accountActionMessage({ code: '57014', message: 'canceling statement due to statement timeout' }, fallback, 'delete')).toBe(fallback);
  });

  it('is plain: whole sentences, no shouting, no exclamation marks', () => {
    for (const line of [...Object.values(SLOW_DOWN_LINES), SLOW_DOWN_ANY]) {
      expect(line).toMatch(/\.$/);
      expect(line).not.toMatch(/!|\b[A-Z]{2,}\b/);
    }
  });

  it('is told what was asked at every place the game calls it', () => {
    // A caller that says nothing gets the line that is true of every limit
    // (SLOW_DOWN_ANY), which is the wrong one for a download or a deletion: the
    // screen would say "wait a while" about a wait of an hour or a day. So every
    // call names its action, and every action's line has a caller.
    const asked = [];
    for (const path of sourceFiles(SRC)) {
      const text = readFileSync(path, 'utf8');
      for (const call of text.matchAll(/(?<!function\s)\baccountActionMessage\(/g)) {
        const args = argumentsOf(text, call.index + call[0].length - 1);
        const line = text.slice(0, call.index).split('\n').length;
        asked.push({
          where: `${relative(SRC, path)}:${line}`,
          action: (args[2] || '').replace(/^(['"`])(.*)\1$/, '$2'),
        });
      }
    }
    expect(asked.length, 'no call of accountActionMessage was found').toBeGreaterThan(0);
    const actions = Object.keys(SLOW_DOWN_LINES);
    for (const { where, action } of asked) {
      expect(actions, `${where} does not say what it asked ('${action}')`).toContain(action);
    }
    expect(new Set(asked.map(({ action }) => action)), 'a line nothing asks for')
      .toEqual(new Set(actions));
  });
});
