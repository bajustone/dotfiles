-- What Pi reports about the steps of the plan, drawn beside them. It is never text in the plan, so it
-- cannot get into what you type, its undo history or what you hand over next.
local api, fn, uv = vim.api, vim.fn, vim.uv
local ns = api.nvim_create_namespace('SourceFirstProgress')
local M = {}
local cache = {}

local looks = {
  working = { '◐', 'working', 'SfAgent' }, done = { '✓', 'done', 'SfPassed' }, blocked = { '!', 'blocked', 'SfAsk' },
  too_big = { '!', 'too big', 'SfAsk' }, stopped = { '■', 'stopped', 'SfAsk' }, unreported = { '?', 'no report', 'SfAsk' },
}

-- Whole minutes once there is one: this is read from time to time, not watched.
function M.time(ms)
  local s = math.max(0, math.floor(ms / 1000))
  if s < 60 then return s .. 's' end
  if s < 3600 then return math.floor(s / 60) .. 'm' end
  if s < 86400 then return ('%dh %02dm'):format(math.floor(s / 3600), math.floor(s / 60) % 60) end
  return ('%dd %dh'):format(math.floor(s / 86400), math.floor(s / 3600) % 24)
end

local function now()
  local sec, usec = uv.gettimeofday()
  return sec * 1000 + math.floor(usec / 1000)
end

-- The number is left out, so that a step keeps its result when you move or renumber it.
local function digest(lines, step)
  local text = step.title .. '\n' .. table.concat(vim.list_slice(lines, step.first + 1, step.last), '\n')
  return fn.sha256((text:gsub('%s+$', '')))
end

--- Pi can only fill in a record that exists. Returns its ID, or nothing if the disk refuses.
function M.new(dir, lines, step)
  local bytes = uv.random(4)
  local id = bytes and bytes:gsub('.', function(char) return ('%02x'):format(char:byte()) end)
  if not id or not pcall(fn.mkdir, dir, 'p', 448) then return end -- 0700
  local fd = uv.fs_open(dir .. '/' .. id .. '.json', 'wx', 384) -- 0600
  if not fd then return end
  local text = vim.json.encode({ version = 1, step = step.number, digest = digest(lines, step) })
  local written = uv.fs_write(fd, text)
  uv.fs_close(fd)
  if written == #text then return id end
  M.drop(dir, id)
end

function M.drop(dir, id) uv.fs_unlink(dir .. '/' .. id .. '.json') end

--- True when nothing is left. Pi can be writing at this moment, so try more than once.
function M.clear(dir)
  cache = {}
  for _ = 1, 3 do
    if not uv.fs_stat(dir) then return true end
    pcall(vim.fs.rm, dir, { recursive = true, force = true })
  end
  return not uv.fs_stat(dir)
end

local function whole(value) return value == nil or type(value) == 'number' end
local function read(path)
  local file = io.open(path)
  if not file then return end
  local ok, step = pcall(vim.json.decode, file:read(16384) or '', { luanil = { object = true } })
  file:close()
  if ok and type(step) == 'table' and step.version == 1 and looks[step.status] and type(step.step) == 'string'
    and type(step.digest) == 'string' and type(step.at) == 'number' and whole(step.since) and whole(step.spent) and whole(step.pid)
    and (step.note == nil or type(step.note) == 'string') then return step end
end

local function records(dir)
  local found, kept = {}, {}
  for name, kind in vim.fs.dir(dir) do
    if kind == 'file' and name:match('^%x%x%x%x%x%x%x%x%.json$') then
      local s = uv.fs_stat(dir .. '/' .. name)
      local stamp = s and table.concat({ s.ino, s.size, s.mtime.sec, s.mtime.nsec }, ':')
      local old = cache[name]
      kept[name] = old and old.stamp == stamp and old or stamp and { stamp = stamp, step = read(dir .. '/' .. name) } or nil
      if kept[name] and kept[name].step then table.insert(found, kept[name].step) end
    end
  end
  cache = kept
  return found
end

--- The latest report for each step of the plan, by the text that was handed over. A report on an older
--- text of the step with that number is stale.
function M.steps(dir, lines, plan)
  local all, here, out, time = records(dir), {}, {}, now()
  for i, step in ipairs(plan.steps) do
    out[i] = { digest = digest(lines, step) }
    here[out[i].digest] = true
  end
  for i, step in ipairs(plan.steps) do
    local same, older
    for _, record in ipairs(all) do
      if record.digest == out[i].digest then
        if not same or record.at > same.at then same = record end
      elseif record.step == step.number and not here[record.digest] and (not older or record.at > older.at) then older = record end
    end
    local record = same or older
    if record then
      local status, spent = record.status, record.spent or 0
      -- Pi was killed. When is not known, so count up to what it last said.
      if record.since and record.pid and uv.kill(record.pid, 0) ~= 0 then
        status, spent = 'stopped', spent + math.max(0, record.at - record.since)
      elseif record.since then spent = spent + time - record.since end
      out[i] = { status = status, stale = not same, spent = spent, note = record.note, ago = time - record.at }
    end
  end
  return out
end

function M.words(report)
  local look = looks[report.status]
  local said = look[2] .. ' · ' .. M.time(report.spent)
  if not report.stale then return look[1] .. ' ' .. said, look[3] end
  if report.status == 'working' then return look[1] .. ' ' .. said .. ' · you changed this step since', 'SfAsk' end
  return '↶ stale · was ' .. said, 'SfNote'
end

local function summary(plan, reports)
  local done, more, seen = 0, {}, false
  for i, step in ipairs(plan.steps) do
    local r = reports[i]
    if r.status then
      seen = true
      if r.status == 'done' and not r.stale then done = done + 1
      elseif r.status == 'working' then
        table.insert(more, step.number .. ' working ' .. M.time(r.spent) .. (r.note and ' · last report ' .. M.time(r.ago) .. ' ago' or ''))
      elseif not r.stale and r.status ~= 'done' then table.insert(more, step.number .. ' ' .. looks[r.status][2]) end
    end
  end
  if not seen then return '', '' end
  local short = done .. '/' .. #plan.steps .. ' done'
  return table.concat({ short, unpack(more) }, ' · '), short
end

--- Draw it. Only what differs is set again, so an unchanged plan is not redrawn under your cursor.
function M.show(buf, dir, lines, plan)
  local reports, want = M.steps(dir, lines, plan), {}
  for i, step in ipairs(plan.steps) do
    if reports[i].status then
      local text, look = M.words(reports[i])
      table.insert(want, { step.first - 1, text, look, reports[i].note and '  ' .. reports[i].note or '' })
    end
  end
  local have = {}
  for _, mark in ipairs(api.nvim_buf_get_extmarks(buf, ns, 0, -1, { details = true })) do
    local parts = mark[4].virt_text
    table.insert(have, { mark[2], vim.trim(parts[1][1]), parts[1][2], parts[2][1] })
  end
  if not vim.deep_equal(want, have) then
    api.nvim_buf_clear_namespace(buf, ns, 0, -1)
    for _, w in ipairs(want) do
      api.nvim_buf_set_extmark(buf, ns, w[1], 0, {
        virt_text = { { '  ' .. w[2], w[3] }, { w[4], 'SfNote' } }, virt_text_pos = 'eol', hl_mode = 'combine',
      })
    end
  end
  local long, short = summary(plan, reports)
  if vim.b[buf].sf_plan_progress ~= long then
    vim.b[buf].sf_plan_progress, vim.b[buf].sf_plan_done = long, short
    vim.cmd('redrawstatus!')
  end
  return reports
end
return M
