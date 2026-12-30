-- Changes, patches, agents and checks in the drawer. Never touch the user's
-- quickfix/location lists.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local changes = dofile(here .. '/changes.lua')
local api, fn = vim.api, vim.fn
local drawer = dofile(here .. '/drawer.lua')
local preview = dofile(here .. '/preview.lua')
local checks
local labels = { all = 'HEAD → disk', staged = 'HEAD → index', work = 'Index → disk', draft = 'Disk → draft' }
-- Keep tabs: a patch is read, and shared, as the file's own text.
local function visible(line) return (line:gsub('[^\t]+', fn.strtrans)) end
local function warn(msg) vim.notify(msg, vim.log.levels.WARN) end

local alive, close, paint = drawer.alive, drawer.close, drawer.paint

-- The scope you chose, and where you were in the list.
local scope, left = nil, {}

local function selected(d)
  return d.all and d.all.rows[api.nvim_win_get_cursor(d.win)[1]]
end

local letters = { A = 'SfNew', M = 'SfChanged', D = 'SfGone', R = 'SfPath', ['!'] = 'SfAsk' }

local function clock(at)
  local day = os.date('%Y-%m-%d', at)
  return os.date(day == os.date('%Y-%m-%d') and '%H:%M' or '%d %b %H:%M', at)
end

local function plural(n, word) return n .. ' ' .. word .. (n == 1 and '' or 's') end

