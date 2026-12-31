-- Editing defaults and keys carried over from the daily profile. No plugins needed.
local o = vim.o
o.relativenumber = true
-- The focus/landed rail does not take the place of Git or diagnostic signs.
o.statuscolumn = '%{%v:lua.SourceFirstStatusColumn()%}'
o.breakindent = true
o.inccommand = 'split'
o.scrolloff = 10
o.updatetime = 250
o.timeoutlen = 300
o.mouse = 'a'
-- Deferred: finding a clipboard provider slows startup.
vim.schedule(function() o.clipboard = 'unnamedplus' end)

local function map(key, action, desc)
  vim.keymap.set('n', key, action, { desc = desc })
end
map('<leader>d', vim.diagnostic.open_float, 'Read diagnostic')
map('<leader>q', vim.diagnostic.setloclist, 'Buffer diagnostics')
map('<leader>?', function()
  if vim.env.TMUX then vim.system({ 'tmux', 'sf-keys' })
  elseif vim.fn.exists(':WhichKey') == 2 then require('which-key').show({ keys = '<leader>' })
  else vim.cmd('map <Space>') end
end, 'Key guide')
map('<leader>ph', function()
  if vim.env.TMUX then vim.system({ 'tmux', 'sf-history' })
  else vim.notify('The activity timeline opens in a Source First tmux workspace.') end
end, 'Activity timeline')
vim.keymap.set('t', '<Esc><Esc>', '<C-\\><C-n>', { desc = 'Leave terminal mode' })

map('<leader>tn', '<cmd>tabnext<cr>', 'Next tab')
map('<leader>tp', '<cmd>tabprevious<cr>', 'Previous tab')
map('<leader>to', '<cmd>tabnew<cr>', 'Open tab')
map('<leader>tx', '<cmd>tabclose<cr>', 'Close tab')
for i = 1, 9 do map('<leader>t' .. i, i .. 'gt', 'Tab ' .. i) end

map('<leader>wv', '<cmd>vsplit<cr>', 'Split right')
map('<leader>ws', '<cmd>split<cr>', 'Split below')
map('<leader>wx', '<cmd>close<cr>', 'Close split')
map('<leader>wo', '<cmd>only<cr>', 'Close other splits')
map('<leader>w=', '<C-w>=', 'Equalize splits')
for key, name in pairs({ h = 'left', j = 'down', k = 'up', l = 'right' }) do
  map('<leader>w' .. key, '<C-w>' .. key:upper(), 'Move split ' .. name)
end

-- tmux sends Ctrl-H/J/K/L here as Ctrl-Alt, so splits come first and panes next.
-- The plain keys keep their Vim meaning and stay reachable through the prefix.
for key, side in pairs({ h = 'left', j = 'down', k = 'up', l = 'right' }) do
  vim.keymap.set({ '', 'i', 'c', 't' }, '<M-C-' .. key .. '>', function()
    local float = vim.api.nvim_win_get_config(0).relative ~= ''
    if not float and vim.fn.getcmdtype() == '' and vim.fn.winnr() ~= vim.fn.winnr(key) then
      vim.cmd.stopinsert()
      vim.cmd.wincmd(key)
    elseif vim.env.TMUX then
      vim.system({ 'tmux', 'sf-' .. side })
    end
  end, { desc = 'Go ' .. side .. ' (split, then pane)' })
end

-- Outside Source First nothing translates the keys, so take them directly: splits
-- first, then the panes of whatever tmux this is.
local function outside()
  for key, flag in pairs({ h = 'L', j = 'D', k = 'U', l = 'R' }) do
    vim.keymap.set('n', '<C-' .. key .. '>', function()
      if vim.fn.winnr() ~= vim.fn.winnr(key) then vim.cmd.wincmd(key)
      elseif vim.env.TMUX then vim.system({ 'tmux', 'select-pane', '-' .. flag }) end
    end, { desc = 'Go to the split or pane' })
  end
