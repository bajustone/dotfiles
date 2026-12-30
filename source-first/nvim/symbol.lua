-- Name the function around the cursor in the bar above the source, read from the
-- syntax tree so it needs no language server and never waits for one.
local api = vim.api
local M = {}

local function matches(kind, words)
  for _, word in ipairs(words) do
    if kind:find(word, 1, true) then return true end
  end
end
local functions = { 'function', 'method', 'constructor', 'lambda' }
local containers = { 'class', 'struct', 'interface', 'trait', 'impl_item', 'enum_item', 'enum_declaration', 'mixin', 'extension' }

local function text(node, buf)
  local ok, value = pcall(vim.treesitter.get_node_text, node, buf)
  value = ok and vim.trim(value:match('^[^\n]*'))
  if not value or value == '' then return end
  return vim.fn.strtrans(vim.fn.strcharpart(value, 0, 48))
end

-- Languages keep the name in different places: beside a value, inside a C
-- declarator, or in the signature that precedes a Dart body.
local function name(node, buf)
  local function field(from, key) return from and from:field(key)[1] end
  local found = field(node, 'name')
  if found then return text(found, buf) end
  if node:type() == 'impl_item' then return text(field(node, 'type'), buf) end
  local inner = field(node, 'declarator')
  while inner and field(inner, 'declarator') do inner = field(inner, 'declarator') end
  if inner then return text(inner, buf) end
  if node:type() == 'function_body' then
    local signature = node:prev_named_sibling()
    while signature do
      if field(signature, 'name') then return text(field(signature, 'name'), buf) end
      signature = signature:named_child(0)
    end
    return
  end
  local parent = node:parent()
  -- const send = async () => {}, M.send = function() end, { send: () => {} }
  if parent and parent:type() == 'expression_list' then
    local names = parent:prev_named_sibling()
    return names and names:type() == 'variable_list' and text(names, buf)
  end
  if parent and matches(parent:type(), { 'declarator', 'assignment', 'pair', 'field' }) then
    local key = field(parent, 'name') or field(parent, 'key') or field(parent, 'left') or field(parent, 'property')
    return key and text(key, buf)
  end
end

-- The innermost named function, and the type it belongs to.
local function around(node, buf)
  local inside, owner
  while node do
    local kind = node:type()
    if node:named() then
      if not inside and matches(kind, functions) and not kind:find('call', 1, true) and not kind:find('type', 1, true) then
        inside = name(node, buf)
      elseif matches(kind, containers) and not kind:find('body', 1, true) then
        owner = name(node, buf)
        if owner then break end
      end
    end
    node = node:parent()
  end
  if inside then return (owner and owner .. '.' or '') .. inside .. '()' end
  return owner or ''
end

function M.at(buf, row, col)
  local ok, node = pcall(vim.treesitter.get_node, { bufnr = buf, pos = { row, col }, ignore_injections = false })
  return ok and around(node, buf) or ''
end

-- The same for a file that is not open, without loading it into a buffer.
function M.reader(source, filetype)
  local lang = filetype and vim.treesitter.language.get_lang(filetype)
  if not lang or not pcall(vim.treesitter.language.inspect, lang) and not vim.treesitter.language.add(lang) then return end
  local ok, parser = pcall(vim.treesitter.get_string_parser, source, lang)
  if not ok or not pcall(parser.parse, parser, true) then return end
  return function(row, col)
    local found, node = pcall(parser.named_node_for_range, parser, { row, col, row, col }, { ignore_injections = false })
    return found and around(node, source) or ''
  end
end

local queued = {}
local function update(win)
  if queued[win] then return end
  queued[win] = true
  vim.schedule(function()
    queued[win] = nil
    if not api.nvim_win_is_valid(win) then return end
    local buf = api.nvim_win_get_buf(win)
    local function show(value)
      if api.nvim_win_is_valid(win) and vim.w[win].sf_symbol ~= value then
        vim.w[win].sf_symbol = value
        vim.cmd.redrawstatus()
      end
    end
    if vim.bo[buf].buftype ~= '' or not vim.treesitter.highlighter.active[buf] then return show('') end
    local parser = vim.treesitter.get_parser(buf, nil, { error = false })
    if not parser then return show('') end
    -- Shares the highlighter's tree; a large first parse continues in the background.
    local row = api.nvim_win_get_cursor(win)[1] - 1
    parser:parse({ row, row + 1 }, function()
      if not api.nvim_win_is_valid(win) or api.nvim_win_get_buf(win) ~= buf then return end
      local at = api.nvim_win_get_cursor(win)
      -- On the indentation, look at the code that follows it.
      local line = api.nvim_buf_get_lines(buf, at[1] - 1, at[1], false)[1] or ''
      local first = #line:match('^%s*')
      show(M.at(buf, at[1] - 1, math.max(at[2], first < #line and first or 0)))
    end)
  end)
end

api.nvim_create_autocmd({ 'BufWinEnter', 'WinEnter', 'CursorMoved', 'CursorHold', 'CursorHoldI', 'InsertLeave', 'FileType' }, {
  group = api.nvim_create_augroup('SourceFirstSymbol', { clear = true }),
  callback = function() update(api.nvim_get_current_win()) end,
})

-- Only fixed strings are re-evaluated; the name itself stays a literal field.
function _G.SourceFirstSymbol()
  if (vim.w.sf_symbol or '') == '' then return '' end
  local current = tostring(api.nvim_get_current_win()) == vim.g.actual_curwin
  return '%#SfNote#› ' .. (current and '%#SfSymbol#' or '') .. '%{w:sf_symbol} %*'
end
return M
