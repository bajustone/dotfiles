-- The same checkout, before a message and after a commit. No plugins or language servers needed.
local api, fn = vim.api, vim.fn
local function keys(sequence) fn.feedkeys(api.nvim_replace_termcodes(sequence, true, false, true), 'xt') end
local function wait(check) assert(vim.wait(5000, check, 20), vim.inspect(api.nvim_buf_get_lines(0, 0, 8, false))) end
local function row(part) return fn.getline('.'):find(part, 1, true) end
local function entries() return fn.line('$') - 1 end -- a blank line stands above them
local function preview()
  for _, w in ipairs(api.nvim_tabpage_list_wins(0)) do
    if vim.wo[w].winbar:find('SourceFirstPreviewTitle', 1, true) then return w end
  end
end
local function screen()
  vim.cmd.redraw()
  local lines = {}
  for i = 1, vim.o.lines do
    local line = ''
    for j = 1, vim.o.columns do line = line .. fn.screenstring(i, j) end
    lines[i] = line
  end
  return table.concat(lines, '\n')
end
local function shows(part)
  local display = screen()
  assert(display:find(part, 1, true), part .. ':\n' .. display)
end
if vim.env.SF_REOPEN then
  keys(' gd')
  wait(function() return row('alpha.lua:1') end)
  assert(entries() == 1 and vim.g.sf_review and vim.g.sf_changes == 'clean')
  shows('1 change since review checkpoint')
  shows('− return "after"')
  shows('1 + after reload')
  keys('S')
  wait(function() return screen():find('Nothing uncommitted', 1, true) end)
  shows('Nothing to look at.')
  shows('S next scope: review checkpoint')
  keys('S')
  wait(function() return row('alpha.lua:1') end)
  keys('q')
  print('ok: restarted without Pi, checkpoint survives commits; S skips absent message')
  return
end
local function here()
  return { api.nvim_get_current_win(), api.nvim_get_current_buf(), fn.winsaveview(), fn.bufnr('#'), fn.getjumplist(),
    fn.getpos("'a"), fn.getreg('a'), vim.wo.scrolloff, vim.wo.wrap, vim.wo.number, vim.wo.relativenumber,
    vim.wo.statuscolumn, vim.wo.winbar, vim.wo.foldenable, fn.foldclosed(43) }
