local api, fn = vim.api, vim.fn
local function keys(sequence) fn.feedkeys(api.nvim_replace_termcodes(sequence, true, false, true), 'xt') end
local function text() return table.concat(api.nvim_buf_get_lines(0, 0, -1, false), '\n') end
local function has(s) return text():find(s, 1, true) ~= nil end
local function wait(desc, condition)
  assert(vim.wait(9000, condition, 30), desc .. ': ' .. text():sub(1, 900))
end
local function expect(s) wait(s, function() return has(s) end) end
local function select_row(pattern)
  fn.cursor(1, 1)
  assert(fn.search(pattern, 'cw') > 0, pattern .. ': ' .. text():sub(1, 500))
end
-- The words of one row of the list, with the counts at the right edge and the note below.
local function describe(pattern)
  for i, line in ipairs(api.nvim_buf_get_lines(0, 0, -1, false)) do
    if line:find(pattern) then
      local words = { vim.trim(line:match('%S%s%s%S.-%s%s%s+(.*)$') or '') }
      for _, mark in ipairs(api.nvim_buf_get_extmarks(0, -1, { i - 1, 0 }, { i - 1, -1 }, { details = true })) do
        if mark[4].virt_text_pos == 'right_align' then
          table.insert(words, (vim.trim(table.concat(vim.tbl_map(function(c) return c[1] end, mark[4].virt_text))):gsub('%s+', ' ')))
        end
      end
      return table.concat(words, ' · ')
    end
  end
end
local function note()
  local words = {}
  for _, mark in ipairs(api.nvim_buf_get_extmarks(0, -1, 0, -1, { details = true })) do
    for _, line in ipairs(mark[4].virt_lines or {}) do for _, part in ipairs(line) do table.insert(words, part[1]) end end
  end
  return table.concat(words)
end
-- What stands at the right edge of the rows.
local function note_right()
  local words = {}
  for _, mark in ipairs(api.nvim_buf_get_extmarks(0, -1, 0, -1, { details = true })) do
    for _, part in ipairs(mark[4].virt_text or {}) do table.insert(words, part[1]) end
  end
  return table.concat(words)
end
local function bar()
  return api.nvim_eval_statusline(vim.wo.winbar, { winid = 0, use_winbar = true, maxwidth = 200 }).str
end
local function patch(key, expected)
  keys(key)
  expect(expected)
  assert(vim.bo.filetype == 'sfReview' and not vim.bo.modifiable and not vim.bo.swapfile)
end
local function reset()
  keys('q')
  assert(vim.bo.filetype ~= 'sfReview', 'drawer did not close')
end

vim.cmd.edit('tracked.txt')
local buf, win = api.nvim_get_current_buf(), api.nvim_get_current_win()
fn.setqflist({ { filename = 'tracked.txt', lnum = 2, text = 'quickfix marker' } })
fn.setloclist(0, { { filename = 'tracked.txt', lnum = 2, text = 'location marker' } })
wait('Gitsigns', function() return vim.b.gitsigns_status_dict and fn.maparg(']h', 'n') ~= '' end)
assert(fn.maparg(' gh', 'n') ~= '' and fn.maparg('[h', 'n') ~= '')
assert(fn.maparg(' ci', 'n') ~= '' and fn.maparg(' co', 'n') ~= '')
api.nvim_win_set_cursor(win, { 2, 2 })
keys(' gd')
expect('M  tracked.txt')
assert(describe('^M  tracked.txt:1') == 'working · +1 −1' and describe('^%+  new %%.txt:1') == 'new file · +1', text())
assert(describe('^R  before.txt → after name.txt') == 'renamed · ' and describe('^D  old.txt:1') == 'deleted file · −1', text())
assert(describe('^M  recreated.txt:1') == 'new copy · +1 −1', text())
assert(bar():find('Checks +Uncommitted · 1%d files +%+%d+ −%d+'), bar())
select_row('tracked.txt')
patch('s', '+index')
assert(has('-base') and not has('+working'))
patch('w', '+working')
assert(has('-index') and not has('-base'))
patch('v', '+working')
assert(has('-base') and not has('-index'))
keys('q')
expect('M  tracked.txt')
assert(fn.getline('.'):find('tracked.txt', 1, true))
reset()
assert(api.nvim_get_current_win() == win and fn.line('.') == 2 and fn.col('.') == 3)
assert(fn.getqflist()[1].text == 'quickfix marker' and fn.getloclist(0)[1].text == 'location marker')
print('ok: staged vs unstaged vs HEAD, live gutter, cursor and list preservation')