-- The one line under the list: what it does not show.
local function notes(d)
  if d.stale then return drawer.note(d, { { 'Files changed since this list was made · r refresh', 'SfAsk' } }) end
  local row, words = selected(d), {}
  if row and changes.drafts[row.path] then table.insert(words, 'This file has unsaved edits, which are not compared. b shows them') end
  local out = d.all.left
  if out.many then table.insert(words, 'Without untracked files: there are more than 5000') end
  if out.large > 0 then table.insert(words, 'Without ' .. plural(out.large, 'untracked file') .. ' over 2 MB') end
  if out.nested > 0 then table.insert(words, 'Without ' .. (out.nested == 1 and 'a nested repository' or out.nested .. ' nested repositories')) end
  drawer.note(d, #words > 0 and { { table.concat(words, ' · '), row and changes.drafts[row.path] and 'SfAsk' or 'SfNote' } } or nil)
end

-- Show the change of the current row above the list.
local function follow(d)
  if not alive(d) or d.view ~= 'list' or not d.all then return end
  local at = api.nvim_win_get_cursor(d.win)[1]
  local row = d.all.rows[at]
  if row then left = { path = row.path, line = row.line } end
  notes(d)
  if api.nvim_get_current_win() == d.win then preview.show(drawer.above(d), changes.root, d.all, at) end
end

-- The row of a file at or after a line, or its last one.
local function find(rows, path, line)
  local found
  for i, row in ipairs(rows) do
    if row.path == path then
      found = i
      if not line or row.line and row.line + math.max(1, row.hunk[4]) > line then break end
    end
  end
  return found
end

local function draw(d, at)
  local all, rows, lines, spans, states = d.all, {}, {}, {}, {}
  local more, less = 0, 0
  for _, row in ipairs(all.rows) do
    more = math.max(more, row.hunk and row.added > 0 and #tostring(row.added) or 0)
    less = math.max(less, row.hunk and row.removed > 0 and #tostring(row.removed) or 0)
  end
  local room = math.max(5, api.nvim_win_get_width(d.win) - more - less - 14)
  for i, row in ipairs(all.rows) do
    local name = (row.file.old and row.file.old .. ' → ' or '') .. row.path .. (row.line and ':' .. row.line or '')
    local detail = row.symbol or row.text or ''
    if row.file.staged_only then detail = 'staged only · ' .. detail end
    rows[i] = { fn.strtrans(name), fn.strtrans(fn.strcharpart(detail, 0, room)), '' }
  end
  lines, spans = drawer.columns(rows)
  for i, row in ipairs(all.rows) do
    -- The status letter goes before the path that columns() has placed.
    local name = spans[i]
    lines[i] = ' ' .. row.status .. ' ' .. lines[i]
    name[2], name[3] = name[2] + 3, name[3] + 3
    if i > 1 and all.rows[i - 1].path == row.path then name[4] = 'SfNote' end
    if fn.strdisplaywidth(lines[i]) > room then
      local count = room - 1
      while fn.strdisplaywidth(fn.strcharpart(lines[i], 0, count)) >= room do count = count - 1 end
      lines[i] = fn.strcharpart(lines[i], 0, count) .. '…'
      name[3] = math.min(name[3], #lines[i])
    end
    table.insert(spans, { i, 1, 2, letters[row.status] })
    table.insert(spans, { i, name[3], #lines[i], row.symbol and 'SfText' or 'SfNote' })
    -- Two columns of numbers; one that would stay empty takes no room.
    local function count(sign, n, wide)
      local text = (n or 0) > 0 and sign .. n or ''
      return wide == 0 and '' or (' '):rep(wide + 2 - fn.strdisplaywidth(text)) .. text
    end
    states[i] = { { changes.drafts[row.path] and '  ●' or '   ', 'SfAsk' }, { count('+', row.added, more), 'SfNew' }, { count('−', row.removed, less), 'SfGone' }, { ' ' } }
  end
  local asked = all.scope == 'asked'
  local since = all.at and 'your message at ' .. clock(all.at)
  if #lines == 0 then
    lines[1] = asked and ' No changes since ' .. since .. '. S shows uncommitted work.'
      or ' Nothing uncommitted.' .. (since and ' S shows what changed since your message.' or '')
  end
  drawer.counts.changes = #all.rows
  local name, files = { asked and 'Since ' .. since or 'Uncommitted', 'SfAgent' }, { ' · ' .. plural(#all.files, 'file'), 'SfNote' }
  local sums = { { '  +' .. all.added, 'SfNew' }, { ' −' .. all.removed, 'SfGone' } }
  if all.removed == 0 then sums[2] = nil end
  if all.added == 0 then table.remove(sums, 1) end
  local brief = { asked and 'Since ' .. clock(all.at) or 'Uncommitted', 'SfAgent' }
  local about = #all.rows == 0 and { { name }, { brief } } or { { name, files, unpack(sums) }, { name, unpack(sums) }, { brief, unpack(sums) }, { brief } }
  paint(d, lines, nil, {
    line = at, spans = spans, states = states, room = 1, about = about,
    hints = (#rows > 0 and 'j/k next change · Enter open · ' or '') .. (asked and 'S uncommitted · ' or since and 'S since your message · ' or '')
      .. (#rows > 0 and 'Ctrl-D/U scroll · Space pa to Pi · ' or 'r refresh · ') .. 'Tab next',
  })
  follow(d)
end

-- Compare now. at is where to start: { path, line }, in the order to try them.
local function list(d, at)
  if not alive(d) then return end
  d.revision = d.revision + 1
  local revision = d.revision
  changes.refresh()
  changes.compare(scope, function(all)
    if not alive(d) or d.view ~= 'list' or d.revision ~= revision then return end
    d.stale, d.seen = false, nil
    if not all then
      d.all = nil
      preview.hide()
      return paint(d, { ' ' .. (changes.error or 'No Git checkout to compare here.') }, nil, { hints = 'r refresh · Tab next' })
    end
    d.all, d.seen = all, changes.seen(all)
    local start
    for _, place in ipairs(at) do
      local line, before = place.line, place.file and place.file.after
      -- The current buffer or a previous snapshot can be ahead of disk, or behind it.
      if line and (before or place.buf and api.nvim_buf_is_loaded(place.buf)) then
        for _, f in ipairs(all.files) do
          if f.path == place.path and f.after and f.status ~= 'D' then
            before = before or api.nvim_buf_get_lines(place.buf, 0, -1, false)
            line = SourceFirstFollow.locate(SourceFirstFollow.hunks(before, f.after), line)
            break
          end
        end
      end
      start = place.path and find(all.rows, place.path, line)
      if start then break end
    end
    draw(d, start or 1)
  end)
end

-- From the current change, or the row that a new list puts in its place.
local function relist(d) list(d, { selected(d) or left }) end

local function patch(d, row, mode)
  if not row or not alive(d) then return end
  if mode == 'all' and row.file and row.file.staged_only then mode = 'staged' end
  d.view, d.row, d.mode = 'patch', row, mode
  preview.hide()
  d.revision = d.revision + 1
  local revision = d.revision
  local title = labels[mode] .. ' · snapshot'
  local look = {
    tall = true, nested = d.from_list, hints = ']h hunks · Space pa to Pi · Enter source · v/s/w/b compare',
  }
  paint(d, { 'Reading patch…' }, nil, look)
  local function render(text, clipped)
    if not alive(d) or d.view ~= 'patch' or d.revision ~= revision then return end
    local lines, hl = { fn.strtrans(row.path) }, { 'SfReviewHead' }
    if mode ~= 'draft' and changes.drafts[row.path] then
      table.insert(lines, 'Unsaved draft excluded · b compares disk to memory')
      hl[#lines] = 'SfReviewWarn'
    end
    local body = false -- the --- and +++ file names above the first hunk are not changes
    for line in text:gmatch('[^\n]+') do
      if #lines > 6000 then clipped = true; break end
      local head = line:match('^@@')
      body = body or head ~= nil
      local group = head and 'SfReviewHead' or body and (line:match('^%+') and 'SfReviewAdd'
        or line:match('^%-') and 'SfReviewDel') or nil
      if #line > 8192 then line = line:sub(1, 8192); clipped = true end
      table.insert(lines, visible(line))
      hl[#lines] = group
    end
    d.clipped = clipped
    if clipped then title = title .. ' · TRUNCATED' end
    lines[1] = lines[1] .. '  ·  ' .. title
    paint(d, lines, hl, look)
  end
  changes.refresh(function()
    if not alive(d) or d.view ~= 'patch' or d.revision ~= revision then return end
    local fresh = { path = row.path, xy = '  ' }
    -- A staged deletion and an untracked replacement can share one path.
    for _, entry in ipairs(changes.rows) do
      if entry.path == row.path then
        fresh = entry
        if entry.xy == row.xy then break end
      end
    end
    if fresh.xy == '??' and (mode == 'work' or mode == 'all') then title = 'Untracked · disk snapshot' end
    if mode ~= 'draft' and not changes.ready then render(changes.error or 'Not a Git checkout.'); return end
    changes.patch(fresh, mode, render)
  end)
end

local function open_file(d)
  local change = d.view == 'list' and selected(d)
  local row = change or d.row
  if not row then return end
  local path = changes.root .. '/' .. row.path
  local buf = changes.drafts[row.path]
  local real = vim.uv.fs_realpath(path)
  if not buf and (not real or not vim.startswith(real, changes.root .. '/') or fn.getftype(real) ~= 'file') then
    warn(row.status == 'D' and 'This file is gone. Its old text is above.' or 'Not a file in this checkout. Use v to inspect the patch.'); return
  end
  local target = change and change.line
  if d.view == 'patch' and d.mode ~= 'staged' and not (buf and d.mode ~= 'draft') then
    local cursor = api.nvim_win_get_cursor(d.win)[1]
    for i, line in ipairs(api.nvim_buf_get_lines(d.buf, 0, cursor, false)) do
      local start = line:match('^@@ .- %+(%d+)')
      if start then target = tonumber(start)
      elseif target and i < cursor and not line:match('^[-\\]') then target = target + 1 end
    end
  end
  local win = drawer.target(d)
  close(d)
  api.nvim_set_current_win(win)
  local dest = buf or fn.bufadd(path)
  if dest < 1 then warn('Unable to open file.'); return end
  vim.cmd("normal! m'")
  vim.bo[dest].buflisted = true
  if dest ~= api.nvim_get_current_buf() then api.nvim_set_current_buf(dest) end
  if not target then return end
  changes.check_disk(dest)
  -- The file can have moved on since the list was made, on disk or in your draft.
  local after = change and change.status ~= 'D' and change.file.after
  if after then target = SourceFirstFollow.locate(SourceFirstFollow.hunks(after, api.nvim_buf_get_lines(dest, 0, -1, false)), target) end
  local n = math.max(1, math.min(target, api.nvim_buf_line_count(dest)))
  api.nvim_win_set_cursor(0, { n, 0 })
  vim.cmd('normal! ^zv')
  fn.winrestview({ topline = math.max(1, n - math.floor(fn.winheight(0) / 4)) })
end

-- Stage one change from the list, with a few lines around it that other changes left alone.
local function share_change(row)
  local h, f = row.hunk, row.file
  if not h then warn('No changed lines here to share. Space pb shares the path.'); return end
  local from, to = h[2] == 0 and h[1] + 1 or h[1], h[4] == 0 and h[3] + 1 or h[3]
  local over, under = math.min(3, from - 1), math.min(3, #f.before - from - h[2] + 1)
  for i, other in ipairs(f.hunks) do
    if other == h then
      local last, next = f.hunks[i - 1], f.hunks[i + 1]
      if last then over = math.min(over, from - (last[2] == 0 and last[1] + 1 or last[1] + last[2])) end
      if next then under = math.min(under, (next[2] == 0 and next[1] + 1 or next[1]) - from - h[2]) end
    end
  end
  local lines = { '' }
  local function put(sign, side, first, count)
    for i = first, first + count - 1 do table.insert(lines, sign .. visible(side[i])) end
  end
  put(' ', f.before, from - over, over)
  put('-', f.before, from, h[2])
  put('+', f.after, to, h[4])
  put(' ', f.before, from + h[2], under)
  local function range(first, count) return (count == 0 and first - 1 or first) .. ',' .. count end
  lines[1] = '@@ -' .. range(from - over, h[2] + over + under) .. ' +' .. range(to - over, h[4] + over + under) .. ' @@'
  return {
    kind = 'patch', path = changes.root .. '/' .. row.path, clipped = false, modified = false,
    first = row.line, last = row.line + math.max(1, h[4]) - 1, text = table.concat(lines, '\n'),
  }
end

-- Stage part of the patch exactly as shown: the hunk under the cursor, a Visual
-- selection of lines, or from the heading, the whole patch.
local function share_patch(d, visual)
  if d.view == 'list' then
    local row = selected(d)
    local request = row and share_change(row)
    if request then request.side = row.file.staged_only and 'staged' or d.all.scope; SourceFirstPi.send(request) end
    return
  end
  local lines = api.nvim_buf_get_lines(d.buf, 0, -1, false)
  local from, to = fn.line('.'), fn.line('.')
  if visual then
    from, to = math.min(from, fn.line('v')), math.max(to, fn.line('v'))
  else
    while from > 1 and not lines[from]:match('^@@') do from = from - 1 end
    if from == 1 and not lines[1]:match('^@@') then
      while from < #lines and not lines[from]:match('^@@') do from = from + 1 end
      to = #lines
    else
      while to < #lines and not lines[to + 1]:match('^@@') do to = to + 1 end
    end
  end
  -- Number the lines on the right-hand side. A removal takes the line after it.
  local at, first, last
  for i = 1, to do
    local start = lines[i]:match('^@@ .- %+(%d+)')
    if start then at = tonumber(start)
    elseif at and not lines[i]:match('^\\') then
      local removed = lines[i]:match('^%-')
      if i >= from then first, last = first or at, removed and last or at end
      if not removed then at = at + 1 end
    end
  end
  if not first then warn('No changed lines here to share.'); return end
  SourceFirstPi.send({
    kind = 'patch', path = changes.root .. '/' .. d.row.path, side = d.mode, clipped = d.clipped and to == #lines or false,
    modified = false, first = math.max(1, first), last = math.max(1, last),
    text = table.concat(lines, '\n', from, to),
  })
end

local function share_path(d)
  local row = d.view == 'list' and selected(d) or d.row
  if not row then return end
  SourceFirstPi.send({
    kind = 'path', path = changes.root .. '/' .. row.path, modified = changes.drafts[row.path] ~= nil,
  })
end

-- The lead answers with four lines about itself, then a blank line, a title and
-- indented details for each child.
local ages = { active = 'SfAgent', complete = 'SfNew', failed = 'SfGone', rejected = 'SfGone' }
local function children(lines)
  local rows, notes = {}, {}
  for i = 5, #lines do
    local line = tostring(lines[i])
    if line ~= '' and line:sub(1, 2) ~= '  ' then
      local name, number = line:match('^(.*)( · #%d+)$')
      local who, state = (name or line):match('^(.*) · (%a+)$')
      table.insert(rows, { fn.strtrans((who or line) .. (number or '')), '', state or '', ages[state] or 'SfAsk' })
      notes[#rows] = {}
    elseif #rows > 0 and line ~= '' then
      local text = fn.strtrans(vim.trim(line))
      local row = rows[#rows]
      if row[2] == '' or text:match('^Goal: ') then row[2] = text:gsub('^Goal: ', '') end
      table.insert(notes[#rows], { text })
    end
  end
  return rows, notes
end

local function inspect(d)
  d.revision = d.revision + 1
  local revision = d.revision
  local look = { hints = 'read only · r refresh · F7 in Pi for live details · Tab next', wrap = true }
  paint(d, { ' Reading the paired lead…' }, nil, look)
  local request = { kind = 'inspect', pid = fn.getpid(), parent = vim.uv.os_getppid() }
  vim.system({ 'python3', '-B', here .. '/../context.py' }, {
    stdin = vim.json.encode(request), text = true, timeout = 5500,
  }, vim.schedule_wrap(function(result)
    if not alive(d) or d.revision ~= revision then return end
    local ok, lines = pcall(vim.json.decode, result.stdout or '')
    if result.code ~= 0 or not ok or type(lines) ~= 'table' or #lines == 0 then
      local message = vim.trim(result.stderr or '')
      drawer.counts.agents = '?'
      return paint(d, { ' ' .. (message ~= '' and fn.strtrans(message) or 'No response from the paired lead.') }, nil, look)
    end
    local summary = fn.strtrans(tostring(lines[4] or ''))
    drawer.counts.agents = summary:match('^(%d+) active') or '?'
    local state, id = tostring(lines[1]):match('^Agents · (.-) · lead (.+)$')
    local lead = { fn.strtrans('Lead ' .. (id or '?') .. ' · ' .. (state or 'unknown') .. ' · ' .. tostring(lines[3] or '')) }
    local rows, notes = children(lines)
    if #rows == 0 then
      look.note = { lead }
      return paint(d, { ' ' .. (summary:match('^0 active') and 'No agents are running for this conversation.' or summary) }, nil, look)
    end
    for _, note in ipairs(notes) do table.insert(note, { summary .. ' · ' .. lead[1] }) end
    look.wrap, look.notes = false, notes
    local text
    text, look.spans, look.states = drawer.columns(rows)
    paint(d, text, nil, look)
  end))
end

local function show_changes(path, mode, at)
  local d = drawer.open('changes', 'list')
  d.from_list = not mode
  drawer.changes = d
  local function back()
    if d.view == 'patch' and d.from_list then
      local row = d.row
      d.view, d.revision, d.row = 'list', d.revision + 1, nil
      if d.all then draw(d, find(d.all.rows, row.path, row.line) or 1) else relist(d) end
    else close(d) end
  end
  drawer.bind(d, 'q', back, 'Back')
  drawer.bind(d, '<Esc>', back, 'Back')
  drawer.bind(d, 'r', function()
    if d.view == 'patch' then patch(d, d.row, d.mode) else relist(d) end
  end, 'Refresh')
  drawer.bind(d, 'S', function()
    if d.view ~= 'list' or not d.all then return end
    if d.all.scope == 'all' and not d.all.at then return warn('There is no snapshot of your last message here.') end
    scope = d.all.scope == 'all' and 'asked' or 'all'
    relist(d)
  end, 'Since your message, or uncommitted')
  drawer.bind(d, '<CR>', function() open_file(d) end, 'Open')
  drawer.bind(d, '<leader>pa', function() share_patch(d) end, 'Pi: stage this change')
  drawer.bind(d, '<leader>pa', function() share_patch(d, true) end, 'Pi: stage these patch lines', 'x')
  drawer.bind(d, '<leader>pb', function() share_path(d) end, 'Pi: stage file path')
  for key, choice in pairs({ v = 'all', w = 'work', s = 'staged', b = 'draft' }) do
    drawer.bind(d, key, function()
      local row = d.view == 'list' and selected(d) or d.row
      if row then patch(d, row, choice) end
    end, 'Compare ' .. labels[choice])
  end
  for key, step in pairs({ [']h'] = 1, ['[h'] = -1, j = 1, k = -1 }) do
    drawer.bind(d, key, function()
      if d.view == 'patch' and #key == 2 then return fn.search('^@@', step > 0 and 'w' or 'bw') end
      local line = api.nvim_win_get_cursor(d.win)[1] + step * vim.v.count1
      api.nvim_win_set_cursor(d.win, { math.max(1, math.min(line, api.nvim_buf_line_count(d.buf))), 0 })
      follow(d)
    end, step > 0 and 'Next change' or 'Previous change')
  end
  -- The keys stay in the list; these move the text above it.
  for _, key in ipairs({ '<C-d>', '<C-u>', '<C-f>', '<C-b>', '<C-e>', '<C-y>' }) do
    drawer.bind(d, key, function()
      if d.view == 'list' then preview.scroll(key) else vim.cmd('normal! ' .. api.nvim_replace_termcodes(key, true, false, true)) end
    end, 'Scroll')
  end
  for key, by in pairs({ ['<ScrollWheelDown>'] = '3<C-e>', ['<ScrollWheelUp>'] = '3<C-y>' }) do
    drawer.bind(d, key, function()
      local over = d.view == 'patch' or fn.getmousepos().winid == d.win
      if over then vim.cmd('normal! ' .. api.nvim_replace_termcodes(by, true, false, true)) else preview.scroll(by) end
    end, 'Scroll')
  end
  api.nvim_create_autocmd('CursorMoved', { buffer = d.buf, callback = function() follow(d) end })
  -- However the list goes away, so does what it covers.
  api.nvim_create_autocmd('BufWinLeave', { buffer = d.buf, callback = function()
    preview.hide()
    if drawer.changes == d then drawer.changes = nil end
  end })
  if mode then patch(d, { path = path }, mode); return end
  paint(d, { ' Comparing…' }, nil, { room = 1, hints = 'Tab next' })
  list(d, at)
end

-- In the source it is your own file again. Back in the list, the change returns.
local group = api.nvim_create_augroup('SourceFirstPreview', { clear = true })
api.nvim_create_autocmd('TabLeave', { group = group, callback = function()
  if not alive(drawer.changes) then return end
  preview.hide()
  close(drawer.changes)
  drawer.changes = nil
end })
api.nvim_create_autocmd({ 'WinEnter', 'WinResized' }, {
  group = group,
  callback = function()
    local d, win = drawer.changes, api.nvim_get_current_win()
    if not alive(d) or api.nvim_win_get_config(win).relative ~= '' then return end
    if win == d.win then follow(d) else preview.hide() end
  end,
})

changes.on_update = function()
  local d = drawer.changes
  if not alive(d) or d.view ~= 'list' or not d.seen or d.stale then return end
  d.stale = changes.moved(d.seen)
  notes(d)
end

local function review(mode)
  local path = changes.relative(0)
  if mode and not path then warn('Open a source file first, or Space gd for all changes.'); return end
  show_changes(path, mode, { { path = path, line = fn.line('.'), buf = api.nvim_get_current_buf() }, left })
end

checks = dofile(here .. '/checks.lua')(changes, drawer.columns, function(d, state, lines, hl, spans, line, states)
  drawer.counts.checks = state
  if line == 'keep' and alive(d) then line = api.nvim_win_get_cursor(d.win)[1] end
  paint(d, lines, hl, {
    hints = 'Enter open · R run again · c command · r compare · Tab next', tall = #lines > 6, spans = spans, line = line, states = states,
  })
end)
dofile(here .. '/references.lua')(drawer, changes.root)
-- Coming back to a tab shows the change you were on, not a stale patch.
drawer.views.changes = function() show_changes(nil, nil, { left }) end
drawer.views.agents = function()
  local d = drawer.open('agents', 'agents')
  drawer.bind(d, 'r', function() inspect(d) end, 'Refresh')
  inspect(d)
end
drawer.views.checks = function()
  local d = drawer.open('checks', 'checks')
  d.alive = function() return alive(d) end
  d.leave = function() drawer.leave(d) end
  drawer.bind(d, 'r', function() checks.show(d) end, 'Compare snapshot')
  drawer.bind(d, 'R', checks.again, 'Run this command again')
  drawer.bind(d, 'c', checks.compose, 'Type a command to run')
  drawer.bind(d, '<CR>', function() checks.open(d) end, 'Open test or location')
  checks.show(d)
end
vim.keymap.set('n', '<leader>pt', function() drawer.show('agents') end, { desc = 'Pi: agents of the paired conversation' })
_G.SourceFirstReview = function() review() end
-- Called by the paired Pi through this editor's own socket: Space gd works there too.
function _G.SourceFirstShow(pair)
  if pair ~= vim.env.SOURCE_FIRST_PAIR then return 'not the paired editor' end
  if fn.getcmdtype() ~= '' then return 'finish the command line in Neovim first' end
  vim.cmd.stopinsert()
  review()
  return 'ok'
end
vim.keymap.set('n', '<leader>gd', _G.SourceFirstReview, { desc = 'See what changed' })
vim.keymap.set('n', '<leader>gv', function() review('all') end, { desc = 'Patch of this file since HEAD' })
vim.keymap.set('n', '<leader>gu', function() review('draft') end, { desc = 'Your unsaved edits in this file' })
vim.keymap.set('n', '<leader>gt', function() drawer.show('checks') end, { desc = 'Last local check' })
