-- Use Neovim's LSP client and the pinned server presets, not the old Mason setup.
local bin = vim.env.SOURCE_FIRST_MASON_BIN or vim.fn.fnamemodify(vim.fn.stdpath('data'), ':h') .. '/nvim/mason/bin'
local servers = {}
local function enable(name, program, opts)
  local path = vim.fn.exepath(program)
  if path == '' and vim.fn.executable(bin .. '/' .. program) == 1 then
    path = bin .. '/' .. program
  end
  if path == '' then
    servers[name] = 'missing: ' .. program
    return
  end
  servers[name] = path
  opts = opts or {}
  local cmd = vim.lsp.config[name].cmd
  if type(opts.cmd) == 'function' then
    opts.cmd = opts.cmd(path)
  elseif type(cmd) == 'table' then
    opts.cmd = vim.deepcopy(cmd)
    opts.cmd[1] = path
  else
    opts.cmd = { path, '--stdio' }
  end
  vim.lsp.config(name, opts)
  vim.lsp.enable(name)
end

-- blink.cmp owns completion: Ctrl-Y accepts, Enter remains a newline.
vim.lsp.config('*', { capabilities = require('blink.cmp').get_lsp_capabilities() })
local group = vim.api.nvim_create_augroup('SourceFirstLsp', { clear = true })
vim.api.nvim_create_autocmd('LspAttach', {
  group = group,
  callback = function(event)
    local client = vim.lsp.get_client_by_id(event.data.client_id)
    if not client then return end
    -- It questions every name in a document. The sign marks the line; the words wait until you are on it.
    if client.name == 'ltex' then
      vim.diagnostic.config({ virtual_text = { source = 'if_many', spacing = 2, current_line = true } },
        vim.lsp.diagnostic.get_namespace(client.id))
    end
    if client:supports_method('textDocument/documentHighlight', event.buf) then
      local marks = vim.api.nvim_create_augroup('SourceFirstReferences' .. event.buf, { clear = true })
      vim.api.nvim_create_autocmd({ 'CursorHold', 'CursorHoldI' }, {
        buffer = event.buf, group = marks, callback = vim.lsp.buf.document_highlight,
      })
      vim.api.nvim_create_autocmd({ 'CursorMoved', 'CursorMovedI', 'LspDetach' }, {
        buffer = event.buf, group = marks, callback = vim.lsp.buf.clear_references,
      })
    end
    if client:supports_method('textDocument/inlayHint', event.buf) then
      vim.keymap.set('n', '<leader>ih', function()
        vim.lsp.inlay_hint.enable(not vim.lsp.inlay_hint.is_enabled({ bufnr = event.buf }), { bufnr = event.buf })
      end, { buffer = event.buf, desc = 'Toggle inlay hints' })
    end
  end,
})

-- Cache counts for the status line; never ask a server during redraw.
vim.api.nvim_create_autocmd({ 'LspAttach', 'LspDetach', 'DiagnosticChanged' }, {
  group = group,
  callback = function(event)
    vim.schedule(function()
      if not vim.api.nvim_buf_is_valid(event.buf) then return end
      local fields = {}
      for _, client in ipairs(vim.lsp.get_clients({ bufnr = event.buf })) do
        table.insert(fields, client.name)
      end
      local counts = vim.diagnostic.count(event.buf)
      if counts[1] then table.insert(fields, 'E' .. counts[1]) end
      if counts[2] then table.insert(fields, 'W' .. counts[2]) end
      vim.b[event.buf].sf_lsp = table.concat(fields, '  ')
      vim.cmd.redrawstatus()
    end)
  end,
})

enable('lua_ls', 'lua-language-server', {
  settings = { Lua = { telemetry = { enable = false }, completion = { callSnippet = 'Replace' }, workspace = { checkThirdParty = false } } },
})
enable('pyright', 'pyright-langserver')
enable('clangd', 'clangd')
enable('svelte', 'svelteserver')
enable('ts_ls', 'typescript-language-server')
enable('texlab', 'texlab')
enable('ltex', 'ltex-ls')
-- flutter-tools starts the Dart server, and ftplugin/java.lua starts JDTLS with
-- its debug and test bundles. A second client here would duplicate results.
servers.dartls = vim.fn.executable('dart') == 1 and 'flutter-tools' or 'missing: dart'
servers.jdtls = vim.fn.executable(bin .. '/jdtls') == 1 and 'ftplugin/java.lua' or 'missing: jdtls'

-- Launch rustup in the workspace, so rust-toolchain.toml selects the toolchain.
local rust = {
  cmd = function(path)
    return function(dispatchers, config)
      return vim.lsp.rpc.start({ path }, dispatchers, { cwd = config.root_dir })
    end
  end,
  settings = { ['rust-analyzer'] = {
    check = { command = 'clippy' }, cargo = { buildScripts = { enable = true } }, procMacro = { enable = true },
  } },
}
if vim.fn.has('nvim-0.12') == 0 then
  rust.capabilities = { workspace = { diagnostics = { refreshSupport = true } } }
  rust.handlers = { ['workspace/diagnostic/refresh'] = function(_, _, ctx)
    local client = vim.lsp.get_client_by_id(ctx.client_id)
    if client then
      for buf in pairs(client.attached_buffers) do
        if vim.api.nvim_buf_is_loaded(buf) then
          client:request('textDocument/diagnostic', { textDocument = { uri = vim.uri_from_bufnr(buf) } }, nil, buf)
        end
      end
    end
    return vim.NIL
  end }
end
enable('rust_analyzer', 'rust-analyzer', rust)
return servers
