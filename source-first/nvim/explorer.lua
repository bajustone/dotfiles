-- One sidebar for files, beside the source it opens. netrw remains only as the
-- fallback while the pinned runtime is missing.
local api, fn = vim.api, vim.fn
local M = {}

local rail, gutter = '▍', '  '

local function width()
  return math.min(38, math.max(16, math.floor(vim.o.columns * 0.25)))
end

function _G.SourceFirstTreeColumn()
  if not vim.w.sf_tree_active then return '%#NvimTreeQuiet#' .. gutter .. '%*' end
  if vim.v.virtnum == 0 and vim.v.relnum == 0 then return '%#SfRowOn#' .. gutter .. '%*' end
  return '%#SfEdge#' .. rail .. '%* '
end

local spacer = api.nvim_create_namespace('SourceFirstTreeSpacer')
local clipped = api.nvim_create_namespace('SourceFirstTreeClip')

local function show_top_padding(win)
  api.nvim_win_call(win, function()
    local view = fn.winsaveview()
    if view.topline == 1 and view.topfill == 0 then
      view.topfill = 1
      fn.winrestview(view)
    end
  end)
end

local function pad_top(win)
  local buf = api.nvim_win_get_buf(win)
  local active = vim.w[win].sf_tree_active
  -- Draw above the first node without adding a cursor stop or changing node lookup.
  api.nvim_buf_set_extmark(buf, spacer, 0, 0, { id = 1, right_gravity = false,
    virt_lines = { { { active and rail or ' ', active and 'SfEdge' or 'NvimTreeQuiet' } } },
    virt_lines_above = true, virt_lines_leftcol = true,
  })
  show_top_padding(win)
end

local function clip_rows(win, buf)
  local room = api.nvim_win_get_width(win) - #gutter
  local badges = {}
  -- The pinned tree renders right-aligned Git/diagnostic/draft badges as extmarks.
  local ns = api.nvim_get_namespaces().NvimTreeExtmarks
  if ns then
    for _, mark in ipairs(api.nvim_buf_get_extmarks(buf, ns, 0, -1, { details = true })) do
      for _, chunk in ipairs(mark[4].virt_text or {}) do
        badges[mark[2]] = (badges[mark[2]] or 0) + fn.strdisplaywidth(chunk[1])
      end
    end
  end
  api.nvim_buf_clear_namespace(buf, clipped, 0, -1)
  for i, line in ipairs(api.nvim_buf_get_lines(buf, 0, -1, false)) do
    local badge_width = badges[i - 1] or 0
    local available = math.max(1, room - badge_width - (badge_width > 0 and 1 or 0))
    if fn.strdisplaywidth(line) > available then
      local prefix = SourceFirstClip(line, available, false)
      api.nvim_buf_set_extmark(buf, clipped, i - 1, #prefix - #'…', {
        end_col = #line, conceal = '…', hl_group = 'NvimTreeFileIcon',
      })
    end
  end
end

