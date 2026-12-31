-- Only an explicit key captures buffer text. No registers, writes or terminal paste.
local helper = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h') .. '/run'
local pending = false

local function busy()
  if pending then vim.notify('Pi: previous request still pending', vim.log.levels.WARN) end
  return pending
end

-- failed: called when Pi did not take it, or may not have.
local function send(request, done, failed)
  if busy() then return failed and failed() end
  -- A native TUI can launch a separate --embed child for the editor core.
  request.pid, request.parent = vim.fn.getpid(), vim.uv.os_getppid()
  if request.text and (#request.text > 32768 or request.text:find('%z')) then
    return vim.notify('Pi: choose up to 32 KiB of text', vim.log.levels.WARN)
  end
  pending = true
  local op, finish = SourceFirstLog.request(request.kind)
  request.op = op
  vim.system({ helper, 'context' }, {
    stdin = vim.json.encode(request), text = true, timeout = 5500, -- the helper gives up first, and can say why
  }, vim.schedule_wrap(function(result)
    pending = false
    finish(result)
    local ok = result.code == 0
    if ok and done then return done(vim.json.decode(result.stdout, { luanil = { object = true } })) end
    if not ok and failed then failed() end
    local message = vim.trim((ok and result.stdout or result.stderr) or '')
    if message == '' then message = 'Request timed out; check Pi before retrying' end
    vim.notify('Pi: ' .. message, ok and vim.log.levels.INFO or vim.log.levels.WARN)
  end))
end

local function share(kind, visual)
  if busy() then return end
  local request = { kind = kind }
  if kind ~= 'focus' then
    if vim.b.sf_plan then
      return vim.notify('Plan: Space pr stages this step, Space pR all of it', vim.log.levels.WARN)
    end
    request.path = vim.api.nvim_buf_get_name(0)
    if vim.bo.buftype ~= '' or request.path == '' then
      return vim.notify('Pi: open a named source buffer first', vim.log.levels.WARN)
    end
    request.modified = vim.bo.modified
    if kind ~= 'path' then
      local cursor = vim.fn.getpos('.')
      request.first, request.last = cursor[2], cursor[2]
      if visual then
        local start = vim.fn.getpos('v')
        if math.abs(start[2] - cursor[2]) > 32768 then
          return vim.notify('Pi: choose up to 32 KiB of text', vim.log.levels.WARN)
        end
        local opts = { type = vim.fn.mode(), exclusive = vim.o.selection == 'exclusive' }
        local rows = vim.fn.getregion(start, cursor, opts)
        request.first = math.min(start[2], cursor[2])
        request.last = request.first + #rows - 1
        request.text = table.concat(rows, '\n')
      elseif kind == 'code' then
        request.text = vim.api.nvim_get_current_line()
      end
    end
  end
  send(request)
end

local function map(mode, key, kind, label)
  vim.keymap.set(mode, '<leader>p' .. key, function() share(kind, mode == 'x') end, { desc = 'Pi: ' .. label })
end
map('n', 'a', 'code', 'stage current line')
map('x', 'a', 'code', 'stage selection')
map('n', 'b', 'path', 'stage file path')
map('n', 'l', 'location', 'stage file and line number')
map('n', 'i', 'focus', 'focus paired conversation')
-- The same habits as the daily profile: toggle and send selection.
map('n', 'p', 'focus', 'focus paired conversation')
map('x', 's', 'code', 'stage selection')

-- Model and effort of the paired lead, for its current session only. The list and
-- the change are separate requests, so nothing is held while you choose. The endpoint
-- ties them together: another tab or session refuses the choice.
local function pad(text, width) return text .. (' '):rep(math.max(0, width - vim.fn.strdisplaywidth(text))) end
vim.keymap.set('n', '<leader>pm', function()
  send({ kind = 'engine' }, function(engine)
    local width = 0
    for _, m in ipairs(engine.models) do width = math.max(width, vim.fn.strdisplaywidth(m.id)) end
    vim.ui.select(engine.models, {
      prompt = 'Model for this conversation',
      format_item = function(m)
        local now = engine.current and m.provider == engine.current.provider and m.id == engine.current.id
        return pad(m.id, width) .. '  ' .. m.provider .. ' · ' .. table.concat(m.levels, ' / ') .. (now and '  · current' or '')
      end,
    }, function(m)
      if m then send({ kind = 'model', provider = m.provider, id = m.id, endpoint = engine.endpoint }) end
    end)
  end)
end, { desc = 'Pi: choose model' })
vim.keymap.set('n', '<leader>pe', function()
  send({ kind = 'engine' }, function(engine)
    local model = engine.current and engine.models[1]
    if not model then return vim.notify('Pi: choose a model first with Space pm', vim.log.levels.WARN) end
    if #model.levels < 2 then return vim.notify('Pi: ' .. model.id .. ' has no effort levels') end
    vim.ui.select(model.levels, {
      prompt = 'Effort for ' .. model.id,
      format_item = function(level) return level .. (level == engine.level and '  · current' or '') end,
    }, function(level)
      if level then
        send({ kind = 'effort', provider = model.provider, id = model.id, level = level, endpoint = engine.endpoint })
      end
    end)
  end)
end, { desc = 'Pi: choose effort' })
return { send = send }
