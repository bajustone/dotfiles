-- Keep all discovery local to this editor, never the agent pane's working directory.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local lock = table.concat(vim.fn.readfile(here .. '/editor-lock.json', 'b'), '\n')
local runtime = vim.fn.stdpath('data') .. '/runtime-' .. vim.fn.sha256(lock):sub(1, 12)
local installed = vim.fn.filereadable(runtime .. '/manifest.json') == 1
local function map(key, action, desc)
  vim.keymap.set('n', key, action, { desc = desc })
end

vim.diagnostic.config({
  severity_sort = true,
  update_in_insert = false,
  underline = { severity = vim.diagnostic.severity.ERROR },
  virtual_text = { source = 'if_many', spacing = 2 },
  float = { source = 'if_many', border = 'single' },
  signs = { text = { '×', '!', 'i', '·' } },
})

local servers = {}
vim.api.nvim_create_user_command('SourceHealth', function()
  local lines = { 'Source First  /  editor', installed and runtime or 'Missing runtime: run source-first --setup-editor' }
  for name in vim.spairs(servers) do
    table.insert(lines, name .. '  ' .. servers[name])
  end
  local clients = vim.lsp.get_clients({ bufnr = 0 })
  local active = vim.tbl_map(function(client) return client.name end, clients)
  table.insert(lines, 'Attached: ' .. (#active > 0 and table.concat(active, ', ') or 'none'))
  table.insert(lines, 'Highlight: ' .. (vim.treesitter.highlighter.active[vim.api.nvim_get_current_buf()] and 'Tree-sitter' or 'syntax'))
  vim.notify(table.concat(lines, '\n'))
end, { desc = 'Show source runtime and language servers' })

if not installed then
  map('<leader>e', '<cmd>Explore<cr>', 'Browse directory')
  map('<leader>sf', '<cmd>Explore<cr>', 'Browse files (runtime not installed)')
  return
end

vim.opt.runtimepath:prepend(runtime .. '/lazy.nvim')
vim.env.NVIM_RPLUGIN_MANIFEST = runtime .. '/rplugin.vim'
local specs, explorer = dofile(here .. '/plugins.lua')
local state = vim.fn.stdpath('state') .. '/lazy'
require('lazy').setup(specs, {
  root = state .. '/none', lockfile = state .. '/unused-lock.json', state = state .. '/state.json',
  -- Every plugin resolves to the pinned copy. A missing one is an error, not a download.
  dev = { path = runtime, patterns = { 'github.com' }, fallback = false },
  install = { missing = false }, checker = { enabled = false }, change_detection = { enabled = false },
  pkg = { enabled = false }, rocks = { enabled = false }, readme = { enabled = false },
  -- As the default Neovim, this directory is already on the path under its link.
  performance = { rtp = { paths = vim.uv.fs_realpath(vim.fn.stdpath('config')) == here and {} or { here } } },
  ui = { border = 'rounded' },
})
vim.api.nvim_create_autocmd('VimEnter', {
  group = vim.api.nvim_create_augroup('SourceFirstStart', { clear = true }),
  -- nested: the tree and start page rely on their own enter events.
  once = true, nested = true, callback = explorer.start,
})

-- Only use matching, locally installed grammars. Other files keep Vim syntax.
vim.api.nvim_create_autocmd('FileType', {
  group = vim.api.nvim_create_augroup('SourceFirstSyntax', { clear = true }),
  callback = function(event)
    if vim.bo[event.buf].buftype ~= '' then return end
    local lang = vim.treesitter.language.get_lang(event.match)
    if not lang or vim.fn.filereadable(runtime .. '/nvim-treesitter/parser/' .. lang .. '.so') == 0 then return end
    local ok, err = pcall(vim.treesitter.start, event.buf, lang)
    if not ok then vim.notify_once('Tree-sitter: ' .. tostring(err), vim.log.levels.WARN); return end
    if vim.fn.filereadable(runtime .. '/nvim-treesitter/queries/' .. lang .. '/indents.scm') == 1 then
      vim.bo[event.buf].indentexpr = 'nvim_treesitter#indent()'
    end
  end,
})

local ignore_git = { '--hidden', '--glob', '!.git' }
local rg = { 'rg', '--color=never', '--no-heading', '--with-filename', '--line-number', '--column', '--smart-case' }
require('telescope').setup({
  defaults = {
    prompt_prefix = '› ', selection_caret = '▎ ',
    sorting_strategy = 'ascending',
    get_selection_window = SourceFirstWindow, -- never the tree
    layout_strategy = 'flex',
    layout_config = {
      width = function(_, cols) return math.min(100, math.floor(cols * 0.94)) end,
      height = 0.87, prompt_position = 'top',
      flex = { flip_columns = 160, flip_lines = 24 },
      vertical = { mirror = true, preview_height = 0.42, preview_cutoff = 15 },
      horizontal = { preview_width = 0.53, preview_cutoff = 110 },
    },
    vimgrep_arguments = vim.list_extend(rg, ignore_git),
    mappings = { i = { ['<Esc>'] = require('telescope.actions').close } },
  },
  pickers = vim.tbl_deep_extend('error', dofile(here .. '/picker.lua'), {
    find_files = { find_command = vim.list_extend({ 'rg', '--files', '--color=never' }, ignore_git) },
    buffers = { sort_mru = true, ignore_current_buffer = true },
  }),
  extensions = { ['ui-select'] = { require('telescope.themes').get_dropdown() } },
})
-- The native sorter is optional: without its compiled library the Lua one is used.
pcall(require('telescope').load_extension, 'fzf')
require('telescope').load_extension('ui-select')
-- Useful where a project's style is not the formatter's, or an agent shares the file.
vim.api.nvim_create_user_command('FormatOnSave', function(opts)
  vim.g.sf_format = opts.args ~= 'off'
  vim.notify('Format on save: ' .. (vim.g.sf_format and 'on' or 'off'))
end, { nargs = '?', complete = function() return { 'on', 'off' } end, desc = 'Switch formatting on save for this session' })

local pick = require('telescope.builtin')
map('<leader>sf', pick.find_files, 'Find files')
map('<leader>sg', pick.live_grep, 'Search project text')
map('<leader>sw', function()
  local word = SourceFirstClip(vim.fn.strtrans(vim.fn.expand('<cword>')), 32)
  pick.grep_string({ prompt_title = word ~= '' and 'Find Word (' .. word .. ')' or 'Find Word' })
end, 'Search word under cursor')
vim.g.sf_word_search = true -- publish availability without querying the mapping table during redraw
map('<leader>sd', pick.diagnostics, 'Find diagnostics')
map('<leader>sr', pick.resume, 'Resume picker')
map('<leader>sk', pick.keymaps, 'Search shortcuts')
map('<leader>sh', pick.help_tags, 'Search help')
map('<leader>ss', pick.builtin, 'Choose a picker')
map('<leader>s.', function() pick.oldfiles({ cwd_only = true }) end, 'Recent files here')
map('<leader>s/', function() pick.live_grep({ grep_open_files = true, prompt_title = 'Search open files' }) end,
  'Search open files')
map('<leader>sn', function() pick.find_files({ cwd = here }) end, 'Source First editor files')
map('<leader>st', '<cmd>TodoTelescope<cr>', 'Find TODO comments')
map('<leader><leader>', function()
  local current = vim.api.nvim_get_current_buf()
  for _, buf in ipairs(vim.api.nvim_list_bufs()) do
    if buf ~= current and vim.bo[buf].buflisted then return pick.buffers() end
  end
  vim.notify('No other open files. Space sf finds one.')
end, 'Switch buffers')
map('<leader>/', pick.current_buffer_fuzzy_find, 'Search current buffer')
map('grd', pick.lsp_definitions, 'Go to definition')
map('gd', pick.lsp_definitions, 'Go to definition')
map('<leader>sR', pick.lsp_references, 'References with a preview')
map('gri', pick.lsp_implementations, 'Find implementations')
map('grt', pick.lsp_type_definitions, 'Find type definitions')
map('grv', function() vim.cmd.vsplit(); pick.lsp_definitions() end, 'Definition in a split')
map('grD', vim.lsp.buf.declaration, 'Go to declaration')
map('gO', pick.lsp_document_symbols, 'Document symbols')
map('gW', pick.lsp_dynamic_workspace_symbols, 'Workspace symbols')

map('<leader>ci', pick.lsp_incoming_calls, 'Trace incoming calls')
map('<leader>co', pick.lsp_outgoing_calls, 'Trace outgoing calls')

-- One gutter for staged and unstaged hunks.
require('gitsigns').setup({
  attach_to_untracked = true,
  watch_gitdir = { follow_files = false },
  signs_staged_enable = true,
  signs = {
    add = { text = '▏' }, change = { text = '▏' }, changedelete = { text = '▏' },
    delete = { text = '▁' }, topdelete = { text = '▔' }, untracked = { text = '▏' },
  },
  signs_staged = { add = { text = '▏' }, change = { text = '▏' }, changedelete = { text = '▏' } },
  on_attach = function(buf)
    local gs = require('gitsigns')
    for key, dir in pairs({ [']h'] = 'next', ['[h'] = 'prev' }) do
      vim.keymap.set('n', key, function() gs.nav_hunk(dir, { target = 'all' }) end,
        { buffer = buf, desc = 'Review ' .. dir .. ' hunk' })
    end
    vim.keymap.set('n', '<leader>gh', gs.preview_hunk, { buffer = buf, desc = 'Preview hunk' })
  end,
})

servers = dofile(here .. '/lsp.lua')
