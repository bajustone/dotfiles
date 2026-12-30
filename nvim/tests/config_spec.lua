-- Run from the dotfiles checkout:
-- nvim --headless -u NONE -i NONE -n -l nvim/tests/config_spec.lua
-- Uses installed plugins, but never installs tools/parsers or starts LSP/AI jobs.
local root = vim.fn.fnamemodify(debug.getinfo(1, 'S').source:sub(2), ':p:h:h') .. '/.config/nvim'
local plugin_root = vim.fn.stdpath 'data' .. '/lazy'
local passed, failed = 0, 0
local function test(name, fn)
  local ok, err = pcall(fn)
  if ok then
    passed = passed + 1
    print('ok - ' .. name)
  else
    failed = failed + 1
    print('not ok - ' .. name .. '\n' .. tostring(err))
  end
end

local specs
package.loaded.lazy = {
  setup = function(plugins)
    specs = plugins
  end,
}
dofile(root .. '/init.lua')
vim.opt.runtimepath:prepend(root)
for _, path in ipairs(vim.fn.glob(plugin_root .. '/*', false, true)) do
  vim.opt.runtimepath:append(path)
end
local function spec(name)
  for _, plugin in ipairs(specs) do
    if type(plugin) == 'table' and plugin[1] == name then
      return plugin
    end
  end
  error('Missing plugin spec: ' .. name)
end

test('all config Lua files compile', function()
  for _, path in ipairs(vim.fn.glob(root .. '/**/*.lua', false, true)) do
    assert(loadfile(path))
  end
  assert(loadfile(root .. '/init.lua'))
end)

test('LSP overrides and Blink capabilities use the native config API', function()
  local registry = require 'mason-registry'
  local saved_refresh, saved_enable = registry.refresh, vim.lsp.enable
  local enabled = {}
  registry.refresh = function() end -- No registry network updates.
  vim.lsp.enable = function(name)
    enabled[name] = true
  end -- No language server jobs.
  package.loaded['mason-tool-installer'] = { setup = function() end }
  require('mason').setup()
  local ok, err = pcall(spec('neovim/nvim-lspconfig').config)
  registry.refresh, vim.lsp.enable = saved_refresh, saved_enable
  assert(ok, err)
  assert(vim.lsp.config.lua_ls.settings.Lua.completion.callSnippet == 'Replace')
  assert(vim.lsp.config.pyright.capabilities.textDocument.completion.completionItem.snippetSupport)
  assert(enabled.lua_ls, 'Mason should enable installed lua_ls')
  assert(not enabled.jdtls, 'Mason must leave Java to nvim-jdtls')
  assert(require('mason-lspconfig.settings').current.handlers == nil)
end)

test('Treesitter options reach the configs module', function()
  local ts = spec 'nvim-treesitter/nvim-treesitter'
  assert(ts.branch == 'master')
  assert(ts.main == 'nvim-treesitter.configs')
  assert(vim.tbl_contains(ts.opts.ensure_installed, 'java'))
  assert(vim.tbl_contains(ts.opts.ensure_installed, 'svelte'))
  -- Keep the real module setup, but disable downloads in this test process.
  local opts = vim.deepcopy(ts.opts)
  opts.ensure_installed, opts.auto_install = {}, false
  require('nvim-treesitter').setup() -- Normally called by its plugin entrypoint.
  local configs = require(ts.main)
  configs.setup(opts)
  assert(configs.get_module('highlight').enable)
  assert(configs.get_module('indent').enable)
end)

test('Minuet selects LM Studio and supplies a local authentication fallback', function()
  local opts = vim.deepcopy(spec('milanglacier/minuet-ai.nvim').opts)
  require('minuet').setup(opts)
  local config = require('minuet').config
  assert(config.provider == 'openai_compatible')
  assert(config.provider_options[config.provider].end_point == 'http://127.0.0.1:1234/v1/chat/completions')
  local saved_key = vim.env.LM_STUDIO_API_KEY
  vim.env.LM_STUDIO_API_KEY = nil
  local fallback = config.provider_options[config.provider].api_key()
  vim.env.LM_STUDIO_API_KEY = 'test-local-token'
  local explicit = config.provider_options[config.provider].api_key()
  vim.env.LM_STUDIO_API_KEY = saved_key
  assert(fallback == 'lm-studio')
  assert(explicit == 'test-local-token')
  assert(require('minuet.backends.openai_compatible').is_available())
  assert(vim.tbl_contains(spec('saghen/blink.cmp').opts.sources.default, 'minuet'))
end)

