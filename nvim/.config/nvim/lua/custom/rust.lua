local M = {}

-- Start in the workspace so rustup honors its rust-toolchain.toml.
function M.analyzer_cmd(dispatchers, config)
  local cargo_home = vim.env.CARGO_HOME or vim.fn.expand '~/.cargo'
  local analyzer = vim.fs.joinpath(cargo_home, 'bin', vim.fn.has 'win32' == 1 and 'rust-analyzer.exe' or 'rust-analyzer')
  if vim.fn.executable(analyzer) ~= 1 then
    analyzer = 'rust-analyzer'
  end
  return vim.lsp.rpc.start({ analyzer }, dispatchers, { cwd = config.root_dir })
end

-- New analyzers request a fresh diagnostic pull after Cargo/Clippy finishes.
function M.refresh_diagnostics(_, _, ctx)
  local client = vim.lsp.get_client_by_id(ctx.client_id)
  if client then
    for bufnr in pairs(client.attached_buffers) do
      if vim.api.nvim_buf_is_loaded(bufnr) then
        client:request('textDocument/diagnostic', {
          textDocument = { uri = vim.uri_from_bufnr(bufnr) },
        }, nil, bufnr)
      end
    end
  end
  return vim.NIL
end

function M.root()
  local buf = vim.api.nvim_get_current_buf()
  for _, client in ipairs(vim.lsp.get_clients { name = 'rust_analyzer', bufnr = buf }) do
    if client.root_dir then
      return client.root_dir
    end
  end
  return vim.fs.root(buf, 'Cargo.toml')
end

function M.cargo(args)
  local root = M.root()
  if not root then
    vim.notify('Rust: open a file in a Cargo project first.', vim.log.levels.WARN)
    return
  end
  vim.cmd 'update'
  vim.cmd 'botright 12split'
  vim.cmd 'enew'
  local cmd = vim.list_extend({ 'cargo' }, args)
  vim.fn.jobstart(cmd, { cwd = root, term = true })
  vim.cmd 'startinsert'
end

-- Cargo reports the executable paths, including custom target directories and workspaces.
function M.artifacts(output)
  local artifacts, seen = {}, {}
  for line in output:gmatch '[^\r\n]+' do
    local ok, item = pcall(vim.json.decode, line)
    if ok and type(item) == 'table' and item.reason == 'compiler-artifact' and type(item.executable) == 'string' and type(item.target) == 'table' then
      if not seen[item.executable] then
        seen[item.executable] = true
        table.insert(artifacts, { name = item.target.name, path = item.executable })
      end
    end
  end
  return artifacts
end

function M.setup_dap()
  local dap = require 'dap'
  dap.adapters.rust_lldb = function(callback)
    local adapter = vim.fn.exepath 'lldb-dap'
    if adapter == '' and vim.fn.has 'mac' == 1 then
      local result = vim.system({ 'xcrun', '--find', 'lldb-dap' }, { text = true }):wait()
      if result.code == 0 then
        adapter = vim.trim(result.stdout)
      end
    end
    if adapter == '' then
      vim.notify('Rust: install lldb-dap (Xcode Command Line Tools on macOS).', vim.log.levels.ERROR)
      callback(nil)
      return
    end
    callback { type = 'executable', command = adapter, name = 'lldb', options = { initialize_timeout_sec = 60 } }
  end
  dap.configurations.rust = {
    {
      name = 'Rust: launch executable',
      type = 'rust_lldb',
      request = 'launch',
      program = function()
        return vim.fn.input('Executable: ', (M.root() or vim.fn.getcwd()) .. '/target/debug/', 'file')
      end,
      cwd = function()
        return M.root() or vim.fn.getcwd()
      end,
      stopOnEntry = false,
      args = {},
    },
  }
end

function M.debug(tests)
  local root = M.root()
  if not root then
    vim.notify('Rust: open a file in a Cargo project first.', vim.log.levels.WARN)
    return
  end
  vim.cmd 'update'
  local cmd = tests and { 'cargo', 'test', '--no-run', '--message-format=json' } or { 'cargo', 'build', '--bins', '--message-format=json' }
  vim.notify('Rust: building ' .. (tests and 'tests' or 'debug binaries') .. '…')
  vim.system(
    cmd,
    { cwd = root, text = true },
    vim.schedule_wrap(function(result)
      if result.code ~= 0 then
        vim.notify(result.stderr or 'Cargo build failed.', vim.log.levels.ERROR)
        return
      end
      local artifacts = M.artifacts(result.stdout or '')
      if #artifacts == 0 then
        vim.notify('Rust: Cargo did not produce a debuggable executable.', vim.log.levels.WARN)
        return
      end
      local function launch(artifact)
        if artifact then
          require('dap').run {
            name = 'Rust: ' .. artifact.name,
            type = 'rust_lldb',
            request = 'launch',
            program = artifact.path,
            cwd = root,
            stopOnEntry = false,
            args = tests and { '--nocapture' } or {},
          }
        end
      end
      if #artifacts == 1 then
        launch(artifacts[1])
      else
        vim.ui.select(artifacts, {
          prompt = 'Rust: select debug target',
          format_item = function(item)
            return item.name .. ' — ' .. item.path
          end,
        }, launch)
      end
    end)
  )
end

return M