local function style(win, active)
  vim.w[win].sf_tree_active = active
  local quiet = ',Normal:NvimTreeQuiet,EndOfBuffer:NvimTreeQuiet,CursorLine:NvimTreeCursorQuiet'
  local edge = ',EndOfBuffer:SfTreeEnd'
  local base = vim.wo[win].winhl:gsub(vim.pesc(quiet), ''):gsub(vim.pesc(edge), '')
  vim.wo[win].winhl = base .. (active and edge or quiet)
  api.nvim_win_call(win, function() vim.opt_local.fillchars:append({ eob = active and rail or ' ' }) end)
  pad_top(win)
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
    view = { side = 'left', width = width(), signcolumn = 'no', preserve_window_proportions = true },
    ui = { confirm = { remove = true, trash = true, default_yes = false } },
    actions = { open_file = { window_picker = { enable = true, picker = function() return SourceFirstWindow() end } } },
    renderer = {
      root_folder_label = false, -- the bar above already names the project
      group_empty = true,
      -- Open first: a changed file keeps its Git colour and only gains the bold.
      decorators = { 'Open', 'Git', 'Hidden', 'Modified', 'Bookmark', 'Diagnostics', 'Copied', 'Cut' },
      highlight_git = 'name',
      highlight_opened_files = 'name',
      highlight_modified = 'none',
      special_files = {},
      icons = {
        web_devicons = { file = { color = true }, folder = { color = false } },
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
    if not win then return end
    tree.tree.resize({ absolute = width() })
    vim.wo[win][0].statuscolumn = '%{%v:lua.SourceFirstTreeColumn()%}'
    vim.wo[win][0].conceallevel = 2
    vim.wo[win][0].concealcursor = 'nv'
    style(win, win == api.nvim_get_current_win() and SourceFirstFocused())
  end)
  tree.events.subscribe(tree.events.Event.TreeRendered, function(event)
    if not event.winnr then return end
    clip_rows(event.winnr, event.bufnr)
    pad_top(event.winnr)
  end)
  local group = api.nvim_create_augroup('SourceFirstExplorer', { clear = true })
  api.nvim_create_autocmd('VimResized', {
    group = group,
    callback = function() if tree.tree.is_visible() then tree.tree.resize({ absolute = width() }) end end,
  })
  api.nvim_create_autocmd('WinResized', { group = group, callback = function()
    local win = tree.tree.winid()
    if win and vim.tbl_contains(vim.v.event.windows, win) then clip_rows(win, api.nvim_win_get_buf(win)) end
  end })
  api.nvim_create_autocmd('WinScrolled', { group = group, callback = function()
    local win = tree.tree.winid()
    if win and vim.v.event[tostring(win)] then show_top_padding(win) end
  end })
  api.nvim_create_autocmd({ 'WinEnter', 'WinLeave', 'FocusGained', 'FocusLost' }, { group = group, callback = function(event)
    if vim.bo.filetype ~= 'NvimTree' then return end
    local active = event.event == 'FocusGained' or (event.event == 'WinEnter' and SourceFirstFocused())
    style(api.nvim_get_current_win(), active)
  end })
  api.nvim_create_autocmd('User', { group = group, pattern = 'SourceFirstPaneFocus', callback = function()
    local win = tree.tree.winid()
    if win then style(win, SourceFirstFocused(win)) end
  end })
  -- :e typed in the tree moves the file to a source window, along with the tree's colours.
  api.nvim_create_autocmd('BufWinEnter', { group = group, callback = function(event)
    if vim.bo[event.buf].buftype == '' and vim.wo.winhl:find('NvimTree', 1, true) then
      vim.wo.winhl = '' -- SourceFirstFocus sets the new buffer's rail.
    end
  end })
  vim.keymap.set('n', '<leader>e', function() tree.tree.toggle() end, { desc = 'Toggle files' })
  vim.keymap.set('n', '<leader>E', function() tree.tree.find_file({ open = true, focus = true }) end,
    { desc = 'Find this file in the tree' })
end

-- Opened on a folder, as every task is: files on the left, recent work beside them.
function M.start()
  local dir = fn.argc() == 1 and fn.argv(0) or ''
  if dir == '' or fn.isdirectory(dir) == 0 then return end
  dir = vim.uv.fs_realpath(dir) or fn.fnamemodify(dir, ':p')
  vim.g.sf_start_root = dir
  local folder = api.nvim_get_current_buf()
  vim.cmd.enew()
  api.nvim_buf_delete(folder, { force = true })
  local function files() if vim.o.columns >= 72 then require('nvim-tree.api').tree.open({ path = dir }) end end
  if SourceFirstKeeper.restore(files) then return end
  local win = api.nvim_get_current_win()
  local title = vim.wo[win].winbar
  files()
  -- After the split, so the page is centred in the width it really has.
  local dashboard = require('snacks').dashboard.open({ win = win, buf = api.nvim_win_get_buf(win) })
  vim.wo[win][0].winbar = title
  if not (vim.env.TMUX and vim.env.TMUX_PANE and vim.env.SOURCE_FIRST_PAIR) then return end
  -- The worktree directory is not the task name. tmux owns that name.
  pcall(vim.system, { 'tmux', 'display-message', '-p', '-t', vim.env.TMUX_PANE,
    '#{@sf-pair}\t#{@sf-task}\t#{s/-[0-9a-f]+$//:session_name}' }, { text = true, timeout = 1000 },
    vim.schedule_wrap(function(result)
      if result.code ~= 0 or not api.nvim_win_is_valid(win) or api.nvim_win_get_buf(win) ~= dashboard.buf then return end
      local pair, task, project = (result.stdout or ''):match('^([^\t]+)\t([^\t]+)\t([^\r\n]+)')
      if pair ~= vim.env.SOURCE_FIRST_PAIR then return end
      vim.g.sf_start_task, vim.g.sf_start_project = task, project
      dashboard:update()
    end))
end

return M
