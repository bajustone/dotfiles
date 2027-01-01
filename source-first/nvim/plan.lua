-- This task's plan: one Markdown buffer, kept outside the checkout. It is saved while you type, and
-- Space pD removes every copy. Loaded before a session is restored, which can bring its window back.
local api, fn, uv = vim.api, vim.fn, vim.uv
local dir = SourceFirstKeeper.dir
local M = {}
if dir then dir = uv.fs_realpath(dir) or dir end
local file, reports = dir and dir .. '/plan.md', dir and dir .. '/plan-steps'
local proposed = dir and dir .. '/plan-proposal.json'
local here = fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local progress, proposal = dofile(here .. '/progress.lua'), dofile(here .. '/proposal.lua')
local group = api.nvim_create_augroup('SourceFirstPlan', { clear = true })
local start = { '# ', '', '## 1.1 ', 'Result: ', 'Done when: ', 'Not included: ' }

-- Keep these short: Neovim waits for Enter after a message that does not fit on one row.
local function warn(text) vim.notify('Plan: ' .. text, vim.log.levels.WARN) end

local function buffer()
  for _, buf in ipairs(file and api.nvim_list_bufs() or {}) do
    if api.nvim_buf_is_loaded(buf) and api.nvim_buf_get_name(buf) == file then return buf end
  end
end

-- No recovery file, undo file or modeline: the plan itself is the only copy on disk.
api.nvim_create_autocmd({ 'BufReadPre', 'BufNewFile' }, { group = group, callback = function(event)
  if not file or api.nvim_buf_get_name(event.buf) ~= file then return end
  local bo = vim.bo[event.buf]
  bo.swapfile, bo.undofile, bo.modeline = false, false, false
  vim.b[event.buf].sf_plan = true
  vim.keymap.set('n', 'K', function() M.read_report() end, { buffer = event.buf, desc = 'Plan: read the report on this step' })
  if event.event ~= 'BufNewFile' then return end
  -- Something to fill in. It becomes a plan with your first edit.
  local levels = bo.undolevels
  bo.undolevels = -1
  api.nvim_buf_set_lines(event.buf, 0, -1, false, start)
  bo.undolevels, bo.modified = levels, false
end })

--- Write what was typed. keep.lua asks before it notes the session, and before Neovim exits.
function M.save()
  local buf = buffer()
  if not buf or not vim.bo[buf].modified then return true end
  local ignored = vim.o.eventignore
  local ok = pcall(function()
    fn.mkdir(dir, 'p', 448) -- 0700
    local fd = not uv.fs_stat(file) and uv.fs_open(file, 'wx', 384) -- 0600
    if fd then uv.fs_close(fd) end
    vim.o.eventignore = 'BufWritePre' -- a formatter would move the text you are typing
    api.nvim_buf_call(buf, function() vim.cmd('silent lockmarks write!') end)
  end)
  vim.o.eventignore = ignored
  if not ok and not vim.b[buf].sf_plan_failed then warn('not saved. Check the disk; it is tried again when you type.') end
  vim.b[buf].sf_plan_failed = not ok
  return ok
end

-- Take the plan off the screen, and go back to the tab you came from.
local function leave(win)
  local tab = api.nvim_win_get_tabpage(win)
  local others = vim.tbl_filter(function(other)
    return other ~= win and api.nvim_win_get_config(other).relative == '' and vim.bo[api.nvim_win_get_buf(other)].buftype == ''
  end, api.nvim_tabpage_list_wins(tab))
  if #others > 0 then return api.nvim_win_close(win, false) end
  if #api.nvim_list_tabpages() == 1 then
    return api.nvim_win_call(win, function() if not pcall(vim.cmd, 'silent buffer #') then vim.cmd.enew() end end)
  end
  if api.nvim_get_current_tabpage() == tab then
    local last = fn.tabpagenr('#')
    vim.cmd(last > 0 and 'tabnext ' .. last or 'tabprevious')
  end
  vim.cmd('tabclose ' .. api.nvim_tabpage_get_number(tab))
end

