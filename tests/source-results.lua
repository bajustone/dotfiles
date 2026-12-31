-- Run only from source-review.sh. Recorded runner output, then real runners.
local results = dofile(vim.env.SF_NVIM .. '/results.lua')
local function check(name, output, want, totals)
  local rows, total, counts = results.read(output)
  local got = vim.tbl_map(function(r) return r.status .. ' ' .. r.name .. (r.count and ' x' .. r.count or '') end, rows)
  assert(vim.deep_equal(got, want), name .. ':\n' .. vim.inspect(got))
  assert(not totals or total == totals, name .. ' total: ' .. tostring(total))
  return rows, counts
end
check('node', '✔ GET stops after 3 (0.29ms)\n▶ POST\n  ✖ sends once (0.41ms)\n  ﹣ later (0.04ms) # SKIP\n✖ POST (0.57ms)\nℹ tests 3\nℹ pass 1\nℹ fail 1\nℹ skipped 1\n\n✖ failing tests:\n\ntest at a.js:3:22\n✖ sends once (0.41ms)\n',
  { 'failed sends once', 'passed GET stops after 3', 'skipped later' }, '1 pass · 1 fail · 1 skipped')
check('jest', 'PASS src/a.test.js\n  send\n    ✓ GET stops (3 ms)\n    ✕ POST once (1 ms)\n    ○ skipped later\n\nTests:       1 failed, 1 skipped, 1 passed, 3 total\n',
  { 'failed POST once', 'passed GET stops', 'skipped skipped later' }, 'Tests:       1 failed, 1 skipped, 1 passed, 3 total')
check('jest, files only', 'PASS src/a.test.js\nFAIL src/b.test.js\n', { 'failed src/b.test.js', 'passed src/a.test.js' })
local rows, counts = check('vitest', '\27[32m ✓\27[39m src/a.test.ts (4 tests) 5ms\n ❯ src/b.test.ts (3 tests | 1 failed) 8ms\n   × send > POST once 3ms\n     → expected 1\n FAIL  src/b.test.ts > send > POST once\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 6 passed (7)\n',
  { 'failed send > POST once', 'passed src/a.test.ts x4', 'passed src/b.test.ts · other tests x2' }, 'Tests  1 failed | 6 passed (7)')
assert(counts.passed == 6 and counts.failed == 1 and rows[2].path == 'src/a.test.ts')
check('pytest -v', 'tests/a.py::test_a PASSED   [ 50%]\ntests/a.py::T::test_b[1-2] FAILED [100%]\n=== short test summary info ===\nFAILED tests/a.py::T::test_b[1-2] - assert 1 == 2\n=== 1 failed, 1 passed in 0.02s ===\n',
  { 'failed tests/a.py::T::test_b[1-2]', 'passed tests/a.py::test_a' }, '1 failed, 1 passed in 0.02s')
check('pytest', 'tests/a.py ..F   [100%]\nFAILED tests/a.py::test_c - assert 0\n=== 1 failed, 2 passed in 0.10s ===\n', { 'failed tests/a.py::test_c' }, '1 failed, 2 passed in 0.10s')
check('unittest', 'test_a (x.T.test_a) ... ok\ntest_b (x.T.test_b) ... FAIL\ntest_c (x.T.test_c) ... skipped \'x\'\nFAIL: test_b (x.T.test_b)\nRan 3 tests in 0.000s\n\nFAILED (failures=1, skipped=1)\n',
  { 'failed test_b', 'passed test_a', 'skipped test_c' }, 'FAILED (failures=1, skipped=1)')
check('cargo', 'test tests::later ... ignored\ntest tests::good ... ok\ntest tests::bad - should panic ... FAILED\nfailures:\n    tests::bad\ntest result: FAILED. 1 passed; 1 failed; 1 ignored\n',
  { 'failed tests::bad', 'passed tests::good', 'skipped tests::later' }, 'test result: FAILED. 1 passed; 1 failed; 1 ignored')
check('go', '=== RUN   TestSend\n--- FAIL: TestSend (0.00s)\n    --- PASS: TestSend/get (0.00s)\nFAIL\nFAIL\texample/send\t0.2s\n', { 'failed TestSend', 'passed TestSend/get' })
check('go, packages only', 'ok  \texample/send\t0.21s\n', { 'passed example/send' })
check('tap', 'ok 1 - GET\nnot ok 2 - POST\nok 3 - later # SKIP no network\n1..3\n', { 'failed POST', 'passed GET', 'skipped later' })
check('dart', '00:01 +0: loads\n00:01 +1: sends once\n00:02 +1 -1: sends once [E]\n00:02 +1 -1: Some tests failed.\n', { 'failed sends once' })
check('same title twice', '  ✓ works (1 ms)\n  ✓ works (1 ms)\n', { 'passed works', 'passed works' })
check('not tests', 'ERROR: could not connect\nnpm error code 1\nok then\nPASSED in review\n• note\n+ added\nerror: test failed, to rerun pass `--lib`\nWARN: x\n', {})
check('progress redraw', 'running 1/2\r✓ GET (1ms)\n', { 'passed GET' })

