-- Changes, patches, agents and checks in the drawer. Never touch the user's
-- quickfix/location lists.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local changes = dofile(here .. '/changes.lua')
local api, fn = vim.api, vim.fn
local drawer = dofile(here .. '/drawer.lua')
SourceFirstConfirm = drawer.confirm
local preview = dofile(here .. '/preview.lua')
local worktrees = dofile(here .. '/worktrees.lua')(changes, drawer)
local checks
local labels = { all = 'HEAD → disk', staged = 'HEAD → index', work = 'Index → disk', draft = 'Disk → draft' }
-- Keep tabs: a patch is read, and shared, as the file's own text.
local function visible(line) return (line:gsub('[^\t]+', fn.strtrans)) end
local function warn(msg) vim.notify(msg, vim.log.levels.WARN) end

local alive, close, paint = drawer.alive, drawer.close, drawer.paint

-- The scope you chose, and where you were in the list.
local scope, left = nil, {}

local function selected(d)
  return d.all and d.all.rows[drawer.row(d)]
end

local letters = { A = { '+', 'SfNew' }, M = { 'M', 'SfNote' }, D = { 'D', 'SfGone' }, R = { 'R', 'SfPath' }, ['!'] = { '!', 'SfGone' } }

local function clock(at)
  local day = os.date('%Y-%m-%d', at)
  return os.date(day == os.date('%Y-%m-%d') and '%H:%M' or '%d %b %H:%M', at)
end

local function plural(n, word) return n .. ' ' .. word .. (n == 1 and '' or 's') end