keys(' gd')
expect('binary.bin')
select_row('recreated.txt')
patch('s', '-old copy')
assert(not has('+new copy'))
keys('q')
for _, test in ipairs({
  { 'after name', 'rename from before.txt' },
  { 'old.txt', '-deleted' },
  { 'recreated.txt', '+new copy' },
  { 'new %', '+new content' },
  { 'binary.bin', 'Binary files' },
  { 'pointer', '+../outside' },
  { 'a\\[1\\]', '+literal glob' },
  { 'large.txt', '+many lines' },
}) do
  select_row(test[1])
  patch('v', test[2])
  assert(not has('outside secret') and not has('other change'))
  if test[1] == 'large.txt' then
    assert(api.nvim_buf_line_count(0) < 6100)
    assert(bar():find('large.txt.*TRUNCATED'), bar())
  end
  keys('q')
end
select_row('new %')
keys('<CR>')
assert(fn.expand('%:t') == 'new %.txt' and has('new content'))
vim.cmd.buffer(buf)
print('ok: rename, deletion, literal paths, untracked, binary, symlink and bounded large patch')

api.nvim_buf_set_lines(buf, 1, 2, false, { 'unsaved local edit' })
patch(' gu', '+unsaved local edit')
assert(has('-keep'))
reset()
fn.writefile({ 'new disk version', 'not the same' }, 'tracked.txt')
api.nvim_exec_autocmds('FocusGained', {})
wait('conflict', function() return vim.b.sf_conflict == 1 end)
assert(vim.bo.modified and has('unsaved local edit'))
keys(' ww')
assert(fn.readfile('tracked.txt')[1] == 'new disk version' and vim.bo.modified)
keys(' gd')
expect('M  tracked.txt')
assert(describe('^M  tracked.txt'):find('● +2 −3', 1, true), text())
select_row('tracked.txt')
api.nvim_exec_autocmds('CursorMoved', { buffer = 0 })
assert(note():find('unsaved edits, which are not compared', 1, true), note())
patch('v', '+new disk version')
assert(has('Unsaved draft excluded') and not has('unsaved local edit'))
patch('b', '+unsaved local edit')
assert(has('-new disk version'))
keys('q')
reset()
keys(' gvq')
vim.wait(500)
assert(api.nvim_get_current_buf() == buf and vim.bo.modified and has('unsaved local edit'))
print('ok: draft comparison, external conflict, guarded save, no stale callback focus change')

vim.cmd.edit('stamp.txt')
api.nvim_set_current_line('unsaved')
local update = [[
import os
s = os.stat('stamp.txt')
with open('stamp.txt', 'w') as f:
    f.write('external\n')
os.utime('stamp.txt', ns=(s.st_atime_ns, s.st_mtime_ns))
]]
assert(vim.system({ 'python3', '-c', update }):wait().code == 0)
keys(' ww')
assert(vim.bo.modified and has('unsaved') and fn.readfile('stamp.txt')[1] == 'external')
vim.cmd.edit('bom.txt')
assert(vim.bo.bomb)
api.nvim_buf_set_lines(0, 1, 2, false, { 'modified' })
patch(' gu', '+modified')
assert(not has('+unchanged') and not has('-unchanged'))
reset()
vim.bo.fileencoding = 'utf-16'
patch(' gu', 'supports UTF-8')
reset()
vim.cmd.buffer(buf)
print('ok: restored mtime write guard, BOM preservation and unsupported encoding refusal')

