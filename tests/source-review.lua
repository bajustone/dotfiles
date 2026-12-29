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
expect('MM    tracked.txt')
assert(has('before.txt → after name.txt') and has('??    new %.txt') and has(' D    old.txt'))
select_row('tracked.txt')
patch('s', '+index')
assert(has('-base') and not has('+working'))
patch('w', '+working')
assert(has('-index') and not has('-base'))
patch('v', '+working')
assert(has('-base') and not has('-index'))
keys('q')
expect('MM    tracked.txt')
assert(fn.getline('.'):find('tracked.txt', 1, true))
reset()
assert(api.nvim_get_current_win() == win and fn.line('.') == 2 and fn.col('.') == 3)
assert(fn.getqflist()[1].text == 'quickfix marker' and fn.getloclist(0)[1].text == 'location marker')
print('ok: staged vs unstaged vs HEAD, live gutter, cursor and list preservation')

keys(' gd')
expect('binary.bin')
for _, test in ipairs({
  { 'after name', 'rename from before.txt' },
  { 'old.txt', '-deleted' },
  { '^ D .*recreated', '-old copy' },
  { '^ ?? .*recreated', '+new copy' },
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
    assert(vim.inspect(api.nvim_win_get_config(0).title):find('TRUNCATED'))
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
expect('MM !  tracked.txt')
select_row('tracked.txt')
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
assert(vim.inspect(api.nvim_win_get_config(0).title):find('exit 0'))
assert(has('unsaved buffers excluded'))
fn.writefile({ 'alt content' }, 'new %.txt')
keys('r')
expect('STALE')
reset()
vim.cmd('SourceCheck false')
wait('failed check', function()
  if vim.bo.filetype ~= 'sfReview' then keys(' gt') end
  return vim.inspect(api.nvim_win_get_config(0).title):find('exit 1') and has('At completion')
end)
reset()
assert(api.nvim_get_current_buf() == buf and vim.bo.modified)
print('ok: real check output and exit status, same-status untracked change invalidates evidence')
