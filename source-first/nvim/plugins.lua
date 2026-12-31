-- The daily toolset from the pinned private runtime. lazy.nvim only loads it:
-- nothing here installs, updates or checks for anything.
local here = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h')
local explorer = dofile(here .. '/explorer.lua')
local shared = vim.fn.fnamemodify(vim.fn.stdpath('data'), ':h') .. '/nvim' -- Mason tools and the Python host
local python = shared .. '/python-host/bin/python'
if vim.fn.executable(python) == 1 then vim.g.python3_host_prog = python end

local function cmd(key, command, desc, extra)
  return vim.tbl_extend('force', { key, '<cmd>' .. command .. '<cr>', desc = desc }, extra or {})
end
local function call(key, fn, desc, extra)
  return vim.tbl_extend('force', { key, fn, desc = desc }, extra or {})
end
local function rust(name, arg)
  return function() require('custom.rust')[name](arg) end
end
local function dap(name)
  return function() require('dap')[name]() end
end
local function jdtls(name)
  return function() require('jdtls')[name]() end
end
local rs, py, java = { ft = 'rust' }, { ft = 'python' }, { ft = 'java' }

return {
  -- Look
  { 'catppuccin/nvim', name = 'catppuccin', priority = 1000, config = function()
    require('catppuccin').setup({ flavour = 'mocha' })
    vim.cmd.colorscheme('catppuccin-mocha')
    SourceFirstHighlights()
  end },
  { 'nvim-tree/nvim-web-devicons', lazy = true, config = function()
    local devicons = require('nvim-web-devicons')
    devicons.setup()
    SourceFirstIcons(devicons)
  end },
  { 'folke/which-key.nvim', lazy = false, config = function(_, opts) SourceFirstSetupKeyDeck(opts) end, opts = {
    delay = 200,
    preset = 'helix', -- non-Space, non-Visual plugin views
    icons = { mappings = false, group = '› ', keys = { C = 'Ctrl-', M = 'Alt-', S = 'Shift-',
      CR = 'Enter', Esc = 'Esc', Space = 'Space', BS = 'Backspace', Tab = 'Tab' } },
    spec = {
      { '<leader>a', group = 'Claude' }, { '<leader>c', group = 'Calls' },
      { '<leader>F', group = 'Flutter' }, { '<leader>g', group = 'Git and review' },
      { '<leader>i', group = 'Inlay hints' }, { '<leader>J', group = 'Java' },
      { '<leader>j', group = 'Jupyter' }, { '<leader>m', group = 'Markdown' },
      { '<leader>p', group = 'Pi', mode = { 'n', 'x' } }, { '<leader>R', group = 'Rust' },
      { '<leader>s', group = 'Search' }, { '<leader>t', group = 'Tabs' },
      { '<leader>w', group = 'Write and splits' }, { 'gr', group = 'Language server' },
    },
  } },
  { 'j-hui/fidget.nvim', opts = { notification = { window = { y_padding = 1 } } } },
  { 'folke/snacks.nvim', priority = 900, opts = {
    -- Let Neovim use NormalNC when the file tree has the keys. Snacks'
    -- Normal override otherwise keeps both panes at full brightness.
    styles = { dashboard = { wo = {
      winhighlight = '', statuscolumn = '%{%v:lua.SourceFirstEdge()%}',
    } } },
    dashboard = {
      enabled = false, -- opened by explorer.start(), never on its own
      width = 48,
      formats = {
        label = { '%s', hl = 'SfNote' },
        icon = function(item)
          if item.icon ~= 'file' then return { item.icon, width = 2, hl = 'icon' } end
          -- Snacks passes the whole path, which misses names such as tmux.conf or Dockerfile.
          local icon, group = require('nvim-web-devicons').get_icon(vim.fs.basename(item.file), nil, { default = true })
          return { icon, width = 2, hl = group }
        end,
        file = function(item, ctx)
          local path = SourceFirstClip(vim.fn.strtrans(vim.fn.fnamemodify(item.file, ':~:.')), ctx.width or 36, true)
          local dir, name = path:match('^(.-)([^/]+)$')
          return { { dir or '', hl = 'dir' }, { name or path, hl = 'file' } }
        end,
        desc = function(item, ctx) return { SourceFirstClip(item.desc, ctx.width or 36), hl = 'desc' } end,
      },
      preset = { keys = {
        -- Focus starts in the file tree, so show the keys that work from anywhere.
        { icon = '\u{f002}', key = 'f', label = 'Space sf', desc = 'Find file', action = ':Telescope find_files' },
        { icon = '\u{f0b0}', key = 'g', label = 'Space sg', desc = 'Search text', action = ':Telescope live_grep' },
        { icon = '\u{f440}', key = 'c', label = 'Space gd', desc = 'Review changes', action = function() SourceFirstReview() end },
        { icon = '\u{e702}', key = 'l', label = 'Space gl', desc = 'Lazygit', action = ':LazyGit' },
        { icon = '\u{f11c}', key = '?', label = 'Space', desc = 'All shortcuts', action = ':WhichKey <leader>' },
      } },
      sections = {
        function(dashboard)
          -- Sections resolve again after a split or terminal resize, before layout.
          local width = math.max(1, math.min(48, vim.api.nvim_win_get_width(dashboard.win) - 2))
          dashboard.opts.width = width
          -- Frame 01: the heading starts 18 rows into a 60-row workspace.
          -- Keep it steady even on the first visit, when history is empty.
          local height = vim.api.nvim_win_get_height(dashboard.win)
          dashboard.opts.row = math.max(0, math.min(math.floor(height * 0.3), height - 16))
          local task = vim.g.sf_start_task
          local project = vim.g.sf_start_project or vim.fs.basename(vim.g.sf_start_root or vim.uv.cwd())
          local path = task and width >= 24 and '  in ' .. SourceFirstClip(vim.fn.strtrans(project), math.floor(width / 2) - 5) or ''
          local title = SourceFirstClip(vim.fn.strtrans(task or project), width - vim.fn.strdisplaywidth(path))
          return { padding = 2, text = { { title, hl = 'SfTitle' }, { path, hl = 'SfNote' } } }
        end,
        { section = 'keys', padding = 2 },
        function(dashboard)
          local height = vim.api.nvim_win_get_height(dashboard.win)
          if height < 13 then return end
          local recent = require('snacks.dashboard').sections.recent_files({
            cwd = vim.g.sf_start_root or true, limit = math.min(4, height - 12),
          })()
          if #recent == 0 then
            recent = { { text = { SourceFirstClip('No files opened here yet.', dashboard.opts.width), hl = 'SfNote' } } }
          end
          return { { title = 'Recent files', padding = 1 }, recent }
        end,
      },
    },
  } },
  { 'nvim-tree/nvim-tree.lua', config = explorer.setup },

  -- Search
  { 'nvim-telescope/telescope.nvim', dependencies = {
    'nvim-lua/plenary.nvim', 'nvim-telescope/telescope-fzf-native.nvim', 'nvim-telescope/telescope-ui-select.nvim',
  } },
  { 'folke/todo-comments.nvim', event = 'VeryLazy', opts = { signs = false } },

  -- Editing
  { 'NMAC427/guess-indent.nvim', opts = {} },
  { 'echasnovski/mini.nvim', event = 'VeryLazy', config = function()
    require('mini.ai').setup({ n_lines = 500 })
    require('mini.surround').setup()
  end },
  { 'nvim-treesitter/nvim-treesitter', lazy = false },
  { 'saghen/blink.cmp', event = { 'InsertEnter', 'CmdlineEnter' }, dependencies = {
    { 'L3MON4D3/LuaSnip', opts = {} }, 'folke/lazydev.nvim', 'milanglacier/minuet-ai.nvim',
  }, opts = {
    keymap = { preset = 'default' },
    appearance = { nerd_font_variant = 'mono' },
    completion = {
      menu = { border = 'rounded' },
      documentation = { auto_show = true, auto_show_delay_ms = 400, window = { border = 'rounded' } },
    },
    sources = {
      default = { 'lsp', 'path', 'snippets', 'lazydev', 'minuet' },
      per_filetype = { sql = { 'dadbod', 'buffer' }, mysql = { 'dadbod', 'buffer' }, plsql = { 'dadbod', 'buffer' } },
      providers = {
        lazydev = { module = 'lazydev.integrations.blink', score_offset = 100 },
        minuet = { name = 'minuet', module = 'minuet.blink', async = true, score_offset = 50 },
        dadbod = { module = 'vim_dadbod_completion.blink' },
      },
    },
    snippets = { preset = 'luasnip' },
    fuzzy = { implementation = 'lua' },
    signature = { enabled = true },
  } },
  -- Local model through LM Studio; silent while that server is not running.
  { 'milanglacier/minuet-ai.nvim', lazy = true, opts = {
    provider = 'openai_compatible',
    notify = false,
    provider_options = { openai_compatible = {
      model = 'qwen/qwen3.6-35b-a3b',
      stream = true,
      end_point = 'http://127.0.0.1:1234/v1/chat/completions',
      name = 'LM Studio',
      api_key = function() return vim.env.LM_STUDIO_API_KEY or 'lm-studio' end,
    } },
  } },
  { 'stevearc/conform.nvim', event = 'BufWritePre', cmd = 'ConformInfo', keys = {
    { '<leader>f', function() require('conform').format({ async = true, lsp_format = 'fallback' }) end,
      mode = '', desc = 'Format buffer or selection' },
  }, opts = {
    notify_on_error = false,
    format_on_save = function(buf)
      if vim.g.sf_format == false or ({ c = true, cpp = true })[vim.bo[buf].filetype] then return end
      return { timeout_ms = 500, lsp_format = 'fallback' }
    end,
    formatters_by_ft = {
      lua = { 'stylua' }, json = { 'jq' }, python = { 'ruff_format' }, dart = { 'dart_format' },
      java = { 'google-java-format' }, rust = { 'rustfmt' },
      javascript = { 'prettierd', 'prettier', stop_after_first = true },
      typescript = { 'prettierd', 'prettier', stop_after_first = true },
    },
  } },

  -- Languages. Servers are configured in lsp.lua; Mason only shares its tools.
  { 'mason-org/mason.nvim', opts = { install_root_dir = shared .. '/mason', PATH = 'append' } },
  { 'neovim/nvim-lspconfig', lazy = false },
  { 'folke/lazydev.nvim', ft = 'lua', opts = {
    library = { { path = '${3rd}/luv/library', words = { 'vim%.uv' } } },
  } },
  { 'mfussenegger/nvim-dap', ft = { 'rust', 'java' }, config = function() require('custom.rust').setup_dap() end,
    keys = {
      call('<leader>Rr', rust('cargo', { 'run' }), 'Run', rs),
      call('<leader>Rt', rust('cargo', { 'test' }), 'Test', rs),
      call('<leader>Rc', rust('cargo', { 'clippy', '--all-targets' }), 'Clippy', rs),
      call('<leader>Rb', rust('cargo', { 'build' }), 'Build', rs),
      call('<leader>Rd', rust('debug', false), 'Build and debug', rs),
      call('<leader>RT', rust('debug', true), 'Debug tests', rs),
      call('<leader>Re', function() require('dap').repl.toggle() end, 'Debug REPL', rs),
      call('<leader>Rs', function()
        require('dap.ui.widgets').sidebar(require('dap.ui.widgets').scopes).open()
      end, 'Debug scopes', rs),
      call('<leader>Rx', dap('terminate'), 'Stop debugger', rs),
      call('<F5>', dap('continue'), 'Debug: start or continue', { ft = { 'rust', 'java' } }),
      call('<F9>', dap('toggle_breakpoint'), 'Debug: breakpoint', { ft = { 'rust', 'java' } }),
      call('<F10>', dap('step_over'), 'Debug: step over', { ft = { 'rust', 'java' } }),
      call('<F11>', dap('step_into'), 'Debug: step into', { ft = { 'rust', 'java' } }),
      call('<S-F11>', dap('step_out'), 'Debug: step out', { ft = { 'rust', 'java' } }),
    } },
  { 'mfussenegger/nvim-jdtls', ft = 'java', dependencies = 'mfussenegger/nvim-dap', keys = {
    call('<leader>Jo', jdtls('organize_imports'), 'Organize imports', java),
    call('<leader>Jv', jdtls('extract_variable'), 'Extract variable', java),
    call('<leader>Jc', jdtls('extract_constant'), 'Extract constant', java),
    call('<leader>Jm', function() require('jdtls').extract_method(true) end, 'Extract method', { ft = 'java', mode = 'x' }),
    call('<leader>Jt', jdtls('test_nearest_method'), 'Test nearest method', java),
    call('<leader>JT', jdtls('test_class'), 'Test class', java),
    call('<leader>Ju', jdtls('update_project_config'), 'Update project config', java),
  } },
  { 'akinsho/flutter-tools.nvim', ft = 'dart', dependencies = {
    'nvim-lua/plenary.nvim', { 'stevearc/dressing.nvim', opts = { select = { enabled = false } } },
  }, config = function()
    require('flutter-tools').setup({
      widget_guides = { enabled = true }, closing_tags = { enabled = true }, lsp = { color = { enabled = true } },
    })
    require('telescope').load_extension('flutter')
  end, keys = {
    cmd('<leader>Fl', 'Telescope flutter commands', 'Commands', { ft = 'dart' }),
    cmd('<leader>Fr', 'FlutterRun', 'Run', { ft = 'dart' }),
    cmd('<leader>Fq', 'FlutterQuit', 'Quit', { ft = 'dart' }),
    cmd('<leader>FR', 'FlutterRestart', 'Restart', { ft = 'dart' }),
    cmd('<leader>Fd', 'FlutterDevices', 'Devices', { ft = 'dart' }),
    cmd('<leader>Fo', 'FlutterOutlineToggle', 'Outline', { ft = 'dart' }),
  } },
  { 'lervag/vimtex', lazy = false, init = function() vim.g.vimtex_view_method = 'skim' end, keys = {
    cmd('<leader>tl', 'VimtexCompile', 'TeX: compile', { ft = 'tex' }),
    cmd('<leader>tv', 'VimtexView', 'TeX: view PDF', { ft = 'tex' }),
    cmd('<leader>tt', 'VimtexTocToggle', 'TeX: contents', { ft = 'tex' }),
    cmd('<leader>te', 'VimtexErrors', 'TeX: errors', { ft = 'tex' }),
    cmd('<leader>tc', 'VimtexClean', 'TeX: clean', { ft = 'tex' }),
    cmd('<leader>ts', 'VimtexStop', 'TeX: stop', { ft = 'tex' }),
    cmd('<leader>ti', 'VimtexInfo', 'TeX: info', { ft = 'tex' }),
  } },
  { 'benlubas/molten-nvim', lazy = false, init = function()
    vim.g.molten_image_provider = 'none'
    vim.g.molten_virt_text_output = true
    vim.g.molten_auto_open_output = false
    vim.g.molten_output_win_max_height = 16
    vim.g.molten_wrap_output = true
  end, keys = {
    cmd('<leader>ji', 'MoltenInit', 'Select kernel', py),
    call('<leader>jc', function() require('custom.notebook').run_cell() end, 'Run cell (# %%)', py),
    cmd('<leader>jl', 'MoltenEvaluateLine', 'Run line', py),
    { '<leader>jr', ':<C-u>MoltenEvaluateVisual<cr>gv', mode = 'x', desc = 'Run selection', ft = 'python' },
    cmd('<leader>jr', 'MoltenReevaluateCell', 'Rerun cell', py),
    cmd('<leader>jo', 'noautocmd MoltenEnterOutput', 'Enter output', py),
    cmd('<leader>jh', 'MoltenHideOutput', 'Hide output', py),
    cmd('<leader>jp', 'MoltenImagePopup', 'Open plot', py),
    cmd('<leader>jx', 'MoltenInterrupt', 'Interrupt', py),
    cmd('<leader>jq', 'MoltenDeinit', 'Quit kernel', py),
    cmd('<leader>jI', 'MoltenInfo', 'Info', py),
    call(']j', function() require('custom.notebook').move_cell(1) end, 'Next cell', py),
    call('[j', function() require('custom.notebook').move_cell(-1) end, 'Previous cell', py),
  } },
  { 'GCBallesteros/jupytext.nvim', lazy = false, opts = { style = 'percent' } },

  -- Git
  { 'lewis6991/gitsigns.nvim', lazy = false },
  { 'sindrets/diffview.nvim', cmd = { 'DiffviewOpen', 'DiffviewFileHistory' }, opts = {}, keys = {
    cmd('<leader>gD', 'DiffviewOpen', 'Full diff view'),
    cmd('<leader>gc', 'DiffviewClose', 'Close full diff view'),
    cmd('<leader>gH', 'DiffviewFileHistory %', 'History of this file'),
  } },
  { 'NeogitOrg/neogit', dependencies = { 'nvim-lua/plenary.nvim', 'sindrets/diffview.nvim' }, opts = {}, keys = {
    cmd('<leader>gn', 'Neogit', 'Neogit'),
  } },
  { 'kdheepak/lazygit.nvim', cmd = 'LazyGit', keys = { cmd('<leader>gl', 'LazyGit', 'Lazygit') } },
  { 'f-person/git-blame.nvim', event = 'VeryLazy', main = 'gitblame', opts = {
    enabled = false, message_template = ' <author> • <date> • <summary>', date_format = '%Y-%m-%d',
    message_when_not_committed = '', set_extmark_options = { priority = 1, hl_mode = 'combine' },
  }, keys = { cmd('<leader>gb', 'GitBlameToggle', 'Toggle line blame') } },

  -- Documents and data
  -- Its icons are in the text already; the gutter is for Git and diagnostics.
  { 'MeanderingProgrammer/render-markdown.nvim', ft = 'markdown', opts = { sign = { enabled = false } } },
  { 'iamcco/markdown-preview.nvim', ft = 'markdown',
    cmd = { 'MarkdownPreviewToggle', 'MarkdownPreview', 'MarkdownPreviewStop' }, keys = {
      cmd('<leader>mp', 'MarkdownPreview', 'Preview', { ft = 'markdown' }),
      cmd('<leader>ms', 'MarkdownPreviewStop', 'Stop preview', { ft = 'markdown' }),
      cmd('<leader>mt', 'MarkdownPreviewToggle', 'Toggle preview', { ft = 'markdown' }),
    } },
  { 'brianhuster/live-preview.nvim', cmd = 'LivePreview', opts = {} },
  { 'tpope/vim-dadbod', cmd = 'DB' },
  { 'kristijanhusak/vim-dadbod-ui', cmd = { 'DBUI', 'DBUIToggle', 'DBUIAddConnection' }, dependencies = {
    'tpope/vim-dadbod', { 'kristijanhusak/vim-dadbod-completion', ft = { 'sql', 'mysql', 'plsql' } },
  } },

  -- Pi has its own pane. Claude Code stays available as a second opinion.
  { 'coder/claudecode.nvim', dependencies = 'folke/snacks.nvim', opts = {
    terminal = { split_side = 'right', split_width_percentage = 0.40, provider = 'snacks',
      snacks_win_opts = { auto_insert = false, keys = {
        term_normal = false, esc = { '<Esc>', '<C-\\><C-n>', mode = 't', desc = 'Leave terminal mode' },
      } } },
    diff_opts = { auto_close_on_accept = true, vertical_split = true },
  }, keys = {
    cmd('<leader>ac', 'ClaudeCode', 'Toggle'),
    cmd('<leader>af', 'ClaudeCodeFocus', 'Focus'),
    cmd('<leader>ar', 'ClaudeCode --resume', 'Resume'),
    cmd('<leader>aR', 'ClaudeCode --continue', 'Continue last'),
    cmd('<leader>am', 'ClaudeCodeSelectModel', 'Select model'),
    cmd('<leader>ab', 'ClaudeCodeAdd %', 'Add buffer'),
    cmd('<leader>as', 'ClaudeCodeSend', 'Send selection', { mode = 'x' }),
    cmd('<leader>aa', 'ClaudeCodeDiffAccept', 'Accept diff'),
    cmd('<leader>ad', 'ClaudeCodeDiffDeny', 'Deny diff'),
  } },
}, explorer