test('Rust uses Clippy, rustfmt, and Rust/TOML parsers', function()
  local server = vim.lsp.config.rust_analyzer
  assert(type(server.cmd) == 'function')
  assert(server.settings['rust-analyzer'].check.command == 'clippy')
  assert(server.settings['rust-analyzer'].cargo.buildScripts.enable)
  assert(server.settings['rust-analyzer'].procMacro.enable)
  assert(vim.tbl_contains(spec('stevearc/conform.nvim').opts.formatters_by_ft.rust, 'rustfmt'))
  local parsers = spec('nvim-treesitter/nvim-treesitter').opts.ensure_installed
  assert(vim.tbl_contains(parsers, 'rust') and vim.tbl_contains(parsers, 'toml'))
end)

test('Rust starts the matching analyzer in the Cargo workspace', function()
  local saved_start = vim.lsp.rpc.start
  local command, options
  vim.lsp.rpc.start = function(cmd, _, opts)
    command, options = cmd, opts
    return 'test-transport'
  end
  local ok, transport = pcall(require('custom.rust').analyzer_cmd, {}, { root_dir = '/projects/rust-workspace' })
  vim.lsp.rpc.start = saved_start
  assert(ok, transport)
  assert(transport == 'test-transport')
  assert(command[1]:match 'rust%-analyzer')
  assert(options.cwd == '/projects/rust-workspace')
end)

test('Rust refreshes pull diagnostics after Clippy finishes', function()
  local bufnr = vim.api.nvim_get_current_buf()
  local saved_client = vim.lsp.get_client_by_id
  local requested
  vim.lsp.get_client_by_id = function(id)
    assert(id == 123)
    return {
      attached_buffers = { [bufnr] = true },
      request = function(_, method, params, _, buf)
        requested = { method = method, uri = params.textDocument.uri, buf = buf }
      end,
    }
  end
  local ok, result = pcall(require('custom.rust').refresh_diagnostics, nil, nil, { client_id = 123 })
  vim.lsp.get_client_by_id = saved_client
  assert(ok, result)
  assert(result == vim.NIL)
  assert(requested.method == 'textDocument/diagnostic')
  assert(requested.uri == vim.uri_from_bufnr(bufnr) and requested.buf == bufnr)
end)

test('Rust prefers the attached workspace root over the current directory', function()
  local saved_clients = vim.lsp.get_clients
  vim.lsp.get_clients = function()
    return { { root_dir = '/projects/workspace' } }
  end
  local root = require('custom.rust').root()
  vim.lsp.get_clients = saved_clients
  assert(root == '/projects/workspace')
end)

