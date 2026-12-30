-- One drawer along the bottom for references, changes, agents and checks. It is a
-- split, not a float, so the source stays readable above it.
local api, fn = vim.api, vim.fn
local ns = api.nvim_create_namespace('SourceFirstDrawer')
local under = api.nvim_create_namespace('SourceFirstDrawerNote')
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
        if vim.b.changedtick == saved.tick and fn.line('.') == saved.view.lnum and fn.col('.') == saved.view.col + 1 then
          fn.winrestview(saved.view)
        end
      end)
    end
  end
  before = {}
end

function M.close(d)
  if not M.alive(d) then return end
  local win, back = d.win, api.nvim_get_current_win() == d.win and d.back or api.nvim_get_current_win()
  current = nil
  keeping(function() api.nvim_win_close(win, true) end)
  restore()
  if api.nvim_win_is_valid(back) then api.nvim_set_current_win(back) end
end

local function height(d)
  local most = math.max(4, vim.o.lines - 10)
  if d.tall then return math.min(most, math.max(8, math.floor(vim.o.lines * 0.6))) end
  local rows = api.nvim_buf_line_count(d.buf) + (d.most > 0 and d.most + 1 or 0)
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
    local count = id == d.tab and tostring(M.counts[id] or ''):gsub('%%', '%%%%') or ''
    local label = id:sub(1, 1):upper() .. id:sub(2) .. (count ~= '' and ' ' .. count or '')
    table.insert(parts, ('%%#%s#%%%d@v:lua.SourceFirstTab@ %s %%X'):format(id == d.tab and 'SfTabOn' or 'SfTab', i, label))
  end
  if not d.about then return table.concat(parts) .. '%#SfTab#%=' .. (d.nested and 'Esc back ' or 'Esc close ') end
  -- The most that fits, so the tabs never lose a letter.
  local room = api.nvim_win_get_width(d.win) - #table.concat(tabs, '  ') - #tostring(M.counts[d.tab] or '') - 5
  for _, chunks in ipairs(d.about) do
    local wide, text = 0, ''
    for _, chunk in ipairs(chunks) do
      wide = wide + fn.strdisplaywidth(chunk[1])
      text = text .. '%#' .. chunk[2] .. '#' .. chunk[1]
    end
    if wide <= room then return table.concat(parts) .. '%#SfTab#%=' .. text .. ' ' end
  end
  return table.concat(parts)
end
function _G.SourceFirstTab(i) M.show(tabs[i]) end

-- The bar and arrow on the current row. A row without an entry is only text.
function _G.SourceFirstMark()
  local d = current
  if not d or vim.v.relnum ~= 0 or vim.v.virtnum ~= 0 then return '%#SfDrawer#  ' end
  return '%#SfRowOn#▎' .. (d.states[vim.v.lnum] and '›' or ' ')
end

-- What the current row needs you to know, under the list.
local annotate
function M.note(d, note)
  d.notes, d.note = {}, note
  annotate(d)
end
function annotate(d)
  local note = d.notes[api.nvim_win_get_cursor(d.win)[1]] or d.note
  if note and note == d.noted then return end
  d.noted = note
  api.nvim_buf_clear_namespace(d.buf, under, 0, -1)
  if not note then return end
  local lines = { {} }
  for _, line in ipairs(note) do table.insert(lines, { { ' ' .. line[1], line[2] or 'SfNote' } }) end
  api.nvim_buf_set_extmark(d.buf, under, api.nvim_buf_line_count(d.buf) - 1, 0, { virt_lines = lines })
end

-- The end of a path says more than its start.
local function tail(name, room)
  if fn.strdisplaywidth(name) <= room then return name end
  local from = fn.strchars(name) - room + 1
  while fn.strdisplaywidth(fn.strcharpart(name, from)) > room - 1 do from = from + 1 end
  return '…' .. fn.strcharpart(name, math.max(0, from))
end

