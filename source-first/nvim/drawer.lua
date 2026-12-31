-- One drawer along the bottom for references, changes, agents and checks. It is a
-- split, not a float, so the source stays readable above it.
local api, fn = vim.api, vim.fn
local ns = api.nvim_create_namespace('SourceFirstDrawer')
local under = api.nvim_create_namespace('SourceFirstDrawerNote')
local M = { views = {} }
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
  local rows = d.free and d.free.size or api.nvim_buf_line_count(d.buf) + (d.most > 0 and d.most + 1 or 0)
  return math.min(most, math.max(5, math.min(rows, math.max(11, math.floor(vim.o.lines * ((next(d.notes) or d.free and d.free.half) and 0.5 or 0.35)))))) + 1 -- the tab strip
end

local function fit(d)
  if api.nvim_win_get_height(d.win) ~= height(d) then
    keeping(function() api.nvim_win_set_height(d.win, height(d)) end)
  end
end

local function wide(chunks)
  local cells = 0
  for _, chunk in ipairs(chunks or {}) do cells = cells + fn.strdisplaywidth(chunk[1]) end
  return cells
end
M.wide = wide

-- Chunks are { text, group }. Text from the checkout is escaped here and nowhere else.
local function painted(chunks)
  local text = ''
  for _, chunk in ipairs(chunks or {}) do
    text = text .. '%#' .. (chunk[2] or 'SfNote') .. '#' .. fn.strtrans(chunk[1]):gsub('%%', '%%%%')
  end
  return text
end

-- The tabs, then what the open one holds as a sentence, then its sums at the right edge.
function _G.SourceFirstDrawer()
  local d = current
  if not d or not api.nvim_win_is_valid(d.win) then return '' end
  local on = SourceFirstFocused(d.win)
  local base, room = on and '%#SfTitleRule#' or '%#SfTab#', api.nvim_win_get_width(d.win) - 1
  local parts, used = {}, 0
  for i, id in ipairs(tabs) do
    local label = ' ' .. id:sub(1, 1):upper() .. id:sub(2) .. ' '
    if id ~= d.tab then label = base .. label
    elseif on then label = '%#SfTabOn#' .. label
    else label = base .. ' %#SfTabOff#' .. vim.trim(label) .. base .. ' ' end
    parts[i] = ('%%%d@v:lua.SourceFirstTab@%s%%X'):format(i, label)
    used = used + #id + 3
  end
  local strip = (on and '%#SfEdge#▎' or base .. ' ') .. table.concat(parts, base .. ' ')
  -- Too narrow for the tabs: the open one and its sentence matter more than the others.
  if used + 8 > room then
    for i, id in ipairs(tabs) do if id == d.tab then strip, used = (on and '%#SfEdge#▎' or base .. ' ') .. parts[i], #id + 2 end end
  end
  room = room - used
  -- The most that fits whole. Each one is a sentence and what stays at the right.
  for _, about in ipairs(d.about or {}) do
    local spare = room - wide(about) - wide(about.right) - 2
    if spare >= (about.right and 3 or 1) then
      local gap = spare >= 6 and (' '):rep(5) or '%='
      return strip .. base .. gap .. painted(about) .. base .. (about.right and '%=' .. painted(about.right) or '')
        .. (gap ~= '%=' and not about.right and '' or '  ')
    end
  end
  return strip .. base
end
function _G.SourceFirstTab(i) M.show(tabs[i]) end

-- The rail beside the text says where the keys go; the block is on the current row.
function _G.SourceFirstMark()
  local d = current
  if not d or not SourceFirstFocused(d.win) then return '  ' end
  if d.pick and vim.v.relnum == 0 and vim.v.virtnum == 0 then return '%#SfRowOn#  ' end
  return '%#SfEdge#▎ '
end

-- Cut chunks at a whole cell, with an ellipsis for what is missing.
local function cut(chunks, room)
  if wide(chunks) <= room then return chunks end
  local out = {}
  for _, chunk in ipairs(chunks) do
    local cells = fn.strdisplaywidth(chunk[1])
    if cells >= room then
      table.insert(out, { SourceFirstClip(chunk[1] .. ' ', room), chunk[2] })
      break
    end
    room = room - cells
    table.insert(out, chunk)
  end
  return out
end

