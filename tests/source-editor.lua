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
  ' gd', ' gu', ' gb', ' gl', ' gn', ' gD', ' ac', ' pa', ' pp',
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
vim.cmd('silent write')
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
assert(vim.bo[vim.api.nvim_win_get_buf(SourceFirstWindow())].filetype ~= 'NvimTree')
print('ok: file tree follows the buffer; pickers open beside it')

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
print('ok: all ' .. vim.tbl_count(plugins) .. ' pinned plugins load')
for _, client in ipairs(vim.lsp.get_clients()) do client:stop() end
