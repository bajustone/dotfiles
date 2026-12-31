local api, fn = vim.api, vim.fn
vim.o.columns, vim.o.lines = 150, 45
api.nvim_exec_autocmds('VimEnter', {})
local builtin, state = require('telescope.builtin'), require('telescope.actions.state')
local actions = require('telescope.actions')
local picker, layout

local function wait_for(label, check)
  assert(vim.wait(5000, function() return check() and true or false end, 20), 'timed out: ' .. label)
end
local function floats()
  return vim.tbl_filter(function(win) return api.nvim_win_get_config(win).relative ~= '' end, api.nvim_list_wins())
end
local function text(win)
  return table.concat(api.nvim_buf_get_lines(api.nvim_win_get_buf(win), 0, -1, false), '\n')
end
local function has(win, want) assert(text(win):find(want, 1, true), want .. ' missing from:\n' .. text(win)) end
local function open(label, start)
  start()
  wait_for(label .. ' opened', function()
    picker = vim.bo.buftype == 'prompt' and state.get_current_picker(api.nvim_get_current_buf())
    return picker and picker.layout and picker.layout.frame
  end)
  layout = picker.layout
end
local function type_in(query, foot)
  picker:set_prompt(query)
  wait_for(query .. ' → ' .. foot, function() return layout.done and text(layout.frame.winid):find(foot, 1, true) end)
end
-- Every part stays inside the only border, and on the screen.
local function framed()
  local frame = api.nvim_win_get_config(layout.frame.winid)
  assert(frame.border[1] == '┌' and frame.row >= 0 and frame.col >= 0)
  assert(frame.row + frame.height + 2 <= vim.o.lines and frame.col + frame.width + 2 <= vim.o.columns, vim.inspect(frame))
  for _, name in ipairs({ 'results', 'preview', 'prompt' }) do
    local part = layout[name] and api.nvim_win_get_config(layout[name].winid)
    if part and not part.hide then
      assert(not part.border or part.border == 'none', name .. ' has a border')
      assert(part.row > frame.row and part.row + part.height <= frame.row + frame.height, name .. ' leaves the frame')
      assert(part.col > frame.col and part.col + part.width <= frame.col + frame.width + 1, name .. ' is too wide')
    end
  end
  return frame
end
local function close()
  vim.wait(100) -- Telescope reads the query once more after its last result
  actions.close(picker.prompt_bufnr)
  wait_for('closed', function() return #floats() == 0 end)
end

open('live grep', function() vim.cmd('Telescope live_grep') end)
has(layout.frame.winid, 'Live Grep')
has(layout.frame.winid, 'Esc cancel')
wait_for('empty query', function() return text(layout.frame.winid):find('Type to search', 1, true) end)
local empty = framed()
assert(empty.height == 7 and api.nvim_win_get_config(layout.preview.winid).hide)
type_in('attempts', '3 matches')
local full = framed()
assert(full.height > empty.height and full.row == empty.row, 'the query moved')
has(layout.results.winid, 'src/http/send.ts:3')
has(layout.results.winid, 'const attempts = method')
has(layout.results.winid, 'then attempts at last') -- far along a long line, beside a long path
assert(not text(layout.frame.winid):find('Results') and not text(layout.frame.winid):find('Preview'))
for _, mark in ipairs(api.nvim_buf_get_extmarks(picker.prompt_bufnr, -1, 0, -1, { details = true })) do
  assert(vim.trim(((mark[4].virt_text or {})[1] or { '' })[1]) == '', 'a counter crowds the query')
end
wait_for('select send.ts', function()
  if (picker:get_selection().filename or ''):find('send.ts', 1, true) then return true end
  actions.move_selection_next(picker.prompt_bufnr)
end)
wait_for('preview', function()
  return text(layout.preview.winid):find('Retries', 1, true) and text(layout.frame.winid):find('\n  src/http/send.ts', 1, true)
end)
wait_for('previewed line', function() return api.nvim_win_get_cursor(layout.preview.winid)[1] == picker:get_selection().lnum end)
assert(vim.wo[layout.preview.winid].number and vim.wo[layout.preview.winid].cursorline)
type_in('nothing-like-this', '0 matches')
assert(framed().height == 7)
type_in('repeated', '1000+ matches')
framed()
print('ok: text search: one frame, visible matches, line preview, collapsed when empty')

-- Smaller terminals drop the preview before the results; growing brings it back.
type_in('attempts', '3 matches')
for _, size in ipairs({ { 80, 24, true }, { 60, 14, false }, { 34, 10, false }, { 200, 60, true } }) do
  vim.o.columns, vim.o.lines = size[1], size[2]
  picker:full_layout_update()
  framed()
  assert((layout.preview ~= nil) == size[3], size[1] .. 'x' .. size[2] .. ' preview')
end
vim.o.columns, vim.o.lines = 150, 45
require('telescope.actions.layout').toggle_preview(picker.prompt_bufnr)
assert(not layout.preview and framed())
require('telescope.actions.layout').toggle_preview(picker.prompt_bufnr)
wait_for('preview again', function() return layout.preview and text(layout.preview.winid) ~= '' end)
actions.toggle_selection(picker.prompt_bufnr)
wait_for('selected count', function() return text(layout.frame.winid):find('1 selected · 3 matches', 1, true) end)
actions.to_fuzzy_refine(picker.prompt_bufnr)
wait_for('refined title', function() return text(layout.frame.winid):find('Find Word (attempts)', 1, true) end)
close()
open('resume', builtin.resume)
wait_for('resumed results', function() return text(layout.frame.winid):find('3 matches', 1, true) end)
framed()
close()
print('ok: resize, preview switch, multiple selection, refine and resume')

open('files', function() vim.cmd('Telescope find_files') end)
type_in('http send', '1 file')
has(layout.frame.winid, 'Find Files')
assert(picker:get_selection().value == 'src/http/send.ts')
has(layout.results.winid, 'src/http/send.ts')
framed()
actions.select_default(picker.prompt_bufnr)
wait_for('file opened', function() return fn.expand('%:.') == 'src/http/send.ts' and #floats() == 0 end)

fn.search('send')
open('word', function() fn.maparg('<leader>sw', 'n', false, true).callback() end)
wait_for('word results', function() return layout.done and text(layout.frame.winid):find('3 matches', 1, true) end)
has(layout.frame.winid, 'Find Word (send)')
has(layout.frame.winid, 'Ctrl-O comes back')
framed()
close()
print('ok: files by name and the word under the cursor')

local said
vim.notify = function(message) said = message end
local switch = fn.maparg('<leader><leader>', 'n', false, true).callback
switch()
assert(said == 'No other open files. Space sf finds one.', said)
vim.cmd.edit('src/charges.ts')
switch()
wait_for('buffers', function() return vim.bo.buftype == 'prompt' end)
print('ok: buffer switch says what to do when there is nothing to switch to')
vim.cmd('qa!')