test('Rust parses Cargo executables, skips diagnostics, and deduplicates paths', function()
  local artifact = vim.json.encode {
    reason = 'compiler-artifact',
    target = { name = 'hello' },
    executable = '/custom/target/debug/hello',
  }
  local results = require('custom.rust').artifacts(table.concat({
    'not JSON',
    '{"reason":"compiler-message"}',
    '{"reason":"compiler-artifact","executable":null}',
    artifact,
    artifact,
  }, '\n'))
  assert(#results == 1)
  assert(results[1].name == 'hello' and results[1].path == '/custom/target/debug/hello')
end)

test('Rust registers LLDB without replacing Java debug adapters', function()
  local dap = require 'dap'
  local java_adapter = dap.adapters.java
  local rust_spec = dofile(root .. '/lua/custom/plugins/rust.lua')[1]
  rust_spec.config()
  assert(dap.adapters.java == java_adapter)
  assert(type(dap.adapters.rust_lldb) == 'function')
  assert(dap.configurations.rust[1].type == 'rust_lldb')
  for _, key in ipairs(rust_spec.keys) do
    assert(key.ft == 'rust')
  end
end)

-- Exercise Java against the real installed Mason files, intercepting only LSP launch.
local jdtls = require 'jdtls'
local jdtls_setup = require 'jdtls.setup'
local saved_start, saved_root = jdtls.start_or_attach, jdtls_setup.find_root
local project_root, captured_java = '/projects/one/app', nil
jdtls.start_or_attach = function(config)
  captured_java = config
end
jdtls_setup.find_root = function()
  return project_root
end
local function java_config()
  captured_java = nil
  dofile(root .. '/ftplugin/java.lua')
  return assert(captured_java, 'Java config was not built; install jdtls using Mason')
end

test('Java resolves Mason 2 paths and excludes non-bundle test jars', function()
  local config = java_config()
  local jar_index = vim.fn.index(config.cmd, '-jar')
  assert(jar_index >= 0, 'Java command needs a launcher jar')
  local jar = config.cmd[jar_index + 2]
  assert(vim.uv.fs_stat(jar), 'JDTLS launcher must exist')
  assert(config.root_dir == project_root)
  for _, path in ipairs(config.init_options.bundles) do
    assert(path ~= '' and vim.uv.fs_stat(path))
    assert(vim.fs.basename(path) ~= 'jacocoagent.jar')
    assert(vim.fs.basename(path) ~= 'com.microsoft.java.test.runner-jar-with-dependencies.jar')
  end
end)

test('Java workspaces distinguish projects with the same basename', function()
  project_root = '/projects/one/app'
  local first = java_config().cmd
  project_root = '/projects/two/app'
  local second = java_config().cmd
  assert(first[#first] ~= second[#second])
end)

test('Java can use a dedicated JDK without changing project Java', function()
  local saved_home = vim.env.JDTLS_JAVA_HOME
  vim.env.JDTLS_JAVA_HOME = '/test/jdk-21'
  local config = java_config()
  vim.env.JDTLS_JAVA_HOME = saved_home
  local executable = vim.fn.has 'win32' == 1 and 'java.exe' or 'java'
  assert(config.cmd[1] == vim.fs.joinpath('/test/jdk-21', 'bin', executable))
end)
jdtls.start_or_attach, jdtls_setup.find_root = saved_start, saved_root

-- Pi transport tests use fake Snacks terminals; no Pi process is started.
local saved_snacks, saved_send = _G.Snacks, vim.api.nvim_chan_send
local saved_getcwd, saved_jobwait = vim.fn.getcwd, vim.fn.jobwait
local cwd = '/projects/one'
local handles, running, sent = {}, {}, {}
local get_calls, toggle_calls = 0, 0
vim.fn.getcwd = function()
  return cwd
end
vim.fn.jobwait = function(jobs)
  return { running[jobs[1]] and -1 or 0 }
end
vim.api.nvim_chan_send = function(job, text)
  sent[#sent + 1] = { job = job, text = text }
end
local function new_terminal(cmd, opts)
  local buf = vim.api.nvim_create_buf(false, true)
  vim.api.nvim_open_term(buf, {})
  local job = 10000 + buf
  vim.b[buf].terminal_job_id = job
  running[job] = true
  local terminal = { buf = buf, cmd = cmd, opts = opts }
  function terminal:buf_valid()
    return vim.api.nvim_buf_is_valid(self.buf)
  end
  return terminal
end
local function get_terminal(cmd, opts)
  local key = vim.inspect { cmd, opts.cwd, opts.env, opts.count }
  if not handles[key] or not handles[key]:buf_valid() then
    handles[key] = new_terminal(cmd, opts)
  end
  return handles[key]
end
_G.Snacks = {
  terminal = {
    get = function(cmd, opts)
      get_calls = get_calls + 1
      return get_terminal(cmd, opts)
    end,
    toggle = function(cmd, opts)
      toggle_calls = toggle_calls + 1
      return get_terminal(cmd, opts)
    end,
  },
}
package.loaded['custom.pi'] = nil
local pi = require 'custom.pi'
local first_terminal, continued_terminal

local function visual_mapping(keys, callback)
  vim.keymap.set('x', '<F5>', callback, { silent = true })
  vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes('<Esc>' .. keys .. '<F5>', true, false, true), 'xt', false)
  vim.keymap.del('x', '<F5>')
end

test('Pi selection mappings capture current charwise multibyte endpoints', function()
  local buf = vim.api.nvim_get_current_buf()
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, { 'aé界z' })
  vim.bo[buf].filetype = 'text'
  vim.api.nvim_win_set_cursor(0, { 1, 1 })
  local captured
  local original_send = pi.send
  pi.send = function(text)
    captured = text
  end
  visual_mapping('vl', function()
    pi.send_selection()
  end)
  pi.send = original_send
  assert(captured == '<scratch>:1-1\n```text\né界\n```\n', vim.inspect(captured))
end)

test('Pi selection mappings preserve linewise and blockwise regions', function()
  local buf = vim.api.nvim_get_current_buf()
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, { 'abcd', 'wxyz' })
  local captured = {}
  local original_send = pi.send
  pi.send = function(text)
    captured[#captured + 1] = text
  end
  vim.api.nvim_win_set_cursor(0, { 1, 0 })
  visual_mapping('Vj', function()
    pi.send_selection()
  end)
  vim.api.nvim_win_set_cursor(0, { 1, 1 })
  visual_mapping('<C-v>lj', function()
    pi.send_selection()
  end)
  pi.send = original_send
  assert(captured[1]:match 'abcd\nwxyz\n```', vim.inspect(captured[1]))
  assert(captured[2]:match 'bc\nxy\n```', vim.inspect(captured[2]))
end)

test('Pi prompt selection mapping uses the same current visual region', function()
  local buf = vim.api.nvim_get_current_buf()
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, { 'hello' })
  local saved_selection = vim.o.selection
  vim.o.selection = 'exclusive'
  vim.api.nvim_win_set_cursor(0, { 1, 0 })
  local captured
  local original_prompt = pi.prompt
  pi.prompt = function(text)
    captured = text
  end
  visual_mapping('0v2l', function()
    pi.prompt_with_selection()
  end)
  pi.prompt = original_prompt
  vim.o.selection = saved_selection
  assert(captured == '<scratch>:1-1\n```text\nhe\n```\n\n', vim.inspect(captured))
end)

test('Pi ignores empty messages', function()
  pi.send ''
  assert(get_calls == 0 and #sent == 0)
end)

test('Pi ignores unrelated shell names and opens its own terminal', function()
  local unrelated = new_terminal({ 'zsh' }, { cwd = '/tmp/pi-project' })
  vim.api.nvim_buf_set_name(unrelated.buf, 'term:///tmp/pi-project//123:zsh')
  pi.send 'first prompt'
  first_terminal = get_terminal({ 'pi' }, { cwd = cwd, count = 1, env = { PI_NO_TIPS = '1' } })
  assert(#sent == 1 and sent[1].job == vim.b[first_terminal.buf].terminal_job_id)
  assert(sent[1].job ~= vim.b[unrelated.buf].terminal_job_id)
  assert(sent[1].text == 'first prompt')
end)

test('Pi reuses its terminal without toggling it closed', function()
  local before = get_calls
  pi.send 'second prompt'
  assert(get_calls == before and toggle_calls == 0)
  assert(sent[#sent].job == vim.b[first_terminal.buf].terminal_job_id)
end)

test('Pi sends to the last selected continue session', function()
  continued_terminal = pi.continue()
  pi.send 'continue prompt'
  assert(continued_terminal.cmd[2] == '--continue')
  assert(sent[#sent].job == vim.b[continued_terminal.buf].terminal_job_id)
end)

test('Pi never sends across working directories', function()
  cwd = '/projects/two'
  pi.send 'other project'
  assert(sent[#sent].job ~= vim.b[continued_terminal.buf].terminal_job_id)
  cwd = '/projects/one'
  pi.send 'original project'
  assert(sent[#sent].job == vim.b[continued_terminal.buf].terminal_job_id)
end)

test('Pi replaces a wiped terminal without a delayed buffer scan', function()
  vim.api.nvim_buf_delete(continued_terminal.buf, { force = true })
  pi.send 'after wipe'
  assert(sent[#sent].job == vim.b[first_terminal.buf].terminal_job_id)
end)

test('Pi refuses to write to an exited terminal job', function()
  running[vim.b[first_terminal.buf].terminal_job_id] = false
  local before, saved_notify = #sent, vim.notify
  local notification
  vim.notify = function(message)
    notification = message
  end
  pi.send 'must not send'
  vim.notify = saved_notify
  assert(#sent == before and notification:match 'not running')
end)
_G.Snacks, vim.api.nvim_chan_send = saved_snacks, saved_send
vim.fn.getcwd, vim.fn.jobwait = saved_getcwd, saved_jobwait

print(string.format('%d passed, %d failed', passed, failed))
if failed > 0 then
  vim.cmd 'cquit 1'
else
  vim.cmd 'qa!'
end