-- A step is a heading such as "## 1.1 Retry failed refunds", up to the next heading of its size or larger.
-- What comes before the first of those is the title and the objective. Code blocks can hold anything.
local function parse(lines)
  local plan, fence, step, intro = { steps = {}, intro = #lines }, nil, nil, true
  for i, line in ipairs(lines) do
    local mark = line:match('^ ? ? ?(```+)[^`]*$') or line:match('^ ? ? ?(~~~+)')
    if fence then
      if mark and mark:sub(1, 1) == fence:sub(1, 1) and #mark >= #fence and line:match('^[ `~]+%s*$') then
        fence, plan.unclosed = nil, nil
      end
    elseif mark then
      fence, plan.unclosed = mark, i
    else
      local level, text = line:match('^(##?)%s+(.-)%s*$')
      if level and (level == '##' or not intro) then
        if intro then intro, plan.intro = false, i - 1 end
        if step then step.last = i - 1 end
        if plan.later then plan.later.last = plan.later.last or i - 1
        elseif level == '##' and text:lower() == 'later' then plan.later = { first = i } end
        local number, title = text:match('^(%d[%d.]*)%s*(.*)$')
        step = level == '##' and number and { first = i, last = #lines, number = (number:gsub('%.+$', '')), title = title } or nil
        if step then table.insert(plan.steps, step) end
      elseif level and not plan.title and text ~= '' then plan.title = text end
    end
  end
  if plan.later then plan.later.last = plan.later.last or #lines end
  return plan
end

-- Read what Pi proposes over the plan, as it would be there. Your answer settles it; Esc does not.
local shown
local function consider(p)
  shown = p.id
  local buf = buffer()
  local function merged()
    local lines = api.nvim_buf_get_lines(buf, 0, -1, false)
    return proposal.merge(lines, parse, p, vim.deep_equal(lines, start) or not table.concat(lines):find('%S'))
  end
  local offer = merged()
  if offer.unclosed then return warn('the code block on line ' .. offer.unclosed .. ' has no end. Close it first') end
  proposal.show(offer, function(answer)
    local now = proposal.pending(proposed)
    if not now or now.id ~= p.id then return warn('Pi has changed its proposal. Space pn reads it again') end
    if answer == 'accept' then
      if not api.nvim_buf_is_loaded(buf) then return end
      local new = merged() -- the plan can have changed while you read
      proposal.apply(buf, new.lines)
      for _, win in ipairs(fn.win_findbuf(buf)) do api.nvim_win_set_cursor(win, { new.row, 0 }) end
      if not M.save() then return end -- it is still offered
    end
    uv.fs_unlink(proposed)
    vim.b[buf].sf_plan_proposal = nil
    vim.notify(answer == 'accept' and 'Plan: added. u takes it back, Space pr hands over a step' or 'Plan: declined. Tell Pi what to change')
  end)
end

local function open()
  if not file then return warn('open this project with source-first to keep one') end
  local waiting = proposal.pending(proposed)
  if api.nvim_buf_get_name(0) == file then
    if waiting and waiting.id ~= shown then return consider(waiting) end
    M.save()
    return leave(api.nvim_get_current_win())
  end
  local buf = buffer()
  local win = buf and fn.win_findbuf(buf)[1]
  if win then
    api.nvim_set_current_win(win)
    return waiting and consider(waiting)
  end
  local fresh = not buf and not uv.fs_stat(file)
  vim.cmd('tabedit ' .. fn.fnameescape(file))
  if fresh then api.nvim_win_set_cursor(0, { 1, #start[1] - 1 }) end
  if waiting then consider(waiting) end
end

local fields = { result = true, ['done when'] = true, ['not included'] = true, notes = true }
-- Whether something is written after "Result:", on that line or below it.
local function filled(lines, step, name)
  local inside = false
  for i = step.first + 1, step.last do
    local label, rest = lines[i]:match('^[%s%*_%-]*(%a[%a ]-)[%*_]*:[%*_]*%s*(.*)$')
    if label and fields[label:lower()] then
      inside = label:lower() == name
      if inside and rest ~= '' then return true end
    elseif inside and lines[i]:find('%S') then return true end
  end
  return false
end

local function stage(name, lines, step, whole)
  local text = (table.concat(lines, '\n'):gsub('%s+$', ''))
  if #text > 32768 then return warn('that is more than 32 KiB. Pi needs a shorter one') end
  local handoff = step and progress.new(reports, whole, step)
  if step and not handoff then return warn('not handed over. Check the disk') end
  SourceFirstPi.send({
    kind = 'plan', name = fn.strcharpart(name, 0, 120), step = step and step.number, handoff = handoff, text = text,
  }, nil, handoff and function() progress.drop(reports, handoff) end)
end

-- The step under the cursor, with the title and objective. Never the other steps.
local function stage_step()
  if not vim.b.sf_plan then return warn('put the cursor in a step first. Space pn opens the plan') end
  local lines, row, found = api.nvim_buf_get_lines(0, 0, -1, false), fn.line('.'), nil
  local plan = parse(lines)
  local count = {}
  for _, step in ipairs(plan.steps) do
    count[step.number] = (count[step.number] or 0) + 1
    if row >= step.first and row <= step.last then found = step end
  end
  if plan.unclosed and (not found or plan.unclosed >= found.first and plan.unclosed <= found.last) then
    return warn('the code block on line ' .. plan.unclosed .. ' has no end')
  end
  if not found then return warn('no step here. One starts like "## 1.1 Retry refunds"') end
  local name = 'step ' .. found.number
  if count[found.number] > 1 then return warn('more than one step is numbered ' .. found.number) end
  if found.title == '' then return warn(name .. ' has no name yet') end
  if not filled(lines, found, 'result') then return warn(name .. ' has no "Result:" yet') end
  if not filled(lines, found, 'done when') then return warn(name .. ' has no "Done when:" yet') end
  local part = vim.list_slice(lines, 1, plan.intro)
  while part[#part] and not part[#part]:find('%S') do table.remove(part) end
  if #part > 0 then table.insert(part, '') end
  stage(found.number .. ' ' .. found.title, vim.list_extend(part, vim.list_slice(lines, found.first, found.last)), found, lines)
end

local function stage_plan()
  local buf = buffer()
  local lines = buf and api.nvim_buf_get_lines(buf, 0, -1, false) or file and uv.fs_stat(file) and fn.readfile(file)
  if not lines or vim.deep_equal(lines, start) or not table.concat(lines):find('%S') then return warn('there is nothing in it yet') end
  stage(parse(lines).title or 'Untitled plan', lines)
end

-- Pi cannot open anything here. Say once that something waits, wherever you are.
local told
local function announce()
  local p = proposal.pending(proposed)
  local buf = buffer()
  local text = p and 'Pi proposes ' .. proposal.count(p) or nil
  if buf and vim.b[buf].sf_plan_proposal ~= text then
    vim.b[buf].sf_plan_proposal = text
    vim.cmd('redrawstatus!')
  end
  if p and p.id ~= told and p.id ~= shown then vim.notify(text .. ' for the plan · Space pn reads them') end
  told = p and p.id
end

-- Look for reports only while the plan is on the screen.
local function refresh()
  local buf = buffer()
  if not buf or #fn.win_findbuf(buf) == 0 then return end
  local lines = api.nvim_buf_get_lines(buf, 0, -1, false)
  local plan = parse(lines)
  return progress.show(buf, reports, lines, plan), plan
end
if file then
  api.nvim_create_autocmd({ 'BufWinEnter', 'TextChanged', 'InsertLeave' }, { group = group, callback = function(event)
    if vim.b[event.buf].sf_plan then refresh() end
  end })
  uv.new_timer():start(2000, 2000, vim.schedule_wrap(function() announce(); refresh() end))
end

-- All that Pi said about the step under the cursor. Press K again to go into it, for example to yank it.
local function read_report()
  local found, plan = refresh()
  local row = fn.line('.')
  for i, step in ipairs(plan and plan.steps or {}) do
    if row >= step.first and row <= step.last then
      local report = found[i]
      if not report.status then return warn('nothing reported on step ' .. step.number .. ' yet') end
      local lines = { (progress.words(report)), '', report.note or 'No note.', '', 'Last change ' .. progress.time(report.ago) .. ' ago' }
      vim.lsp.util.open_floating_preview(lines, '', { focus_id = 'sf_plan', border = 'single', wrap = true, max_width = 80 })
      return
    end
  end
  warn('no step here')
end

local function discard()
  local buf = buffer()
  if not (buf and vim.bo[buf].modified) and not (file and uv.fs_stat(file)) then return warn('this task has none') end
  local said = { 'Delete this task’s plan?', 'It cannot be undone. Your code, and what you already sent to Pi, stay as they are.' }
  local lines = buf and api.nvim_buf_get_lines(buf, 0, -1, false) or fn.readfile(file)
  local plan = parse(lines)
  for i, report in ipairs(progress.steps(reports, lines, plan)) do
    if report.status == 'working' then table.insert(said, 'Pi works on step ' .. plan.steps[i].number .. ' and goes on with it.') end
  end
  if not SourceFirstConfirm({
    title = 'Discard plan',
    said = said,
    yes = 'Discard', does = 'discard',
  }) then return end
  buf = buffer()
  if buf then
    for _, win in ipairs(fn.win_findbuf(buf)) do leave(win) end
    api.nvim_buf_delete(buf, { force = true })
  end
  for _, path in ipairs({ file, file .. '~', proposed }) do uv.fs_unlink(path) end
  for name in vim.fs.dir(dir) do if name:match('^plan%-interview%-') then uv.fs_unlink(dir .. '/' .. name) end end
  SourceFirstKeeper.save() -- the kept session no longer names it
  if not progress.clear(reports) or uv.fs_stat(file) then return warn('could not delete all of it in ' .. dir) end
  vim.notify('Plan discarded.')
end

M.read_report = read_report
vim.keymap.set('n', '<leader>pn', open, { desc = 'Plan: open or hide' })
vim.keymap.set('n', '<leader>pr', stage_step, { desc = 'Plan: stage this step' })
vim.keymap.set('n', '<leader>pR', stage_plan, { desc = 'Plan: stage all of it' })
vim.keymap.set('n', '<leader>pD', discard, { desc = 'Plan: discard' })
return M