vim.cmd('SourceCheck printf test-evidence')
keys(' gt')
expect('test-evidence')
wait('completion', function() return note_right():find('matched at') end)
assert(bar():find('Checks +printf test%-evidence'), bar())
assert(has('✓  exit 0') and has('disk only, unsaved edits are not in it') and has('No individual tests recognised'))
fn.writefile({ 'alt content' }, 'new %.txt')
select_row('^ test-evidence')
keys('r')
assert(bar():find('checking…', 1, true) and has('⋮  checking…') and vim.g.sf_check == 'checking…', bar())
expect('STALE')
assert(bar():find('STALE', 1, true) and not bar():find('exit 0'), bar())
assert(vim.b.sf_hints:find('r compare', 1, true) and has('It said: exit 0') and fn.getline('.') == ' test-evidence', text())
reset()
local status = api.nvim_eval_statusline(vim.wo.statusline, { winid = 0, maxwidth = 200 }).str
assert(status:find('STALE', 1, true) and vim.g.sf_check_group == 'SfAsk', status)
vim.cmd('SourceCheck false')
wait('failed check', function()
  if vim.bo.filetype ~= 'sfReview' then keys(' gt') end
  return has('×  exit 1') and note_right():find('matched at')
end)
reset()
assert(api.nvim_get_current_buf() == buf and vim.bo.modified)
print('ok: real check output and exit status, same-status untracked change invalidates evidence')

local function splits() -- progress notices float above and are not splits
  return #vim.tbl_filter(function(w) return api.nvim_win_get_config(w).relative == '' end, api.nvim_tabpage_list_wins(0))
end
-- The drawer is a split below the source: it must not move what is being read.
local long = {}
for i = 1, 120 do long[i] = 'line ' .. i end
fn.writefile(long, 'long.txt')
vim.cmd.edit('long.txt')
local source = api.nvim_get_current_win()
local function at() return api.nvim_win_call(source, function() return { fn.line('w0'), fn.winline(), fn.line('.'), fn.col('.') } end) end
for _, spot in ipairs({ { 50, 'zt5\5' }, { 50, 'zb' }, { 60, 'zz' }, { 60, 'zt' } }) do
  vim.cmd(('normal! %dGzz3l'):format(spot[1]))
  if #spot[2] == 2 then vim.cmd('normal! ' .. spot[2]) end
  local was = at()
  keys(' gd')
  expect('M  tracked.txt')
  assert(api.nvim_win_get_config(0).relative == '' and vim.wo.winfixbuf and bar():find('Changes', 1, true))
  local during = at()
  assert(during[3] == was[3] and during[4] == was[4], 'cursor moved')
  if was[2] <= fn.winheight(source) then assert(during[2] == was[2], 'text moved while the cursor fits') end
  select_row('tracked.txt')
  patch('v', '@@')
  assert(at()[3] == was[3])
  keys('qq')
  assert(api.nvim_get_current_win() == source and vim.deep_equal(at(), was), vim.inspect({ was, at() }))
end
-- Tabs share one window; Esc from any of them closes it. No quickfix is touched.
keys(' gd')
local drawer = api.nvim_get_current_win()
keys('<Tab>')
assert(api.nvim_get_current_win() == drawer and has('paired') or has('context') or has('Reading'), text())
keys('<Tab>')
assert(bar():find('Checks', 1, true) and has('checkout'), text())
keys('<Tab>')
expect('No references yet')
keys('<S-Tab><S-Tab><S-Tab>')
expect('tracked.txt')
assert(api.nvim_get_current_win() == drawer and splits() == 2)
assert(not pcall(vim.cmd.edit, 'tracked.txt'), 'the drawer gave up its window')
keys('<Esc>')
assert(splits() == 1 and api.nvim_get_current_win() == source)
-- :q in the only source window takes the drawer with it.
vim.cmd('silent tabedit long.txt')
keys(' gd')
vim.cmd.wincmd('k')
vim.cmd('silent quit')
assert(fn.tabpagenr('$') == 1 and splits() == 1, 'drawer was left behind')
assert(fn.getqflist()[1].text == 'quickfix marker')
print('ok: docked drawer keeps the view, one window for all tabs, closes with its source')

-- The keys share the one status line: whole items only, for what would work right now,
-- and nothing about them takes a row, moves the view or covers the source.
vim.env.SOURCE_FIRST_PAIR = 'fixture'
vim.o.columns = 160
local function hint() return api.nvim_eval_statusline(vim.o.statusline, { winid = 0, maxwidth = vim.o.columns }).str end
local function shows(...)
  local line = hint()
  for _, part in ipairs({ ... }) do assert(line:find(part, 1, true), part .. ': ' .. line) end
