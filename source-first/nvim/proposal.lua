-- Steps that Pi proposes for the plan. You read them here first. Only your key makes them text of the plan,
-- as one change that u takes back.
local api, fn, uv = vim.api, vim.fn, vim.uv
local M = {}
local known = {}

local function row(text) return type(text) == 'string' and not text:find('[%z\1-\31]') and #text <= 4000 end
local function rows(list)
  if type(list) ~= 'table' then return false end
  for _, text in ipairs(list) do if not row(text) then return false end end
  return true
end
local function sound(p)
  if type(p) ~= 'table' or p.version ~= 1 or not row(p.id) or not row(p.title) or not row(p.objective) then return false end
  if type(p.steps) ~= 'table' or #p.steps == 0 or not rows(p.later or {}) or not rows(p.undecided or {}) then return false end
  if p.replaces and not (row(p.replaces) and p.replaces:match('^%d[%d.]*$')) then return false end
  for _, s in ipairs(p.steps) do
    if type(s) ~= 'table' or not (row(s.title) and row(s.result) and row(s.done_when)) or s.not_included and not row(s.not_included)
      or s.notes and not row(s.notes) then return false end
  end
  return true
end

--- What waits for an answer, if anything.
function M.pending(path)
  local s = uv.fs_stat(path)
  if not s then known = {}; return end
  local stamp = table.concat({ s.ino, s.size, s.mtime.sec, s.mtime.nsec }, ':')
  if known.stamp == stamp then return known.proposal end
  local file = io.open(path)
  local ok, found = pcall(vim.json.decode, file and file:read(262144) or '', { luanil = { object = true } })
  if file then file:close() end
  known = { stamp = stamp, proposal = ok and sound(found) and found or nil }
  return known.proposal
end

function M.count(p) return #p.steps .. (#p.steps == 1 and ' step' or ' steps') end