-- Locations come from the output and must be real files here.
local root = vim.uv.cwd()
fn = vim.fn
fn.mkdir('src', 'p')
fn.writefile({ 'one', 'two' }, 'src/a.ts')
local function at(line) local p = results.location(line, root); return p and p.path .. ':' .. p.line end
assert(at('    at x (' .. root .. '/src/a.ts:2:5)') == 'src/a.ts:2' and at('panicked at src/a.ts:1:2:') == 'src/a.ts:1')
assert(at('  File "' .. root .. '/src/a.ts", line 2, in x') == 'src/a.ts:2' and at('at file://' .. root .. '/src/a.ts:2:1') == 'src/a.ts:2')
assert(not at('/etc/hosts.txt:1') and not at('node:internal/test.js:3') and not at('src/none.ts:4') and not at('12:30:01'))

-- Real runners, through the real command and drawer.
local api = vim.api
local function press(keys) fn.feedkeys(api.nvim_replace_termcodes(keys, true, false, true), 'xt') end
-- Each line with the state shown at its right edge.
local function text()
  local lines = api.nvim_buf_get_lines(0, 0, -1, false)
  for _, mark in ipairs(api.nvim_buf_get_extmarks(0, -1, 0, -1, { details = true })) do
    if mark[4].virt_text_pos == 'right_align' then
      for _, chunk in ipairs(mark[4].virt_text) do lines[mark[2] + 1] = lines[mark[2] + 1] .. chunk[1] end
    end
  end
  return table.concat(lines, '\n')
end
local function run(command, expected)
  if vim.bo.filetype == 'sfReview' then press('q') end
  vim.cmd('SourceCheck ' .. command)
  press(' gt')
  assert(vim.wait(20000, function() return text():find('matched at completion', 1, true) ~= nil end, 50), text())
  for _, part in ipairs(expected) do assert(text():find(part, 1, true), part .. ' missing:\n' .. text()) end
end
fn.mkdir('test', 'p')
fn.writefile({ 'const { test, describe, it } = require("node:test"), a = require("assert");', '', 'test("GET stops after 3", () => {});',
  'describe("POST", () => {', '  it("sends once", () => {', '    a.equal(1, 2);', '  });', '});' }, 'test/send.test.js')
fn.writefile({ '# sends once: the rule' }, 'NOTES.md')
vim.cmd.edit('src/a.ts')
run('node --test', { '×  1 failed   1 passed   exit 1', '×  sends once  failed', '✓  GET stops after 3  passed', 'Runner: 1 pass · 1 fail' })
assert(fn.getline('.') == '×  sends once', 'cursor is not on the first failure: ' .. fn.getline('.'))
assert(vim.g.sf_check == 'last check 1 failed' and vim.g.sf_check_group == 'SfGone', vim.g.sf_check)
press('<CR>')
assert(vim.wait(5000, function() return fn.expand('%:.') == 'test/send.test.js' end, 30), fn.expand('%'))
assert(fn.line('.') == 5 and #vim.tbl_filter(function(w) return api.nvim_win_get_config(w).relative == '' end, api.nvim_tabpage_list_wins(0)) == 1, fn.line('.'))
-- A location in the output opens too, and plain text does nothing.
press(' gt')
assert(fn.search('send.test.js:6') > 0, text())
press('<CR>')
assert(vim.wait(5000, function() return fn.expand('%:.') == 'test/send.test.js' and fn.line('.') == 6 end, 30), fn.line('.'))
press(' gt')
fn.cursor(1, 1)
press('<CR>')
assert(vim.bo.filetype == 'sfReview')
-- Fix it, and run the same command again with R.
local source = fn.readfile('test/send.test.js')
source[6] = '    a.equal(1, 1);'
fn.writefile(source, 'test/send.test.js')
press('R')
assert(vim.wait(20000, function() return text():find('✓  2 passed   exit 0', 1, true) and text():find('matched at completion', 1, true) end, 50), text())
assert(not text():find('  failed \n', 1, true) and vim.g.sf_check_group == 'SfPassed')
assert(vim.g.sf_check_command == 'node --test')
run('python3 -c print("no\\ tests\\ here")', { 'exit 0', 'No individual tests recognised', 'no tests here' })
assert(vim.g.sf_check == 'last check exit 0')
-- A crash after passing tests is not a pass.
run('python3 -c print("PASS:\\ one");raise\\ SystemExit(3)', { '×  1 passed   exit 3', '✓  one  passed' })
assert(vim.g.sf_check == 'last check exit 3' and vim.g.sf_check_group == 'SfGone', vim.g.sf_check)
press('q')
print('ok: results from 10 runner formats, unknown lines ignored, tests and locations open, R runs again')

-- No key or refresh below may run the command except :SourceCheck and R.
vim.cmd.edit('src/a.ts')
fn.writefile({ 'with open("../runs", "a") as f: print("ran", file=f)', 'print("PASS: fixture")' }, 'proof.py')
local function wait_for(phase)
  assert(vim.wait(9000, function() return vim.g.sf_check == 'last check ' .. phase end, 20), vim.g.sf_check)
  if phase == 'STALE' or phase == 'unverified' then assert(vim.g.sf_check_group == 'SfAsk') end
  if vim.bo.filetype == 'sfReview' then
    local tab = api.nvim_eval_statusline(vim.wo.winbar, { winid = 0, use_winbar = true, maxwidth = 160 }).str
    -- The tab names what no longer holds; a result that does is the first thing below it.
    assert(phase == '1 passed' or tab:find(phase, 1, true), tab)
    assert(text():find(phase == '1 passed' and '✓  1 passed   exit 0' or 'It said: 1 passed   exit 0', 1, true), text())
    assert(text():find(phase, 1, true) and text():find(' PASS: fixture', 1, true), text())
  end
end
local system, scans = vim.system, 0
local function poll() api.nvim_exec_autocmds('FocusGained', { group = 'SourceFirstChanges' }) end
-- Permissions are tested input, even when Git is configured to ignore them.
local function git(...)
  local result = system({ 'git', ... }):wait()
  assert(result.code == 0, result.stderr)
  return result.stdout
end
fn.writefile({ '#!/bin/sh', 'echo PASS: fixture' }, 'checked.sh')
assert(vim.uv.fs_chmod('checked.sh', 493))
git('config', 'core.fileMode', 'false')
git('add', 'checked.sh')
git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'tracked check')
run('./checked.sh', { '1 passed' })
press('q')
assert(vim.uv.fs_chmod('checked.sh', 420))
assert(git('--no-optional-locks', 'status', '--porcelain', '--', 'checked.sh') == '')
poll()
wait_for('STALE')
press(' gt')
wait_for('STALE')
print('ok: executable bit lost on a Git-clean tracked script invalidates a pass')
press('q')