end
if not vim.env.TMUX then outside()
else -- ask this server; a tmux started inside a workspace inherits its variables
  vim.system({ 'tmux', 'show-options', '-gqv', '@source-first-profile' }, { text = true }, vim.schedule_wrap(function(result)
    if vim.trim(result.stdout or '') ~= '1' then outside() end
  end))
end

if vim.env.TMUX_PANE and vim.env.NVIM_APPNAME == 'nvim-source-first' then
  vim.system({ 'tmux', 'set-option', '-p', '-t', vim.env.TMUX_PANE, '@sf-nav', '1',
    ';', 'set-option', '-p', '-t', vim.env.TMUX_PANE, '@sf-server', vim.v.servername,
    ';', 'set-option', '-p', '-t', vim.env.TMUX_PANE, '@sf-titled', '1' })
end

vim.api.nvim_create_autocmd('TextYankPost', {
  group = vim.api.nvim_create_augroup('SourceFirstYank', { clear = true }),
  callback = function() vim.hl.on_yank() end,
})

-- Keep which-key's pinned key reader and live mapping tree. Only the Space and
-- Visual decks get this layout; marks, registers and plugins keep their views.
function _G.SourceFirstSetupKeyDeck(opts)
  require('which-key').setup(opts)
  local api, fn = vim.api, vim.fn
  local state = require('which-key.state')
  local view = require('which-key.view')
  local win = require('which-key.win')
  local text = require('which-key.text')
  local leader = require('which-key.util').norm('<leader>')
  local show, hide, scroll = view.show, view.hide, view.scroll
  local getchar = state.getchar
  local deck, reader, dispatching, cancelled

  local function is_deck(pending)
    local node = pending and pending.node
    return node and node:is_group() and not node:is_plugin()
      and (node.path[1] == leader or pending.mode.mode == 'x' and #node.path == 0)
  end

  -- Stopping which-key's state alone does not wake its blocking getchar, and
  -- its step would still apply the returned key to the old prefix.
  function state.getchar()
    local pending = state.state
    reader = pending
    local ok, key = getchar()
    reader = nil
    if ok and state.state == pending and is_deck(pending) then
      -- The TUI can hand getchar a byte before dispatching focus notifications
      -- from the same read. Give those events a turn before applying the prefix.
      dispatching = pending
      vim.wait(10, function() return cancelled == pending and SourceFirstFocused() end, 1)
      dispatching = nil
    end
    if cancelled and cancelled == pending then
      cancelled = nil
      if ok and key ~= vim.keycode('<Esc>') and SourceFirstFocused() then
        api.nvim_feedkeys(key, 'mit', false) -- replay a real key without the cancelled prefix
      end
      return false
    end
    return ok, key
  end
  local sections = {
    leader = { { 'This file', '/', 'f', 'd', 'q' }, { 'Files and help', leader, 'e', 'E', '?' } },
    w = { { 'Save', 'w' }, { 'Split', 'v', 's' }, { 'Close', 'x', 'o' }, { 'Arrange', 'h', 'j', 'k', 'l', '=' } },
    p = { { 'Stage for Pi', 'a', 'b', 'l', 's' }, { 'Go to Pi', 'i', 'p', 'o' }, { 'Plan', 'n', 'r', 'R', 'D' },
      { 'This conversation', 'm', 'e' }, { 'Watch', 't', 'h' } },
    visual = { { 'On the selection', 'c', 'd', 'y', 'r', '>', '<', '~', '!', '@', 'Q' },
      { 'Move its end', 'h', 'j', 'k', 'l', 'w', 'b', 'e', 'W', 'B', 'E' } },
  }
  local function width(s) return fn.strdisplaywidth(s) end
  local function wrap(s, room)
    local lines, line = {}, ''
    for word in s:gmatch('%S+') do
      if #line > 0 and width(line .. ' ' .. word) > room then
        table.insert(lines, line)
        line = ''
      end
      word = SourceFirstClip(word, room)
      line = line == '' and word or line .. ' ' .. word
    end
    table.insert(lines, line)
    return lines
  end
  local function deck_items(node, visual)
    local ordered, by_key, used, rows = {}, {}, {}, {}
    for _, child in ipairs(node:children()) do
      local item = view.item(child)
      if item.desc ~= '' then
        by_key[item.raw_key] = item
        ordered[#ordered + 1] = item
      end
    end
    view.sort(ordered)
    local function section(label, items)
      if #items == 0 then return end
      rows[#rows + 1] = { name = label, items = items, opens = label == 'Opens more keys' }
    end
    local section_key = #node.path == 0 and 'visual' or #node.path == 1 and 'leader' or node.key
    for _, group in ipairs(sections[section_key] or {}) do
      local items = {}
      for i = 2, #group do
        local item = by_key[group[i]]
        if item then items[#items + 1], used[item] = item, true end
      end
      section(group[1], items)
    end
    local flat, groups = {}, {}
    for _, item in ipairs(ordered) do
      if not used[item] then table.insert(item.group and groups or flat, item) end
    end
    section(visual and 'More Visual keys' or 'More keys', flat)
    section('Opens more keys', groups)
    return rows
  end
  function view.hide()
    deck = nil
    if vim.g.sf_key_deck then
      vim.g.sf_key_deck = nil
      SourceFirstHints()
    end
    hide()
  end

  local function deck_footer(top, height)
    local before, after = 0, 0
    for _, row in ipairs(deck.starts) do
      if row < top then before = before + 1 elseif row >= top + height then after = after + 1 end
    end
    if before + after == 0 then return '' end
    local nearby = after > 0 and '↓ ' .. after or '↑ ' .. before
    return ' ' .. nearby .. ' more keys   Ctrl-D down   Ctrl-U up '
  end

  function view.scroll(up)
    if not deck then return scroll(up) end
    scroll(up)
    if view.valid() then
      local id = view.view.win
      local config = api.nvim_win_get_config(id)
      config.footer = SourceFirstClip(deck_footer(fn.line('w0', id), config.height), config.width)
      api.nvim_win_set_config(id, config)
    end
  end

  function view.show()
    local current = state.state
    local node = current and current.node
    local visual = current and current.mode.mode == 'x'
    if not (is_deck(current) and current.show) then
      if vim.g.sf_key_deck then view.hide() end
      return show()
    end
    if not SourceFirstFocused() or #api.nvim_list_uis() == 0 then return view.hide() end
    local groups = deck_items(node, visual)
    if #groups == 0 then return view.hide() end
    local columns = vim.o.columns - 2 -- float border
    if columns < 20 then return view.hide() end
    local count = math.min(#groups, columns < 44 and 1 or math.max(2, math.min(4, math.floor(columns / 25))))
    local cell = math.floor(columns / count)
    local slots, length, starts = {}, 0, {}
    local pinned = count > 1 and groups[#groups].opens and 1 or 0
    local direct = #groups - pinned
    for i, group in ipairs(groups) do
      local slot = i > direct and count or 1 + math.floor((i - 1) * (count - pinned) / direct)
      local out = slots[slot] or {}
      slots[slot] = out
      if #out > 0 then table.insert(out, { { '' } }) end
      table.insert(out, { { group.name, 'WhichKeyGroup' } })
      local key_width = 1
      for _, item in ipairs(group.items) do key_width = math.max(key_width, math.min(width(item.key), 9)) end
      for _, item in ipairs(group.items) do
        local key = SourceFirstClip(item.key, key_width)
        local prefix = (' '):rep(key_width - width(key)) .. key
        local desc = visual and item.desc:gsub('^Pi: stage', 'Stage') or item.desc
        local descriptions = wrap(desc, cell - key_width - 4)
        starts[#starts + 1] = #out + 1
        for j, description in ipairs(descriptions) do
          table.insert(out, { { j == 1 and prefix or (' '):rep(key_width), 'WhichKey' }, { '  ' .. description, 'WhichKeyDesc' } })
        end
      end
      length = math.max(length, #out)
    end
    local top = (vim.o.showtabline == 2 or vim.o.showtabline == 1 and #api.nvim_list_tabpages() > 1) and 2 or 1
    local bottom = vim.o.lines - vim.o.cmdheight - 1 -- exclusive; leave the status visible
    local cursor = fn.screenpos(api.nvim_get_current_win(), fn.line('.'), fn.col('.')).row - 1
    if cursor < 0 then return view.hide() end -- the resized window has not drawn its cursor yet
    local max_height = math.min(length + 2, math.floor((bottom - top) / 2))
    local below, above = bottom - cursor - 1, cursor - top
    local from_top = below < max_height and above > below
    local total = math.min(max_height, from_top and above or below)
    if total < 3 then return view.hide() end
    local height = total - 2
    local prefix = #node.path == 0 and 'v' or (visual and 'v ' or '') .. 'Space' .. (#node.path > 1 and ' ' .. view.format(node.keys:sub(#leader + 1)) or '')
    local mode = visual and 'Visual' or 'Normal'
    local label = node.desc or (#node.path == 0 and 'Selection' or '')
    local head = { { ' ' .. prefix .. ' ', 'WhichKeyTitle' } }
    local close = visual and 'Esc cancel selection ' or 'Esc close '
    local back = #node.path == 0 and '' or ('Backspace ' .. (#node.path > 1 and 'back' or 'all keys') .. '  ')
    local room = columns - width(head[1][1]) - width(close) - width(back) - 2
    if room < #mode and visual then close, room = 'Esc cancel ', room + #close - #'Esc cancel ' end
    if room < #mode and back ~= '' then back, room = '', room + width(back) end
    local info = (label ~= '' and label .. '  ' or '') .. mode .. ' mode'
    if width(info) > room then info = mode end
    if room >= width(info) then head[#head + 1] = { ' ' .. info, 'WhichKeyGroup' } end
    local rest = columns - width(head[1][1]) - (head[2] and width(head[2][1]) or 0) - width(back .. close)
    if rest >= 1 then head[#head + 1] = { (' '):rep(rest) .. back .. close, 'WhichKeyGroup' } end

    if view.valid() and not vim.g.sf_key_deck then hide() end
    deck = { starts = starts }
    view.view = view.view or win.new()
    view.view:show({ width = columns, height = height, row = from_top and top or bottom - total, col = 0,
      border = { '▏', '─', '─', ' ', ' ', ' ', '▏', '▏' }, title = head, title_pos = 'left',
      footer = SourceFirstClip(deck_footer(1, height), columns), footer_pos = 'left',
    })
    local body = text.new()
    for row = 1, length do
      for slot = 1, count do
        local used = 1
        body:append(' ')
        for _, chunk in ipairs(slots[slot] and slots[slot][row] or {}) do
          body:append(chunk[1], chunk[2])
          used = used + width(chunk[1])
        end
        body:append((' '):rep(math.max(0, cell - used)))
      end
      body:nl()
    end
    body:render(view.view.buf)
    api.nvim_win_call(view.view.win, function() fn.winrestview({ topline = 1, lnum = 1 }) end)
    vim.g.sf_key_deck = true
    vim.cmd.redraw()
  end

  api.nvim_create_autocmd({ 'FocusLost', 'VimResized' }, {
    group = api.nvim_create_augroup('SourceFirstKeyDeck', { clear = true }),
    callback = function(event)
      if event.event == 'FocusLost' then
        local pending = state.state
        if not is_deck(pending) then return end
        state.stop()
        view.hide()
        if reader == pending or dispatching == pending then cancelled = pending end
        if reader == pending then
          -- Wake the cancelled reader before accepting any keys typed on return.
          api.nvim_feedkeys(vim.keycode('<Esc>'), 'ni', false)
        end
      elseif vim.g.sf_key_deck then
        vim.schedule(function() if vim.g.sf_key_deck then view.show() end end)
      end
    end,
  })
end
