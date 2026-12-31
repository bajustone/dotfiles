-- Read the paired lead while this drawer is visible. The only actions here are
-- explicitly confirmed changes to that lead's tool gate, never child controls.
local api, fn = vim.api, vim.fn
local helper = fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h') .. '/run'
local states = { active = { '◐', 'SfChanged' }, complete = { '●', 'SfAgent' }, failed = { '⊗', 'SfGone' }, rejected = { '⊗', 'SfGone' } }
local leads = {
  working = { '◐', 'SfChanged' }, waiting = { '?', 'SfAsk' }, done = { '●', 'SfAgent' }, error = { '⊗', 'SfGone' },
  stopped = { '■', 'SfNote' }, idle = { '○', 'SfNote' },
}
local labels = { 'Now', 'Goal', 'Model', 'Started', 'May do' }

local function request(kind, ticket, done)
  local op, finish = SourceFirstLog.request(kind)
  local input = { version = 1, op = op, kind = kind, ticket = ticket, pid = fn.getpid(), parent = vim.uv.os_getppid() }
  vim.system({ helper, 'context' }, {
    stdin = vim.json.encode(input), text = true, timeout = 5500,
  }, vim.schedule_wrap(function(result)
    finish(result)
    if result.code == 0 then return done(result.stdout) end
    local msg = vim.trim(result.stderr or '')
    msg = fn.strtrans(msg:match('^[^\n]*')):gsub('^source%-first: ', ''):gsub('^%l', string.upper):gsub('([^.])$', '%1.')
    done(nil, msg ~= '' and msg or 'No response from the paired lead.')
  end))
end

local function decode(text)
  local ok, data = pcall(vim.json.decode, text or '', { luanil = { object = true } })
  if not ok or type(data) ~= 'table' or data.version ~= 1 or type(data.observed) ~= 'number'
    or type(data.lead) ~= 'table' or type(data.lead.id) ~= 'string' or type(data.lead.ticket) ~= 'string'
    or type(data.lead.held) ~= 'boolean'
    or type(data.rows) ~= 'table' or not vim.islist(data.rows) then return end
  -- An older Pi does not say who its prompt goes to. The task is not a substitute.
  local name = type(data.lead.name) == 'string' and vim.trim(fn.strtrans(data.lead.name)) or ''
  data.lead.name = name ~= '' and name or nil
  return data
end

local function activity(data)
  return data.total and data.total .. ' active' or 'Child status unavailable'
end

-- Pi labels most lines itself. The model comes first and has no label.
local function details(item)
  local known, said = {}, {}
  for i, line in ipairs(item.detail) do
    local label, value = line:match('^(%a+): (.+)$')
    if label and vim.list_contains(labels, label) then known[label] = value
    elseif line:match('^Permissions ') then known['May do'] = line
    elseif i == 1 and item.state == 'active' then known.Model = line
    else table.insert(said, line) end
  end
  return known, said
end

