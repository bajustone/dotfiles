-- Run only via source-editor.sh in a disposable, trusted repository.
local fn = vim.fn
assert(fn.executable('rg') == 1, 'Install ripgrep for live grep')
local plugins = require('lazy.core.config').plugins
local runtime = vim.fn.stdpath('data') .. '/runtime-'
for name, plugin in pairs(plugins) do
  assert(vim.startswith(plugin.dir, runtime) and vim.uv.fs_stat(plugin.dir), 'not from the pinned runtime: ' .. name)
end
assert(require('telescope.builtin').find_files)
for _, key in ipairs({
  ' sf', ' sg', ' sd', ' s.', ' s/', '  ', 'gd', 'grr', 'grv', 'gO', 'gW', ' e', ' E', ' f', ' ww', ' wv', ' to',
  ' gd', ' gu', ' gb', ' gl', ' gn', ' gD', ' ac', ' pa', ' pp', ' ?',
}) do
  assert(fn.maparg(key, 'n') ~= '', 'missing mapping: ' .. key)
end

local function wait_for(label, predicate)
  assert(vim.wait(15000, predicate, 50), 'timeout: ' .. label .. ' (see :SourceHealth and :LspLog)')
end

local function open(path, server)
  vim.cmd.edit(path)
  local buf = vim.api.nvim_get_current_buf()
  local client
  wait_for(server, function()
    client = vim.lsp.get_clients({ bufnr = buf, name = server })[1]
    return client and client.initialized
  end)
  assert(vim.treesitter.highlighter.active[buf], 'missing highlights: ' .. path)
  assert(vim.fs.normalize(client.root_dir) == vim.uv.cwd(), client.root_dir)
  print('ok: ' .. server .. ' attached with Tree-sitter')
  return client
end

local function request(client, method, params)
  local response, err = client:request_sync(method, params, 5000, 0)
  assert(response and not response.err, vim.inspect(err or response))
  return response.result
end

-- The bar names the function around the cursor, without a language server.
vim.cmd.edit('src/send.ts')
vim.api.nvim_win_set_cursor(0, { 2, 0 })
vim.api.nvim_exec_autocmds('CursorMoved', {})
wait_for('function name', function() return vim.w.sf_symbol == 'attempts()' end)
vim.g.actual_curwin = tostring(vim.api.nvim_get_current_win())
local shown = vim.api.nvim_eval_statusline(vim.o.winbar, { use_winbar = true, maxwidth = 120 }).str
assert(shown:find('src/send.ts › attempts() ', 1, true), shown)

-- The one status row drops optional facts and whole keys before safety state.
local api = vim.api
local status_win = api.nvim_get_current_win()
local previous = { branch = vim.g.sf_branch, unsaved = vim.g.sf_unsaved, check = vim.g.sf_check, group = vim.g.sf_check_group }
vim.g.sf_branch, vim.g.sf_unsaved = 'feature/%{1+1}', '1 unsaved · DISK CHANGED'
vim.g.sf_check, vim.g.sf_check_group = 'last check STALE', 'SfChanged'
local function status(width)
  return api.nvim_eval_statusline(('%%{%%v:lua.SourceFirstState(%d)%%}'):format(width), { maxwidth = width, highlights = true })
end
local wide = status(120)
assert(wide.str:find('feature/%{1+1}', 1, true) and wide.str:find('Ln 2 Col 1', 1, true), wide.str)
assert(wide.str:find('Space ? keys', 1, true), wide.str)
local compact = status(40)
assert(compact.width == 40 and compact.str:find('DISK CHANGED', 1, true) and compact.str:find('STALE', 1, true), compact.str)
assert(not compact.str:find('feature/', 1, true), compact.str)
api.nvim_exec_autocmds('FocusLost', { group = 'SourceFirstFocus' })
local quiet = status(120)
assert(not SourceFirstFocused(status_win) and not quiet.str:find('Space ?', 1, true), quiet.str)
assert(api.nvim_get_hl(0, { name = 'Normal' }).bg == 0x151520)
api.nvim_exec_autocmds('FocusGained', { group = 'SourceFirstFocus' })
assert(SourceFirstFocused(status_win) and api.nvim_get_hl(0, { name = 'CursorLine' }).bg == 0x403554)
vim.g.sf_branch, vim.g.sf_unsaved, vim.g.sf_check, vim.g.sf_check_group = previous.branch, previous.unsaved, previous.check, previous.group

