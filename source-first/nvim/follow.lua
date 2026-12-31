-- Clean buffers follow the file on disk without moving the code you are reading,
-- and lines that changed there stay tinted until you acknowledge them.
local api = vim.api
local ns = api.nvim_create_namespace('SourceFirstLanded')
local group = api.nvim_create_augroup('SourceFirstFollow', { clear = true })
local diff = vim.text and vim.text.diff or vim.diff
local seen, pending, gutter = {}, {}, {}
local M = {}

-- autoread would reload before anything could note where the reader was.
vim.o.autoread = false

local function text(lines) return table.concat(lines, '\n') .. '\n' end

local function contents(buf)
  local count = api.nvim_buf_line_count(buf)
  if count > 20000 or api.nvim_buf_get_offset(buf, count) > 2 * 1024 * 1024 then return end
  return api.nvim_buf_get_lines(buf, 0, -1, false)
end

-- linematch pairs similar lines inside a rewritten block, so a call that gained a
-- wrapper around it is still recognised as the same call.
function M.hunks(old, new)
  return diff(text(old), text(new), { result_type = 'indices', algorithm = 'patience', linematch = 60 })
end
local hunks = M.hunks

-- Where a line of the old text is now. Inside a rewritten block, keep the same
-- offset; for a deleted one, use the line that took its place.
function M.locate(changes, line)
  local shift = 0
  for _, h in ipairs(changes) do
    local start, count, to, size = h[1], h[2], h[3], h[4]
    if count == 0 then start = start + 1 end -- an insertion is reported after its line
    if line < start then break end
    if line < start + count then
      if size == 0 then return to + 1 end
      return to + math.min(line - start, size - 1)
    end
    shift = shift + size - count
  end
  return math.max(1, line + shift)
end

local function clear(buf)
  if not api.nvim_buf_is_valid(buf) then return end
  api.nvim_buf_clear_namespace(buf, ns, 0, -1)
  gutter[buf] = nil
  vim.b[buf].sf_landed = ''
end

local function acknowledge(buf)
  seen[buf] = vim.bo[buf].buftype == '' and contents(buf) or nil
  clear(buf)
end

-- Compare with the text last acknowledged, so several quick edits add up.
local function tint(buf)
  clear(buf)
  local now = contents(buf)
  if not seen[buf] or not now then return end
  local last, blocks, reach = #now, 0, -1
  for _, h in ipairs(hunks(seen[buf], now)) do
    local removed, first, added = h[2], h[3], h[4]
    if added == 0 or first > reach + 1 then blocks = blocks + 1 end
    if added > 0 then reach = first + added - 1 end
    for line = first, first + added - 1 do
      api.nvim_buf_set_extmark(buf, ns, line - 1, 0, { line_hl_group = 'SfLanded', priority = 5 })
    end
    if added == 0 then
      api.nvim_buf_set_extmark(buf, ns, math.min(math.max(first, 1), last) - 1, 0, {
        virt_text = { { ' − ' .. removed .. (removed == 1 and ' line' or ' lines') .. ' removed ', 'SfLandedGone' } },
        virt_text_pos = 'eol', priority = 5,
      })
    end
  end
  if blocks > 0 then
    gutter[buf] = {}
    vim.b[buf].sf_landed = ' ' .. blocks .. (blocks == 1 and ' new change' or ' new changes') .. ' '
    SourceFirstHints()
  end
end

api.nvim_create_autocmd({ 'BufReadPost', 'BufNewFile', 'BufWritePost' }, {
  group = group, callback = function(e) if not pending[e.buf] then acknowledge(e.buf) end end,
})
api.nvim_create_autocmd('BufWipeout', {
  group = group, callback = function(e) seen[e.buf], pending[e.buf], gutter[e.buf] = nil, nil, nil end,
})

-- The gutter follows extmarks through edits without sharing the column used by Git or diagnostics.
function M.mark_at(buf, line)
  local marks = gutter[buf]
  if not marks then return end
  local tick = api.nvim_buf_get_changedtick(buf)
  if tick ~= marks.tick then
    marks = { tick = tick }
    gutter[buf] = marks
    for _, mark in ipairs(api.nvim_buf_get_extmarks(buf, ns, 0, -1, { details = true })) do
      local row = mark[2] + 1
      marks[row] = (marks[row] == 'gone' or mark[4].virt_text) and 'gone' or 'changed'
    end
  end
  return marks[line]
end

