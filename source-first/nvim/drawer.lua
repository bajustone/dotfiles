-- One drawer along the bottom for references, changes, agents and checks. It is a
-- split, not a float, so the source stays readable above it.
local api, fn = vim.api, vim.fn
local ns = api.nvim_create_namespace('SourceFirstDrawer')
local M = { views = {}, counts = {} }
local tabs = { 'references', 'changes', 'agents', 'checks' }
local current
local before = {} -- how each window looked before the drawer took its rows

function M.alive(d)
  return d and current == d and api.nvim_win_is_valid(d.win) and api.nvim_win_get_buf(d.win) == d.buf
end

local function others()
  return vim.tbl_filter(function(win)
    return api.nvim_win_get_config(win).relative == '' and not (current and win == current.win)
  end, api.nvim_tabpage_list_wins(0))
end

-- Change the drawer's size without moving the text above it. Scroll only as far
-- as needed to keep each cursor visible.
local function keeping(action)
  local lines, keep = {}, vim.o.splitkeep
  for _, win in ipairs(others()) do lines[win] = api.nvim_win_get_cursor(win) end
  vim.o.splitkeep = 'screen'
  local ok, result = pcall(action)
  vim.o.splitkeep = keep
  for win, pos in pairs(lines) do
    if api.nvim_win_is_valid(win) and api.nvim_win_get_cursor(win)[1] ~= pos[1] then
      pcall(api.nvim_win_set_cursor, win, pos)
    end
  end
  if not ok then error(result, 0) end
  return result
end

local function restore()
  for win, saved in pairs(before) do
    if api.nvim_win_is_valid(win) and api.nvim_win_get_buf(win) == saved.buf then
      api.nvim_win_call(win, function()
        -- Leave a window alone once its cursor has moved on.
        if fn.line('.') == saved.view.lnum then fn.winrestview(saved.view) end
      end)
    end
  end
  before = {}
end

function M.close(d)
  if not M.alive(d) then return end
  local win, back = d.win, d.back
  current = nil
  keeping(function() api.nvim_win_close(win, true) end)
  restore()
  if api.nvim_win_is_valid(back) then api.nvim_set_current_win(back) end
end

local function height(d)
  local most = math.max(4, vim.o.lines - 10)
  if d.tall then return math.min(most, math.max(8, math.floor(vim.o.lines * 0.6))) end
  local rows = api.nvim_buf_line_count(d.buf) + (d.note and 2 or 0)
  return math.min(most, math.max(5, math.min(rows, 11))) + 1 -- the tab strip
end

local function fit(d)
  if api.nvim_win_get_height(d.win) ~= height(d) then
    keeping(function() api.nvim_win_set_height(d.win, height(d)) end)
  end
end

-- Only fixed names, numbers and escaped states reach this format string.
function _G.SourceFirstDrawer()
  local d = current
  if not d then return '' end
  local parts = {}
  for i, id in ipairs(tabs) do
    local count = tostring(M.counts[id] or ''):gsub('%%', '%%%%')
    local label = id:sub(1, 1):upper() .. id:sub(2) .. (count ~= '' and ' ' .. count or '')
    table.insert(parts, ('%%#%s#%%%d@v:lua.SourceFirstTab@ %s %%X'):format(id == d.tab and 'SfTabOn' or 'SfTab', i, label))
  end
  return table.concat(parts) .. '%#SfTab#%=' .. (d.nested and 'Esc back ' or 'Esc close ')
end
function _G.SourceFirstTab(i) M.show(tabs[i]) end