local function blank(line) return not line:find('%S') end
-- Put lines in the place of from..to, with one empty line on either side.
local function splice(lines, from, to, new, tight)
  local out, tail = vim.list_slice(lines, 1, from - 1), vim.list_slice(lines, to + 1)
  while out[#out] and blank(out[#out]) do table.remove(out) end
  while tail[1] and blank(tail[1]) do table.remove(tail, 1) end
  if #out > 0 and not tight then table.insert(out, '') end
  local at = #out + 1
  vim.list_extend(out, new)
  if #tail > 0 then table.insert(out, ''); vim.list_extend(out, tail) end
  return out, at
end

--- The plan with the proposal in it: its lines, the row of the first new step, what to show and what to call it.
function M.merge(lines, parse, p, fresh)
  local plan, old, last = parse(lines), nil, nil
  local major, same = 0, 0
  for _, step in ipairs(plan.steps) do
    major, last = math.max(major, tonumber(step.number:match('^%d+'))), step
    if p.replaces and step.number == p.replaces then old, same = step, same + 1 end
  end
  if same ~= 1 then old = nil end
  local function number(i)
    if old then return #p.steps == 1 and old.number or old.number .. '.' .. i end
    return (fresh and 1 or major + 1) .. '.' .. i
  end
  local block = {}
  for i, s in ipairs(p.steps) do
    if i > 1 then table.insert(block, '') end
    vim.list_extend(block, { '## ' .. number(i) .. ' ' .. s.title, 'Result: ' .. s.result, 'Done when: ' .. s.done_when })
    if s.not_included then table.insert(block, 'Not included: ' .. s.not_included) end
    if s.notes then table.insert(block, 'Notes: ' .. s.notes) end
  end
  local later = {}
  for _, text in ipairs(p.later or {}) do table.insert(later, '- ' .. text) end
  for _, text in ipairs(p.undecided or {}) do table.insert(later, '- Undecided: ' .. text) end

  local out, at, said
  if fresh then
    out, at = splice({ '# ' .. p.title, '', 'Objective: ' .. p.objective }, 4, 3, block)
    said = 'Pi proposes a plan · ' .. M.count(p)
  elseif old then
    out, at = splice(lines, old.first, old.last, block)
    said = 'Pi proposes ' .. M.count(p) .. ' in place of ' .. old.number .. ' ' .. old.title
  else
    local pos = last and last.last or plan.intro
    out, at = splice(lines, pos + 1, pos, block)
    said = 'Pi proposes ' .. M.count(p) .. (last and ' after ' .. last.number or '')
    if p.replaces then said = said .. ' · ' .. p.replaces .. (same > 1 and ' is there twice' or ' is not in your plan') end
  end
  local shown = fresh and out or vim.list_slice(block)
  if #later > 0 then
    local section = parse(out).later
    if section then out = splice(out, section.last + 1, section.last, later, true)
    else out = splice(out, #out + 1, #out, vim.list_extend({ '## Later' }, later)) end
    shown = fresh and out or vim.list_extend(shown, vim.list_extend({ '', '## Later' }, later))
  end
  return { lines = out, row = at, shown = shown, said = said, unclosed = plan.unclosed }
end

--- Change only the lines that differ, so that marks and places elsewhere stay.
function M.apply(buf, new)
  local old = api.nvim_buf_get_lines(buf, 0, -1, false)
  local first, last = 1, 0
  while first <= #old and first <= #new and old[first] == new[first] do first = first + 1 end
  while last < #old - first + 1 and last < #new - first + 1 and old[#old - last] == new[#new - last] do last = last + 1 end
  api.nvim_buf_set_lines(buf, first - 1, #old - last, false, vim.list_slice(new, first, #new - last))
end

local open
--- Read it over the plan. answer is called with 'accept' or 'decline'; Esc leaves it for later.
function M.show(merged, answer)
  if open and api.nvim_win_is_valid(open) then api.nvim_win_close(open, true) end
  local buf = api.nvim_create_buf(false, true)
  vim.bo[buf].bufhidden, vim.bo[buf].modeline = 'wipe', false
  api.nvim_buf_set_lines(buf, 0, -1, false, merged.shown)
  vim.bo[buf].filetype, vim.bo[buf].modifiable = 'markdown', false
  vim.b[buf].sf_status_mode, vim.b[buf].sf_hints = 'Proposal', 'a add to the plan · x decline · Esc later'
  local width = math.max(20, math.min(vim.o.columns - 6, 100))
  local height = 0
  for _, line in ipairs(merged.shown) do height = height + math.max(1, math.ceil(fn.strdisplaywidth(line) / width)) end
  height = math.max(3, math.min(height + 1, vim.o.lines - 7))
  local win = api.nvim_open_win(buf, true, {
    relative = 'editor', style = 'minimal', border = 'single', width = width, height = height,
    row = math.max(1, math.floor((vim.o.lines - height - 3) / 2)), col = math.floor((vim.o.columns - width - 2) / 2),
    title = ' ' .. SourceFirstClip(merged.said, width - 2) .. ' ',
    footer = SourceFirstClip(' a add to the plan   x decline   Esc decide later ', width),
  })
  open = win
  vim.wo[win].winhl = 'NormalFloat:TelescopeNormal,FloatBorder:TelescopeBorder,FloatTitle:TelescopeTitle,FloatFooter:SfNote'
  vim.wo[win].winbar, vim.wo[win].statuscolumn, vim.wo[win].wrap, vim.wo[win].linebreak = '', '', true, true
  local function bind(key, said, desc)
    vim.keymap.set('n', key, function()
      if api.nvim_win_is_valid(win) then api.nvim_win_close(win, true) end
      if said then answer(said) end
    end, { buffer = buf, nowait = true, silent = true, desc = desc })
  end
  bind('a', 'accept', 'Add to the plan')
  bind('x', 'decline', 'Decline')
  bind('<Esc>', nil, 'Decide later')
  bind('q', nil, 'Decide later')
end
return M
