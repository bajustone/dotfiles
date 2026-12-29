local jdtls = require 'jdtls'
-- Mason 2.x exposes the installation root instead of Package:get_install_path().
local packages_dir = vim.fs.joinpath(require('mason.settings').current.install_root_dir, 'packages')
local jdtls_path = vim.fs.joinpath(packages_dir, 'jdtls')
local launcher_jar = vim.fn.glob(jdtls_path .. '/plugins/org.eclipse.equinox.launcher_*.jar', false, true)[1]
if not launcher_jar then
  vim.notify('Java: install jdtls with :Mason, then reopen this buffer.', vim.log.levels.WARN)
  return
end

local config_dir
if vim.fn.has 'mac' == 1 then
  config_dir = jdtls_path .. '/config_mac'
elseif vim.fn.has 'linux' == 1 then
  config_dir = jdtls_path .. '/config_linux'
else
  config_dir = jdtls_path .. '/config_win'
end

-- Base the workspace on the buffer's project, not Neovim's working directory.
local root_dir = require('jdtls.setup').find_root { '.git', 'mvnw', 'gradlew', 'pom.xml', 'build.gradle', 'build.gradle.kts' } or vim.fn.expand '%:p:h'
local project_name = vim.fs.basename(root_dir) .. '-' .. vim.fn.sha256(root_dir):sub(1, 12)
local workspace_dir = vim.fs.joinpath(vim.fn.stdpath 'data', 'jdtls-workspace', project_name)

-- Debug and test bundles
local bundles = {}

local java_debug_path = vim.fs.joinpath(packages_dir, 'java-debug-adapter')
vim.list_extend(bundles, vim.fn.glob(java_debug_path .. '/extension/server/com.microsoft.java.debug.plugin-*.jar', false, true))

local java_test_path = vim.fs.joinpath(packages_dir, 'java-test')
local excluded_bundles = {
  ['com.microsoft.java.test.runner-jar-with-dependencies.jar'] = true,
  ['jacocoagent.jar'] = true,
}
for _, jar in ipairs(vim.fn.glob(java_test_path .. '/extension/server/*.jar', false, true)) do
  if not excluded_bundles[vim.fs.basename(jar)] then
    table.insert(bundles, jar)
  end
end

-- JDTLS needs Java 21+; keep project Java versions independent via this override.
local java_home = vim.env.JDTLS_JAVA_HOME
local java = java_home and vim.fs.joinpath(java_home, 'bin', vim.fn.has 'win32' == 1 and 'java.exe' or 'java') or 'java'

local capabilities = require('blink.cmp').get_lsp_capabilities()

local config = {
  cmd = {
    java,
    '-Declipse.application=org.eclipse.jdt.ls.core.id1',
    '-Dosgi.bundles.defaultStartLevel=4',
    '-Declipse.product=org.eclipse.jdt.ls.core.product',
    '-Dlog.protocol=true',
    '-Dlog.level=ALL',
    '-Xmx1g',
    '--add-modules=ALL-SYSTEM',
    '--add-opens',
    'java.base/java.util=ALL-UNNAMED',
    '--add-opens',
    'java.base/java.lang=ALL-UNNAMED',
    '-jar',
    launcher_jar,
    '-configuration',
    config_dir,
    '-data',
    workspace_dir,
  },
  root_dir = root_dir,
  capabilities = capabilities,
  settings = {
    java = {
      signatureHelp = { enabled = true },
      contentProvider = { preferred = 'fernflower' },
      completion = {
        favoriteStaticMembers = {
          'org.junit.Assert.*',
          'org.junit.jupiter.api.Assertions.*',
          'org.mockito.Mockito.*',
        },
      },
      sources = {
        organizeImports = {
          starThreshold = 9999,
          staticStarThreshold = 9999,
        },
      },
    },
  },
  init_options = {
    bundles = bundles,
  },
  on_attach = function(client, bufnr)
    jdtls.setup_dap { hotcodereplace = 'auto' }
    require('jdtls.dap').setup_dap_main_class_configs()
  end,
}

jdtls.start_or_attach(config)