end
vim.cmd('normal! 50Gzz')
local view = fn.winsaveview()
vim.g.sf_review = false
shows('NORMAL', 'Space pa line to Pi', 'Space sw find word', 'Ln 50 Col ')
assert(vim.deep_equal(fn.winsaveview(), view) and splits() == 1 and api.nvim_get_current_win() == source)
assert(not hint():find('Space gd', 1, true), 'offered changes where there are none')
vim.g.sf_review = nil
api.nvim_exec_autocmds('FocusGained', {})
wait('uncommitted', function() return vim.g.sf_review and vim.g.sf_changes:find(' files uncommitted', 1, true) end)
shows('Space gd changes')
api.nvim_buf_set_lines(0, 49, 50, false, { 'edited' })
shows('Space ww save')
vim.b.sf_conflict = 1
shows('Space gu compare draft')
vim.b.sf_conflict = 0
vim.cmd('silent undo')
-- A list names its own view and keys, however little fits.
keys(' gd')
expect('M  tracked.txt')
shows('CHANGES', 'j k move  Enter open')
local offered = vim.split(vim.b.sf_hints, ' · ', { plain = true })
for _, width in ipairs({ 160, 100, 70, 57, 40 }) do
  vim.o.columns = width
  local line, missed = hint(), false
  assert(fn.strdisplaywidth(line) <= width and line:find('CHANGES', 1, true), line)
  for _, item in ipairs(offered) do
    local there = line:find('  ' .. item, 1, true) ~= nil
    assert(not (missed and there), 'a later key took the place of an earlier one: ' .. line)
    missed = missed or not there
  end
end
vim.o.columns = 160
keys('v')
expect('@@')
shows('PATCH', ']h next hunk', 'Space pa hunk to Pi', 'Esc back to list')
keys('qq')
shows('NORMAL')
vim.env.SOURCE_FIRST_PAIR = nil
assert(not hint():find('Space pa', 1, true), 'offered to share without a paired Pi')
vim.o.columns = 80
print('ok: one status line names the view and offers whole keys at every width')

-- The paired lead, answered from here: the drawer may only ask, and only what was confirmed.
-- Words, whichever line they were wrapped to.
local function says(part) return (text():gsub('%s+', ' ')):find((part:gsub('%s+', ' ')), 1, true) ~= nil end
local function saying(part) wait(part, function() return says(part) end) end
local system, sent, reply, place = vim.system, {}, nil, '0:0:0:0' -- a window nobody looks at is not sampled
local function lead(change, more)
  return vim.tbl_deep_extend('force', { version = 1, observed = 1.7e12, total = 2, omitted = 0, partial = false,
    lead = { id = '5be3185a', name = 'pi:tests', state = 'working', model = 'fixture/model · low', held = false, ticket = 'one', busy = true, },
    rows = {
      { id = 'a', name = 'reviewer', state = 'active', subject = 'Check every caller', detail = { 'model-a · high', 'Goal: Check every caller',
        'Now: Reading charges.ts', 'Started: 16:46:31', 'Permissions not reported by fleet status.' } },
      { id = 'b', name = 'test writer', state = 'active', subject = 'Cover the limit', detail = { 'model-b', 'Goal: Cover the limit' } },
      { id = 'c', name = 'docs', state = 'failed', subject = 'README.md was not changed', detail = { 'Recent run · c', 'Outcome is not a check or approval.' } },
    } }, { lead = change or {} }, more or {})
