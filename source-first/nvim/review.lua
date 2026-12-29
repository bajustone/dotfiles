-- One ephemeral review surface. Never replace the user's quickfix/location lists.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local changes = dofile(here .. '/changes.lua')
local api, fn = vim.api, vim.fn
local ns = api.nvim_create_namespace('SourceFirstReview')
local drawer, checks
local labels = { all = 'HEAD → disk', staged = 'HEAD → index', work = 'Index → disk', draft = 'Disk → draft' }
-- Keep tabs: a patch is read, and shared, as the file's own text.
local function visible(line) return (line:gsub('[^\t]+', fn.strtrans)) end
local function warn(msg) vim.notify(msg, vim.log.levels.WARN) end

local function alive(d)
  return d and drawer == d and api.nvim_win_is_valid(d.win) and api.nvim_win_get_buf(d.win) == d.buf
end

local function close(d)
  if alive(d) then api.nvim_win_close(d.win, true) end
end

local function selected(d)
  return d.rows and d.rows[api.nvim_win_get_cursor(d.win)[1]]
end

local function layout(d)
  local w = math.max(10, vim.o.columns - 4)
  local h = math.max(2, math.min(vim.o.lines - 6, d.view == 'list' and 10 or math.floor(vim.o.lines * 0.70)))
  local title = ' ' .. d.title .. ' '
  local footer = d.footer
  if w < fn.strdisplaywidth(footer) + 2 then
    footer = ({ list = 'Enter open · v diff · b draft · q',
      patch = '[h ]h · Space pa to Pi · v/s/w/b · q', checks = ':SourceCheck · r compare · q', agents = 'r refresh · q close' })[d.view]
  end
  return {
    relative = 'editor', col = 1, row = math.max(0, vim.o.lines - h - 4),
    width = w, height = h, style = 'minimal', border = 'rounded',
    title = fn.strcharpart(title, 0, w - 2), title_pos = 'left',
    footer = ' ' .. footer .. ' ', footer_pos = 'left',
  }
end

