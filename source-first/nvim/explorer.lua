-- One sidebar for files, beside the source it opens. netrw remains only as the
-- fallback while the pinned runtime is missing.
local api = vim.api
local M = {}

local function width()
  return math.max(26, math.min(38, math.floor(vim.o.columns * 0.34)))
end

local function attach(buf)
  local tree = require('nvim-tree.api')
  tree.config.mappings.default_on_attach(buf)
  local function map(key, action, desc)
    vim.keymap.set('n', key, action, { buffer = buf, nowait = true, silent = true, desc = 'Files: ' .. desc })
  end
  -- Too easy to hit by mistake when a slow Space s f loses its Space.
  vim.keymap.del('n', 's', { buffer = buf })
  map('gx', tree.node.run.system, 'open with the system app')
  map('l', tree.node.open.edit, 'open')
  map('h', tree.node.navigate.parent_close, 'close folder')
  map('v', tree.node.open.vertical, 'open in a split')
  map('?', tree.tree.toggle_help, 'help')
end

function M.setup()
  require('nvim-tree').setup({
    on_attach = attach,
    disable_netrw = true,
    hijack_netrw = true,
    hijack_cursor = true,
    hijack_directories = { enable = false }, -- start() decides the first screen
    update_focused_file = { enable = true },
    git = { enable = true, ignore = false },
    diagnostics = { enable = true, show_on_dirs = true },
    modified = { enable = true },
    -- Agents write files while you read; keep the tree current without polling
    -- directories that churn during builds.
    filesystem_watchers = {
      enable = true,
      ignore_dirs = { 'node_modules', '/.git', '/target', '/build', '/dist', '/.venv', '/.gradle' },
    },
    filters = { custom = { '^\\.git$', '^\\.DS_Store$' } },
    view = { side = 'left', width = width, signcolumn = 'yes' },
    actions = { open_file = { window_picker = { enable = true, picker = function() return SourceFirstWindow() end } } },
    renderer = {
      root_folder_label = false, -- the bar above already names the project
      group_empty = true,
      highlight_git = 'name',
      highlight_modified = 'none',
      special_files = {},
      indent_markers = { enable = true },
      icons = {
        git_placement = 'right_align',
        diagnostics_placement = 'right_align',
        modified_placement = 'right_align',
        show = { folder_arrow = false },
        glyphs = {
          modified = '●',
          git = { unstaged = 'M', staged = 'S', unmerged = '!', renamed = 'R',
            untracked = '+', deleted = 'D', ignored = '' },
        },
      },
    },
  })
  local tree = require('nvim-tree.api')
  tree.events.subscribe(tree.events.Event.TreeOpen, function()
    local win = tree.tree.winid()
    if win then vim.wo[win].winhl = vim.wo[win].winhl .. ',CursorLineSign:NvimTreeCursorLine' end
  end)
  api.nvim_create_autocmd('VimResized', {
    group = api.nvim_create_augroup('SourceFirstExplorer', { clear = true }),
    callback = function() if tree.tree.is_visible() then tree.tree.resize({ absolute = width() }) end end,
  })
  -- :e typed in the tree moves the file to a source window, along with the tree's colours.
  api.nvim_create_autocmd('BufWinEnter', { group = 'SourceFirstExplorer', callback = function(event)
    if vim.bo[event.buf].buftype == '' and vim.wo.winhl:find('NvimTree', 1, true) then vim.wo.winhl = '' end
  end })
  vim.keymap.set('n', '<leader>e', function() tree.tree.toggle() end, { desc = 'Toggle files' })
  vim.keymap.set('n', '<leader>E', function() tree.tree.find_file({ open = true, focus = true }) end,
    { desc = 'Find this file in the tree' })
end

-- Opened on a folder, as every task is: files on the left, recent work beside them.
function M.start()
  local dir = vim.fn.argc() == 1 and vim.fn.argv(0) or ''
  if dir == '' or vim.fn.isdirectory(dir) == 0 then return end
  local folder = api.nvim_get_current_buf()
  vim.cmd.enew()
  api.nvim_buf_delete(folder, { force = true })
  local win = api.nvim_get_current_win()
  require('nvim-tree.api').tree.open()
  -- After the split, so the page is centred in the width it really has.
  require('snacks').dashboard.open({ win = win, buf = api.nvim_win_get_buf(win) })
end

return M