end
vim.system = function(args, opts, done)
  if args[1] ~= 'tmux' and args[2] ~= 'context' then return system(args, opts, done) end
  if args[1] == 'tmux' then return done({ code = 0, stdout = args[#args]:find('sf-task', 1, true) and 'retry\n' or place }) end
  local asked = vim.json.decode(opts.stdin)
  table.insert(sent, asked)
  local answer = reply(asked)
  vim.schedule(function() done(type(answer) == 'table' and { code = 0, stdout = vim.json.encode(answer) } or { code = 1, stderr = answer }) end)
end
vim.env.TMUX_PANE = '%0'
-- which-key reads keys the same way, so answer only while a question is open.
local getchar = fn.getcharstr
local function answer(key, press)
  local asked
  fn.getcharstr = function() asked = text(); return press end
  keys(key)
  fn.getcharstr = getchar
  assert(asked, key .. ' asked nothing')
  return asked
end
local state = lead()
reply = function() return state end
keys(' pt')
saying('◐  Lead working')
assert(says('pi:tests can start tools.') and says('Conversation pi:tests · task retry · session 5be3185a') and not says('pi:retry'), text())
assert(bar():find('Agents +Checks +2 active'), bar())
assert(says('◐  active') and says('⊗  failed') and fn.getline('.'):find('reviewer', 1, true), text())
for _, part in ipairs({ 'Now +Reading charges%.ts', 'Goal +Check every caller', 'Model +model%-a · high', 'Started +16:46:31', 'May do +Permissions not' }) do
  assert(note():find(part), part .. ': ' .. note())
end
keys('j')
api.nvim_exec_autocmds('CursorMoved', { buffer = 0 })
assert(note():find('Goal +Cover the limit') and not note():find('Reading'), note())
-- Rows can be reordered between samples; the reader stays with the same child.
state = lead(nil, { total = 3 })
state.rows[1], state.rows[2] = state.rows[2], state.rows[1]
keys('r')
wait('3 active', function() return bar():find('3 active', 1, true) end)
assert(fn.getline('.'):find('test writer', 1, true), text())
keys('ggk')
api.nvim_exec_autocmds('CursorMoved', { buffer = 0 })
assert(fn.getline('.'):find('test writer', 1, true), 'the cursor left the list: ' .. fn.getline('.'))
-- Enter is not consent, and what is sent names the lead that was on screen.
state = lead()
local asked = answer('T', '\r')
assert(asked:find('Take over pi:tests ', 1, true) and asked:find('Conversation pi:tests · task retry · session 5be3185a', 1, true), asked)
saying('◐  Lead working')
assert(#vim.tbl_filter(function(r) return r.kind ~= 'inspect' end, sent) == 0)
reply = function(asked) return asked.kind == 'hold' and 'source-first: context link unavailable; check the paired Pi draft before retrying\nTry source-first --help' or lead({ held = true }) end
answer('T', 'y')
assert(says('⋮  Hold requested…') and says('Waiting for pi:tests.') and says('Not confirmed. The count is unknown until it answers.') and bar():find('? active', 1, true), text())
saying('?  Lead control not confirmed')
assert(sent[#sent].kind == 'hold' and sent[#sent].ticket == 'one')
assert(says('Context link unavailable') and not says('Try source-first') and not says('tools held'), text())
vim.wait(300)
local count = #sent
keys('TH')
assert(#sent == count and says('Lead control not confirmed'), 'a request without a fresh answer')
keys('r')
saying('■  Lead tools held')
assert(says('This is not a lock:') and says('Wait for the lead and its queue before handback.') and not vim.b.sf_hints:find('H hand back', 1, true), text())
keys('H')
assert(#sent == count + 1, 'handed back while the lead was busy')
-- What must not be missed is wrapped, not cut.
for _, width in ipairs({ 80, 57, 40 }) do
  vim.o.columns = width
  vim.cmd('wincmd =') -- without a UI, windows take the new width only here, and must not outgrow the grid
  assert(api.nvim_win_get_width(0) == width)
  api.nvim_exec_autocmds('VimResized', {})
  local said = text():gsub('%s+', ' ')
  assert(said:find('New tool calls by pi:tests are refused. This is not a lock: agents, running commands and your shell can still write.', 1, true), said)
  assert(bar():find('2 active', 1, true) or width == 40, bar())
  for _, line in ipairs(api.nvim_buf_get_lines(0, 0, -1, false)) do assert(fn.strdisplaywidth(line) <= math.max(width - 4, 32), line) end
end
vim.o.columns = 80
vim.cmd('wincmd =')
reply = function(asked) return asked.kind == 'release' and { ok = true } or state end
state = lead({ held = true, state = 'done', busy = false })
keys('r')
wait('H is offered', function() return (vim.b.sf_hints or ''):find('H hand back', 1, true) end)
state = lead({ state = 'done', busy = false })
answer('H', 'y')
saying('●  Lead tools released')
assert(says('New tool calls by pi:tests are allowed. Nothing was sent or replayed.'))
-- That is over with the next run or conversation, even one that looks just as idle.
local function handed_back(next_lead, expected)
  state = lead({ held = true, state = 'done', busy = false })
  keys('r')
  wait('H is offered', function() return (vim.b.sf_hints or ''):find('H hand back', 1, true) end)
  state = lead({ state = 'done', busy = false, ticket = 'two' })
  answer('H', 'y')
  saying('●  Lead tools released')
  state = lead(vim.tbl_extend('force', { state = 'done', busy = false }, next_lead))
  place = '1:1:0:1'
  saying(expected) -- its own sample, because r starts afresh anyway
  place = '0:0:0:0'
  assert(says('●  Lead done') and not says('tools released'), text())
end
handed_back({ ticket = 'three' }, 'pi:tests can start tools.')
handed_back({ ticket = 'three', id = '77aa0011', name = 'pi:docs' }, 'Conversation pi:docs · task retry · session 77aa0011')
-- A name of any length is whole in the question, and an older Pi has none: the task does not stand in for it.
local long_name = 'pi:' .. ('a-long-name.'):rep(6) .. 'END'
for _, width in ipairs({ 80, 57, 40 }) do
  vim.o.columns = width
  vim.cmd('wincmd =')
  api.nvim_exec_autocmds('VimResized', {})
  for _, name in ipairs({ long_name, 'pi:tests', false }) do
    state = lead({ state = 'done', busy = false, name = name or '' })
    if not name then state.lead.name = nil end
    keys('r')
    saying(name and 'Conversation' or 'The lead can start tools.')
    wait('named', function() return text():gsub('%s+', ''):find('Conversation' .. (name or 'namenotreported') .. '·taskretry·session5be3185a', 1, true) end)
    asked = answer('T', '\27')
    assert(asked:gsub('%s+', ''):find('Conversation' .. (name or 'namenotreported') .. '·taskretry·session5be3185a', 1, true), asked)
    assert(asked:find('Take over ' .. (name == long_name and 'pi:a' or name or 'the lead'), 1, true) and not asked:find('pi:retry', 1, true), asked)
    for _, line in ipairs(vim.split(asked, '\n')) do assert(fn.strdisplaywidth(line) <= width - 8, line) end
    for _, line in ipairs(api.nvim_buf_get_lines(0, 0, -1, false)) do assert(fn.strdisplaywidth(line) <= width - 4, line) end
  end
end
vim.o.columns = 80
vim.cmd('wincmd =')
state = lead({ state = 'idle', busy = false }, { total = 0 })
state.rows = {}
keys('r')
saying('No active children reported.')
assert(says('○  Lead idle') and says('No hold on this session.') and bar():find('0 active', 1, true) and not vim.wo.cursorline)
state = lead({ state = 'idle', busy = false })
state.rows, state.total = {}, nil
keys('r')
saying('Child status unavailable. Its agents are unknown, not zero.')
assert(bar():find('? active', 1, true) and not says('No active'))
reply = function(asked) return asked.kind == 'hold' and 'source-first: Lead changed. Refresh before confirming.' or state end
answer('T', 'y')
saying('⚠  Lead changed')
reply = function() return 'source-first: not a paired workspace; open a new Source First task' end
keys('r')
saying('?  Lead unavailable')
assert(says('Not a paired workspace; open a new Source First task.') and bar():find('? active', 1, true), text() .. bar())
keys('q')
vim.system, vim.env.TMUX_PANE = system, nil
print('ok: agents stay with their identity; asking, holding, refusing and not knowing look different, and none is cut')

-- Last, because loading the drawer again takes its global names.
-- Names are cut on the left, everything else on the right, and nothing reaches the state.
local columns = dofile(fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':h:h') .. '/source-first/nvim/drawer.lua').columns
for _, room in ipairs({ 53, 76, 146 }) do
  local names, _, _, strong = columns({
    { ('界'):rep(80) .. 'END.ts:4', '', 'modified', path = true }, { ('long/'):rep(40) .. 'last.ts', ('word '):rep(60), 'modified', path = true },
    { 'src/a.ts:12', 'staged', '', path = true } }, room)
  assert(names[1]:match('^…界.*END%.ts:4$') and names[2]:match('^….*last%.ts    word .*…$') and names[3]:match('^src/a%.ts:12 +staged$'), names[2])
  for i = 1, 2 do assert(fn.strdisplaywidth(names[i]) <= room - #'modified' - 2, names[i]) end
  assert(names[3]:sub(strong[3][1] + 1, strong[3][2]) == 'a.ts', 'only the file name is bold')
end
print('ok: names keep their end, and no column reaches the state at the right')
