-- Changes, patches, agents and checks in the drawer. Never touch the user's
-- quickfix/location lists.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local changes = dofile(here .. '/changes.lua')
local api, fn = vim.api, vim.fn
local drawer = dofile(here .. '/drawer.lua')
local checks
local labels = { all = 'HEAD → disk', staged = 'HEAD → index', work = 'Index → disk', draft = 'Disk → draft' }
-- Keep tabs: a patch is read, and shared, as the file's own text.
local function visible(line) return (line:gsub('[^\t]+', fn.strtrans)) end
local function warn(msg) vim.notify(msg, vim.log.levels.WARN) end

local alive, close, paint = drawer.alive, drawer.close, drawer.paint

local function selected(d)
  return d.rows and d.rows[api.nvim_win_get_cursor(d.win)[1]]
end

-- One word for what happened to the file, and where the change is so far.
local function describe(row)
  local x, y = row.xy:sub(1, 1), row.xy:sub(2, 2)
  local buf = changes.drafts[row.path]
  local where = row.xy == '??' and 'untracked' or row.xy == '  ' and '' or y == ' ' and 'staged' or x == ' ' and 'not staged' or 'partly staged'
  if buf and vim.b[buf].sf_conflict == 1 then return where, 'disk changed', 'SfAsk' end
  if row.xy:find('U') or row.xy == 'AA' or row.xy == 'DD' then return 'unmerged', 'conflict', 'SfAsk' end
  if buf then return where, 'unsaved', 'SfAsk' end
  if row.xy:find('D') then return where, 'deleted', 'SfGone' end
  if row.xy:find('[?A]') then return where, 'new', 'SfNew' end
  if row.old then return where, row.xy:find('C') and 'copied' or 'renamed', 'SfPath' end
  return where, 'modified', 'SfChanged'
end

local function list(d)
  if not alive(d) then return end
  local prev = selected(d) or d.row
  local path = prev and prev.path or d.path
  local rows, notes, pos, exact = {}, {}, 1, nil
  d.rows = changes.entries()
  for i, row in ipairs(d.rows) do
    if row.path == path then
      pos = i
      if prev and prev.xy == row.xy then exact = i end
    end
    local where, state, group = describe(row)
    rows[i] = { fn.strtrans(row.old and row.old .. ' → ' .. row.path or row.path), where, state, group }
    if state == 'disk changed' then notes[i] = { { 'The file changed under your draft. b compares the two.', 'SfAsk' } }
    elseif state == 'conflict' then notes[i] = { { 'Git needs you to resolve this file.', 'SfAsk' } } end
  end
  local lines, spans, states = drawer.columns(rows)
  if #lines == 0 then
    lines[1] = ' ' .. (changes.error or (changes.ready and 'No changes in this checkout.' or 'No Git status available.'))
  end
  drawer.counts.changes = #d.rows
  paint(d, lines, nil, {
    line = exact or pos, spans = spans, states = states, notes = notes,
    note = #rows > 0 and { { 'Enter opens the file. v shows its patch.' } } or nil,
    hints = 'Enter open · v patch · s staged · w disk · b draft · Tab next',
  })
end

local function patch(d, row, mode)
  if not row or not alive(d) then return end
  d.view, d.path, d.row, d.mode = 'patch', row.path, row, mode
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
  local row = d.view == 'list' and selected(d) or d.row
  if not row then return end
  local path = changes.root .. '/' .. row.path
  local buf = changes.drafts[row.path]
  local real = vim.uv.fs_realpath(path)
  if not buf and (not real or not vim.startswith(real, changes.root .. '/') or fn.getftype(real) ~= 'file') then
    warn('Not a file in this checkout. Use v to inspect the patch.'); return
  end
  local target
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
  vim.bo[dest].buflisted = true
  if dest ~= api.nvim_get_current_buf() then api.nvim_set_current_buf(dest) end
  if target then
    local n = math.max(1, math.min(target, api.nvim_buf_line_count(dest)))
    api.nvim_win_set_cursor(0, { n, 0 })
  end
