-- The other worktrees of this repository: where work can be that this window does not hold.
-- Read through core/worktrees.ts. Nothing here opens, creates or removes one.
local api, fn, uv = vim.api, vim.fn, vim.uv
local helper = fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h') .. '/../run'
local pair = vim.env.SOURCE_FIRST_PAIR or ''
local state = (vim.env.XDG_STATE_HOME or vim.env.HOME .. '/.local/state') .. '/source-first/'

local function plural(n, word) return n .. ' ' .. word .. (n == 1 and '' or 's') end
local function clock(at)
  local day = os.date('%Y-%m-%d', at)
  return os.date(day == os.date('%Y-%m-%d') and '%H:%M' or '%d %b %H:%M', at)
end
local function short(ref) return ref and (ref:gsub('^refs/heads/', '')) end
local function chunk(text, group) return { text, group } end

return function(changes, drawer)
  local M = {}
  local reading, waiting, when, heard = false, {}, 0, ''

  -- What people call it: its task, its branch, or its folder when it has none.
  local function name(w)
    if w.task then return 'task ' .. w.task end
    return w.branch and short(w.branch) or '…/' .. vim.fs.basename(w.path)
  end
  M.name = name

  local function worked()
    if not pair:match('^%x+$') then return {} end
    local file = io.open(state .. 'turns/' .. pair .. '/worked')
    local ok, data = pcall(vim.json.decode, file and file:read(1024 * 1024) or '')
    if file then file:close() end
    return ok and type(data) == 'table' and data or {}
  end

  -- Pi writes these when it has worked somewhere, when you send a message and when a run has ended.
  local function news()
    local said = {}
    for _, file in ipairs({ 'worked', 'worktrees', 'changed' }) do
      local stat = uv.fs_stat(state .. 'turns/' .. pair .. '/' .. file)
      table.insert(said, stat and stat.mtime.sec .. '.' .. stat.mtime.nsec or '-')
    end
    return table.concat(said, ' ')
  end

  -- A stack stays together, under the newest thing that happened in it.
  local function arrange(all)
    local index, kids, roots = {}, {}, {}
    for _, w in ipairs(all.others) do if w.branch then index[w.branch] = w end end
    for _, w in ipairs(all.others) do
      local under = w.parent and index[w.parent]
      if under then
        kids[under] = kids[under] or {}
        table.insert(kids[under], w)
      else table.insert(roots, w) end
    end
    local function newest(w)
      local at = math.max(w.pi and w.pi.last or 0, 0)
      for _, kid in ipairs(kids[w] or {}) do at = math.max(at, newest(kid)) end
      return at
    end
    local function latest(w)
      local at = w.at or 0
      for _, kid in ipairs(kids[w] or {}) do at = math.max(at, latest(kid)) end
      return at
    end
    local function changed(w)
      if w.changed then return true end
      for _, kid in ipairs(kids[w] or {}) do if changed(kid) then return true end end
      return false
    end
    local function works(w) return not w.missing and ((w.commits or 1) > 0 or (w.files or 1) > 0 or w.pi ~= nil or w.window ~= nil) end
    table.sort(roots, function(a, b)
      if changed(a) ~= changed(b) then return changed(a) end
      if works(a) ~= works(b) then return works(a) end
      if newest(a) ~= newest(b) then return newest(a) > newest(b) end
      if latest(a) ~= latest(b) then return latest(a) > latest(b) end
      return a.path < b.path
    end)
    all.order = {}
    local function put(w, depth, group)
      w.depth, w.group = depth, group
      table.insert(all.order, w)
      local mine = kids[w] or {}
      table.sort(mine, function(a, b) return (a.at or 0) < (b.at or 0) end)
      for _, kid in ipairs(mine) do put(kid, depth + 1, group) end
    end
    for _, w in ipairs(roots) do put(w, 0, all.asked and all.changed > 0 and (changed(w) and 'Changed since your message' or 'Not changed since') or nil) end
  end

  function M.read(done)
    if done then table.insert(waiting, done) end
    if reading then return end
    reading, when, heard = true, uv.hrtime(), news()
    changes.run({ helper, 'worktrees', 'list' }, { timeout = 12000, limit = 4 * 1024 * 1024 }, function(code, text, clipped, signal)
      reading = false
      local ok, all = pcall(vim.json.decode, text, { luanil = { object = true, array = true } })
      if code ~= 0 or signal ~= 0 or clipped or not ok then all = nil end
      if all then
        local seen = worked()
        all.others, all.changed = {}, 0
        for _, w in ipairs(all.worktrees) do
          local times = seen[w.path]
          if type(times) == 'table' then
            local edited, ran = tonumber(times.edited), tonumber(times.ran)
            -- When it was last there, and in detail whether it edited: that is the surer of the two.
            if edited or ran then
              local last = math.max(edited or 0, ran or 0)
              edited, ran = edited and math.floor(edited / 1000), ran and math.floor(ran / 1000)
              w.pi = { edited = edited, ran = ran, at = math.max(edited or 0, ran or 0), last = last }
            end
          end
          if w.here then all.here = w
          else
            table.insert(all.others, w)
            if w.changed then all.changed = all.changed + 1 end
          end
        end
        arrange(all)
      end
      M.all, M.unknown = all, all == nil
      changes.elsewhere = all and #all.others > 0
        and (all.changed > 0 and 'changes in ' .. plural(all.changed, 'worktree') or plural(#all.others, 'other worktree')) or nil
      changes.publish()
      local callbacks = waiting
      waiting = {}
      for _, callback in ipairs(callbacks) do callback(all) end
    end)
  end

  -- The line under this window's own changes, and the way to the list.
  function M.pointer()
    local all = M.all
    if not all or #all.others == 0 then return end
    return { chunk('W', 'SfText'), chunk('  ' .. (all.changed > 0 and plural(all.changed, 'other worktree') .. ' changed since your message' or plural(#all.others, 'other worktree'))) }
  end

  local function remote(all, w)
    if w.loose then return 'on no branch' end
    if not all.remote then return 'no remote' end
    if not w.unpushed then return '' end
    if w.unpushed == 0 then return 'on ' .. all.remote end
    if w.unpushed >= (w.total or 0) then return 'not on ' .. all.remote end
    return plural(w.unpushed, 'commit') .. ' not on ' .. all.remote
  end
  local function commits(all, w, brief)
    if w.missing then return brief and 'missing' or 'folder missing', 'SfAsk' end
    if brief and not w.branch then return 'detached' end
    if not w.commits then return '?', 'SfAsk' end
    local count = w.commits == 0 and 'no commits' or w.commits >= 2000 and '2000+ commits' or plural(w.commits, 'commit')
    if brief then return count end
    return count .. ' on ' .. (short(w.parent) or all.base or '?') .. (w.branch and '' or ', detached @ ' .. w.head:sub(1, 8))
  end
  local function files(w)
    if not w.files then return '?', 'SfAsk' end
    if w.files == 0 then return 'clean' end
    return plural(w.files, 'file') .. ' uncommitted', 'SfText'
  end
  local function place(w)
    if w.pi then return (w.pi.edited and clock(w.pi.edited) == clock(w.pi.at) and 'Pi edited ' or 'Pi ran ') .. clock(w.pi.at) end
    return w.window or w.locked and 'locked' or ''
  end
  local function mark(w)
    if w.missing then return { '⚠', 'SfAsk' } end
    if w.pi then return { w.pi.edited and '\u{ea73}' or '\u{ea85}', 'SfPath' } end
    if w.task then return { '\u{eb67}', 'SfNote' } end
    return w.locked and { '\u{ea75}', 'SfNote' } or { ' ', 'SfNote' }
  end

  -- What there is no column for, about the current row.
  local function details(all, w, narrow, clipped)
    local lines = {}
    local function put(label, value, bright)
      if not value or value == '' then return end
      table.insert(lines, { chunk('   ' .. label .. (' '):rep(13 - #label)), chunk(value, bright and 'SfText' or 'SfNote') })
    end
    put('Folder', fn.fnamemodify(w.path, ':~') .. (w.missing and ', which is gone' or ''))
    if w.task or clipped then put('Branch', short(w.branch)) end
    if w.pi then
      local edited, ran = w.pi.edited and 'edited here at ' .. clock(w.pi.edited), w.pi.ran and 'ran a command here at ' .. clock(w.pi.ran)
      put('Pi', edited and ran and edited .. ', ' .. ran or edited or ran, true)
    end
    if w.window then put('Open', w.window == 'own window' and 'in a window of its own' or 'in ' .. w.window) end
    if w.locked then put('Locked', w.locked) end
    if w.parent then
      local chain, at, seen = { 'this branch' }, w, {}
      while at and at.parent and not seen[at] do
        seen[at] = true
        table.insert(chain, 1, short(at.parent))
        local up
        for _, other in ipairs(all.worktrees) do if other.branch == at.parent then up = other end end
        at = up
      end
      table.insert(chain, 1, all.base)
      put('Built on', table.concat(chain, ' → '))
    elseif narrow and all.base then put('Built on', all.base) end
    if w.subject then put('Last commit', fn.strcharpart(w.subject, 0, 200) .. ' · ' .. clock(w.at)) end
    local pushed = remote(all, w)
    if pushed ~= '' then
      put('Remote', pushed .. (all.remote and not w.loose and (all.fetched and ', as of the last fetch at ' .. clock(all.fetched) or ', never fetched here') or ''))
    end
    return lines
  end

  --- Draw the list in the Changes tab. at is a path to start on.
  function M.draw(d, at)
    local all, room = M.all, drawer.room(d)
    d.repaint = function() M.draw(d, d.others and d.others[drawer.row(d)] and d.others[drawer.row(d)].path) end
    local leave = d.up and 'back' or 'close'
    if not all then
      d.others = nil
      return drawer.paint(d, {}, nil, {
        head = { {}, { chunk('?  ', 'SfAsk'), chunk('Git could not list the worktrees.', 'SfDirty'), chunk(' There may be some. '), chunk('r', 'SfText'), chunk(' tries again.') } },
        quiet = true, about = { { chunk('Worktrees unknown', 'SfPreviewAt') } }, mode = 'worktrees', hints = 'r refresh · Esc ' .. leave,
      })
    end
    local empty = changes.ready and #changes.rows == 0
    local others, since = #all.others, all.asked and ' since your message at ' .. clock(all.asked) or ''
    if others == 0 then
      d.others = nil
      return drawer.paint(d, {}, nil, {
        head = { {}, { chunk('No other worktrees.', 'SfText'), chunk(' Git lists only this checkout.') } }, quiet = true,
        about = { { chunk('No other worktrees', 'SfPreviewAt') } }, mode = 'worktrees', hints = 'r refresh · Esc ' .. leave,
      })
    end
    local narrow = room < 90
    local about, count = {}, all.changed > 0 and plural(all.changed, 'worktree') .. ' changed' or plural(others, 'other worktree')
    local tail = all.changed > 0 and since or all.asked and ', none changed' .. since or ''
    if d.auto and empty then
      local bold = chunk('Nothing uncommitted here', 'SfPreviewAt')
      about = { { bold, chunk('   ' .. count .. tail) }, { bold, chunk('   ' .. count) }, { bold } }
    else
      local bold = chunk(plural(others, 'other worktree'), 'SfPreviewAt')
      local rest = all.changed > 0 and '   ' .. all.changed .. ' changed' .. since or all.asked and '   none changed' .. since or ''
      about = { { bold, chunk(rest) }, { bold } }
    end

    -- Columns: commits, files, and what Pi or a window has to do with it. The remote is at the right edge.
    local rows, wide = {}, { 0, 0, 0 }
    local shown = {}
    local function cells(w)
      local a, ag = commits(all, w, narrow)
      local b, bg = files(w)
      if narrow then b = b:gsub(' uncommitted$', '') end
      return { { a, ag }, { b, bg }, { narrow and '' or place(w) } }
    end
    local here = all.here and cells(all.here)
    if here then here[1] = { narrow and 'here' or 'this window' }; here[3] = { '' } end
    for i, w in ipairs(all.order) do shown[i] = cells(w) end
    for _, row in ipairs(vim.list_extend({ here }, shown)) do
      for i = 1, 3 do wide[i] = math.max(wide[i], fn.strdisplaywidth(row[i][1])) end
    end
    local names = {}
    for i, w in ipairs(all.order) do names[i] = (w.depth > 0 and ('  '):rep(w.depth - 1) .. '└ ' or '') .. fn.strtrans(name(w)) end
    local function text(row, full)
      local out = {}
      for i = 1, 3 do
        local last = i == 3 or narrow and i == 2
        if not (narrow and i == 2) then table.insert(out, { row[i][1] .. (last and '' or (' '):rep(wide[i] - fn.strdisplaywidth(row[i][1]) + 3)), row[i][2] }) end
      end
      return out, full
    end
    local wanted
    for i, w in ipairs(all.order) do
      local right = narrow and shown[i][2] or { remote(all, w) }
      rows[i] = { names[i], text(shown[i]), { { right[1], right[2] or 'SfNote' } }, mark = mark(w) }
      if w.path == at then wanted = i end
    end
    if not wanted then -- where Pi worked last, also after a new message
      local best = 0
      for i, w in ipairs(all.order) do if w.pi and w.pi.last > best then best, wanted = w.pi.last, i end end
    end
    local own = here and { names = fn.strtrans(all.here.branch and short(all.here.branch) or name(all.here)) }
    if own then table.insert(rows, 1, { own.names, text(here), { { narrow and here[2][1] or '', here[2][2] or 'SfNote' } }, mark = { '⎇', 'SfPath' } }) end
    local lines, spans, states, strong = drawer.columns(rows, room)
    local head, groups = { {} }, {}
    if own then
      -- This window is where you are, not something to choose. Its row stands above the list.
      local first, chunks, at_byte = table.remove(lines, 1), {}, 0
      local mine = vim.tbl_filter(function(s) return s[1] == 1 end, spans)
      table.sort(mine, function(a, b) return a[2] < b[2] or a[2] == b[2] and a[3] > b[3] end)
      for _, s in ipairs(mine) do
        if s[2] >= at_byte and s[3] > s[2] then
          if s[2] > at_byte then table.insert(chunks, chunk(first:sub(at_byte + 1, s[2]))) end
          table.insert(chunks, chunk(first:sub(s[2] + 1, s[3]), s[4]))
          at_byte = s[3]
        end
      end
      if narrow then
        local gap = room - drawer.wide(chunks) - fn.strdisplaywidth(here[2][1])
        table.insert(chunks, chunk((' '):rep(math.max(2, gap)) .. here[2][1], here[2][2]))
      end
      table.insert(head, chunks)
      table.remove(states, 1); table.remove(strong, 1)
      local moved = {}
      for _, s in ipairs(spans) do if s[1] > 1 then table.insert(moved, { s[1] - 1, s[2], s[3], s[4] }) end end
      spans = moved
    end
    local group = all.order[1].group
    if group then
      if not narrow then table.insert(head, {}) end
      table.insert(head, { chunk(group) })
    end
    for i, w in ipairs(all.order) do
      if w.group ~= group then groups[i], group = narrow and { w.group } or { '', w.group }, w.group end
    end
    d.others = all.order
    drawer.paint(d, lines, nil, {
      head = head, list = true, line = wanted or 1, spans = spans, states = states, strong = strong, about = about, mode = 'worktrees', groups = groups, half = true, shift = 13, column = 16,
      foot = function(i)
        local w = all.order[i]
        return details(all, w, narrow, w.branch and not lines[i]:find(fn.strtrans(name(w)), 1, true))
      end,
      hints = 'j k move · Enter look · Esc ' .. leave .. ' · v select · } details · ' .. (d.auto and 'S next scope · ' or '') .. 'r refresh · Tab next tab',
    })
  end

  -- What S goes through for another worktree: this stage, all of it, then what is not committed.
  function M.scopes(w)
    local all, out = M.all, {}
    if w.missing then return out end
    if w.parent then table.insert(out, { commit = w.start, since = short(w.parent) }) end
    if w.root and all and all.base then table.insert(out, { commit = w.root, since = all.base }) end
    table.insert(out, { commit = 'all' })
    return out
  end

  changes.on_visible = function() if uv.hrtime() - when > 30e9 or news() ~= heard then M.read() end end
  api.nvim_create_autocmd({ 'VimEnter', 'FocusGained' }, {
    group = api.nvim_create_augroup('SourceFirstWorktrees', { clear = true }),
    callback = function() if uv.hrtime() - when > 3e9 or when == 0 then M.read() end end,
  })
  api.nvim_create_user_command('SourceBase', function(input)
    changes.run({ helper, 'worktrees', 'base', input.args ~= '' and input.args or nil }, { timeout = 5000, limit = 4096 }, function(code)
      if code ~= 0 then return vim.notify('No branch named ' .. input.args .. ' here.', vim.log.levels.WARN) end
      vim.notify(input.args ~= '' and 'Worktrees are compared with ' .. input.args .. '.' or 'Worktrees are compared with the default branch.')
      M.read()
    end)
  end, { nargs = '?', desc = 'Compare worktrees with this branch; without a name, the default one' })
  return M
end