return function(drawer)
  local task
  local function visible(d)
    return drawer.alive(d) and api.nvim_win_get_tabpage(d.win) == api.nvim_get_current_tabpage()
  end
  -- A conversation can be renamed or replaced within its task, so each is named for what it is.
  local function identity(lead)
    return 'Conversation ' .. (lead.name or 'name not reported') .. (task and ' · task ' .. task or '') .. ' · session ' .. lead.id
  end

  -- Everything that is not an entry: a mark, a state in bold and what it means. Nothing here
  -- is ever cut; a narrow drawer gets more lines.
  local function block(d, mark, title, group, lines)
    local said = vim.list_extend({ { mark, group }, { '  ' }, { title, group == 'SfAsk' and 'SfDirty' or 'SfPreviewAt' }, { lines[1] and lines[1][1] and '   ' or '' } }, lines[1] or {})
    local head = vim.list_extend({ {} }, drawer.wrap(said, drawer.room(d), 3))
    for i = 2, #lines do
      vim.list_extend(head, drawer.wrap(vim.list_extend({ { '   ' } }, lines[i]), drawer.room(d), 3))
    end
    return head
  end

  local function sentence(count, lead, right)
    local bold = { count .. ' active', 'SfPreviewAt' }
    local both = { bold, { '  lead ' .. lead } }
    return { { bold, both[2], right = { { right } } }, both, { bold } }
  end

  -- Without fresh data there is nothing to pick and no target for T or H.
  local function plain(d, mark, title, group, lines, about, hints)
    d.data = nil
    d.repaint = function()
      drawer.paint(d, {}, nil, { head = block(d, mark, title, group, lines), quiet = true, about = about, hints = hints })
    end
    d.repaint()
  end
  local function seen(d) return d.observed and 'last seen ' .. d.observed or '' end

  local function status(d, data)
    local lead, name, released = data.lead, data.lead.name or 'the lead', d.released
    -- The first answer after a handback has the ticket it left. Any later one belongs to another run or conversation.
    if released then released.ticket = released.ticket or lead.ticket end
    local mark, group = unpack(leads[lead.state] or { '?', 'SfAsk' })
    local title, lines = 'Lead ' .. (lead.state == 'waiting' and 'waiting for you' or lead.state), {}
    if lead.held then
      mark, title, group = '■', 'Lead tools held', 'SfAsk'
      lines[1] = { { 'New tool calls by ' .. name .. ' are refused. This is not a lock:', 'SfText' },
        { data.total == 0 and ' running commands, other sessions and your shell can still write.' or ' agents, running commands and your shell can still write.' } }
      if lead.busy then
        lines[2] = { { 'Wait for the lead and its queue before handback.', 'SfAsk' },
          { (lead.state == 'working' or lead.state == 'waiting') and ' F8 in Pi interrupts the lead, not background agents.' or ' Existing work may continue.' } }
      end
    elseif released and released.id == lead.id and released.state == lead.state and released.ticket == lead.ticket then
      mark, title, group = '●', 'Lead tools released', 'SfAgent'
      lines[1] = { { 'New tool calls by ' .. name .. ' are allowed.', 'SfText' },
        { ' Nothing was sent or replayed. What the lead does next is not known here.' } }
    else
      d.released = nil
      lines[1] = { { (lead.name or 'The lead') .. ' can start tools.', 'SfText' },
        { lead.busy and ' T holds its new calls so you can edit; it does not stop agents.' or ' No hold on this session.' } }
    end
    if not data.total then table.insert(lines, { { activity(data) .. '.', 'SfAsk' }, { ' Its agents are unknown, not zero.' } })
    elseif data.total == 0 then table.insert(lines, { { 'No active children reported.' } }) end
    local missing = {}
    if data.omitted > 0 then table.insert(missing, data.omitted .. ' omitted') end
    if data.partial then table.insert(missing, 'recent results limited') end
    if #missing > 0 then table.insert(lines, { { table.concat(missing, ' · ') } }) end
    table.insert(lines, { { identity(lead) } })
    return block(d, mark, title, group, lines)
  end

  -- Three columns, and below them what the current entry reports about itself.
  local function entries(d, rows)
    local room = drawer.room(d)
    local roomy = room >= 90
    local name_at, longest = roomy and 15 or 12, 0
    for _, item in ipairs(rows) do longest = math.max(longest, fn.strdisplaywidth(item.name)) end
    local about_at = name_at + math.min(math.max(longest + 3, 17), math.floor(room * 0.4))
    local lines, spans, notes, strong = {}, {}, {}, {}
    for n, item in ipairs(rows) do
      local mark, group = unpack(states[item.state] or { '?', 'SfAsk' })
      local line = mark .. '  ' .. SourceFirstClip(item.state, name_at - 4)
      table.insert(spans, { n, 0, #line, group })
      line = line .. (' '):rep(name_at - fn.strdisplaywidth(line))
      strong[n] = { #line }
      line = line .. SourceFirstClip(item.name, about_at - name_at - 2)
      strong[n][2] = #line
      table.insert(spans, { n, strong[n][1], #line, 'SfText' })
      line = line .. (' '):rep(about_at - fn.strdisplaywidth(line))
      table.insert(spans, { n, #line, #line + #item.subject, 'SfNote' })
      lines[n] = line .. SourceFirstClip(item.subject, room - about_at)
      spans[#spans][3] = #lines[n]
      local known, said = details(item)
      local label_at, value_at = roomy and name_at or 3, roomy and about_at or name_at
      notes[n] = {}
      local function put(label, value, bright)
        table.insert(notes[n], { { (' '):rep(label_at) .. label, 'SfNote' },
          { (' '):rep(value_at - label_at - #label) .. value, bright and 'SfText' or 'SfNote' }, indent = value_at })
      end
      for _, label in ipairs(labels) do if known[label] then put(label, known[label], label == 'Now') end end
      for _, line in ipairs(said) do put('', line) end
    end
    return lines, spans, notes, strong
  end

  local function show(d, data)
    local lead = data.lead
    d.observed = os.date('%H:%M:%S', math.floor(data.observed / 1000))
    data.observed = nil -- A fresh sample need not disturb the cursor or redraw the body.
    d.lead = lead.id
    local about = sentence(data.total or '?', lead.id .. ' ' .. lead.state, 'as of ' .. d.observed)
    if vim.deep_equal(data, d.data) then
      d.about = about
      vim.cmd.redrawstatus()
      return
    end
    if d.data and d.data.rows[1] then d.selected = d.data.rows[drawer.row(d)].id end
    d.data = data
    d.repaint = function()
      if d.painted == data and data.rows[1] then d.selected = data.rows[drawer.row(d)].id end
      d.painted = data
      local look = { head = status(d, data), about = d.about or about, quiet = #data.rows == 0, list = #data.rows > 0 }
      -- H would only say why not while the lead or its queue is busy; it still does when pressed.
      look.hints = (lead.held and (lead.busy and '' or 'H hand back · ') or 'T take over · ')
        .. (look.list and 'j k move · ' or '') .. 'r refresh · Tab next tab · Esc close'
      local lines
      lines, look.spans, look.notes, look.strong = entries(d, data.rows)
      if look.list then table.insert(look.head, {}) end
      for n, item in ipairs(data.rows) do if item.id == d.selected then look.line = n end end
      drawer.paint(d, lines, nil, look)
    end
    d.about = about
    d.repaint()
  end

  return function()
    local d = drawer.open('agents', 'agents')
    plain(d, '⋮', 'Reading the paired lead…', 'SfNote', {}, sentence('?', '…', ''), 'r refresh · Tab next tab')
    if not task and vim.env.TMUX_PANE then
      vim.system({ 'tmux', 'display-message', '-pt', vim.env.TMUX_PANE, '#{@sf-task}' }, { text = true, timeout = 1000 },
        vim.schedule_wrap(function(result)
          task = vim.trim(result.stdout or ''):match('^%l[%l%d_-]*$')
          if task and drawer.alive(d) then d.repaint() end
        end))
    end
    local inspect
    -- One shot after each reply. Never build a backlog of RPCs or keep a
    -- timer alive after closing/switching tabs. A new request supersedes a late one.
    local function later(revision)
      vim.defer_fn(function()
        if not drawer.alive(d) or revision ~= d.revision then return end
        if not visible(d) or api.nvim_get_current_win() == d.win and api.nvim_get_mode().mode ~= 'n' then return later(revision) end
        local fmt = '#{window_active}:#{session_attached}:#{window_zoomed_flag}:#{pane_active}'
        vim.system({ 'tmux', 'display-message', '-pt', vim.env.TMUX_PANE or '', fmt }, { timeout = 1000 },
          vim.schedule_wrap(function(result)
            if not drawer.alive(d) or revision ~= d.revision then return end
            local where = result.stdout or ''
            if visible(d) and (where:match('^1:[1-9]%d*:0:') or where:match('^1:[1-9]%d*:1:1')) then inspect()
            else later(revision) end
          end))
      end, 2000)
    end
    inspect = function(manual)
      if d.changing or not visible(d) then return end
      if manual then
        d.refreshing, d.released = true, nil
        d.about = { { { 'Refreshing…', 'SfNote' } } }
        vim.cmd.redrawstatus()
      end
      d.revision = d.revision + 1
      local revision = d.revision
      request('inspect', nil, function(result, failure)
        if not drawer.alive(d) or revision ~= d.revision then return end
        d.refreshing = false
        if visible(d) then
          local data = decode(result)
          if data then show(d, data)
          else
            plain(d, '?', 'Lead unavailable', 'SfAsk', {
              { { failure or 'Update the paired Pi adapter for live status. F7 still works in Pi.' } },
              { { 'Retry with r. Its agents are unknown, not zero. If Pi is open, try F7 there.' } },
            }, sentence('?', 'unavailable', seen(d)), 'r refresh · Space pi to paired Pi · Tab next tab')
          end
        end
        later(revision)
      end)
    end
    -- The request may or may not have arrived. Say so until the reader asks again: another
    -- answer in this place would look like a confirmation.
    local function unconfirmed(hold, failure)
      local about = sentence('?', d.lead or 'unknown', seen(d))
      if failure:find('Lead changed', 1, true) then
        return plain(d, '⚠', 'Lead changed', 'SfAsk', { {}, { { 'Target changed. Refresh before confirming.' } } }, about, 'r refresh · Tab next tab · Esc close')
      end
      plain(d, '?', 'Lead control not confirmed', 'SfAsk', hold and { {}, { { failure } },
        { { 'Until then, treat its tools as free to start. T waits for a fresh answer.' } } }
        or { {}, { { 'New lead tools may already be allowed.', 'SfText' } }, { { failure .. ' Refresh to check. A hold was never a file lock.' } } },
        about, 'r refresh · Tab next tab · Esc close')
    end
    local function confirm(hold)
      local data = d.data
      if not data or d.changing or d.refreshing then return end
      local lead = data.lead
      if hold == lead.held then return end
      if not hold and lead.busy then return vim.notify('Wait for the lead and its queue before handback.', vim.log.levels.WARN) end
      -- Freeze this prompt's target, not the row number or the current pane.
      d.changing, d.revision = true, d.revision + 1
      local name = lead.name or 'the lead'
      local agreed = drawer.confirm({
        -- The title is one row of the pop-up; the whole name is in the text, which wraps.
        title = SourceFirstClip((hold and 'Take over ' or 'Hand back ') .. name, math.min(vim.o.columns - 8, 88) - 3), yes = 'Yes', does = hold and 'hold' or 'allow',
        said = {
          hold and 'Take over: block new lead tools until handback or Pi reload/exit?'
            or 'Hand back: allow new lead tools? Nothing will be sent or restarted.',
          identity(lead),
          'Lead ' .. lead.state .. ' · ' .. activity(data),
          'Existing tools and children can still write. This is not a lock.',
        },
      })
      if not agreed then
        d.changing = false
        return inspect()
      end
      if not visible(d) then
        d.changing = false
        return later(d.revision)
      end
      if data.rows[1] then d.selected = data.rows[drawer.row(d)].id end
      plain(d, '⋮', hold and 'Hold requested…' or 'Handback requested…', 'SfChanged',
        { {}, { { 'Waiting for ' .. name .. '. Not confirmed. The count is unknown until it answers.' } } },
        sentence('?', lead.id, ''), 'Tab next tab · Esc close')
      request(hold and 'hold' or 'release', lead.ticket, function(result, failure)
        d.changing = false
        if not result then
          vim.notify('Lead control not confirmed: ' .. failure, vim.log.levels.WARN)
          -- Pi answered and refused, so nothing changed and its state can be read again.
          local refused = failure:find('Wait for the lead', 1, true) or failure:find('Close the Pi', 1, true)
          if not refused then
            if drawer.alive(d) then unconfirmed(hold, failure) end
            return
          end
        else
          d.released = not hold and { id = lead.id, state = lead.state } or nil
          if not visible(d) then vim.notify(vim.trim(result)) end
        end
        if visible(d) then inspect() elseif drawer.alive(d) then later(d.revision) end
      end)
    end
    drawer.bind(d, 'r', function() inspect(true) end, 'Refresh')
    drawer.bind(d, 'T', function() confirm(true) end, 'Take over: hold new lead tool calls')
    drawer.bind(d, 'H', function() confirm(false) end, 'Hand back: allow new lead tool calls')
    inspect()
  end
end
