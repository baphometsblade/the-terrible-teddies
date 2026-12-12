import { describe, expect, it } from 'vitest';
import {
  latestFunction, migrations, quotedIn, triggers, triggersIn, wiredFunctions, withoutComments,
} from './migrationSql.js';

// The helper is what other tests lean on to say "this is sent" or "the SQL
// answers this", so it is held to its own claims here, on small schemas of its
// own and on the real migrations.

const schema = (definitions) => new Map(
  Object.entries(definitions).map(([name, body]) => [name, { file: 'toy.sql', head: '', body }]),
);
const NO_TRIGGERS = new Map();
const wiredIn = (functions, rest = {}) => wiredFunctions({
  functions, live: NO_TRIGGERS, source: '', ops: '', ...rest,
});

describe('quotedIn', () => {
  it('reads a name in any of the three quotes', () => {
    expect([...quotedIn(`supabase.rpc('report_presence'); call("respond_friend"); rpc(\`my_social\`)`)].sort())
      .toEqual(['my_social', 'report_presence', 'respond_friend']);
  });

  it('is exact: a longer name is not the name', () => {
    const names = quotedIn("rpc('report_presence_later'); rpc('x_report_presence')");
    expect(names.has('report_presence')).toBe(false);
    expect(names.has('report_presence_later')).toBe(true);
  });

  it('does not count a name a comment mentions', () => {
    const names = quotedIn([
      "// call('line_comment') is how it was done",
      "const a = 1; // and rpc('trailing_comment')",
      "/* rpc('block_comment') */",
      "/**\n * @see rpc('doc_comment')\n */",
      "rpc('kept')",
    ].join('\n'));
    expect([...names]).toEqual(['kept']);
  });

  it('keeps a name that follows an address, whose double slash is not a comment', () => {
    expect(quotedIn("const url = 'https://example.test/x'; rpc('after_url');").has('after_url')).toBe(true);
  });
});

describe('triggersIn', () => {
  const header = (name, table, fn) => `CREATE TRIGGER ${name}
    AFTER INSERT OR UPDATE OF status ON public.${table}
    FOR EACH ROW EXECUTE FUNCTION public.${fn}();`;

  it('reads a trigger from its multi-line header', () => {
    expect([...triggersIn([header('t_one', 'rows', 'on_row')]).values()])
      .toEqual([{ name: 't_one', table: 'rows', fn: 'on_row' }]);
  });

  it('lets a DROP take one away and a later CREATE put it back', () => {
    const drop = (name, table) => `DROP TRIGGER IF EXISTS ${name} ON public.${table};`;
    expect(triggersIn([header('t_one', 'rows', 'on_row'), drop('t_one', 'rows')]).size).toBe(0);
    expect(triggersIn([header('t_one', 'rows', 'on_row'), `${drop('t_one', 'rows')}\n${header('t_one', 'rows', 'newer_row')}`])
      .get('rows.t_one').fn).toBe('newer_row');
    // The order inside one file counts too: a CREATE before its own DROP is gone.
    expect(triggersIn([`${header('t_one', 'rows', 'on_row')}\n${drop('t_one', 'rows')}`]).size).toBe(0);
  });

  it('does not count a trigger a comment describes', () => {
    expect(triggersIn([`-- ${header('t_one', 'rows', 'on_row').replace(/\n/g, '\n-- ')}\n/* ${header('t_two', 'rows', 'on_row')} */`]).size).toBe(0);
  });

  it('keeps two triggers of one name on two tables apart', () => {
    expect(triggersIn([header('t_one', 'rows', 'on_row'), header('t_one', 'cells', 'on_cell')]).size).toBe(2);
  });
});