end
vim.cmd.edit('from.txt')
vim.cmd('40,45fold')
vim.wo.scrolloff, vim.wo.number, vim.wo.wrap = 0, false, true
vim.cmd('normal! 55Gzbma')
fn.setreg('a', 'not a patch')
local source, was = api.nvim_get_current_win(), here()
local touched = {}
api.nvim_create_autocmd({ 'BufNew', 'BufReadPost', 'Syntax', 'FileType', 'LspAttach' }, {
  callback = function(e) touched[e.buf] = e.event end,
})
keys(' gd')
wait(function() return row('alpha.lua:1') end)
local list, above = api.nvim_get_current_win(), assert(preview())
local buf = api.nvim_win_get_buf(above)
assert(not touched[buf] and not vim.bo[buf].buflisted and not vim.bo[buf].modifiable and vim.bo[buf].buftype == 'nofile')
assert(#vim.lsp.get_clients({ bufnr = buf }) == 0 and api.nvim_buf_get_name(buf) == '')
assert(entries() == 4 and fn.search('earlier', 'n') == 0)
shows('4 changes since your message')
shows('change 1 of 4  ·  file 1 of 3')
shows('− return "before"')
shows('1 + return "after"')
keys('j')
assert(row('beta.txt:30') and api.nvim_get_current_win() == list)
shows('− 30')
shows('30 + replacement')
local first = fn.screenpos(above, 30, 1).row
assert(fn.screenattr(first, 50) ~= fn.screenattr(first + 1, 50), 'green tint spilled onto the next line')
local top = api.nvim_win_call(above, fn.winsaveview).topline
keys('<C-d>')
assert(api.nvim_win_call(above, fn.winsaveview).topline > top and row('beta.txt:30'))
keys(']h')
assert(row('beta.txt:59'))
shows('− 60')
keys('j')
assert(row('gamma.txt:1'))
keys('[hk')
assert(row('beta.txt:30') and not touched[buf])
for _, name in ipairs({ 'alpha.lua', 'beta.txt', 'gamma.txt' }) do assert(fn.bufnr(name) == -1) end
keys('<Esc>')
assert(not preview() and not api.nvim_buf_is_valid(buf) and vim.deep_equal(was, here()), vim.inspect({ was, here() }))
print('ok: committed changes, removed lines at both edges, cross-file navigation, isolated preview, exact Esc')

keys(' gd')
wait(function() return row('beta.txt:30') end)
fn.writefile({ 'staged but missing on disk' }, 'staged.txt')
fn.system({ 'git', 'add', 'staged.txt' })
assert(vim.v.shell_error == 0)
fn.delete('staged.txt')
keys('S')
wait(function() return row('earlier.txt') end)
assert(entries() == 3 and fn.getline(3):find('+  gamma.txt', 1, true))
assert(fn.getline(4):find('staged.txt:1', 1, true) and fn.getline(4):find('staged only', 1, true))
shows('Uncommitted · 3 files')
keys('<Esc> gd')
wait(function() return row('earlier.txt') end)
keys('S')
wait(function() return row('alpha.lua:1') end)
keys('j')
local moved = fn.readfile('beta.txt')
table.insert(moved, 1, 'inserted above')
fn.writefile(moved, 'beta.txt')
api.nvim_exec_autocmds('FocusGained', {})
wait(function() return screen():find('Files changed since this list was made. Press r', 1, true) end)
assert(row('beta.txt:30'))
shows('30 + replacement')
keys('r')
wait(function() return row('beta.txt:31') end)
shows('31 + replacement')
assert(not screen():find('Files changed', 1, true))
table.insert(moved, 1, 'second insertion')
fn.writefile(moved, 'beta.txt')
keys('<CR>')
assert(not preview() and api.nvim_get_current_win() == source and fn.expand('%:t') == 'beta.txt')
assert(fn.line('.') == 32 and row('replacement'))
keys('<C-o>')
assert(fn.expand('%:t') == 'from.txt' and fn.line('.') == 55)
print('ok: S remembers the scope, frozen preview and r keep place, Enter follows disk and Ctrl-O returns')

vim.cmd.edit('beta.txt')
vim.cmd('normal! 31G')
keys(' gd')
wait(function() return row('beta.txt:32') end)
table.insert(moved, 1, 'same buffer')
fn.writefile(moved, 'beta.txt')
keys('<CR>')
assert(fn.line('.') == 33 and row('replacement'))
api.nvim_buf_set_lines(0, 0, 0, false, { 'my draft' })
local draft, tick = api.nvim_get_current_buf(), vim.b.changedtick
vim.cmd('normal! 34G')
keys(' gd')
wait(function() return row('beta.txt:33') end)
shows('unsaved edits, which are not compared')
keys('<CR>')
assert(fn.line('.') == 34 and row('replacement') and vim.bo.modified and vim.b.changedtick == tick)
keys(' gd')
vim.cmd.wincmd('k')
local drawer = fn.win_getid(fn.winnr('j'))
wait(function() return api.nvim_buf_get_lines(api.nvim_win_get_buf(drawer), 1, 2, false)[1]:find('alpha.lua', 1, true) end)
assert(not preview() and api.nvim_get_current_win() == source, 'late result covered source')
vim.cmd.wincmd('j')
assert(preview())
keys('<Tab>')
assert(not preview())
keys('<S-Tab>')
wait(preview)
vim.cmd.quit()
vim.wait(50)
assert(not preview() and api.nvim_get_current_win() == source and api.nvim_get_current_buf() == draft)
vim.cmd.tabnew()
vim.cmd.tabprevious()
local original = here()
keys(' gd')
wait(preview)
vim.cmd.tabnext()
assert(fn.tabpagenr() == 2)
vim.cmd.tabprevious()
assert(not preview() and vim.deep_equal(original, here()), vim.inspect({ original, here() }))
assert(vim.bo.modified and vim.b.changedtick == tick and fn.getline(1) == 'my draft' and fn.readfile('beta.txt')[1] == 'same buffer')
print('ok: same-file Enter follows saved and unsaved edits; focus, tabs and :q never cover or lose the draft')

-- Pin what is already under review. Neither cancelling nor another message may advance it.
local confirm, send, getchar = fn.confirm, SourceFirstPi.send, fn.getcharstr
local question, answers, request
fn.confirm = function() error('the question did not fit its frame') end
-- Read what is on screen when a key is asked for, then answer with the next one.
fn.getcharstr = function()
  question = screen()
  assert(#answers > 0, 'a key that is not an answer closed the question')
  local next = table.remove(answers, 1)
  return type(next) == 'function' and next() or next
end
local function answer(key, ...) answers = { ... }; question = nil; keys(key); assert(question and #answers == 0) end
SourceFirstPi.send = function(value) request = value end
keys(' gd')
wait(function() return row('beta.txt:33') end)
-- Only the letter in brackets is consent. Every way out cancels; other keys do nothing.
for _, out in ipairs({ '\r', '\27', '\3', 'c', '' }) do
  answer('P', 'y', ' ', 'P', out)
  for _, part in ipairs({ 'Pin review checkpoint', 'with disk just before your', 'Unsaved edits are excluded. This does not approve changes.', '[C]ancel, (S)et:' }) do
    assert(question:find(part, 1, true), part .. ':\n' .. question)
  end
  assert(vim.bo.filetype == 'sfReview' and not screen():find('Pin review checkpoint', 1, true))
end
-- Nor is it consent once the question may no longer be what the reader sees.
local listed, columns, rows = api.nvim_get_current_win(), vim.o.columns, vim.o.lines
for name, disturb in pairs({
  ['focus left the terminal'] = function() api.nvim_exec_autocmds('FocusLost', {}) end,
  ['focus left and came back'] = function() api.nvim_exec_autocmds('FocusLost', {}); api.nvim_exec_autocmds('FocusGained', {}) end,
  ['another window'] = function() api.nvim_set_current_win(source) end,
  ['frame closed'] = function() api.nvim_win_close(0, true) end,
  ['frame moved'] = function() api.nvim_win_set_config(0, { relative = 'editor', row = 0, col = 0, height = 1 }) end,
  ['narrower'] = function() vim.o.columns = 40 end,
  ['shorter'] = function() vim.o.lines = 12 end,
}) do
  answer('P', function() disturb(); return 's' end)
  vim.wait(60)
  vim.o.columns, vim.o.lines = columns, rows
  api.nvim_exec_autocmds('FocusGained', {})
  assert(fn.glob(vim.env.XDG_STATE_HOME .. '/source-first/reviews/*/mark') == '', name)
  assert(not screen():find('Pin review checkpoint', 1, true), name)
  if name == 'another window' then assert(api.nvim_get_current_win() == source, 'focus was taken back') end
  api.nvim_set_current_win(listed)
end
answer('P', 's')
wait(function() return screen():find('since review checkpoint', 1, true) end)
assert(row('beta.txt:33') and fn.search('earlier', 'n') == 0)
keys(' pa')
assert(request.side == 'review' and request.first == 33 and request.text:find('-30\n+replacement', 1, true), vim.inspect(request))
assert(not request.text:find('my draft', 1, true))
-- Simulate a completed comparison delivered after another editor repinned.
local original_system = vim.system
local function id(section)
  return vim.json.decode(fn.readfile(fn.glob(vim.env.XDG_STATE_HOME .. '/source-first/' .. section .. '/*/mark'))[1]).id
end
local asked, previous = id('turns'), id('reviews')
vim.system = function(args, opts, done)
  if args[3] ~= 'changes' then return original_system(args, opts, done) end
  vim.system = original_system
  return original_system(args, opts, vim.schedule_wrap(function(result)
    assert(original_system({ vim.env.SF_RUN, 'turns', 'checkpoint', asked, previous }):wait().code == 0)
    done(result)
  end))
end
keys('r')
wait(function() return screen():find('Baseline changed since this list was made', 1, true) end)
keys('r')
wait(function() return not screen():find('Baseline changed', 1, true) end)
keys('S')
wait(function() return screen():find('since your message', 1, true) end)
assert(vim.system({ vim.env.SF_RUN, 'turns', 'mark' }):wait().code == 0)
api.nvim_exec_autocmds('FocusGained', {})
wait(function() return screen():find('Baseline changed since this list was made', 1, true) end)
keys('r')
wait(function() return screen():find('No changes since your message', 1, true) end)
keys('S')
wait(function() return fn.search('staged only', 'n') ~= 0 end)
keys('S')
wait(function() return screen():find('since review checkpoint', 1, true) end)
assert(fn.search('staged only', 'n') == 0 and fn.search('beta.txt:33', 'cw') > 0)
keys('v')
wait(function() return fn.search('^@@', 'n') > 0 end)
shows('v HEAD → disk')
keys('q')
assert(row('beta.txt:33'))
fn.writefile({ 'later' }, 'gamma.txt')
api.nvim_exec_autocmds('FocusGained', {})
wait(function() return screen():find('Files changed since this list was made', 1, true) end)
keys('r')
wait(function() return row('beta.txt:33') and not screen():find('Files changed', 1, true) end)
answer('A', '\r')
assert(question:find('Replace', 1, true) and question:find('disk now', 1, true) and row('beta.txt:33'))
answer('A', 'r')
wait(function() return screen():find('No changes since review checkpoint', 1, true) end)
keys('q')
-- A frame that cannot show the whole question is not used; Neovim's own prompt has it all.
local lines_before, plain = vim.o.lines
fn.confirm = function(prompt, buttons, default)
  plain = prompt
  assert(default == 1 and buttons:find('&Cancel', 1, true) == 1)
  return 1
end
keys(' gd')
wait(function() return screen():find('No changes since review checkpoint', 1, true) end)
vim.o.lines = 9
keys('A')
assert(plain:find('Replace', 1, true) and plain:find('This does not approve changes', 1, true), plain)
vim.o.lines = lines_before
keys('q')
fn.confirm, SourceFirstPi.send, fn.getcharstr = confirm, send, getchar
assert(vim.bo.modified and vim.b.changedtick == tick and fn.getline(1) == 'my draft' and fn.readfile('beta.txt')[1] == 'same buffer')
print('ok: cancel, pin the exact turn, share a review hunk, ask, cycle all scopes, stale refresh and advance without the draft')

-- Safety text wraps at any width and loses nothing. Last, because loading the drawer again takes its global names.
local wrap = dofile(fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':h:h') .. '/source-first/nvim/drawer.lua').wrap
for _, room in ipairs({ 1, 12, 13, 40 }) do
  for _, indent in ipairs({ 0, 3, 12, 40, 200 }) do
    local text = ''
    for _, line in ipairs(wrap({ { ('界'):rep(30) .. ' not a lock ' .. ('x'):rep(90) } }, room, indent)) do
      local words = table.concat(vim.tbl_map(function(chunk) return chunk[1] end, line))
      assert(fn.strdisplaywidth(words) <= math.max(room, 12), words)
      text = text .. words:gsub(' ', '')
    end
    assert(text == ('界'):rep(30) .. 'notalock' .. ('x'):rep(90), text)
  end
end
print('ok: wrapped text keeps every character and ends, whatever the indent')
