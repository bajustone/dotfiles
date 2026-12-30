-- Read the paired lead while this drawer is visible. The only actions here are
-- explicitly confirmed changes to that lead's tool gate, never child controls.
local api, fn = vim.api, vim.fn
local helper = fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h') .. '/context.py'
local colors = { active = 'SfAgent', complete = 'SfNew', failed = 'SfGone', rejected = 'SfGone' }

local function request(kind, ticket, done)
  local input = { version = 1, kind = kind, ticket = ticket, pid = fn.getpid(), parent = vim.uv.os_getppid() }
  vim.system({ 'python3', '-B', helper }, {
    stdin = vim.json.encode(input), text = true, timeout = 5500,
  }, vim.schedule_wrap(function(result)
    if result.code == 0 then return done(result.stdout) end
    local msg = vim.trim(result.stderr or '')
    done(nil, msg ~= '' and fn.strtrans(msg) or 'No response from the paired lead.')
  end))
end

local function decode(text)
  local ok, data = pcall(vim.json.decode, text or '', { luanil = { object = true } })
  if not ok or type(data) ~= 'table' or data.version ~= 1 or type(data.observed) ~= 'number'
    or type(data.lead) ~= 'table' or type(data.lead.ticket) ~= 'string' or type(data.lead.held) ~= 'boolean'
    or type(data.rows) ~= 'table' or not vim.islist(data.rows) then return end
  return data
end

local function activity(data)
  if not data.total then return 'Child status unavailable' end
  local text = data.total .. ' active'
  if data.omitted > 0 then text = text .. ' · ' .. data.omitted .. ' omitted' end
  return data.partial and text .. ' · recent results limited' or text
end

return function(drawer)
  local function visible(d)
    return drawer.alive(d) and api.nvim_win_get_tabpage(d.win) == api.nvim_get_current_tabpage()
  end

  local function show(d, data, failure)
    local look = { hints = 'r refresh · Tab next', wrap = true }
    if not data then
      drawer.counts.agents, d.data = '?', nil
      return drawer.paint(d, { ' ' .. failure }, { 'SfAsk' }, look)
    end
    local lead = data.lead
    drawer.counts.agents = data.total or '?'
    local at = os.date('%H:%M:%S', math.floor(data.observed / 1000))
    data.observed = nil -- A fresh sample need not disturb the cursor or redraw the body.
    local status = lead.held and 'Lead tools held' or 'Lead ' .. lead.state
    look.about = { { { status, lead.held and 'SfAsk' or 'SfNote' }, { ' · ' .. at, 'SfNote' } }, { { status, 'SfAsk' } } }
    if vim.deep_equal(data, d.data) then
      d.about = look.about
      vim.cmd.redrawstatus()
      return
    end
    local i = api.nvim_win_get_cursor(d.win)[1]
    local selected = d.data and d.data.rows[i]
    d.data = data
    local action = lead.held and 'H hand back' or 'T take over'
    look.hints = action .. ' · r refresh · Tab next'
    local summary = activity(data)
    local first = { summary .. ' · Lead ' .. lead.id .. ' · ' .. lead.state .. ' · ' .. lead.model,
      data.total == 0 and 'SfNote' or 'SfAsk' }
    local warning = lead.held and { 'New lead tools blocked · existing work can continue · no lock', 'SfAsk' } or nil
    if #data.rows == 0 then
      look.note = { { 'Lead ' .. lead.id .. ' · ' .. lead.state .. ' · ' .. lead.model }, warning }
      return drawer.paint(d, { data.total == 0 and ' No active children reported.' or ' ' .. summary }, nil, look)
    end
    local rows, notes = {}, {}
    for n, item in ipairs(data.rows) do
      if selected and item.id == selected.id then look.line = n end
      rows[n] = { item.name, item.subject, item.state, colors[item.state] or 'SfAsk' }
      notes[n] = { first, warning }
      for _, line in ipairs(item.detail) do table.insert(notes[n], { line }) end
    end
    look.notes, look.wrap = notes, false
    local lines
    lines, look.spans, look.states = drawer.columns(rows)
    drawer.paint(d, lines, nil, look)
  end

  return function()
    local d = drawer.open('agents', 'agents')
    drawer.counts.agents = '?'
    drawer.paint(d, { ' Reading the paired lead…' }, nil, { hints = 'r refresh · Tab next' })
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
        d.refreshing = true
        d.about = { { { 'Refreshing…', 'SfNote' } } }
        vim.cmd.redrawstatus()
      end
      d.revision = d.revision + 1
      local revision = d.revision
      request('inspect', nil, function(result, failure)
        if not drawer.alive(d) or revision ~= d.revision then return end
        d.refreshing = false
        if visible(d) then
          show(d, decode(result), failure or 'Update the paired Pi adapter for live status. F7 still works in Pi.')
        end
        later(revision)
      end)
    end
    local function confirm(hold)
      local data = d.data
      if not data or d.changing or d.refreshing then return end
      local lead = data.lead
      if hold == lead.held then return end
      if not hold and lead.busy then return vim.notify('Wait for the lead and its queue before handback.', vim.log.levels.WARN) end
      -- Freeze this prompt's target, not the row number or the current pane.
      d.changing, d.revision = true, d.revision + 1
      local action = hold and 'Take over: block new lead tools until handback or Pi reload/exit?'
        or 'Hand back: allow new lead tools? Nothing will be sent or restarted.'
      local message = action .. '\nLead ' .. lead.id .. ' · ' .. lead.state .. ' · ' .. activity(data)
        .. '\nExisting tools and children can still write. This is not a lock.'
      if fn.confirm(message, '&Yes\n&Cancel', 2) ~= 1 then
        d.changing = false
        return inspect()
      end
      if not visible(d) then
        d.changing = false
        return later(d.revision)
      end
      drawer.counts.agents = '?'
      d.data = nil
      drawer.paint(d, { hold and ' Hold requested…' or ' Handback requested…' }, nil, {})
      request(hold and 'hold' or 'release', lead.ticket, function(result, failure)
        d.changing = false
        if not result then vim.notify('Lead control not confirmed: ' .. failure, vim.log.levels.WARN)
        else vim.notify(vim.trim(result)) end
        if visible(d) then inspect() elseif drawer.alive(d) then later(d.revision) end
      end)
    end
    drawer.bind(d, 'r', function() inspect(true) end, 'Refresh')
    drawer.bind(d, 'T', function() confirm(true) end, 'Take over: hold new lead tool calls')
    drawer.bind(d, 'H', function() confirm(false) end, 'Hand back: allow new lead tool calls')
    inspect()
  end
end