describe('the real migrations', () => {
  it('leave the push triggers in place, each on the table it listens to', () => {
    const live = triggers();
    expect(live.get('friend_challenges.push_friend_challenge')).toEqual({
      name: 'push_friend_challenge', table: 'friend_challenges', fn: 'push_on_friend_challenge',
    });
    expect(live.get('friend_requests.push_friend_accept')).toEqual({
      name: 'push_friend_accept', table: 'friend_requests', fn: 'push_on_friend_accept',
    });
  });

  it('are read newest first-wins: the definition kept is the last file that defines it', () => {
    // Re-derived from the files, not from the helper.
    const definers = migrations()
      .filter(({ sql }) => /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.push_enqueue\s*\(/i.test(withoutComments(sql)))
      .map(({ name }) => name);
    expect(definers.length).toBeGreaterThan(1);
    expect(latestFunction('push_enqueue').file).toBe(definers[definers.length - 1]);
  });
});

describe('wiredFunctions', () => {
  it('counts a function the code names, and everything it calls', () => {
    const wired = wiredIn(schema({
      entry: 'PERFORM public.inner_fn(); PERFORM public.deeper();',
      inner_fn: 'PERFORM public.deepest();',
      deeper: '',
      deepest: '',
      orphan: 'PERFORM public.deepest();',
    }), { source: "supabase.rpc('entry', {})" });
    expect([...wired].sort()).toEqual(['deeper', 'deepest', 'entry', 'inner_fn']);
  });

  it('does not count a function only a comment or a test names, or a longer name than its own', () => {
    const functions = schema({ remarked: '', later: '', exact: '' });
    const source = "// rpc('remarked') used to be here\nrpc('later_still'); rpc('exact')";
    expect([...wiredIn(functions, { source })]).toEqual(['exact']);
  });

  it('counts a function the scheduler calls', () => {
    const wired = wiredIn(schema({ sweep: 'PERFORM public.tidy();', tidy: '', idle: '' }), {
      ops: 'select public.sweep();',
    });
    expect([...wired].sort()).toEqual(['sweep', 'tidy']);
  });

  it('counts a trigger function once a wired function writes its table, and not before', () => {
    const functions = schema({
      on_row: 'PERFORM public.notify();',
      notify: '',
      add_row: 'INSERT INTO public.rows (a) VALUES (1);',
      other_table: 'INSERT INTO public.cells (a) VALUES (1);',
    });
    const live = new Map([['rows.t', { name: 't', table: 'rows', fn: 'on_row' }]]);

    // Nothing writes `rows` that anything runs: the trigger never fires.
    expect([...wiredIn(functions, { live, source: "rpc('other_table')" })].sort()).toEqual(['other_table']);
    // Something does: the trigger's function, and what it calls, are in.
    expect([...wiredIn(functions, { live, source: "rpc('add_row')" })].sort())
      .toEqual(['add_row', 'notify', 'on_row']);
  });

  it('counts an UPDATE and a DELETE of the table as a write, and a mention of it as none', () => {
    const live = new Map([['rows.t', { name: 't', table: 'rows', fn: 'on_row' }]]);
    for (const body of ['UPDATE public.rows SET a = 1;', 'DELETE FROM public.rows WHERE true;']) {
      expect(wiredIn(schema({ on_row: '', w: body }), { live, source: "rpc('w')" }).has('on_row')).toBe(true);
    }
    expect(wiredIn(schema({ on_row: '', w: 'SELECT a FROM public.rows;' }), { live, source: "rpc('w')" }).has('on_row')).toBe(false);
    // A table whose name only starts the same is another table.
    expect(wiredIn(schema({ on_row: '', w: 'INSERT INTO public.rows_archive (a) VALUES (1);' }), { live, source: "rpc('w')" }).has('on_row')).toBe(false);
  });

  it('follows a trigger that a trigger function wakes, to a fixed point', () => {
    const functions = schema({
      first: 'INSERT INTO public.a (x) VALUES (1);',
      on_a: 'INSERT INTO public.b (x) VALUES (1);',
      on_b: '',
    });
    const live = new Map([
      ['a.t', { name: 't', table: 'a', fn: 'on_a' }],
      ['b.t', { name: 't', table: 'b', fn: 'on_b' }],
    ]);
    expect([...wiredIn(functions, { live, source: "rpc('first')" })].sort()).toEqual(['first', 'on_a', 'on_b']);
  });

  it('answers for a name no migration defines by leaving it out', () => {
    expect([...wiredIn(schema({ real: '' }), { source: "rpc('real'); rpc('imaginary')" })]).toEqual(['real']);
  });
});