-- Names in one column and descriptions in the next. rows: { name, text, state, group }.
function M.columns(rows)
  local lines, spans, states, wide = {}, {}, {}, 0
  local most, half = vim.o.columns - 6, math.floor(vim.o.columns * 0.5)
  for _, row in ipairs(rows) do wide = math.max(wide, fn.strdisplaywidth(row[1])) end
  wide = math.min(wide, half)
  for i, row in ipairs(rows) do
    local room = row[2] ~= '' and half or most - fn.strdisplaywidth(row[3] or '')
    row = { tail(row[1], room), row[2], row[3], row[4] }
    lines[i] = ' ' .. row[1]
    table.insert(spans, { i, 1, #lines[i], 'SfPath' })
    if row[2] ~= '' then lines[i] = lines[i] .. (' '):rep(math.max(0, wide - fn.strdisplaywidth(row[1])) + 4) .. row[2] end
    states[i] = { row[3], row[4] }
  end
  return lines, spans, states
end

-- opts: tall, note, notes by row, hints, nested, line, spans of { row, from, to, group }
-- and states by row, { text, group } or a list of those, which stay at the right edge. room keeps lines for a
-- later note; about is what the tab strip says at the right, longest first.
function M.paint(d, lines, highlights, opts)
  if not M.alive(d) then return end
  d.tall, d.note, d.nested, d.about = opts.tall, opts.note, opts.nested, opts.about
  d.notes, d.states, d.noted, d.most = opts.notes or {}, opts.states or {}, nil, math.max(opts.room or 0, #(opts.note or {}))
  for _, note in pairs(d.notes) do d.most = math.max(d.most, #note) end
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
  for n, state in pairs(d.states) do
    if type(state[1]) == 'table' then
      api.nvim_buf_set_extmark(d.buf, ns, n - 1, 0, { virt_text = state, virt_text_pos = 'right_align', hl_mode = 'combine', priority = 90 })
    elseif state[1] and state[1] ~= '' then
      api.nvim_buf_set_extmark(d.buf, ns, n - 1, 0, {
        virt_text = { { '  ' .. state[1] .. ' ', state[2] } }, virt_text_pos = 'right_align', hl_mode = 'combine', priority = 90,
      })
    end
  end
  vim.wo[d.win].wrap = opts.wrap or false
  fit(d)
  api.nvim_win_set_cursor(d.win, { math.max(1, math.min(opts.line or 1, #lines)), 0 })
  annotate(d)
  vim.cmd.redrawstatus()
end

function M.bind(d, key, action, desc, mode)
  vim.keymap.set(mode or 'n', key, action, { buffer = d.buf, nowait = true, silent = true, desc = desc })
end

-- Switching tabs keeps the window and gives it a fresh buffer, so a late answer
-- for the previous tab finds nothing to paint.
function M.open(tab, view)
  local old = M.alive(current) and current
  local d = { tab = tab, view = view, buf = api.nvim_create_buf(false, true), revision = 0, notes = {}, states = {}, most = 0 }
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
      local buf = api.nvim_win_get_buf(win)
      before[win] = { buf = buf, tick = vim.b[buf].changedtick, view = api.nvim_win_call(win, fn.winsaveview) }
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
    number = false, relativenumber = false, statuscolumn = '%{%v:lua.SourceFirstMark()%}', signcolumn = 'no', foldcolumn = '0', list = false,
    spell = false, cursorline = true, scrolloff = 0, winfixheight = true, winfixbuf = true, foldenable = false,
    winbar = '%{%v:lua.SourceFirstDrawer()%}',
    winhl = 'Normal:SfDrawer,NormalNC:SfDrawer,EndOfBuffer:SfDrawer,CursorLine:SfDrawerLine,WinBar:SfTab,WinBarNC:SfTab',
  }) do vim.wo[d.win][option] = value end
  api.nvim_create_autocmd('CursorMoved', { buffer = d.buf, callback = function() if M.alive(d) then annotate(d) end end })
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

-- The same, without ever making a window for it.
function M.above(d)
  for _, win in ipairs(vim.list_extend({ d.back }, others())) do
    if api.nvim_win_is_valid(win) and vim.bo[api.nvim_win_get_buf(win)].filetype ~= 'NvimTree' then return win end
  end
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