-- What the tabs say at the right edge: the sums, unless the list no longer describes the files.
local function sums(d)
  if d.stale then return { { d.stale .. ' · r', 'SfAsk' } } end
  local out = {}
  if d.all.added > 0 then table.insert(out, { '+' .. d.all.added, 'SfNew' }) end
  if d.all.removed > 0 then table.insert(out, { (#out > 0 and ' −' or '−') .. d.all.removed, 'SfGone' }) end
  return #out > 0 and out or nil
end

-- Under the list: what it does not show.
local function notes(d)
  for _, about in ipairs(d.about or {}) do if about.sums then about.right = sums(d) end end
  vim.cmd.redrawstatus()
  if d.saving then return drawer.note(d, { { 'Saving review checkpoint…', 'SfChanged' } }) end
  if d.failed then
    return drawer.note(d, { { { '⚠  ', 'SfAsk' }, { 'Review checkpoint not saved.', 'SfAsk' },
      { ' Refresh and retry; snapshots are limited to 256 MiB.' }, indent = 3 }, { '   Refresh to see which checkpoint is current now.', indent = 3 } })
  end
  if d.stale then
    return drawer.note(d, { { { '↶  ', 'SfAsk' }, { d.stale, 'SfDirty' }, { ' since this list was made.' },
      { ' Press r to refresh before checkpointing disk.', 'SfText' }, indent = 3 } })
  end
  local row, words, out = selected(d), {}, d.all.left
  local draft = row and not d.other and changes.drafts[row.path]
  if out.many then table.insert(words, 'Without untracked files: there are more than 5000') end
  if out.large > 0 then table.insert(words, 'Without ' .. plural(out.large, 'untracked file') .. ' over 2 MB') end
  if out.nested > 0 then table.insert(words, 'Without ' .. (out.nested == 1 and 'a nested repository' or out.nested .. ' nested repositories')) end
  local line = {}
  if draft then table.insert(line, { 'This file has unsaved edits, which are not compared. b shows them', 'SfAsk' }) end
  if #words > 0 then table.insert(line, { (draft and ' · ' or '') .. table.concat(words, ' · ') }) end
  if d.other then
    local said = { { d.scope.commit == 'all' and 'Only what is not committed there.' or 'Its commits and its uncommitted files together.' },
      { ' These files belong to another worktree, so you can read them here but not edit them.' } }
    return #line > 0 and { said, line } or { said }
  end
  local more = worktrees.pointer()
  if more then return drawer.note(d, #line > 0 and { line, { { '' } }, more } or { more }) end
  drawer.note(d, #line > 0 and { line } or nil)
end

-- Show the change of the current row above the list.
local function follow(d)
  -- A selection may cross other changes. Showing each of them would take the eyes off it.
  if not alive(d) or d.view ~= 'list' or not d.all or drawer.selecting() then return end
  local at = drawer.row(d)
  local row = d.all.rows[at]
  if row and not d.other then left = { path = row.path, line = row.line } end
  notes(d)
  if api.nvim_get_current_win() == d.win then
    local host = drawer.above(d)
    preview.show(host, d.other and d.other.path or changes.root, d.all, at)
    if d.other then
      preview.open(function() if alive(d) then api.nvim_set_current_win(d.win) end end,
        function() if host and api.nvim_win_is_valid(host) then api.nvim_set_current_win(host) end end)
    end
  end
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

local scopes = { asked = 'your message', review = 'review checkpoint', all = 'uncommitted' }
local function next_scope(all)
  if all.scope == 'all' then return all.review and 'review' or all.asked and 'asked' end
  if all.scope == 'review' and all.asked then return 'asked' end
  return 'all'
end

local function draw(d, at)
  local all, rows = d.all, {}
  local more, less = 0, 0
  for _, row in ipairs(all.rows) do
    more = math.max(more, row.hunk and row.added > 0 and #tostring(row.added) or 0)
    less = math.max(less, row.hunk and row.removed > 0 and #tostring(row.removed) or 0)
  end
  -- Two columns of numbers; one that would stay empty takes no room.
  local function count(sign, n, wide)
    local text = (n or 0) > 0 and sign .. n or ''
    return wide == 0 and '' or (' '):rep(wide + 3 - fn.strdisplaywidth(text)) .. text
  end
  for i, row in ipairs(all.rows) do
    local name = (row.file.old and row.file.old .. ' → ' or '') .. row.path .. (row.line and ':' .. row.line or '')
    local detail = { { fn.strtrans(fn.strcharpart(row.symbol or row.text or '', 0, 400)) } }
    if row.file.staged_only then detail = { { 'staged only', 'SfAsk' }, { ' · ' .. detail[1][1] } } end
    rows[i] = { fn.strtrans(name), detail, { { not d.other and changes.drafts[row.path] and '●' or ' ', 'SfAsk' },
      { count('+', row.added, more), 'SfNew' }, { count('−', row.removed, less), 'SfGone' } }, path = true, mark = letters[row.status] }
  end
  local lines, spans, states, strong = drawer.columns(rows, drawer.room(d))
  local since = not d.other and all.scope ~= 'all' and ' since ' .. scopes[all.scope] .. ' at ' .. clock(all.at)
  local next, empty = not d.other and next_scope(all) or nil, #rows == 0
  local bold = { since and (empty and 'No changes' or plural(#rows, 'change')) or empty and 'Nothing uncommitted' or 'Uncommitted', 'SfPreviewAt' }
  local files, tail = { ' in ' .. plural(#all.files, 'file') }, { since or empty and ' between HEAD and disk' or ' · ' .. plural(#all.files, 'file') }
  -- In a narrow drawer the time goes before the sums, and what it is since goes last.
  local brief, about = { since and ' since ' .. scopes[all.scope] or '' }, {}
  for _, words in ipairs({ { bold, since and not empty and files or { '' }, tail }, { bold, tail }, { bold, brief }, { bold } }) do
    table.insert(about, vim.tbl_extend('force', words, { sums = true, right = sums(d) }))
    table.insert(about, words)
  end
  local head = { {} }
  if d.other then
    local whose, from = { fn.strtrans(worktrees.name(d.other)), 'SfPath' }, d.scope.since and ' since ' .. d.scope.since or ' uncommitted'
    local what = { empty and (d.scope.since and 'No changes' or 'Nothing uncommitted') or plural(#rows, 'change'), 'SfPreviewAt' }
    if empty and not d.scope.since then from = '' end
    about = {}
    for _, words in ipairs({ { { 'In ' }, whose, { '   ' }, what, empty and { '' } or files, { from } }, { { 'In ' }, whose, { '   ' }, what, { from } },
      { { 'In ' }, whose, { '   ' }, what }, { { 'In ' }, whose }, { whose } }) do
      table.insert(about, vim.tbl_extend('force', words, { sums = true, right = sums(d) }))
      table.insert(about, words)
    end
    local line = { { 'S', 'SfText' }, { '  ' } }
    for i, choice in ipairs(d.scopes) do
      if i > 1 then table.insert(line, { '    ' }) end
      table.insert(line, { choice.since and 'since ' .. choice.since or 'uncommitted', choice == d.scope and 'SfTabOff' or 'SfNote' })
    end
    vim.list_extend(head, drawer.wrap(line, drawer.room(d), 3))
    if empty then
      table.insert(head, {})
      local count = d.other.total or 0
      if not d.scope.since and count > 0 then table.insert(head, { { 'Its ' .. plural(count, 'commit') .. (count == 1 and ' is' or ' are') .. ' in the other scopes.' } })
      else table.insert(head, { { 'Nothing to look at.' } }) end
    end
    if d.other.parent and d.scope.commit == d.other.root then
      table.insert(head, {})
      vim.list_extend(head, drawer.wrap({ { 'Also holds ' .. d.other.parent:gsub('^refs/heads/', '') .. ', which this branch is built on.' } }, drawer.room(d)))
    elseif #d.scopes == 1 then
      table.insert(head, {})
      vim.list_extend(head, drawer.wrap({ { 'No default branch found.', 'SfAsk' }, { ' Its commits are not shown. ' }, { ':SourceBase', 'SfText' }, { ' and a branch sets one for this project.' } }, drawer.room(d)))
    end
    if not empty then table.insert(head, {}) end
  elseif empty then
    table.insert(head, { { 'Nothing to look at.' } })
    if next then table.insert(head, { { 'S', 'SfText' }, { ' next scope: ' .. scopes[next] } }) end
  end
  local hints = d.other and (empty and 'r refresh · ' or 'j k move · Enter patch · ') .. (#d.scopes > 1 and 'S next scope · ' or '') .. (empty and '' or 'Ctrl-K into the code · ') .. 'v select · Esc worktrees · Tab next tab'
  d.repaint = function() if d.view == 'list' and d.all then draw(d, drawer.row(d)) end end
  local said = d.other and not empty and notes(d)
  paint(d, lines, nil, {
    foot = said and function() return said end or nil,
    head = head, list = not empty, quiet = empty, line = at, spans = spans, states = states, strong = strong, room = 1, about = about,
    hints = hints or (empty and 'r refresh · ' or 'j k move · Enter open · ') .. (all.scope == 'asked' and 'P pin · ' or '')
      .. (next and 'S next scope · ' or '') .. (all.review and 'A advance · ' or 'A checkpoint · ')
      .. (empty and '' or 'v patch · Space pa to Pi · ') .. (worktrees.pointer() and 'W worktrees · ' or '') .. 'Tab next tab',
  })
  follow(d)
end

-- Compare now. at is where to start: { path, line }, in the order to try them.
local function list(d, at)
  if not alive(d) then return end
  d.revision = d.revision + 1
  local revision = d.revision
  changes.refresh()
  changes.compare(d.other and d.scope.commit or scope, function(all)
    if not alive(d) or d.view ~= 'list' or d.revision ~= revision then return end
    d.stale, d.seen, d.failed = false, nil, false
    -- Nothing to show here is no reason to stop: the work can be in another worktree.
    if d.auto == 'ask' then
      d.auto = false
      if all and #all.rows == 0 then
        local function decide()
          if not alive(d) or d.view ~= 'list' or d.revision ~= revision then return end
          if worktrees.all and #worktrees.all.others == 0 then return draw(d, 1) end
          d.auto = true
          d.trees()
        end
        d.all, d.seen = all, changes.seen(all)
        if worktrees.all then decide() else worktrees.read(decide) end
        return
      end
    end
    if d.other then
      d.all = all
      if all then
        all.owner = worktrees.name(d.other)
        return draw(d, at[1] and at[1].path and find(all.rows, at[1].path, at[1].line) or 1)
      end
      preview.hide()
      local gone = not vim.uv.fs_stat(d.other.path)
      return paint(d, { gone and 'This worktree’s folder is gone. Its branch may still have the commits.' or 'Git could not compare this worktree.' }, nil,
        { head = { {} }, quiet = true, wrap = true, about = { { { 'In ' }, { fn.strtrans(worktrees.name(d.other)), 'SfPath' } } }, hints = 'r refresh · Esc worktrees · Tab next tab' })
    end
    if not all then
      d.all = nil
      preview.hide()
      return paint(d, { changes.error or 'No Git checkout to compare here.' }, nil,
        { head = { {} }, quiet = true, wrap = true, hints = 'r refresh · Tab next tab' })
    end
    d.all, d.seen = all, changes.seen(all)
    if d.seen.mark and not d.seen.baseline then d.stale = 'Baseline changed' end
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
  end, d.other and d.other.path)
end

-- From the current change, or the row that a new list puts in its place.
local function relist(d) list(d, { selected(d) or not d.other and left or nil }) end

local function checkpoint(d, pin)
  if d.view ~= 'list' or not d.all or d.saving then return end
  if d.other then return warn('A checkpoint belongs to the window that works there.') end
  local all, revision = d.all, d.revision
  if pin and (all.scope ~= 'asked' or not all.asked) then return warn('Use P in Since your message to pin its baseline.') end
  if not pin and d.stale then return warn('Press r to refresh before checkpointing disk.') end
  local what = pin and 'disk just before your message at ' .. clock(all.at) or 'disk now'
  local action = all.review and 'Replace' or 'Set'
  if not drawer.confirm({
    title = pin and 'Pin review checkpoint' or all.review and 'Advance review checkpoint' or 'Set review checkpoint',
    said = { action .. ' this checkout’s review checkpoint with ' .. what .. '?', 'Unsaved edits are excluded. This does not approve changes.' },
    yes = action, does = action:lower(),
  }) then return end
  d.saving, d.failed = true, false
  notes(d)
  changes.checkpoint(pin and all.asked or 'disk', all.review, function(saved)
    d.saving = false
    local listed = alive(d) and d.view == 'list' and d.all
    if not saved then
      d.failed = listed ~= nil and revision == d.revision
      warn('Review checkpoint not saved. Refresh and retry; snapshots are limited to 256 MiB.')
    end
    if not listed then return end
    if not saved or revision ~= d.revision then return notes(d) end
    scope = 'review'
    relist(d)
  end)
end

local function patch(d, row, mode)
  if not row or not alive(d) then return end
  if d.other and mode ~= 'all' then return warn('For another worktree there is one patch, of the scope you chose.') end
  if mode == 'all' and row.file and row.file.staged_only then mode = 'staged' end
  d.view, d.row, d.mode = 'patch', row, mode
  preview.hide()
  d.revision = d.revision + 1
  local revision = d.revision
  local title, where = labels[mode], fn.strtrans(row.path)
  local other = d.other
  local slash = where:match('^.*()/') or 0
  local function look(more)
    local note = more.time and ' at ' .. more.time or ''
    local dir, file = { where:sub(1, slash) }, { where:sub(slash + 1), 'SfPreviewAt' }
    local cut = more.clipped and { ' · TRUNCATED', 'SfDirty' } or { '' }
    local what = title ~= labels[mode] and ' · ' .. title or ''
    local about = {}
    for _, words in ipairs({ { dir, file, { what .. '  snapshot' .. note }, cut }, { dir, file, { '  snapshot' }, cut }, { file, cut } }) do
      words.right = more.right
      table.insert(about, words)
    end
    table.insert(about, more.clipped and { { 'TRUNCATED', 'SfDirty' } } or { file })
    -- Which two sides these are, and the key for each of the others.
    local head, line, room = { {} }, {}, drawer.room(d)
    if other then line = { { 'In ' }, { fn.strtrans(worktrees.name(other)), 'SfPath' }, { d.scope.since and '   since ' .. d.scope.since .. ', with what is not committed' or '   not committed' }, { '   read only', 'SfAsk' } } end
    for _, key in ipairs(other and {} or { 'v', 's', 'w', 'b' }) do
      local choice = ({ v = 'all', s = 'staged', w = 'work', b = 'draft' })[key]
      local item = choice == mode and { { key .. ' ' .. labels[choice], 'SfTabOff' } } or { { key, 'SfText' }, { ' ' .. labels[choice] } }
      if #line > 0 and drawer.wide(line) + 4 + drawer.wide(item) > room then
        table.insert(head, line)
        line = {}
      end
      if #line > 0 then table.insert(line, { '    ' }) end
      vim.list_extend(line, item)
    end
    table.insert(head, line)
    if not other and mode ~= 'draft' and changes.drafts[row.path] then
      vim.list_extend(head, drawer.wrap({ { 'Unsaved draft excluded', 'SfAsk' }, { ' · ' }, { 'b', 'SfText' }, { ' compares disk to memory' } }, room))
    end
    table.insert(head, {})
    -- The first line stands for the whole patch, as it does for sharing.
    return { tall = true, mode = 'patch', head = head, about = about, line = more.line or 2 - #head, note = more.note,
      spans = more.spans, hints = ']h next hunk · ' .. (other and 'v select · ' or 'Space pa hunk to Pi · Enter open file · ') .. 'Esc ' .. (d.from_list and 'back to list' or 'close') .. (other and '' or ' · r refresh') }
  end
  d.repaint = nil
  paint(d, { 'Reading patch…' }, nil, look({}))
  local function render(text, clipped)
    if not alive(d) or d.view ~= 'patch' or d.revision ~= revision then return end
    local lines, hl, spans, added, removed = {}, {}, {}, 0, 0
    local body = false -- the --- and +++ file names above the first hunk are not changes
    local bare = text:find('^@@') or text:find('\n@@') -- then Git's own heading only repeats the names above
    for line in text:gmatch('[^\n]+') do
      if #lines > 6000 then clipped = true; break end
      local head = line:match('^@@')
      body = body or head ~= nil
      if body or not (bare and (line:match('^diff %-%-git ') or line:match('^index ') or line:match('^%-%-%- ') or line:match('^%+%+%+ '))) then
        if #line > 8192 then line = line:sub(1, 8192); clipped = true end
        table.insert(lines, visible(line))
        local n, sign = #lines, body and not head and line:sub(1, 1)
        if sign == '+' then
          hl[n], added = 'SfLanded', added + 1
          table.insert(spans, { n, 0, 1, 'SfNew' })
        elseif sign == '-' then hl[n], removed = 'SfReviewDel', removed + 1
        else table.insert(spans, { n, 0, #lines[n], head and 'SfPreviewAt' or 'SfNote' }) end
      end
    end
    d.clipped = clipped
    local right = {}
    if added > 0 then table.insert(right, { '+' .. added, 'SfNew' }) end
    if removed > 0 then table.insert(right, { (added > 0 and ' −' or '−') .. removed, 'SfGone' }) end
    local buf, note = changes.drafts[row.path], nil
    if mode == 'draft' and body then
      note = { { { 'Red is on disk, green is your draft.', 'SfText' } } }
      if buf and vim.b[buf].sf_conflict == 1 then
        note = {
          { { 'Red lines are only on disk.', 'SfText' }, { ' Saving your draft over them would lose them.' } },
          { 'Comparing changes nothing: Space ww stays blocked until you reconcile. A plain :w is not guarded.' },
        }
      end
    end
    local time = os.date('%H:%M:%S')
    d.repaint = function()
      local line = drawer.row(d)
      if api.nvim_win_get_cursor(d.win)[1] <= d.head then line = nil end
      paint(d, lines, hl, look({ time = time, clipped = clipped, right = #right > 0 and right or nil, note = note, spans = spans, line = line }))
    end
    d.repaint()
  end
  if other then
    local f = row.file
    local text = f.kind == 'text' and vim.diff(table.concat(f.before, '\n') .. '\n', table.concat(f.after, '\n') .. '\n', { ctxlen = 3, algorithm = 'patience', indent_heuristic = true })
    return render(text and text ~= '' and text or 'There is no text to compare.')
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
    if fresh.xy == '??' and (mode == 'work' or mode == 'all') then title = 'untracked' end
    if mode ~= 'draft' and not changes.ready then render(changes.error or 'Not a Git checkout.'); return end
    changes.patch(fresh, mode, render)
  end)
end

local function open_file(d)
  if d.view == 'worktrees' then
    local w = d.others and d.others[drawer.row(d)]
    return w and d.look(w)
  end
  if d.other then return d.view == 'list' and patch(d, selected(d), 'all') end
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
  if d.other or d.view == 'worktrees' then return warn('Pi accepts source from this window’s checkout only.') end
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
  -- What stands above the patch is not part of it.
  from = math.max(from, d.head + 1)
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
  if d.other or d.view == 'worktrees' then return warn('Pi accepts source from this window’s checkout only.') end
  local row = d.view == 'list' and selected(d) or d.row
  if not row then return end
  SourceFirstPi.send({
    kind = 'path', path = changes.root .. '/' .. row.path, modified = changes.drafts[row.path] ~= nil,
  })
end

local function show_changes(path, mode, at, trees)
  local d = drawer.open('changes', 'list')
  d.from_list = not mode
  drawer.changes = d
  -- One step up from the changes: the worktrees, and from one of them its changes.
  function d.trees(path_there)
    preview.hide()
    d.view, d.other, d.scope, d.row, d.revision = 'worktrees', nil, nil, nil, d.revision + 1
    worktrees.draw(d, path_there)
  end
  local function read_trees(path_there)
    d.view, d.revision = 'worktrees', d.revision + 1
    local revision = d.revision
    worktrees.read(function()
      if alive(d) and d.view == 'worktrees' and d.revision == revision then
        local row = d.others and d.others[drawer.row(d)]
        d.trees(path_there or row and row.path)
      end
    end)
  end
  function d.look(w)
    if w.missing then return warn('Its folder is gone, so there is nothing to compare. The branch may still have the commits.') end
    d.view, d.other, d.scopes, d.all = 'list', w, worktrees.scopes(w), nil
    d.scope = d.scopes[1]
    paint(d, { 'Comparing…' }, nil, { head = { {} }, quiet = true, room = 1, about = { { { 'In ' }, { fn.strtrans(worktrees.name(w)), 'SfPath' } } }, hints = 'Esc worktrees' })
    list(d, {})
  end
  local function back()
    if d.view == 'patch' and d.from_list then
      local row = d.row
      d.view, d.revision, d.row = 'list', d.revision + 1, nil
      if d.all then draw(d, find(d.all.rows, row.path, row.line) or 1) else relist(d) end
    elseif d.other then d.trees(d.other.path)
    elseif d.view == 'worktrees' and d.up then
      d.view, d.revision, d.up = 'list', d.revision + 1, nil
      relist(d)
    else close(d) end
  end
  drawer.bind(d, 'W', function()
    if d.view == 'worktrees' or d.other then return api.nvim_feedkeys((vim.v.count > 0 and vim.v.count or '') .. 'W', 'n', false) end
    if d.view ~= 'list' then return end
    d.up = true
    preview.hide()
    d.view = 'worktrees'
    if worktrees.all then d.trees() end
    read_trees()
  end, 'Other worktrees')
  drawer.bind(d, 'q', back, 'Back')
  drawer.bind(d, '<Esc>', back, 'Back')
  drawer.bind(d, 'r', function()
    if d.view == 'worktrees' then return read_trees() end
    if d.view == 'patch' and d.other then return end -- it was read at one moment, with its list
    if d.view == 'patch' then patch(d, d.row, d.mode) else relist(d) end
  end, 'Refresh')
  drawer.bind(d, 'S', function()
    if d.view == 'worktrees' and d.auto and d.all then d.view = 'list' end
    if d.view == 'list' and d.other then
      for i, choice in ipairs(d.scopes) do
        if choice == d.scope then
          d.scope = d.scopes[i % #d.scopes + 1]
          break
        end
      end
      return relist(d)
    end
    if d.view ~= 'list' or not d.all then return end
    local next = next_scope(d.all)
    if not next then return warn('No message or checkpoint here. A saves a disk checkpoint.') end
    scope = next
    relist(d)
  end, 'Cycle message, uncommitted and review checkpoint')
  drawer.bind(d, 'P', function() checkpoint(d, true) end, 'Pin the pre-message baseline as review checkpoint')
  drawer.bind(d, 'A', function() checkpoint(d, false) end, 'Set or advance review checkpoint to disk now')
  drawer.bind(d, '<CR>', function() open_file(d) end, 'Open')
  drawer.bind(d, '<leader>pa', function() share_patch(d) end, 'Pi: stage this change')
  drawer.bind(d, '<leader>pa', function() share_patch(d, true) end, 'Pi: stage these patch lines', 'x')
  drawer.bind(d, '<leader>pb', function() share_path(d) end, 'Pi: stage file path')
  -- Text of another worktree is there to read and yank, so these stay Vim's own keys in it.
  local function reading() return d.view == 'worktrees' or d.other ~= nil end
  local function native(key) api.nvim_feedkeys((vim.v.count > 0 and vim.v.count or '') .. key, 'n', false) end
  for key, choice in pairs({ v = 'all', w = 'work', s = 'staged', b = 'draft' }) do
    drawer.bind(d, key, function()
      if reading() then return key ~= 's' and native(key) end
      local row = d.view == 'list' and selected(d) or d.row
      if row then patch(d, row, choice) end
    end, 'Compare ' .. labels[choice])
  end
  for key, step in pairs({ [']h'] = 1, ['[h'] = -1, j = 1, k = -1 }) do
    drawer.bind(d, key, function()
      if d.view == 'patch' and #key == 2 then return fn.search('^@@', step > 0 and 'w' or 'bw') end
      if d.view == 'patch' and reading() then return native(key) end
      if d.free then
        drawer.step(d, step * vim.v.count1)
        return follow(d)
      end
      local line = api.nvim_win_get_cursor(d.win)[1] + step * vim.v.count1
      api.nvim_win_set_cursor(d.win, { math.max(d.view ~= 'patch' and d.head + 1 or 1, math.min(line, api.nvim_buf_line_count(d.buf))), 0 })
      follow(d)
    end, step > 0 and 'Next change' or 'Previous change')
  end
  for key, go in pairs({
    ['}'] = function() drawer.below(d) end, ['{'] = function() drawer.entry(d) end,
    G = function() drawer.entry(d, vim.v.count > 0 and math.min(vim.v.count, #d.free.lines) or #d.free.lines) end,
  }) do
    drawer.bind(d, key, function() if d.free then go() else native(key) end end, ({ ['}'] = 'Details below the list', ['{'] = 'Back to the row', G = 'Last row' })[key])
  end
  -- Your own file is in the window above. Another worktree's is only in the preview over it.
  for _, key in ipairs({ '<M-C-k>', '<C-k>' }) do
    drawer.bind(d, key, function()
      if not (d.other and preview.enter()) then vim.cmd.wincmd('k') end
    end, 'Into the code above')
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
  -- The selection is over: catch up with the row the cursor ended on.
  api.nvim_create_autocmd('ModeChanged', { pattern = '[vV\22]*:n*', callback = function()
    if not alive(d) then return true end
    if api.nvim_get_current_buf() == d.buf then vim.schedule(function() if alive(d) and api.nvim_get_current_buf() == d.buf then api.nvim_exec_autocmds('CursorMoved', { buffer = d.buf }) end end) end
  end })
  -- However the list goes away, so does what it covers.
  api.nvim_create_autocmd('BufWinLeave', { buffer = d.buf, callback = function()
    preview.hide()
    if drawer.changes == d then drawer.changes = nil end
  end })
  if mode then patch(d, { path = path }, mode); return end
  if trees then
    if worktrees.all then d.trees() else paint(d, { 'Reading the worktrees…' }, nil, { head = { {} }, quiet = true, room = 1, mode = 'worktrees', hints = 'Esc close' }) end
    return read_trees()
  end
  d.auto = 'ask'
  paint(d, { 'Comparing…' }, nil, { head = { {} }, quiet = true, room = 1, hints = 'Tab next tab' })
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
  if not alive(d) or d.view ~= 'list' or d.other or not d.seen or d.stale then return end
  d.stale = changes.moved(d.seen)
  notes(d)
end

local function review(mode)
  local path = changes.relative(0)
  if mode and not path then warn('Open a source file first, or Space gd for all changes.'); return end
  show_changes(path, mode, { { path = path, line = fn.line('.'), buf = api.nvim_get_current_buf() }, left })
end

checks = dofile(here .. '/checks.lua')(changes, drawer, function(d, lines, look)
  if look.moved and alive(d) then look.line = math.max(1, api.nvim_win_get_cursor(d.win)[1] + look.moved) end
  look.tall = #lines > 6
  paint(d, lines, nil, look)
end)
dofile(here .. '/references.lua')(drawer, changes.root)
-- Coming back to a tab shows the change you were on, not a stale patch.
drawer.views.changes = function() show_changes(nil, nil, { left }) end
drawer.views.agents = dofile(here .. '/agents.lua')(drawer)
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
function _G.SourceFirstShow(pair, what)
  if pair ~= vim.env.SOURCE_FIRST_PAIR then return 'not the paired editor' end
  if fn.getcmdtype() ~= '' then return 'finish the command line in Neovim first' end
  vim.cmd.stopinsert()
  if what == 'worktrees' then show_changes(nil, nil, { left }, true) else review() end
  return 'ok'
end
vim.keymap.set('n', '<leader>gd', _G.SourceFirstReview, { desc = 'See what changed' })
vim.keymap.set('n', '<leader>gw', function() show_changes(nil, nil, { left }, true) end, { desc = 'Other worktrees of this project' })
vim.keymap.set('n', '<leader>gv', function() review('all') end, { desc = 'Patch of this file since HEAD' })
vim.keymap.set('n', '<leader>gu', function() review('draft') end, { desc = 'Your unsaved edits in this file' })
vim.keymap.set('n', '<leader>gt', function() drawer.show('checks') end, { desc = 'Last local check' })