vim.system = function(args, ...)
  if args[2] == 'evidence' and args[1]:match('/run$') then scans = scans + 1 end
  return system(args, ...)
end
run('python3 proof.py', { '1 passed', 'fixture  passed' })
press('q')
-- Exercise the same Git refresh used by the visible-workspace poll; no UI or tmux needed.
poll()
vim.wait(1000)
assert(scans == 2 and vim.g.sf_check_group == 'SfPassed', scans)
fn.writefile({ '# sends once: the edit' }, 'NOTES.md') -- same XY, same size, not open
poll()
wait_for('unverified')
poll()
wait_for('STALE')
assert(vim.bo.filetype ~= 'sfReview' and scans == 3, scans)
press(' gt')
wait_for('STALE')
fn.writefile({ '# sends once: the rule' }, 'NOTES.md')
press('rrr')
wait_for('1 passed')
assert(scans == 5 and vim.g.sf_check_group == 'SfPassed', scans)
press('q')
api.nvim_set_current_line('edited')
assert(vim.g.sf_check_group == 'SfPassed') -- drafts excluded
vim.cmd('silent write')
assert(vim.g.sf_check == 'last check unverified' and vim.g.sf_check_group == 'SfAsk')
press(' gt')
wait_for('STALE')
assert(#fn.readfile('../runs') == 1)
press('R')
wait_for('1 passed')
assert(#fn.readfile('../runs') == 2)
-- Touching a file is not proof of a change. Repeated touches do not start a scan loop.
local before = scans
assert(vim.uv.fs_utime('NOTES.md', os.time(), os.time() + 5))
poll()
wait_for('unverified')
wait_for('1 passed')
assert(vim.uv.fs_utime('NOTES.md', os.time(), os.time() + 10))
poll()
wait_for('unverified')
vim.wait(1000)
assert(scans == before + 1 and vim.g.sf_check == 'last check unverified', scans)
vim.system = system

-- A comparison that cannot establish a match must not advertise an earlier pass.
local large = assert(vim.uv.fs_open('too-big', 'w', 384))
assert(vim.uv.fs_ftruncate(large, 33 * 1024 * 1024))
vim.uv.fs_close(large)
press('r')
wait_for('unverified')
assert(text():find('Snapshot unavailable', 1, true), text())
press('R')
wait_for('unverified')
fn.delete('too-big')
press('r')
assert(vim.g.sf_check == 'last check unverified' and #fn.readfile('../runs') == 3)
-- A valid digest is still useful when the status watch would be too large.
for i = 1, 257 do fn.writefile({}, 'extra-' .. i) end
press('R')
wait_for('unverified')
assert(text():find('Matched at', 1, true) and text():find('monitoring unavailable', 1, true), text())
fn.delete('extra-1')
press('r')
wait_for('STALE')
assert(#fn.readfile('../runs') == 4)
press('q')
fn.writefile({ 'open("changed-during-run", "w").close()', 'print("PASS: fixture")' }, 'mutate.py')
vim.cmd('SourceCheck python3 mutate.py')
press(' gt')
wait_for('STALE')
assert(text():find('changed during this run', 1, true), text())
press('q')
print('ok: drawer and closed status agree through edits, comparisons, bounded watches, unavailable evidence and explicit reruns')
