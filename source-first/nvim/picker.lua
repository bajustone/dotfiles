-- One frame for file and text search: query, results, and a small preview below them.
-- Telescope still finds, sorts, previews and opens; only its windows and rows are drawn here.
local api, fn = vim.api, vim.fn
local Layout = require('telescope.pickers.layout')
local utils = require('telescope.utils')
local ns = api.nvim_create_namespace('SourceFirstPicker')

-- Two filled cells. A no-break space is not blank to Telescope, so it takes the caret colour.
local caret, indent = '\u{a0}\u{a0} ', '   '
local head = 4 -- title, blank, query, blank
local many = 1000

local function clean(text) return fn.strtrans((text:gsub('\t', ' '))) end

local function show_file(opts)
  return function(entry, picker)
    local path = utils.transform_path(opts, entry.value)
    local icon, group = require('nvim-web-devicons').get_icon(vim.fs.basename(entry.value), nil, { default = true })
    local room = api.nvim_win_get_width(picker.results_win) - #indent - 1 - fn.strdisplaywidth(icon) - 1
    return icon .. ' ' .. SourceFirstClip(clean(path), room, true), { { { 0, #icon }, group } }
  end
end

-- The match itself has to be readable, however long the path or far along the line it is.
local function show_match(opts)
  return function(entry, picker)
    local room = api.nvim_win_get_width(picker.results_win) - #indent - 1
    local at = entry.lnum and ':' .. entry.lnum or ''
    local path = clean(fn.fnamemodify((utils.transform_path(opts, entry.filename)), ':~:.'))
    path = SourceFirstClip(path, math.max(8, math.floor(room * 0.45)) - #at, true) .. at
    -- Align the source excerpts when there is space, but always leave
    -- space for the match before adding padding for a short path.
    local used = fn.strdisplaywidth(path)
    local gap = (' '):rep(math.max(2, math.min(22, math.floor(room * 0.5)) - used))
    room = math.max(1, room - used - #gap)

    local text, col = entry.text or '', entry.col or 1
    local before = text:sub(1, col - 1):gsub('^%s+', '')
    local after = text:sub(col)
    if before == '' then after = after:gsub('^%s+', '') end
    local query = opts.search or (opts.sf_live and picker:_get_prompt() or picker.original_cword) or ''
    local hit = query ~= '' and after:sub(1, #query):lower() == query:lower() and #clean(query) or 0
    before = clean(fn.strcharpart(before, math.max(0, fn.strchars(before) - room)))
    after = clean(fn.strcharpart(after, 0, room + 1))
    local wanted = math.min(fn.strdisplaywidth(after), math.max(hit, math.floor(room * 0.4)))
    if fn.strdisplaywidth(before) + wanted > room then before = SourceFirstClip(before, room - wanted, true) end
    local line = path .. gap .. SourceFirstClip(before .. after, room)
    local start = #path + #gap
    local marks = { { { 0, #path }, 'SfPath' }, { { start, #line }, 'SfNote' } }
    if hit > 0 then
      local from = math.min(#line, start + #before)
      table.insert(marks, { { from, math.min(#line, from + hit) }, 'SfPreviewAt' })
    end
    return line, marks
  end
end

local function count(picker) return picker.manager and picker.manager:num_results() or 0 end

local function summary(layout, kind)
  local picker, found = layout.picker, count(layout.picker)
  local query = picker.prompt_win and picker:_get_prompt() or picker.default_text or '' -- drawn once before it opens
  if found == 0 and kind.live and query == '' then return 'Type to search saved files' end
  if found == 0 and not layout.done then return 'Searching…' end
  local text = (found >= many and many .. '+' or found) .. ' ' .. (found == 1 and kind.one or kind.many)
  local chosen = #picker:get_multi_selection()
  if chosen > 0 then text = chosen .. ' selected · ' .. text end
  return text
end

local function measure(layout)
  local tabs = (vim.o.showtabline == 2 or vim.o.showtabline == 1 and #api.nvim_list_tabpages() > 1) and 1 or 0
  local lines = vim.o.lines - vim.o.cmdheight - (vim.o.laststatus ~= 0 and 1 or 0) - tabs
  local wide = math.max(76, math.min(100, math.floor(vim.o.columns * 0.6)))
  local size = { width = math.max(12, math.min(wide, vim.o.columns - 2) - 2) }
  local spare = lines - 11 -- borders and everything except results and previewed code
  size.code = layout.picker.previewer and spare >= 6 and math.max(3, math.min(7, math.floor(spare * 0.4))) or 0
  size.most = math.max(1, math.min(10, size.code > 0 and spare - size.code or lines - 8))
  local tallest = size.most + (size.code > 0 and size.code + 11 or 8)
  size.top = tabs + math.max(0, math.floor((lines - tallest) / 2)) -- fixed, so the query never moves
  size.left = math.max(0, math.floor((vim.o.columns - size.width - 2) / 2))
  return size
end

local function draw(layout, kind, size, rows, height)
  local lines, marks = {}, {}
  for i = 1, height do lines[i] = '' end
  local function put(row, left, right)
    local used, text = 0, ' '
    for _, part in ipairs(left) do used = used + fn.strdisplaywidth(part[1]) end
    local tail = 0
    for _, part in ipairs(right or {}) do tail = tail + fn.strdisplaywidth(part[1]) end
    local fill = size.width - 3 - used - tail
    local parts = vim.list_extend({}, left)
    if tail > 0 and fill >= 2 then
      table.insert(parts, { (' '):rep(fill) })
      vim.list_extend(parts, right)
    end
    for _, part in ipairs(parts) do
      if part[2] then table.insert(marks, { row, #text, #text + #part[1], part[2] }) end
      text = text .. part[1]
    end
    lines[row + 1] = text
  end

  put(0, { { ' ' .. SourceFirstClip(clean(layout.title), size.width - 4) .. ' ', 'TelescopePromptTitle' } },
    { { 'Esc', 'SfText' }, { ' cancel', 'SfNote' } })
  local foot = summary(layout, kind)
  local hints = rows > 0 and { { '↑ ↓', 'SfText' }, { ' move   ', 'SfNote' }, { 'Enter', 'SfText' }, { ' open', 'SfNote' } } or nil
  local note = rows > 0 and kind.note and foot .. ' · ' .. kind.note or foot
  if fn.strdisplaywidth(note) > size.width - 26 then note = foot end
  put(height - 1, { { ' ' .. SourceFirstClip(note, size.width - 3), 'SfNote' } }, hints)

  local bar = rows > 0 and size.code > 0 and head + rows + 1
  if bar then
    local entry = layout.picker:get_selection()
    local path = entry and (entry.filename or entry.value) or ''
    path = SourceFirstClip(clean(fn.fnamemodify(path, ':~:.')), size.width - 4, true)
    for _, row in ipairs({ bar, bar + size.code + 1 }) do
      lines[row + 1] = ' ' .. (' '):rep(size.width - 2)
      table.insert(marks, { row, 1, size.width - 1, 'TelescopePreviewNormal' })
    end
    lines[bar + 1] = '  ' .. path .. (' '):rep(size.width - 3 - fn.strdisplaywidth(path))
    marks[#marks - 1][3] = #lines[bar + 1]
    table.insert(marks, { bar, 2, 2 + #path, 'SfNote' })
  end

  api.nvim_buf_set_lines(layout.frame.bufnr, 0, -1, false, lines)
  api.nvim_buf_clear_namespace(layout.frame.bufnr, ns, 0, -1)
  for i, mark in ipairs(marks) do
    api.nvim_buf_set_extmark(layout.frame.bufnr, ns, mark[1], mark[2],
      { end_col = mark[3], hl_group = mark[4], priority = 100 + i })
  end
end

-- Set after every buffer Telescope puts in the preview, which resets these each time.
local function dress_preview(layout)
  local win = layout.preview and layout.preview.winid
  if not win or not api.nvim_win_is_valid(win) then return end
  local entry, wo = layout.picker:get_selection(), vim.wo[win]
  wo.winhl = 'Normal:TelescopePreviewNormal,CursorLine:SfLine,CursorLineNr:SfLine,TelescopePreviewLine:SfLine'
  wo.number, wo.relativenumber, wo.signcolumn, wo.foldcolumn = true, false, 'no', '0'
  wo.statuscolumn = [[%#SfNote#%{v:virtnum ? '      ' : printf('%4d  ', v:lnum)}]]
  wo.wrap, wo.list, wo.spell, wo.colorcolumn, wo.scrolloff = false, false, false, '', 0
  wo.cursorline = entry ~= nil and entry.lnum ~= nil
end

local function window(config, enter, winhl)
  local buf = api.nvim_create_buf(false, true)
  local win = api.nvim_open_win(buf, enter, config)
  vim.wo[win].winhl = winhl
  return { winid = win, bufnr = buf }
end

-- Resize in place. Rows are only given back once a search has finished, so typing does not flicker.
local function arrange(layout, kind)
  local size = measure(layout)
  local rows = math.min(size.most, count(layout.picker))
  if not layout.done then rows = math.max(rows, math.min(size.most, layout.rows or 0)) end
  layout.rows = rows
  local height = rows == 0 and head + 3 or head + rows + (size.code > 0 and size.code + 5 or 2)
  local function at(row, col, width, tall, extra)
    return vim.tbl_extend('force', { relative = 'editor', row = size.top + row, col = size.left + col,
      width = width, height = tall, zindex = 51 }, extra or {})
  end
  local places = {
    frame = at(0, 0, size.width, height, { zindex = 50, border = 'single', focusable = false, style = 'minimal' }),
    results = at(head + 1, 1, size.width, math.max(1, rows), { style = 'minimal', hide = rows == 0 }),
    preview = size.code > 0 and at(head + rows + 3, 2, size.width - 2, size.code, { hide = rows == 0 }) or nil,
    prompt = at(3, 3, size.width - 4, 1, { style = 'minimal' }),
  }

  if layout.preview and not places.preview then
    utils.win_delete('preview_win', layout.preview.winid, true)
    layout.preview = nil
  end
  -- An earlier / search is not a match here. An empty group would fall back to the real one.
  api.nvim_set_hl(0, 'SfPickerPlain', { sp = 0 })
  local quiet = ',Search:SfPickerPlain,CurSearch:SfPickerPlain,IncSearch:SfPickerPlain'
  local normal = { frame = 'NormalFloat:TelescopeNormal,FloatBorder:TelescopeBorder' .. quiet,
    results = 'NormalFloat:TelescopeResultsNormal' .. quiet .. (kind.grep and ',TelescopeSelection:SfDrawerLine' or ''),
    preview = 'NormalFloat:TelescopePreviewNormal', prompt = 'NormalFloat:TelescopePromptNormal' }
  for _, name in ipairs({ 'frame', 'results', 'preview', 'prompt' }) do -- the prompt last: it takes focus
    local open = layout[name]
    if places[name] and open then
      if api.nvim_win_is_valid(open.winid) then api.nvim_win_set_config(open.winid, places[name]) end
    elseif places[name] then
      local made = window(places[name], name == 'prompt', normal[name])
      if name == 'prompt' then
        -- Refining a search renames it.
        made.border = { change_title = function(_, title)
          layout.title = title
          arrange(layout, kind)
        end }
      end
      layout[name] = Layout.Window(made)
      if name == 'preview' then
        local previewer = layout.picker.previewer
        if previewer.state and previewer.state.winid then previewer.state.winid = made.winid end
        dress_preview(layout)
      end
    end
  end
  draw(layout, kind, size, rows, height)
end

local function create_layout(kind)
  return function(picker)
    local group
    return Layout({
      picker = picker,
      title = picker.prompt_title or 'Search',
      done = false,
      mount = function(self)
        arrange(self, kind)
        group = api.nvim_create_augroup('SourceFirstPicker' .. self.prompt.bufnr, { clear = true })
        api.nvim_create_autocmd('User', {
          group = group, pattern = { 'TelescopePreviewerLoaded', 'TelescopeResumePost' },
          callback = function(event)
            if picker.closed or not api.nvim_win_is_valid(self.prompt.winid) then return end
            if event.match == 'TelescopeResumePost' then self.done = true end
            arrange(self, kind)
            dress_preview(self)
          end,
        })
      end,
      update = function(self) arrange(self, kind) end,
      unmount = function(self)
        pcall(api.nvim_del_augroup_by_id, group)
        utils.win_delete('results_win', self.results.winid, true, true)
        if self.preview then utils.win_delete('preview_win', self.preview.winid, true, true) end
        utils.win_delete('frame_win', self.frame.winid, true, true)
        -- A prompt buffer must leave its window before it can be deleted.
        if api.nvim_win_is_valid(self.prompt.winid) then api.nvim_win_close(self.prompt.winid, true) end
        vim.schedule(function() utils.buf_delete(self.prompt.bufnr) end)
      end,
    })
  end
end

-- Telescope options for one picker, so keys and :Telescope commands get the same view.
local function search(kind, display, extra)
  return vim.tbl_extend('force', {
    selection_caret = caret, entry_prefix = indent, multi_icon = '+ ',
    create_layout = create_layout(kind),
    entry_index = { display = function(_, opts) return display(opts), true end },
    -- Telescope asks for its counter whenever results change; the count goes in the frame instead.
    get_status_text = function(picker, status)
      local layout = picker.layout
      if not layout then return '' end
      if status then layout.done = status.completed == true end
      if not layout.queued then
        layout.queued = true
        vim.schedule(function() -- typing asks from a callback that may not change windows
          layout.queued = false
          if not picker.closed and api.nvim_win_is_valid(layout.prompt.winid) then arrange(layout, kind) end
        end)
      end
      return ''
    end,
  }, extra or {})
end

return {
  find_files = search({ one = 'file', many = 'files' }, show_file),
  -- ripgrep has matched already: scattered fuzzy letters would point at the wrong text.
  live_grep = search({ one = 'match', many = 'matches', grep = true, live = true }, show_match,
    { sf_live = true, sorter = require('telescope.sorters').empty() }),
  grep_string = search({ one = 'match', many = 'matches', grep = true, note = 'Ctrl-O comes back' }, show_match),
}