-- The scroll margin would push a line near an edge towards the middle. Relax it
-- until the reader moves; -1 returns the window to the global value.
local function hold(win, row, line)
  local margin = math.min(vim.o.scrolloff, row - 1, api.nvim_win_get_height(win) - row)
  if margin >= vim.o.scrolloff then return end
  vim.wo[win][0].scrolloff = math.max(0, margin)
  api.nvim_create_autocmd('CursorMoved', {
    group = group,
    callback = function()
      if not api.nvim_win_is_valid(win) then return true end
      if api.nvim_get_current_win() ~= win or api.nvim_win_get_cursor(win)[1] == line then return end
      vim.wo[win][0].scrolloff = -1
      return true
    end,
  })
end

local function remember(buf)
  local wins, marks = {}, {}
  for _, win in ipairs(vim.fn.win_findbuf(buf)) do
    wins[win] = api.nvim_win_call(win, function() return { view = vim.fn.winsaveview(), row = vim.fn.winline() } end)
  end
  for _, mark in ipairs(vim.fn.getmarklist(buf)) do
    if mark.mark:match("^'%l$") then marks[mark.mark:sub(2)] = { mark.pos[2], mark.pos[3] } end
  end
  pending[buf] = { lines = contents(buf), wins = wins, marks = marks }
end

local function restore(buf)
  local before = pending[buf]
  pending[buf] = nil
  local now = before and before.lines and contents(buf)
  if not now then return end
  local changes, last = hunks(before.lines, now), #now
  local function at(line) return math.min(M.locate(changes, line), last) end
  for name, pos in pairs(before.marks) do
    pcall(api.nvim_buf_set_mark, buf, name, at(pos[1]), pos[2] - 1, {})
  end
  for win, saved in pairs(before.wins) do
    if api.nvim_win_is_valid(win) and api.nvim_win_get_buf(win) == buf then
      api.nvim_win_call(win, function()
        local view = saved.view
        local above = view.lnum - view.topline
        view.lnum = at(view.lnum)
        view.topline = math.max(1, view.lnum - above)
        hold(win, saved.row, view.lnum)
        vim.fn.winrestview(view)
        -- Wrapped or folded lines above can still differ in height.
        for _ = 1, 20 do
          local off = vim.fn.winline() - saved.row
          local top = math.max(1, math.min(view.lnum, view.topline + (off > 0 and 1 or -1)))
          if off == 0 or top == view.topline then break end
          view.topline = top
          vim.fn.winrestview(view)
        end
      end)
    end
  end
  tint(buf)
end

-- Neovim checks files itself when it regains focus. For a draft it would stop on
-- a prompt that swallows the next keys; the status line already reports the
-- conflict and Space ww guards it, so keep the draft and ask nothing.
api.nvim_create_autocmd('FileChangedShell', {
  group = group,
  callback = function(e)
    local reason = vim.v.fcs_reason
    if reason == 'conflict' or reason == 'deleted' or vim.bo[e.buf].modified then
      vim.v.fcs_choice = ''
      return
    end
    remember(e.buf)
    vim.v.fcs_choice = 'reload'
  end,
})
api.nvim_create_autocmd('FileChangedShellPost', { group = group, callback = function(e) restore(e.buf) end })

-- For a clean buffer whose change Neovim has already noted without acting on it,
-- for example when another plugin ran :checktime inside an event.
function M.reload(buf)
  remember(buf)
  local ok = pcall(api.nvim_buf_call, buf, function() vim.cmd('silent keepjumps edit') end)
  if ok then restore(buf) else pending[buf] = nil end
end

vim.keymap.set('n', '<Esc>', function()
  vim.cmd.nohlsearch()
  if (vim.b.sf_landed or '') ~= '' then acknowledge(api.nvim_get_current_buf()); SourceFirstHints() end
end, { desc = 'Clear search and mark new changes as seen' })

local function jump(step)
  local rows, row = {}, api.nvim_win_get_cursor(0)[1]
  for _, mark in ipairs(api.nvim_buf_get_extmarks(0, ns, 0, -1, {})) do
    -- One stop per block, at its first line.
    if mark[2] + 1 ~= (rows.last or -1) + 1 then table.insert(rows, mark[2] + 1) end
    rows.last = mark[2] + 1
  end
  local target
  for i = step > 0 and 1 or #rows, step > 0 and #rows or 1, step do
    if (rows[i] - row) * step > 0 then target = rows[i]; break end
  end
  target = target or rows[step > 0 and 1 or #rows]
  if not target then return vim.notify('No new changes since you last looked.') end
  vim.cmd("normal! m'")
  api.nvim_win_set_cursor(0, { target, 0 })
  vim.cmd('normal! zvzz')
end
vim.keymap.set('n', ']e', function() jump(1) end, { desc = 'Next new change' })
vim.keymap.set('n', '[e', function() jump(-1) end, { desc = 'Previous new change' })
return M