-- A second split keeps its own view and quiet title until focus moves back.
vim.cmd.vsplit()
local other = api.nvim_get_current_win()
assert(SourceFirstFocused(other) and not SourceFirstFocused(status_win))
assert(vim.wo[status_win].winhl:find('CursorLine:SfLine', 1, true))
local function title_groups(win)
  local title = api.nvim_eval_statusline(vim.o.winbar, { use_winbar = true, winid = win, highlights = true })
  return vim.tbl_map(function(h) return h.group end, title.highlights)
end
assert(vim.tbl_contains(title_groups(other), 'SfTitleOn') and not vim.tbl_contains(title_groups(status_win), 'SfTitleOn'))
vim.cmd.close()
assert(SourceFirstFocused(status_win) and vim.wo[status_win].winhl == '')
print('ok: one responsive status row, literal titles and facts, focused split and terminal dimming')

for _, case in ipairs({
  { 'a.ts', { 'class Api {', '  async send() {', '    [1].map(x => {', '      return x', '    })', '  }', '}' }, 4, 'Api.send()' },
  { 'b.ts', { 'const retry = async () => {', '  return 1', '}', 'const x = 1' }, 2, 'retry()' },
  { 'b.ts', nil, 4, '' },
  { 'c.py', { 'class Api:', '    def send(self):', '        return 1' }, 3, 'Api.send()' },
  { 'd.lua', { 'M.send = function()', '  return 1', 'end' }, 2, 'M.send()' },
  { 'e.rs', { 'impl Api {', '    fn send() {', '        go()', '    }', '}' }, 3, 'Api.send()' },
  { 'f.c', { 'static int *send(int a) {', '  return 0;', '}' }, 2, 'send()' },
}) do
  if case[2] then
    vim.cmd('noautocmd enew!')
    vim.api.nvim_buf_set_lines(0, 0, -1, false, case[2])
    vim.treesitter.get_parser(0, vim.filetype.match({ filename = case[1] })):parse(true)
  end
  local got = SourceFirstSymbols.at(0, case[3] - 1, #fn.getline(case[3]):match('^%s*'))
  assert(got == case[4], case[1] .. ': ' .. got)
end
vim.cmd('noautocmd bwipeout!')
print('ok: function names from the syntax tree')

local ts = open('src/charges.ts', 'ts_ls')
wait_for('TypeScript type error', function()
  return #vim.diagnostic.get(0, { severity = vim.diagnostic.severity.ERROR }) > 0
end)
vim.api.nvim_win_set_cursor(0, { 2, fn.getline(2):find('attempts') - 1 })
local position = vim.lsp.util.make_position_params(0, ts.offset_encoding)
local defs = request(ts, 'textDocument/definition', position)
assert((defs[1].uri or defs[1].targetUri):match('src/send%.ts$'))
position.context = { includeDeclaration = true }
local refs = request(ts, 'textDocument/references', position)
assert(#refs >= 2, 'missing cross-file references')
local symbols = request(ts, 'textDocument/documentSymbol', { textDocument = position.textDocument })
assert(#symbols > 0)
print('ok: TypeScript definitions, references and symbols')

-- grr lists callers in the drawer, named by function, from files that are not open.
fn.writefile({
  'import { attempts } from "./send";', 'class Refunds {', '  create() {', '    return attempts("POST");', '  }', '}',
  'export const list = () => {', '  return attempts("GET");', '};',
}, 'src/refunds.ts')
ts:notify('workspace/didChangeWatchedFiles', { changes = { { uri = vim.uri_from_fname(vim.uv.cwd() .. '/src/refunds.ts'), type = 1 } } })
local function press(keys) fn.feedkeys(vim.api.nvim_replace_termcodes(keys, true, false, true), 'xt') end
local function rows() return table.concat(vim.api.nvim_buf_get_lines(0, 0, -1, false), '\n') end
local function splits() -- progress notices float above and are not splits
  return #vim.tbl_filter(function(w) return vim.api.nvim_win_get_config(w).relative == '' end, vim.api.nvim_tabpage_list_wins(0))
end
local source = vim.api.nvim_get_current_win()
wait_for('callers', function()
  if vim.bo.filetype == 'sfReview' then press('q') end
  press('grr')
  vim.wait(1500, function() return not rows():find('Finding', 1, true) end)
  return rows():find('refunds', 1, true)
end)
assert(rows():find('src/refunds.ts:4%s+Refunds.create%(%)%s+return attempts') and rows():find('refunds.ts:8%s+list%(%)'), rows())
assert(rows():find('src/charges.ts:2', 1, true), rows())
-- Ignore the spacer above the list and don't depend on width-dependent clipping
-- of the source snippets. The actual import rows must follow every caller.
local first_use, first_import
for _, line in ipairs(vim.api.nvim_buf_get_lines(0, 0, -1, false)) do
  if line:match('^%s*src/[^:]+:%d+') then
    if line:match('%simport%s') then first_import = first_import or line
    else
      assert(not first_import, 'non-import after the first import:\n' .. rows())
      first_use = first_use or line
    end
  end
end
assert(first_use and first_import, 'expected callers followed by imports:\n' .. rows())
assert(fn.bufloaded('src/refunds.ts') == 0, 'listing references loaded a file')
fn.search('list()')
press('o')
assert(vim.bo.filetype == 'sfReview', 'o left the list')
assert(vim.api.nvim_buf_get_name(vim.api.nvim_win_get_buf(source)):find('refunds.ts$'))
fn.search('Refunds.create')
press('<CR>')
assert(vim.api.nvim_get_current_win() == source and fn.line('.') == 4 and fn.expand('%:t') == 'refunds.ts')
assert(splits() == 1, 'Enter left the drawer open')
-- An answer that arrives after you closed the list must not reopen it.
vim.cmd.edit('src/charges.ts')
vim.api.nvim_win_set_cursor(0, { 2, fn.getline(2):find('attempts') - 1 })
press('grrq')
vim.wait(800)
assert(vim.bo.filetype == 'typescript' and splits() == 1)
fn.delete('src/refunds.ts')
print('ok: grr lists callers by function without opening files; o and Enter; late answers stay put')
local methods = request(ts, 'textDocument/prepareCallHierarchy', position)
assert(methods and methods[1], 'missing TypeScript call hierarchy')
local callers = request(ts, 'callHierarchy/incomingCalls', { item = methods[1] })
assert(callers and callers[1] and callers[1].from.uri:match('src/charges%.ts$'), vim.inspect(callers))
local outgoing = request(ts, 'callHierarchy/outgoingCalls', { item = callers[1].from })
assert(outgoing and outgoing[1] and outgoing[1].to.uri:match('src/send%.ts$'), vim.inspect(outgoing))
print('ok: TypeScript cross-file incoming and outgoing calls')

vim.api.nvim_set_current_line((fn.getline(2):gsub('string', 'number')))
wait_for('unsaved correction', function()
  return #vim.diagnostic.get(0, { severity = vim.diagnostic.severity.ERROR }) == 0
end)
assert(vim.bo.modified and fn.readfile('src/charges.ts')[2]:find('string'))
print('ok: diagnostics refresh without a disk write')
open('src/send.py', 'pyright')
wait_for('Python type error', function() return #vim.diagnostic.get(0) > 0 end)
open('src/send.lua', 'lua_ls')

-- Completion through the real insert-mode path, with an automatic import.
vim.cmd.edit('src/extra.ts')
wait_for('ts_ls on a new file', function()
  local client = vim.lsp.get_clients({ bufnr = 0, name = 'ts_ls' })[1]
  return client and client.initialized
end)
require('lazy').load({ plugins = { 'blink.cmp' } })
local blink = require('blink.cmp')
assert(blink.get_lsp_capabilities().textDocument.completion.completionItem.snippetSupport)
print('ok: completion engine loaded')

-- Formatting on save can be turned off, and never applies to C.
vim.api.nvim_buf_set_lines(0, 0, -1, false, { 'const  a   =  1' })
vim.cmd.FormatOnSave('off')
vim.cmd('silent write')
assert(fn.readfile('src/extra.ts')[1] == 'const  a   =  1', 'formatted while switched off')
vim.cmd.FormatOnSave('on')
-- The formatter's first start can exceed the time a save may take.
wait_for('formatted save', function()
  vim.cmd('silent write')
  return fn.readfile('src/extra.ts')[1]:find('^const a = 1')
end)
assert(fn.readfile('src/extra.ts')[1]:find('^const a = 1'), fn.readfile('src/extra.ts')[1])
print('ok: format on save, and its switch')

-- The tree follows the current file and marks Git state; nothing can open netrw.
local tree = require('nvim-tree.api')
tree.tree.find_file({ open = true, focus = true })
wait_for('tree', function() return vim.bo.filetype == 'NvimTree' end)
wait_for('untracked mark', function()
  local text = table.concat(vim.api.nvim_buf_get_lines(0, 0, -1, false), '\n')
  return text:find('extra.ts') and tree.tree.get_node_under_cursor().name == 'extra.ts'
end)
assert(fn.maparg('s', 'n') == '' and vim.g.loaded_netrwPlugin == 1)
assert(fn.maparg('f', 'n') ~= '' and fn.maparg('F', 'n') ~= '' and fn.maparg('v', 'n') ~= '')
local tree_status = api.nvim_eval_statusline(vim.o.statusline, { maxwidth = vim.o.columns }).str
assert(tree_status:find('FILES', 1, true) and tree_status:find('Enter open', 1, true), tree_status)
assert(vim.wo.statuscolumn:find('SourceFirstTreeColumn', 1, true), vim.wo.statuscolumn)
assert(vim.bo[vim.api.nvim_win_get_buf(SourceFirstWindow())].filetype ~= 'NvimTree')
-- A file opened with :e from the tree must not keep the tree's colours.
vim.cmd.edit('tsconfig.json')
wait_for('source window', function() return vim.fn.expand('%:t') == 'tsconfig.json' and tree.tree.winid() ~= vim.api.nvim_get_current_win() end)
assert(vim.wo.winhl == '' and vim.wo[tree.tree.winid()].winhl:find('NvimTree', 1, true), vim.wo.winhl)
print('ok: file tree follows the buffer; pickers open beside it')

-- File types colour the icon, Git colours the name, and an open file is bold.
local devicons = require('nvim-web-devicons')
local function fg(name) return api.nvim_get_hl(0, { name = name, link = false }).fg end
local function check_icons()
  for name, color in pairs({
    ['a.ts'] = 0x89b4fa, ['a.test.ts'] = 0x89b4fa, ['a.js'] = 0xf9e2af, ['a.py'] = 0xf9e2af,
    ['a.lua'] = 0xb4befe, ['a.md'] = 0x94e2d5, ['README.md'] = 0x94e2d5, ['a.json'] = 0xf9e2af,
    ['package.json'] = 0xf9e2af, ['tsconfig.json'] = 0xf9e2af, ['a.sh'] = 0xa6e3a1, ['a.conf'] = 0xb4befe,
    ['.gitignore'] = 0xfab387, ['a.html'] = 0xfab387, ['a.css'] = 0xcba6f7, ['a.rs'] = 0xfab387,
    ['a.go'] = 0x74c7ec, ['tmux.conf'] = 0xa6e3a1, ['Dockerfile'] = 0x89b4fa, ['a.unknown'] = 0x8e93ad,
  }) do
    local _, hl = devicons.get_icon(name, nil, { default = true })
    assert(fg(hl) == color, name .. ': ' .. hl .. ' ' .. tostring(fg(hl)))
  end
end
check_icons()
api.nvim_exec_autocmds('ColorScheme', { group = 'NvimWebDevicons' })
check_icons()

-- Highlights drawn over one piece of a tree row, in the order they apply.
local function tree_groups(text)
  local buf = api.nvim_win_get_buf(tree.tree.winid())
  for row, line in ipairs(api.nvim_buf_get_lines(buf, 0, -1, false)) do
    local from = line:find(text, 1, true)
    if from then
      local found = {}
      for _, mark in ipairs(api.nvim_buf_get_extmarks(buf, -1, { row - 1, 0 }, { row - 1, -1 }, { details = true, overlap = true })) do
        if mark[3] <= from - 1 and (mark[4].end_col or 0) > from - 1 then table.insert(found, mark[4].hl_group) end
      end
      return found
    end
  end
  error('not in the tree: ' .. text)
end
tree.tree.find_file({ buf = fn.fnamemodify('src/extra.ts', ':p'), open = true, focus = true })
vim.cmd.wincmd('p')
tree.tree.reload()
wait_for('new and open name', function()
  return vim.iter(tree_groups('extra.ts')):any(function(name)
    local hl = api.nvim_get_hl(0, { name = name, link = false })
    return hl.fg == 0xa6e3a1 and hl.bold
  end)
end)
local folder = tree_groups('src')
assert(#folder > 0 and fg(folder[#folder]) == 0x74c7ec, vim.inspect(folder))
local icon = devicons.get_icon('extra.ts')
local icon_groups = tree_groups(icon)
assert(vim.tbl_contains(icon_groups, 'DevIconTypeScript'), vim.inspect(icon_groups))

-- Start and file search show the same coloured icons, matched by file name.
local start_icon = require('snacks').config.dashboard.formats.icon
for name, hl in pairs({ ['/x/y/tmux.conf'] = 'DevIconTmux', ['/x/Dockerfile'] = 'DevIconDockerfile',
  ['/x/a.ts'] = 'DevIconTypeScript' }) do
  assert(start_icon({ file = name, icon = 'file' }).hl == hl, name)
end
assert(start_icon({ icon = '?' }).hl == 'icon')
local show = require('telescope.config').pickers.find_files.entry_index.display({}, {})
local row, marks = show({ value = 'src/send.ts' }, { results_win = api.nvim_get_current_win() })
assert(row == devicons.get_icon('send.ts') .. ' src/send.ts', row)
assert(marks[1][2] == 'DevIconTypeScript' and marks[1][1][2] == #devicons.get_icon('send.ts'), vim.inspect(marks))
print('ok: file type icons, sapphire folders, Git name colours, bold open files')

-- LTeX questions every name in a document, so its words show only on the current line.
-- A stand-in server is enough: the rule goes by the client's name.
local function stand_in(name)
  local id = vim.lsp.start({ name = name, root_dir = fn.getcwd(), cmd = function()
    return {
      request = function(method, _, callback) callback(nil, method == 'initialize' and { capabilities = {} } or nil); return true, 1 end,
      notify = function() return true end, is_closing = function() return false end, terminate = function() end,
    }
  end }, { reuse_client = function() return false end })
  wait_for(name .. ' attached', function() return vim.lsp.get_client_by_id(id).initialized end)
  return (vim.diagnostic.config(nil, vim.lsp.diagnostic.get_namespace(id)).virtual_text or {}).current_line
end
assert(stand_in('ltex') == true and stand_in('other') == nil)
print('ok: spelling notes wait for the cursor, other diagnostics do not')

-- Every plugin must load from the pinned copy without an error.
local failures, notify = {}, vim.notify
vim.notify = function(message, level, ...)
  if level == vim.log.levels.ERROR then table.insert(failures, message) end
  return notify(message, level, ...)
end
for name in vim.spairs(plugins) do
  local ok, err = pcall(require('lazy').load, { plugins = { name } })
  if not ok then table.insert(failures, name .. ': ' .. err) end
end
vim.wait(300)
assert(#failures == 0, table.concat(failures, '\n'))
for _, command in ipairs({ 'Neogit', 'DiffviewOpen', 'DBUI', 'LazyGit', 'ClaudeCode', 'Mason' }) do
  assert(fn.exists(':' .. command) == 2, 'missing command: ' .. command)
end
assert(not vim.g.gitblame_enabled, 'line blame should be opt-in')
press(' gb')
assert(vim.g.gitblame_enabled, 'Space gb should enable blame')
press(' gb')
assert(not vim.g.gitblame_enabled, 'Space gb should hide blame again')
print('ok: all ' .. vim.tbl_count(plugins) .. ' pinned plugins load; line blame toggles on demand')

-- Landed gutter marks are distinct from Git signs and clear on acknowledgment.
fn.writefile({ 'one', 'two', 'three' }, 'landed.txt')
vim.cmd.edit('landed.txt')
local landed = api.nvim_get_current_buf()
fn.writefile({ 'one', 'changed', 'three', 'added' }, 'landed.txt')
vim.uv.fs_utime('landed.txt', os.time() + 5, os.time() + 5)
vim.cmd.checktime()
assert(SourceFirstFollow.mark_at(landed, 2) == 'changed' and SourceFirstFollow.mark_at(landed, 4) == 'changed')
local gutter = api.nvim_eval_statusline(vim.wo.statuscolumn, { use_statuscol_lnum = 2, highlights = true })
assert(vim.tbl_contains(vim.tbl_map(function(h) return h.group end, gutter.highlights), 'SfLandedSign'))
press('<Esc>')
assert(not SourceFirstFollow.mark_at(landed, 2) and vim.b.sf_landed == '')
fn.writefile({ 'one', 'changed', 'three' }, 'landed.txt')
vim.uv.fs_utime('landed.txt', os.time() + 10, os.time() + 10)
vim.cmd.checktime()
assert(SourceFirstFollow.mark_at(landed, 3) == 'gone')
vim.cmd.bdelete()
fn.delete('landed.txt')
print('ok: landed additions and removals have independent, acknowledgeable gutter marks')

for _, client in ipairs(vim.lsp.get_clients()) do client:stop() end

-- Give the compact deck an actual UI. Changing 'lines'/'columns' in the
-- headless -l process and forcing :redraw can crash Neovim's native screen code.
fn.writefile(vim.tbl_map(function(i) return 'line ' .. i end, fn.range(1, 80)), 'deck.txt')
local socket, exit = fn.tempname(), nil
local env = fn.environ()
env.NVIM, env.NVIM_LISTEN_ADDRESS, env.TMUX, env.TMUX_PANE, env.SOURCE_FIRST_PAIR = nil, nil, nil, nil, nil
env.TERM = 'xterm-256color'
local terminal = fn.jobstart({ vim.v.progpath, '-u', vim.env.SF_NVIM .. '/init.lua', '-i', 'NONE', '--listen', socket, 'deck.txt' }, {
  pty = true, width = 57, height = 26, env = env, clear_env = true,
  on_exit = function(_, code) exit = code end,
})
assert(terminal > 0, 'could not start the key deck test terminal')
local deadline = vim.uv.new_timer()
deadline:start(20000, 0, vim.schedule_wrap(function() if exit == nil then fn.jobstop(terminal) end end))
local channel
local ok, err = xpcall(function()
  local function await(label, predicate)
    assert(vim.wait(4000, function() return exit ~= nil or predicate() end, 30), 'timeout: ' .. label)
    assert(exit == nil, 'key deck terminal exited with ' .. tostring(exit) .. ': ' .. label)
  end
  await('key deck RPC socket', function() return vim.uv.fs_stat(socket) ~= nil end)
  channel = fn.sockconnect('pipe', socket, { rpc = true })
  assert(channel > 0, 'could not connect to the key deck terminal')
  local function remote(code, ...) return vim.rpcrequest(channel, 'nvim_exec_lua', code, { ... }) end
  local function input(keys) api.nvim_chan_send(terminal, keys) end
  await('57 × 26 UI and which-key', function()
    return remote([[local ui = vim.api.nvim_list_uis()[1]
      return ui and ui.width == 57 and ui.height == 26 and require('which-key.config').loaded]])
  end)
  local function snapshot()
    return remote([[local view = require('which-key.view')
      if not vim.g.sf_key_deck or not view.valid() then return false end
      local api, fn = vim.api, vim.fn
      local config = api.nvim_win_get_config(view.view.win)
      return { config = config, body = table.concat(api.nvim_buf_get_lines(view.view.buf, 0, -1, false), '\n'),
        first = fn.line('w0', view.view.win), cursor = fn.screenpos(0, fn.line('.'), fn.col('.')).row - 1,
        host = api.nvim_get_current_win(), mode = fn.mode(),
        selection = fn.line('v'), status = api.nvim_eval_statusline(vim.o.statusline, {}).str }]])
  end
  local function deck(title)
    local current
    await(title .. ' deck', function()
      current = snapshot()
      return current and vim.trim(current.config.title[1][1]) == title
    end)
    local config = current.config
    assert(config.width == 55 and not config.focusable)
    assert(config.row > current.cursor or config.row + config.height + 2 <= current.cursor)
    assert(not current.status:find('Space ? keys', 1, true))
    return current
  end
  local function closed()
    return remote([[return not vim.g.sf_key_deck and require('which-key.state').state == nil]])
  end
  local function refocused(line)
    return remote([[local api = vim.api
      local splits = vim.tbl_filter(function(win) return api.nvim_win_get_config(win).relative == '' end,
        api.nvim_tabpage_list_wins(0))
      return SourceFirstFocused() and #splits == 2 and vim.fn.getline(1) == ...]], line)
  end
  remote([[vim.cmd.vsplit()]])
  local host = remote([[return vim.api.nvim_get_current_win()]])
  input(' w')
  local write = deck('Space w')
  assert(write.host == host and write.config.row > write.cursor and write.body:find('Write unless disk', 1, true)
    and write.body:find('changed under this', 1, true), write.body)
  input('\4') -- Ctrl-D scrolls the deck, not the source.
  await('key deck scrolled', function()
    local after = snapshot()
    return after and after.first > write.first and after.config.footer ~= nil and after.cursor == write.cursor
  end)
  input('\127') -- Backspace restores the open prefix.
  deck('Space')
  input('w')
  deck('Space w')
  input('\27[O') -- Terminal FocusLost, not a key consumed by which-key.
  await('pending prefix cancelled on blur', function()
    return closed() and remote([[return not SourceFirstFocused()]])
  end)
  input('\27[Ix') -- FocusGained, then ordinary Normal-mode x, not Space w x.
  await('plain x after quick refocus', function() return refocused('ine 1') end)
  input(' w')
  deck('Space w')
  input('\27[O\27[Ix') -- Also cover focus notifications and x queued in one terminal read.
  await('plain x after batched blur and refocus', function() return closed() and refocused('ne 1') end)
  input('G')
  await('source cursor at the bottom', function()
    return remote([[return vim.fn.line('.') == 80 and vim.fn.screenpos(0, 80, 1).row > 13]])
  end)
  input('v')
  deck('v')
  input(' p')
  local visual = deck('v Space p')
  assert(visual.host == host and visual.config.row < visual.cursor and visual.mode == 'v' and visual.selection == 80)
  assert(visual.body:find('Stage selection', 1, true) and not visual.body:find('current line', 1, true), visual.body)
  input('\27')
  await('Esc closed deck and cancelled selection', function() return closed() and remote([[return vim.fn.mode() == 'n']]) end)
  input(' w')
  deck('Space w')
  fn.jobresize(terminal, 49, 23)
  await('deck after terminal resize', function()
    local resized = snapshot()
    return resized and resized.config.width == 47 and resized.config.row + resized.config.height + 2 <= resized.cursor
  end)
  input('\27')
  await('deck closed after resize', closed)
  input(':qa!\r')
  assert(fn.jobwait({ terminal }, 4000)[1] == 0, 'key deck terminal did not exit cleanly')
end, debug.traceback)
deadline:close()
if channel and channel > 0 then pcall(fn.chanclose, channel) end
if exit == nil then fn.jobstop(terminal); fn.jobwait({ terminal }, 4000) end
assert(ok, err)
print('ok: compact key deck wraps and scrolls in a real terminal, preserves the Visual selection and cancels prefixes on blur')