-- opts: tall, note, hints, nested, line and spans of { row, from, to, group }.
function M.paint(d, lines, highlights, opts)
  if not M.alive(d) then return end
  d.tall, d.note, d.nested = opts.tall, opts.note, opts.nested
  vim.bo[d.buf].modifiable = true
  api.nvim_buf_set_lines(d.buf, 0, -1, false, lines)
  vim.bo[d.buf].modifiable = false
  vim.b[d.buf].sf_hints = opts.hints
  api.nvim_buf_clear_namespace(d.buf, ns, 0, -1)
  for n, group in pairs(highlights or {}) do
    api.nvim_buf_set_extmark(d.buf, ns, n - 1, 0, { line_hl_group = group, priority = 80 })
  end
  for _, s in ipairs(opts.spans or {}) do
    api.nvim_buf_set_extmark(d.buf, ns, s[1] - 1, s[2], { end_col = s[3], hl_group = s[4], priority = 90 })
  end
  if opts.note then
    api.nvim_buf_set_extmark(d.buf, ns, #lines - 1, 0, { virt_lines = { {}, { { ' ' .. opts.note, 'SfNote' } } } })
  end
  vim.wo[d.win].wrap = opts.wrap or false
  fit(d)
  api.nvim_win_set_cursor(d.win, { math.max(1, math.min(opts.line or 1, #lines)), 0 })
  vim.cmd.redrawstatus()
end

function M.bind(d, key, action, desc, mode)
  vim.keymap.set(mode or 'n', key, action, { buffer = d.buf, nowait = true, silent = true, desc = desc })
end

-- Switching tabs keeps the window and gives it a fresh buffer, so a late answer
-- for the previous tab finds nothing to paint.
function M.open(tab, view)
  local old = M.alive(current) and current
  local d = { tab = tab, view = view, buf = api.nvim_create_buf(false, true), revision = 0 }
  vim.bo[d.buf].bufhidden = 'wipe'
  vim.bo[d.buf].modeline = false
  vim.bo[d.buf].undolevels = -1
  if old then
    d.win, d.back = old.win, old.back
    current = d
    vim.wo[d.win].winfixbuf = false
    api.nvim_win_set_buf(d.win, d.buf)
    api.nvim_set_current_win(d.win)
  else
    d.back, before = api.nvim_get_current_win(), {}
    for _, win in ipairs(others()) do
      before[win] = { buf = api.nvim_win_get_buf(win), view = api.nvim_win_call(win, fn.winsaveview) }
    end
    d.win = keeping(function()
      return api.nvim_open_win(d.buf, true, { split = 'below', win = -1, height = 6 })
    end)
    current = d
    api.nvim_create_autocmd('WinClosed', { pattern = tostring(d.win), once = true, callback = function()
      if current and current.win == d.win then
        current = nil
        vim.schedule(restore)
      end
    end })
  end
  vim.bo[d.buf].filetype = 'sfReview'
  for option, value in pairs({
    number = false, relativenumber = false, statuscolumn = '', signcolumn = 'no', foldcolumn = '0', list = false,
    spell = false, cursorline = true, scrolloff = 0, winfixheight = true, winfixbuf = true, foldenable = false,
    winbar = '%{%v:lua.SourceFirstDrawer()%}',
    winhl = 'Normal:SfDrawer,NormalNC:SfDrawer,EndOfBuffer:SfDrawer,CursorLine:SfDrawerLine,WinBar:SfTab,WinBarNC:SfTab',
  }) do vim.wo[d.win][option] = value end
  local function cycle(step)
    for i, id in ipairs(tabs) do
      if id == tab then return M.show(tabs[(i - 1 + step) % #tabs + 1]) end
    end
  end
  M.bind(d, '<Tab>', function() cycle(1) end, 'Next tab')
  M.bind(d, '<S-Tab>', function() cycle(-1) end, 'Previous tab')
  M.bind(d, 'q', function() M.close(d) end, 'Close')
  M.bind(d, '<Esc>', function() M.close(d) end, 'Close')
  return d
end

function M.show(tab) M.views[tab]() end

-- Where a chosen file opens: the window you came from, unless that was the tree.
function M.target(d)
  local tree = api.nvim_win_is_valid(d.back) and vim.bo[api.nvim_win_get_buf(d.back)].filetype == 'NvimTree'
  if api.nvim_win_is_valid(d.back) and not tree then return d.back end
  return SourceFirstWindow()
end

-- Close, and stand in the window where a file should open.
function M.leave(d)
  local win = M.target(d)
  M.close(d)
  api.nvim_set_current_win(win)
end

local group = api.nvim_create_augroup('SourceFirstDrawer', { clear = true })
api.nvim_create_autocmd('VimResized', { group = group, callback = function() if M.alive(current) then fit(current) end end })
-- :q in the last source window should not leave only the drawer behind.
api.nvim_create_autocmd('QuitPre', { group = group, callback = function()
  local leaving, left = api.nvim_get_current_win(), 0
  if not M.alive(current) or leaving == current.win then return end
  for _, win in ipairs(others()) do if win ~= leaving then left = left + 1 end end
  if left == 0 then api.nvim_win_close(current.win, true) end
end })
return M
