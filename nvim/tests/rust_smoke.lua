-- End-to-end check; requires rustup components, LLDB, and installed Neovim plugins.
-- nvim --headless -u NONE -i NONE -n -l nvim/tests/rust_smoke.lua
-- Builds only a temporary, dependency-free crate. No downloads or repo edits.
local root = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h') .. '/.config/nvim'
local project = vim.fn.tempname() .. '-rust-smoke'
vim.fn.mkdir(project .. '/src', 'p')
vim.fn.writefile({ '[package]', 'name = "nvim_rust_smoke"', 'version = "0.1.0"', 'edition = "2024"' }, project .. '/Cargo.toml')
vim.fn.writefile({
  'fn main(){let value=42;println!("{}",value.to_string());}',
  '#[test] fn smoke_test(){assert_eq!(2+2,4);}',
}, project .. '/src/main.rs')

local specs
package.loaded.lazy = {
  setup = function(plugins)
    specs = plugins
  end,
}
dofile(root .. '/init.lua')
vim.opt.runtimepath:prepend(root)
for _, path in ipairs(vim.fn.glob(vim.fn.stdpath 'data' .. '/lazy/*', false, true)) do
  vim.opt.runtimepath:append(path)
end
local function spec(name)
  for _, plugin in ipairs(specs) do
    if type(plugin) == 'table' and plugin[1] == name then
      return plugin
    end
  end
  error('Missing spec: ' .. name)
end
local registry = require 'mason-registry'
registry.refresh = function() end
package.loaded['mason-tool-installer'] = { setup = function() end }
require('mason').setup()
spec('neovim/nvim-lspconfig').config()
require('conform').setup(spec('stevearc/conform.nvim').opts)
local dap = require 'dap'
dap.set_log_level 'TRACE'
require('custom.rust').setup_dap()
local stopped_reason
local errors = {}
vim.ui.select = function()
  error 'Unexpected interactive prompt during the Rust smoke check'
end
dap.listeners.after.event_stopped.rust_smoke = function(_, body)
  stopped_reason = body.reason
end
local notify = vim.notify
vim.notify = function(message, level, opts)
  if level == vim.log.levels.ERROR then
    errors[#errors + 1] = tostring(message)
  end
  return notify(message, level, opts)
end

local ok, err = pcall(function()
  vim.cmd.edit(vim.fn.fnameescape(project .. '/src/main.rs'))
  vim.bo.filetype = 'rust'
  assert(
    vim.wait(60000, function()
      local clients = vim.lsp.get_clients { name = 'rust_analyzer', bufnr = 0 }
      return #clients == 1 and clients[1].initialized
    end, 100),
    'rust-analyzer did not initialize'
  )
  print 'PASS: one rust-analyzer client attached'

  vim.treesitter.start(0, 'rust')
  local trees = vim.treesitter.get_parser(0, 'rust'):parse()
  assert(trees[1] and not trees[1]:root():has_error())
  print 'PASS: Rust Treesitter parser'

  local format_error
  require('conform').format({ async = false, timeout_ms = 10000, lsp_format = 'never' }, function(format_err)
    format_error = format_err
  end)
  assert(not format_error, vim.inspect(format_error))
  assert(vim.api.nvim_buf_get_lines(0, 0, 1, false)[1] == 'fn main() {')
  vim.cmd 'write'
  print 'PASS: rustfmt formats edition-2024 code'

  assert(
    vim.wait(60000, function()
      for _, diagnostic in ipairs(vim.diagnostic.get(0)) do
        if tostring(diagnostic.code):match 'to_string_in_format_args' then
          return true
        end
      end
      return false
    end, 100),
    'Clippy diagnostic was not published'
  )
  print 'PASS: Clippy diagnostics arrive in Neovim'

  local tests = vim.system({ 'cargo', 'test', '--offline' }, { cwd = project, text = true }):wait(30000)
  assert(tests.code == 0, tests.stderr)
  assert(tests.stdout:match '1 passed', tests.stdout)
  print 'PASS: Cargo tests run successfully'

  vim.api.nvim_win_set_cursor(0, { 2, 0 })
  dap.toggle_breakpoint()
  require('custom.rust').debug(false)
  assert(
    vim.wait(60000, function()
      local session = dap.session()
      return stopped_reason == 'breakpoint' and session and session.stopped_thread_id and session.current_frame
    end, 100),
    'LLDB did not stop at the Rust breakpoint'
  )
  print 'PASS: Cargo build and LLDB breakpoint'
  dap.continue()
  assert(
    vim.wait(10000, function()
      return dap.session() == nil
    end, 100),
    'Debug session did not finish'
  )
  assert(#errors == 0, table.concat(errors, '\n'))
end)

if dap.session() then
  dap.disconnect { terminateDebuggee = true }
end
for _, client in ipairs(vim.lsp.get_clients { name = 'rust_analyzer' }) do
  client:stop()
end
vim.wait(2000, function()
  return #vim.lsp.get_clients { name = 'rust_analyzer' } == 0
end, 50)
vim.fn.delete(project, 'rf')
if not ok then
  print('Rust integration check failed: ' .. tostring(err))
  vim.cmd 'cquit 1'
end
print 'Rust integration checks passed.'
vim.cmd 'qa!'