local function paint(d, title, footer, lines, highlights, line)
  if not alive(d) then return end
  d.title, d.footer = title, footer
  api.nvim_win_set_config(d.win, layout(d))
  vim.wo[d.win].cursorline = true
  vim.bo[d.buf].modifiable = true
  api.nvim_buf_set_lines(d.buf, 0, -1, false, lines)
  vim.bo[d.buf].modifiable = false
  api.nvim_buf_clear_namespace(d.buf, ns, 0, -1)
  for n, group in pairs(highlights or {}) do
    api.nvim_buf_set_extmark(d.buf, ns, n - 1, 0, { line_hl_group = group, priority = 80 })
  end
  api.nvim_win_set_cursor(d.win, { math.min(line or 1, #lines), 0 })
end

local function list(d)
  if not alive(d) then return end
  local prev = selected(d) or d.row
  local path = prev and prev.path or d.path
  local lines, hl, pos, exact = {}, {}, 1, nil
  d.rows = changes.entries()
  for i, row in ipairs(d.rows) do
    if row.path == path then
      pos = i
      if prev and prev.xy == row.xy then exact = i end
    end
    local buf = changes.drafts[row.path]
    local flag = buf and (vim.b[buf].sf_conflict == 1 and '!' or '+') or ' '
    local file = row.old and row.old .. ' → ' .. row.path or row.path
    lines[i] = ' ' .. row.xy .. ' ' .. flag .. '  ' .. fn.strtrans(file)
    if flag == '!' or row.xy:find('U') then hl[i] = 'SfReviewWarn' end
  end
  if #lines == 0 then
    lines[1] = changes.error or (changes.ready and 'No changes in this checkout.' or 'No Git status available.')
  end
  paint(d, 'Changes · ' .. #d.rows .. '   XY index/disk   + draft   ! conflict',
    'Enter open · v patch · s staged · w disk · b draft · r refresh · q close', lines, hl, exact or pos)
end

local function patch(d, row, mode)
  if not row or not alive(d) then return end
  d.view, d.path, d.row, d.mode = 'patch', row.path, row, mode
  d.revision = d.revision + 1
  local revision = d.revision
  local title = labels[mode] .. ' · snapshot'
  local footer = '[h ]h hunks · Space pa to Pi · Enter source · v/s/w/b compare · r refresh · q back'
  paint(d, title, footer, { 'Reading patch…' })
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
    paint(d, title, footer, lines, hl)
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
  close(d)
  if not api.nvim_win_is_valid(d.source) then return end
  api.nvim_set_current_win(d.source)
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

local function inspect(d)
  d.revision = d.revision + 1
  local revision = d.revision
  local title, footer = 'Agents · read only', 'r refresh · q close · F7 in Pi for live details'
  paint(d, title, footer, { 'Reading the paired lead…' })
  local request = { kind = 'inspect', pid = fn.getpid(), parent = vim.uv.os_getppid() }
  vim.system({ 'python3', '-B', here .. '/../context.py' }, {
    stdin = vim.json.encode(request), text = true, timeout = 5500,
  }, vim.schedule_wrap(function(result)
    if not alive(d) or d.revision ~= revision then return end
    local ok, lines = pcall(vim.json.decode, result.stdout or '')
    if result.code ~= 0 or not ok or type(lines) ~= 'table' or #lines == 0 then
      local message = vim.trim(result.stderr or '')
      lines = { message ~= '' and fn.strtrans(message) or 'No response from the paired lead.' }
    end
    paint(d, title, footer, lines, { 'SfReviewHead' })
    vim.wo[d.win].wrap = true
  end))
end

local function show(view)
  if alive(drawer) then close(drawer) end
  local d = { source = api.nvim_get_current_win(), buf = api.nvim_create_buf(false, true),
    title = 'Review', footer = 'q close', view = view, revision = 0 }
  drawer = d
  vim.bo[d.buf].bufhidden = 'wipe'
  vim.bo[d.buf].modeline = false
  vim.bo[d.buf].undolevels = -1
  vim.bo[d.buf].filetype = 'sfReview'
  d.win = api.nvim_open_win(d.buf, true, layout(d))
  vim.wo[d.win].wrap = false
  vim.wo[d.win].cursorline = true
  vim.wo[d.win].winhl = 'FloatBorder:TelescopeBorder,FloatTitle:TelescopeTitle,FloatFooter:Comment'
  local function bind(key, action)
    vim.keymap.set('n', key, action, { buffer = d.buf, nowait = true, silent = true })
  end
  local function back()
    if d.view == 'patch' and d.from_list then
      d.view, d.rows = 'list', nil
      list(d)
      d.row = nil
    else close(d) end
  end
  bind('q', back)
  bind('<Esc>', back)
  bind('r', function()
    if d.view == 'checks' then checks.show(d)
    elseif d.view == 'agents' then inspect(d)
    elseif d.view == 'patch' then patch(d, d.row, d.mode)
    else changes.refresh() end
  end)
  if view == 'list' then
    bind('<CR>', function() open_file(d) end)
    vim.keymap.set('n', '<leader>pa', function() share_patch(d) end, { buffer = d.buf, desc = 'Pi: stage this hunk' })
    vim.keymap.set('x', '<leader>pa', function() share_patch(d, true) end, { buffer = d.buf, desc = 'Pi: stage these patch lines' })
    vim.keymap.set('n', '<leader>pb', function() share_path(d) end, { buffer = d.buf, desc = 'Pi: stage file path' })
    for key, mode in pairs({ v = 'all', w = 'work', s = 'staged', b = 'draft' }) do
      bind(key, function()
        local row = d.view == 'list' and selected(d) or d.row
        if row then patch(d, row, mode) end
      end)
    end
    for key, flags in pairs({ [']h'] = 'w', ['[h'] = 'bw' }) do
      bind(key, function() if d.view == 'patch' then fn.search('^@@', flags) end end)
    end
  end
  api.nvim_create_autocmd('WinClosed', {
    pattern = tostring(d.win), once = true,
    callback = function() if drawer == d then drawer = nil end end,
  })
  return d
end

api.nvim_create_autocmd('VimResized', {
  callback = function() if alive(drawer) then api.nvim_win_set_config(drawer.win, layout(drawer)) end end,
})
changes.on_update = function()
  if alive(drawer) and drawer.view == 'list' then list(drawer) end
end

local function review(mode)
  local path = changes.relative(0)
  if mode and not path then warn('Open a source file first, or Space gd for all changes.'); return end
  local d = show('list')
  d.path, d.from_list = path, not mode
  if mode then
    patch(d, { path = path }, mode)
  else
    list(d)
    changes.refresh()
  end
end

checks = dofile(here .. '/checks.lua')(changes, function(d, title, lines, hl)
  paint(d, title, ':SourceCheck program args · r recheck snapshot · q close', lines, hl)
end)
vim.keymap.set('n', '<leader>pt', function() inspect(show('agents')) end, { desc = 'Inspect paired lead and children' })
_G.SourceFirstReview = function() review() end
vim.keymap.set('n', '<leader>gd', _G.SourceFirstReview, { desc = 'Changes in this checkout' })
vim.keymap.set('n', '<leader>gv', function() review('all') end, { desc = 'Current patch against HEAD' })
vim.keymap.set('n', '<leader>gu', function() review('draft') end, { desc = 'Compare disk and unsaved draft' })
vim.keymap.set('n', '<leader>gt', function() checks.show(show('checks')) end, { desc = 'Last local check' })