-- Break chunks between words. Text about safety is never cut, so it is always wrapped.
function M.wrap(chunks, room, indent)
  room = math.max(room, 12)
  indent = math.min(indent or 0, math.floor(room / 2)) -- a line must have room for more than its indent
  local lines, line, used = {}, {}, 0
  local function feed()
    table.insert(lines, line)
    line, used = indent > 0 and { { (' '):rep(indent) } } or {}, indent
  end
  for _, chunk in ipairs(chunks) do
    for space, word in chunk[1]:gmatch('( *)([^ ]*)') do
      if space .. word == '' then break end
      local cells = #space + fn.strdisplaywidth(word)
      if used + cells > room and used > indent then feed(); space, cells = '', fn.strdisplaywidth(word) end
      while used + cells > room do
        local count = fn.strchars(word)
        while count > 1 and fn.strdisplaywidth(fn.strcharpart(word, 0, count)) > room - used - #space do count = count - 1 end
        table.insert(line, { space .. fn.strcharpart(word, 0, count), chunk[2] })
        word, space = fn.strcharpart(word, count), ''
        feed()
        cells = fn.strdisplaywidth(word)
      end
      if space .. word ~= '' then table.insert(line, { space .. word, chunk[2] }) end
      used = used + cells
    end
  end
  if #line > 0 or #lines == 0 then table.insert(lines, line) end
  return lines
end

-- The cells beside the rail and before the right edge.
function M.room(d) return api.nvim_win_get_width(d.win) - 4 end

local function noted(d, note)
  local lines = {}
  for _, line in ipairs(note or {}) do
    local chunks = type(line[1]) == 'table' and line or { { line[1], line[2] } }
    vim.list_extend(lines, M.wrap(chunks, M.room(d), line.indent))
  end
  for _, line in ipairs(lines) do for _, chunk in ipairs(line) do chunk[2] = chunk[2] or 'SfNote' end end
  return lines
end