end

-- Stage part of the patch exactly as shown: the hunk under the cursor, a Visual
-- selection of lines, or from the heading, the whole patch.
local function share_patch(d, visual)
  if d.view ~= 'patch' then warn('Open the patch with v first, or use Space pb for the path.'); return end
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

local function show_changes(path, mode)
  local d = drawer.open('changes', 'list')
  d.path, d.from_list = path, not mode
  local function back()
    if d.view == 'patch' and d.from_list then
      d.view, d.rows = 'list', nil
      list(d)
      d.row = nil
    else close(d) end
  end
  drawer.bind(d, 'q', back, 'Back')
  drawer.bind(d, '<Esc>', back, 'Back')
  drawer.bind(d, 'r', function()
    if d.view == 'patch' then patch(d, d.row, d.mode) else changes.refresh() end
  end, 'Refresh')
  drawer.bind(d, '<CR>', function() open_file(d) end, 'Open')
  drawer.bind(d, '<leader>pa', function() share_patch(d) end, 'Pi: stage this hunk')
  drawer.bind(d, '<leader>pa', function() share_patch(d, true) end, 'Pi: stage these patch lines', 'x')
  drawer.bind(d, '<leader>pb', function() share_path(d) end, 'Pi: stage file path')
  for key, choice in pairs({ v = 'all', w = 'work', s = 'staged', b = 'draft' }) do
    drawer.bind(d, key, function()
      local row = d.view == 'list' and selected(d) or d.row
      if row then patch(d, row, choice) end
    end, 'Compare ' .. labels[choice])
  end
  for key, flags in pairs({ [']h'] = 'w', ['[h'] = 'bw' }) do
    drawer.bind(d, key, function() if d.view == 'patch' then fn.search('^@@', flags) end end, 'Hunk')
  end
  if mode then
    patch(d, { path = path }, mode)
  else
    list(d)
    changes.refresh()
  end
  drawer.changes = d
end

changes.on_update = function()
  local d = drawer.changes
  if alive(d) and d.view == 'list' then list(d) end
end

local function review(mode)
  local path = changes.relative(0)
  if mode and not path then warn('Open a source file first, or Space gd for all changes.'); return end
  show_changes(path, mode)
end

checks = dofile(here .. '/checks.lua')(changes, drawer.columns, function(d, state, lines, hl, spans, line, states)
  drawer.counts.checks = state
  if line == 'keep' and alive(d) then line = api.nvim_win_get_cursor(d.win)[1] end
  paint(d, lines, hl, {
    hints = 'Enter open · R run again · c command · r compare · Tab next', tall = #lines > 6, spans = spans, line = line, states = states,
  })
end)
dofile(here .. '/references.lua')(drawer, changes.root)
-- Coming back to a tab shows the file you were on, not a stale patch.
drawer.views.changes = function() show_changes(drawer.changes and drawer.changes.path) end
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
vim.keymap.set('n', '<leader>pt', function() drawer.show('agents') end, { desc = 'Inspect paired lead and children' })
_G.SourceFirstReview = function() review() end
-- Called by the paired Pi through this editor's own socket: Space gd works there too.
function _G.SourceFirstShow(pair, pane)
  if pair ~= vim.env.SOURCE_FIRST_PAIR then return 'not the paired editor' end
  if fn.getcmdtype() ~= '' then return 'finish the command line in Neovim first' end
  vim.cmd.stopinsert()
  review()
  return 'ok'
end
vim.keymap.set('n', '<leader>gd', _G.SourceFirstReview, { desc = 'Changes in this checkout' })
vim.keymap.set('n', '<leader>gv', function() review('all') end, { desc = 'Current patch against HEAD' })
vim.keymap.set('n', '<leader>gu', function() review('draft') end, { desc = 'Compare disk and unsaved draft' })
vim.keymap.set('n', '<leader>gt', function() drawer.show('checks') end, { desc = 'Last local check' })
