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
assert(describe('^ M  tracked.txt:1') == 'working · +1 −1' and describe('^ A  new %%.txt:1') == 'new file · +1', text())
assert(describe('^ R  before.txt → after name.txt') == 'renamed · ' and describe('^ D  old.txt:1') == 'deleted file · −1', text())
assert(describe('^ M  recreated.txt:1') == 'new copy · +1 −1', text())
assert(bar():find('Changes 1%d .* Uncommitted · 1%d files  %+'), bar())
select_row('tracked.txt')
patch('s', '+index')
assert(has('-base') and not has('+working'))
patch('w', '+working')
assert(has('-index') and not has('-base'))
patch('v', '+working')
assert(has('-base') and not has('-index'))
keys('q')
expect(' M  tracked.txt')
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
    assert(fn.getline(1):find('TRUNCATED'))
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
expect(' M  tracked.txt')
assert(describe('^ M  tracked.txt'):find('● +2 −3', 1, true), text())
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
wait('completion', function() return has('At completion') or has('Matched at') end)
assert(bar():find('Checks exit 0', 1, true), bar())
assert(has('unsaved buffers excluded') and has('No individual tests recognised'))
fn.writefile({ 'alt content' }, 'new %.txt')
select_row('^ test-evidence')
keys('r')
assert(bar():find('Checks checking…', 1, true) and has('checking…') and vim.g.sf_check == 'checking…', bar())
expect('STALE')
assert(bar():find('Checks STALE', 1, true) and not bar():find('exit 0'), bar())
assert(has('r compare · R rerun') and has('exit 0') and fn.getline('.') == ' test-evidence', text())
reset()
local status = api.nvim_eval_statusline(vim.wo.statusline, { winid = 0, maxwidth = 200 }).str
assert(status:find('last check STALE', 1, true) and vim.g.sf_check_group == 'SfChanged', status)
vim.cmd('SourceCheck false')
wait('failed check', function()
  if vim.bo.filetype ~= 'sfReview' then keys(' gt') end
  return bar():find('exit 1', 1, true) and has('At completion')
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
expect('checkout')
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
local names = dofile(fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':h:h') .. '/source-first/nvim/drawer.lua').columns({
  { ('界'):rep(80) .. 'END.ts', '', 'modified' }, { ('long/'):rep(40) .. 'last.ts', 'not staged', 'modified' }, { 'a.ts', 'staged', '' } })
assert(names[1]:match('^ …界.*END%.ts$') and fn.strdisplaywidth(names[1]) <= vim.o.columns - 8, names[1])
assert(names[2]:match('^ ….*last%.ts    not staged$') and names[3]:match('^ a%.ts +staged$'), names[2])
print('ok: docked drawer keeps the view, one window for all tabs, closes with its source')

-- The hint row floats over the last line: it takes no space, never moves the view,
-- and steps aside for the cursor, the end of the file and windows that are not source.
vim.env.SOURCE_FIRST_PAIR = 'fixture'
local function hint()
  api.nvim_exec_autocmds('CursorMoved', { group = 'SourceFirstHints' })
  for _, w in ipairs(api.nvim_tabpage_list_wins(0)) do
    if vim.wo[w].winhl:find('SfHints', 1, true) then
      local at = api.nvim_win_get_config(w)
      assert(not at.focusable and at.row == fn.winheight(at.win) - 1 and at.width == api.nvim_win_get_width(at.win))
      return api.nvim_buf_get_lines(api.nvim_win_get_buf(w), 0, -1, false)[1]
    end
  end
end
local function shows(...)
  local line = hint() or 'no row'
  for _, part in ipairs({ ... }) do assert(line:find(part, 1, true), part .. ': ' .. line) end
end
for line = 20, 60 do
  api.nvim_win_set_cursor(0, { line, 0 })
  hint()
end
for _, b in ipairs(api.nvim_list_bufs()) do
  local marks = #api.nvim_buf_get_extmarks(b, api.nvim_get_namespaces().SourceFirstHints, 0, -1, {})
  assert(marks <= 5, 'hint colours pile up: ' .. marks)
end
vim.cmd('normal! 50Gzz')
local view = fn.winsaveview()
vim.g.sf_review = false
shows('Space pa +line 50   Space pb +path', 'Space sw find word')
assert(vim.deep_equal(fn.winsaveview(), view) and splits() == 1 and api.nvim_get_current_win() == source)
assert(not hint():find('Space gd', 1, true), 'offered changes where there are none')
vim.g.sf_review = nil
api.nvim_exec_autocmds('FocusGained', {})
wait('uncommitted', function() return vim.g.sf_review and vim.g.sf_changes:find(' uncommitted', 1, true) end)
shows(' Space gd changes   Space pa +line 50')
vim.env.TMUX = '/none,1,0'
shows('Space ? keys')
vim.b.sf_landed = ' 1 new change '
shows(' ]e new change   Esc seen   Space pa')
vim.b.sf_landed = ''
keys('Vjj')
shows('Space pa +lines 50–52')
keys('<Esc>')
api.nvim_buf_set_lines(0, 49, 50, false, { 'edited' })
shows('Save Space ww')
keys('v')
assert(not hint():find('Save', 1, true), 'offered a Normal mode key in Visual')
keys('<Esc>')
vim.b.sf_conflict = 1
shows('Compare with disk Space gu')
vim.b.sf_conflict = 0
vim.cmd('silent undo')
vim.cmd('normal! G')
assert(not hint(), 'covered the end of the file')
vim.cmd('normal! 50Gzz')
shows('+line 50')
vim.wo.scrolloff = 0
vim.cmd('normal! L')
assert(not hint(), 'covered the cursor')
vim.wo.scrolloff = -1
vim.cmd('normal! 5G')
keys(' gd')
expect('M  tracked.txt')
shows('+line 5')
-- The bar offers whole keys only, however little fits.
local offered = vim.b.sf_hints
for _, branch in ipairs({ 'main', ('long-'):rep(6), ('long-'):rep(30) }) do
  vim.g.sf_branch = branch
  local bar = SourceFirstState():gsub('%%<$', ''):match('.*%%#SfNote#(.*)$')
  assert(offered:sub(1, #bar) == bar and (#bar == #offered or bar == '' or offered:sub(#bar + 1, #bar + 4) == ' · '), bar)
  assert(#bar < #offered, 'the test window is too wide for this')
end
vim.g.sf_branch = 'main'
keys('q')
vim.cmd('normal! 50Gzz')
vim.cmd('40vsplit')
assert(not hint(), 'shown in a narrow window')
assert(vim.wo[source].winhl:find('CursorLine:SfLine', 1, true) and vim.wo.winhl == '', 'splits look equally active')
vim.cmd('close')
assert(vim.wo[source].winhl == '')
shows('+line 50')
vim.cmd('silent vertical help')
assert(not hint(), 'shown in help')
vim.cmd('close')
vim.cmd('silent tabedit long.txt')
shows('+line')
vim.cmd('silent quit')
assert(fn.tabpagenr('$') == 1 and splits() == 1, 'the row kept a tab open')
vim.env.SOURCE_FIRST_PAIR = nil
assert(not hint():find('Space pa', 1, true), 'offered to share without a paired Pi')
local started = vim.uv.hrtime()
for i = 1, 200 do api.nvim_win_set_cursor(0, { 20 + i % 50, 0 }); hint() end
print(('ok: hint row follows the cursor in %.2f ms, never moves the view, and hides where it would cover'):format((vim.uv.hrtime() - started) / 2e8))