-- What the current row needs you to know, under the list. Each line is { text, group } or a
-- list of those, with an indent for what does not fit on its first row.
local annotate, foot
function M.note(d, note)
  d.notes, d.note = {}, note
  local most = math.max(d.keep, #noted(d, note))
  if most ~= d.most then d.most = most; fit(d) end
  annotate(d)
end
function annotate(d)
  if d.free then return foot(d) end
  local line = api.nvim_win_get_cursor(d.win)[1]
  if d.list and line <= d.head then
    line = d.head + 1
    api.nvim_win_set_cursor(d.win, { line, 0 })
  end
  -- Back on the first row, show what stands above it again.
  if d.list and line == d.head + 1 then api.nvim_win_call(d.win, function() fn.winrestview({ topline = 1 }) end) end
  local note = d.notes[line - d.head] or d.note
  if d.noted and d.noted[1] == note and d.noted[2] == line then return end
  d.noted = { note, line }
  api.nvim_buf_clear_namespace(d.buf, under, 0, -1)
  local strong = d.strong[line - d.head]
  if strong then
    api.nvim_buf_set_extmark(d.buf, under, line - 1, strong[1], { end_col = strong[2], hl_group = 'SfPreviewAt', priority = 95 })
  end
  if not note then return end
  local lines = noted(d, note)
  table.insert(lines, 1, { { '' } })
  api.nvim_buf_set_extmark(d.buf, under, api.nvim_buf_line_count(d.buf) - 1, 0, { virt_lines = lines })
end

-- The entry under the cursor, whatever stands above the list. In a list that is all text the
-- cursor can also be on words around it; those belong to the entry it came from.
function M.row(d)
  local line = api.nvim_win_get_cursor(d.win)[1]
  if not d.free then return math.max(1, line - d.head) end
  d.free.entry = d.free.entries[line] or d.free.entry
  return d.free.entry
end

function M.selecting() return fn.mode():find('^[vV\22]') ~= nil end

-- Below a list that is all text: what is known about its current entry. Never while a selection is
-- being made, because that would change the text under it.
function foot(d)
  local free, line = d.free, api.nvim_win_get_cursor(d.win)[1]
  if M.selecting() then return end
  local entry = M.row(d)
  if line == free.lines[1] then api.nvim_win_call(d.win, function() fn.winrestview({ topline = 1 }) end) end
  if free.shown ~= entry then
    free.shown = entry
    local lines, spans = { '' }, {}
    for i, chunks in ipairs(free.foot(entry)) do
      lines[i + 1] = ''
      for _, chunk in ipairs(chunks) do
        table.insert(spans, { free.last + i, #lines[i + 1], #lines[i + 1] + #chunk[1], chunk[2] or 'SfNote' })
        lines[i + 1] = lines[i + 1] .. chunk[1]
      end
    end
    if #lines == 1 then lines = {} end
    api.nvim_buf_clear_namespace(d.buf, ns, free.last, -1)
    vim.bo[d.buf].modifiable = true
    api.nvim_buf_set_lines(d.buf, free.last, -1, false, lines)
    vim.bo[d.buf].modifiable = false
    for _, s in ipairs(spans) do api.nvim_buf_set_extmark(d.buf, ns, s[1], s[2], { end_col = s[3], hl_group = s[4], priority = 90 }) end
  end
  api.nvim_buf_clear_namespace(d.buf, under, 0, -1)
  local at, strong = free.lines[entry], d.strong[entry]
  if strong then api.nvim_buf_set_extmark(d.buf, under, at - 1, strong[1], { end_col = strong[2], hl_group = 'SfPreviewAt', priority = 95 }) end
  -- The entry stays marked while the cursor is on the words about it.
  if line ~= at then api.nvim_buf_set_extmark(d.buf, under, at - 1, 0, { line_hl_group = 'SfDrawerLine', priority = 80 }) end
end

-- Among the entries, j and k keep to them. Around them they are Vim's own, and lead back to the entry.
function M.step(d, by)
  local free, line = d.free, api.nvim_win_get_cursor(d.win)[1]
  local column = api.nvim_win_get_cursor(d.win)[2]
  local to = line + by
  if free.entries[line] then to = free.lines[math.max(1, math.min(free.entries[line] + by, #free.lines))]
  elseif line > free.last and to <= free.last + 1 or line < free.lines[1] and to >= free.lines[1] then to = free.lines[free.entry] end
  api.nvim_win_set_cursor(d.win, { math.max(1, math.min(to, api.nvim_buf_line_count(d.buf))), column })
end
-- To the words below the list, and back.
function M.below(d)
  if api.nvim_buf_line_count(d.buf) > d.free.last + 1 then api.nvim_win_set_cursor(d.win, { d.free.last + 2, d.free.column }) end
end
function M.entry(d, n) api.nvim_win_set_cursor(d.win, { d.free.lines[n or d.free.entry], 0 }) end

local function right(state)
  if not state or not state[1] then return {} end
  if type(state[1]) == 'table' then return state end
  return state[1] == '' and {} or { { state[1], state[2] } }
end

-- Entries in columns: a mark, a name, and what is known about it. A row is
-- { name, text or chunks, state, group } with mark { char, group }, path for a name that
-- is a path, and group_name for any other. Returns lines, spans, states and the bold parts.
function M.columns(rows, room)
  room = room or vim.o.columns - 4
  local lines, spans, states, strong, lead, name_cells = {}, {}, {}, {}, 0, 0
  local half = math.floor(room * 0.5)
  for _, row in ipairs(rows) do
    if row.mark then lead = 3 end
    name_cells = math.max(name_cells, fn.strdisplaywidth(row[1]))
  end
  -- One column for every tab while there is room, so nothing jumps between them.
  local second = math.max(room >= 90 and 32 or 0, lead + math.min(name_cells, half) + 4)
  for i, row in ipairs(rows) do
    local text = type(row[2]) == 'table' and row[2] or { { row[2], row.text_group or 'SfNote' } }
    local state = right(type(row[3]) == 'table' and row[3] or { row[3], row[4] })
    local free = room - (wide(state) > 0 and wide(state) + 2 or 0)
    local name = SourceFirstClip(row[1], (wide(text) > 0 and math.min(half, free) or free) - lead, true)
    local line = row.mark and row.mark[1] .. '  ' or (' '):rep(lead)
    if row.mark then table.insert(spans, { i, 0, #row.mark[1], row.mark[2] }) end
    local from = #line
    line = line .. name
    local group = row.group_name or row.path and 'SfNote' or 'SfText'
    table.insert(spans, { i, from, #line, group })
    strong[i] = { from, #line }
    if row.path then
      -- The file is what you look for; folders and the line are where it is.
      local slash, at = name:match('^.*()/') or 0, name:match('():%d+$') or #name + 1
      strong[i] = { from + slash, from + at - 1 }
      table.insert(spans, { i, from + slash, from + at - 1, 'SfText' })
    end
    if wide(text) > 0 then
      line = line .. (' '):rep(second - lead - fn.strdisplaywidth(name))
      for _, chunk in ipairs(cut(text, free - second)) do
        table.insert(spans, { i, #line, #line + #chunk[1], chunk[2] or 'SfNote' })
        line = line .. chunk[1]
      end
    end
    lines[i], states[i] = line, state
  end
  return lines, spans, states, strong
end

-- opts: tall; head, lines of chunks above the entries; list, when the cursor belongs on them;
-- quiet, when there is nothing to pick; note, notes by row, room for a later note; hints; mode,
-- the name of this view in the status; line; spans of { row, from, to, group }; states by row,
-- { text, group } or a list of those, at the right edge; strong, { from, to } by row; about,
-- what the tab strip says, longest first. Rows are counted from the first entry.
-- foot, a function from an entry to the lines below the list: then everything is text in the buffer, to
-- select and yank. With it, groups has { heading lines } by the entry they stand above, shift is how
-- far a line that does not fit goes in, and column where the first word to yank in them starts.
function M.paint(d, lines, highlights, opts)
  if not M.alive(d) then return end
  local head = opts.head or {}
  d.tall, d.note, d.about, d.head = opts.tall, opts.note, opts.about, #head
  d.list, d.pick, d.strong = opts.list, not opts.quiet, opts.strong or {}
  d.free = opts.foot and { foot = opts.foot, half = opts.half, column = opts.column or 0, entry = 1, lines = {}, entries = {} } or nil
  d.notes, d.noted, d.keep, d.most = opts.notes or {}, nil, opts.room or 0, math.max(opts.room or 0, #noted(d, opts.note))
  for _, note in pairs(d.notes) do d.most = math.max(d.most, #noted(d, note)) end
  local all, spans = {}, {}
  for i, chunks in ipairs(head) do
    all[i] = ''
    for _, chunk in ipairs(chunks) do
      table.insert(spans, { i - #head, #all[i], #all[i] + #chunk[1], chunk[2] or 'SfNote' })
      all[i] = all[i] .. chunk[1]
    end
  end
  if d.free then
    local free, room, put = d.free, M.room(d), {}
    for i, line in ipairs(lines) do
      for _, words in ipairs((opts.groups or {})[i] or {}) do
        table.insert(all, words)
        table.insert(spans, { #all - #head, 0, #words, 'SfNote' })
      end
      local state = right((opts.states or {})[i])
      table.insert(all, line)
      free.lines[i], free.entries[#all], put[i] = #all, i, #all - #head
      if wide(state) > 0 then
        all[#all] = line .. (' '):rep(math.max(2, room - fn.strdisplaywidth(line) - wide(state)))
        for _, chunk in ipairs(state) do
          table.insert(spans, { #all - #head, #all[#all], #all[#all] + #chunk[1], chunk[2] or 'SfNote' })
          all[#all] = all[#all] .. chunk[1]
        end
      end
    end
    for _, s in ipairs(opts.spans or {}) do table.insert(spans, { put[s[1]], s[2], s[3], s[4] }) end
    free.last = #all
    -- Long lines wrap on screen only, so that a path is yanked in one piece.
    local most = 0
    for i = 1, #lines do
      local rows = 0
      for _, chunks in ipairs(opts.foot(i)) do rows = rows + #M.wrap(chunks, room, opts.shift) end
      most = math.max(most, rows)
    end
    free.size = #all + (most > 0 and most + 1 or 0)
  else
    vim.list_extend(all, lines)
    vim.list_extend(spans, opts.spans or {})
  end
  vim.bo[d.buf].modifiable = true
  api.nvim_buf_set_lines(d.buf, 0, -1, false, all)
  vim.bo[d.buf].modifiable = false
  vim.b[d.buf].sf_hints = opts.hints
  vim.b[d.buf].sf_status_mode = opts.mode or d.tab
  api.nvim_buf_clear_namespace(d.buf, ns, 0, -1)
  for n, group in pairs(highlights or {}) do
    api.nvim_buf_set_extmark(d.buf, ns, #head + n - 1, 0, { line_hl_group = group, priority = 80 })
  end
  for _, s in ipairs(spans) do
    api.nvim_buf_set_extmark(d.buf, ns, #head + s[1] - 1, s[2], { end_col = s[3], hl_group = s[4], priority = 90 })
  end
  for n, state in pairs(not d.free and opts.states or {}) do
    local chunks = vim.list_extend({ { '  ' } }, right(state))
    if #chunks > 1 then
      table.insert(chunks, { '  ' })
      api.nvim_buf_set_extmark(d.buf, ns, #head + n - 1, 0, {
        virt_text = chunks, virt_text_pos = 'right_align', hl_mode = 'combine', priority = 90,
      })
    end
  end
  vim.wo[d.win].wrap = d.free ~= nil or opts.wrap or false
  vim.wo[d.win].linebreak, vim.wo[d.win].breakindent = d.free ~= nil, d.free ~= nil
  vim.wo[d.win].breakindentopt = 'shift:' .. (d.free and opts.shift or 0)
  vim.wo[d.win].cursorline = not opts.quiet
  fit(d)
  local start = d.free and d.free.lines[math.max(1, math.min(opts.line or 1, #lines))] or #head + (opts.line or 1)
  api.nvim_win_set_cursor(d.win, { math.max(1, math.min(start, #all)), 0 })
  annotate(d)
  vim.cmd.redrawstatus()
end

function M.bind(d, key, action, desc, mode)
  vim.keymap.set(mode or 'n', key, action, { buffer = d.buf, nowait = true, silent = true, desc = desc })
end

-- Lit while it has the keys, and quiet like every other pane while it does not.
local function dress()
  if not M.alive(current) then return end
  local on = SourceFirstFocused(current.win)
  vim.wo[current.win].fillchars = on and 'eob:▎' or 'eob: ' -- the rail goes on below the last line
  vim.wo[current.win].winhl = on and 'EndOfBuffer:SfEdge,CursorLine:SfDrawerLine,CursorLineNr:SfDrawerLine,WinBar:SfTitleRule,WinBarNC:SfTitleRule'
    or 'Normal:SfQuiet,NormalNC:SfQuiet,EndOfBuffer:SfQuiet,CursorLine:SfLine,CursorLineNr:SfLine,WinBar:SfTab,WinBarNC:SfTab'
end

-- Switching tabs keeps the window and gives it a fresh buffer, so a late answer
-- for the previous tab finds nothing to paint.
function M.open(tab, view)
  local old = M.alive(current) and current
  local d = { tab = tab, view = view, buf = api.nvim_create_buf(false, true), revision = 0, notes = {}, strong = {}, head = 0, keep = 0, most = 0 }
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
    spell = false, cursorline = false, scrolloff = 0, winfixheight = true, winfixbuf = true, foldenable = false,
    winbar = '%{%v:lua.SourceFirstDrawer()%}',
  }) do vim.wo[d.win][option] = value end
  dress()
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

-- Ask before a change of state. As in Neovim's own prompt, one letter acts and anything that is
-- not that letter is not consent: Enter, Esc and Ctrl-C cancel, other keys do nothing.
-- An answer counts only while the whole question is still in front of the reader: once the
-- focus, the window or the size has changed, the next key cancels.
-- ask: title, said (lines, the first is the question), yes, and does, what the letter does.
function M.confirm(ask)
  local yes, said = ask.yes, table.concat(ask.said, '\n')
  local key = yes:sub(1, 1):lower()
  local room, lines = math.min(vim.o.columns - 8, 88), { {}, { { ' ' .. ask.title .. ' ', 'SfTabOn' } }, {} }
  for i, line in ipairs(ask.said) do
    for _, chunks in ipairs(M.wrap({ { line, i == 1 and 'SfText' or 'SfNote' } }, room - 2)) do
      table.insert(chunks, 1, { ' ' })
      table.insert(lines, chunks)
    end
  end
  local act = '(' .. yes:sub(1, 1) .. ')' .. yes:sub(2)
  local prompt = { { yes == 'Yes' and ' (Y)es, [C]ancel: ' or ' [C]ancel, ' .. act .. ': ', 'SfPreviewAt' }, { ' ', 'SfTabOn' } }
  local keys = { { 'Enter Esc', 'SfText' }, { ' cancel   ' }, { key, 'SfText' }, { ' ' .. ask.does .. '  ' } }
  table.insert(lines, {})
  if wide(prompt) + wide(keys) + 2 <= room then
    table.insert(prompt, { (' '):rep(room - wide(prompt) - wide(keys)) })
    table.insert(lines, vim.list_extend(prompt, keys))
  else vim.list_extend(lines, { prompt, vim.list_extend({ { ' ' } }, keys) }) end
  table.insert(lines, {})
  local bottom = M.alive(current) and api.nvim_win_get_position(current.win)[1] or vim.o.lines - 1
  -- Never ask with part of the question out of sight.
  if room < 32 or #lines + 2 > vim.o.lines - 1 then return fn.confirm(said, '&Cancel\n&' .. yes, 1) == 2 end
  local buf, back = api.nvim_create_buf(false, true), api.nvim_get_current_win()
  vim.bo[buf].bufhidden = 'wipe'
  vim.b[buf].sf_status_mode, vim.b[buf].sf_hints = vim.b.sf_status_mode, '' -- still the drawer's question
  for i, chunks in ipairs(lines) do
    local text, spans = '', {}
    for _, chunk in ipairs(chunks) do
      table.insert(spans, { #text, #text + #chunk[1], chunk[2] or 'SfNote' })
      text = text .. chunk[1]
    end
    api.nvim_buf_set_lines(buf, i - 1, i == 1 and -1 or i - 1, false, { text })
    for _, s in ipairs(spans) do api.nvim_buf_set_extmark(buf, ns, i - 1, s[1], { end_col = s[2], hl_group = s[3] }) end
  end
  local win = api.nvim_open_win(buf, true, {
    relative = 'editor', style = 'minimal', border = 'single', zindex = 200, noautocmd = true,
    width = room, height = #lines, row = math.max(0, bottom - #lines - 3), col = math.floor((vim.o.columns - room - 2) / 2),
  })
  vim.wo[win].winhl = 'NormalFloat:TelescopeNormal,FloatBorder:TelescopeBorder'
  vim.wo[win].winbar = ''
  dress()
  local moved, size = false, { vim.o.columns, vim.o.lines }
  local place = api.nvim_win_get_config(win)
  local watch = api.nvim_create_augroup('SourceFirstConfirm', { clear = true })
  api.nvim_create_autocmd({ 'FocusLost', 'VimResized', 'WinEnter', 'WinClosed', 'TabEnter' }, {
    group = watch, callback = function() moved = true end,
  })
  local function intact()
    return not moved and api.nvim_win_is_valid(win) and api.nvim_get_current_win() == win and api.nvim_win_get_buf(win) == buf
      and vim.deep_equal(size, { vim.o.columns, vim.o.lines }) and vim.deep_equal(place, api.nvim_win_get_config(win))
  end
  local ok, answer = pcall(function()
    while true do
      vim.cmd.redraw()
      local typed = fn.getcharstr(-1, { cursor = 'hide' })
      if not intact() then return false end
      if typed:lower() == key then return true end
      if vim.list_contains({ '', '\r', '\n', '\27', '\3', 'c', 'C' }, typed) then return false end
    end
  end)
  api.nvim_del_augroup_by_id(watch)
  -- Someone who has gone to another window meanwhile stays there.
  local here = api.nvim_get_current_win() == win
  if api.nvim_win_is_valid(win) then api.nvim_win_close(win, true) end
  if here and api.nvim_win_is_valid(back) then api.nvim_set_current_win(back) end
  dress()
  vim.cmd.redraw()
  return ok and answer
end

local group = api.nvim_create_augroup('SourceFirstDrawer', { clear = true })
api.nvim_create_autocmd('VimResized', { group = group, callback = function()
  if not M.alive(current) then return end
  -- Columns and wrapped lines were made for the old width.
  if current.repaint then current.repaint() end
  if M.alive(current) then fit(current) end
end })
api.nvim_create_autocmd({ 'WinEnter', 'FocusGained', 'FocusLost' }, { group = group, callback = dress })
-- :q in the last source window should not leave only the drawer behind.
api.nvim_create_autocmd('QuitPre', { group = group, callback = function()
  local leaving, left = api.nvim_get_current_win(), 0
  if not M.alive(current) or leaving == current.win then return end
  for _, win in ipairs(others()) do if win ~= leaving then left = left + 1 end end
  if left == 0 then api.nvim_win_close(current.win, true) end
end })
return M
