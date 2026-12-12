// Trim-safety corpus for check.js. Synthetic outputs modeled on each tool's real format, not
// captures. Each buries its failure in the middle of a long run, where trimming applies, and lists
// in `keep` the lines Claude needs to act on. compress() must keep every one of them.
// To add a real capture: redact it, put the text in `out` and its key lines in `keep`.
const pad = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const long = (name, head, failure, tail) => [...pad(60, head), ...failure, ...pad(100, (i) => tail(i + 1000)), ...pad(60, tail)].join('\n');

module.exports = [
  {
    name: 'jest',
    out: long('jest', (i) => `    console.log src/mod${i}.js:3 loaded module ${i}`, [
      '  ● Cart › applies discount',
      '',
      '    expect(received).toBe(expected) // Object.is equality',
      '',
      '    Expected: 90',
      '    Received: 100',
      '',
      '      12 |   cart.add(item);',
      '      13 |   cart.discount(10);',
      '    > 14 |   expect(cart.total()).toBe(90);',
      '         |                        ^',
    ], (i) => `    console.log src/later${i}.js:9 state ${i}`),
    keep: ['● Cart › applies discount', 'Expected: 90', 'Received: 100', '> 14 |   expect(cart.total()).toBe(90);'],
  },
  {
    name: 'pytest',
    out: long('pytest', (i) => `tests/test_mod${i}.py::test_case_${i} `, [
      '______________________________ test_total ______________________________',
      '',
      '    def test_total():',
      '>       assert total([1, 2]) == 4',
      'E       assert 3 == 4',
      'E        +  where 3 = total([1, 2])',
      '',
      'tests/test_cart.py:8: AssertionError',
    ], (i) => `tests/test_more${i}.py::test_more_${i} `),
    keep: ['>       assert total([1, 2]) == 4', 'E       assert 3 == 4', 'E        +  where 3 = total([1, 2])', 'tests/test_cart.py:8: AssertionError'],
  },
  {
    name: 'cargo',
    out: long('cargo', (i) => `   Building [=====>     ] ${i}/300: dep${i}`, [
      'error[E0308]: mismatched types',
      ' --> src/main.rs:4:18',
      '  |',
      '4 |     let x: u32 = "five";',
      '  |            ---   ^^^^^^ expected `u32`, found `&str`',
    ], (i) => `   Building [=======>   ] ${i}/300: dep${i}`),
    keep: ['error[E0308]: mismatched types', ' --> src/main.rs:4:18', '^^^^^^ expected `u32`, found `&str`'],
  },
  {
    name: 'tsc',
    out: long('tsc', (i) => `[12:00:${String(i % 60).padStart(2, '0')}] File change detected: src/f${i}.ts`, [
      "src/cart.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.",
    ], (i) => `[12:01:${String(i % 60).padStart(2, '0')}] Watching src/g${i}.ts`),
    keep: ["src/cart.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'."],
  },
  {
    name: 'eslint',
    out: long('eslint', (i) => `Linting src/a${i}.js`, [
      '/repo/src/util.js',
      "  3:7  error  'x' is assigned a value but never used  no-unused-vars",
    ], (i) => `Linting src/b${i}.js`),
    keep: ['/repo/src/util.js', "3:7  error  'x' is assigned a value but never used"],
  },
  {
    name: 'go test',
    out: long('go', (i) => `=== RUN   TestCase${i}`, [
      '--- FAIL: TestParse (0.00s)',
      '    parse_test.go:12: got 3, want 4',
    ], (i) => `=== RUN   TestLater${i}`),
    keep: ['--- FAIL: TestParse (0.00s)', 'parse_test.go:12: got 3, want 4'],
  },
  {
    name: 'npm install',
    out: long('npm', (i) => `npm http fetch GET 200 https://registry.npmjs.org/pkg${i} 12ms`, [
      'npm ERR! code ERESOLVE',
      'npm ERR! ERESOLVE unable to resolve dependency tree',
      'npm ERR! Found: react@18.2.0',
      'npm ERR! Could not resolve dependency:',
      'npm ERR! peer react@"^17.0.0" from legacy-lib@2.1.0',
    ], (i) => `npm timing reify:loadTrees Completed in ${i}ms`),
    keep: ['npm ERR! code ERESOLVE', 'npm ERR! Found: react@18.2.0', 'npm ERR! peer react@"^17.0.0" from legacy-lib@2.1.0'],
  },
  {
    name: 'docker build',
    out: long('docker', (i) => `#${i} [internal] load metadata ${i}`, [
      '#12 [build 4/6] RUN npm ci',
      '#12 2.311 npm ERR! code E404',
      '#12 ERROR: process "/bin/sh -c npm ci" did not complete successfully: exit code: 1',
    ], (i) => `#${i} CACHED layer ${i}`),
    keep: ['#12 2.311 npm ERR! code E404', '#12 ERROR: process "/bin/sh -c npm ci" did not complete successfully: exit code: 1'],
  },
  {
    name: 'gh api JSON (one long line)',
    out: JSON.stringify({ items: pad(300, (i) => ({ id: i, title: `issue ${i}`, state: i % 7 ? 'open' : 'closed' })) }),
    keep: ['"id":299,"title":"issue 299"', '"id":150,"title":"issue 150"'],
  },
  {
    name: 'docker build (BuildKit)',
    out: long('docker', (i) => `#${i} [internal] load metadata for docker.io/library/node:20`, [
      '#12 [4/7] RUN npm ci',
      '#12 4.211 npm ERR! code ERESOLVE',
      '#12 4.212 npm ERR! Could not resolve dependency: peer react@"^17" from x@1.0.0',
      '#12 ERROR: process "/bin/sh -c npm ci" did not complete successfully: exit code: 1',
    ], (i) => `#${i} CACHED`),
    keep: ['npm ERR! code ERESOLVE', 'Could not resolve dependency', 'did not complete successfully: exit code: 1'],
  },
  {
    name: 'gradle',
    out: long('gradle', (i) => `> Task :lib${i}:compileJava UP-TO-DATE`, [
      '> Task :app:compileJava FAILED',
      'App.java:12: error: cannot find symbol',
      '    Foo.bar();',
      'FAILURE: Build failed with an exception.',
    ], (i) => `> Task :mod${i}:processResources NO-SOURCE`),
    keep: ['> Task :app:compileJava FAILED', 'App.java:12: error: cannot find symbol', 'Foo.bar();', 'FAILURE: Build failed'],
  },
  {
    name: 'node stack through node_modules',
    out: long('node', (i) => `debug step ${i}`, [
      'TypeError: Cannot read properties of undefined (reading \'id\')',
      '    at getUser (/app/src/users.js:41:18)',
      ...pad(6, (i) => `    at Layer.handle (/app/node_modules/express/lib/router/layer${i}.js:95:5)`),
      '    at main (/app/src/server.js:9:3)',
    ], (i) => `debug tail ${i}`),
    keep: ["TypeError: Cannot read properties of undefined (reading 'id')", '/app/src/users.js:41:18', '/app/src/server.js:9:3'],
  },
];
