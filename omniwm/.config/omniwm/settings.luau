--!strict
-- OmniWM. Anything left out uses its default; one unknown key rejects the file.
-- https://omniwm.app/config/settings-reference/
local settings: OmniWMSettings = {
    general = {
        defaultLayoutType = "dwindle",
    },
    gaps = { size = 8 },
    -- Catppuccin mauve, as in Ghostty and tmux.
    borders = {
        width = 2,
        color = { red = 0.796, green = 0.651, blue = 0.969, alpha = 1 },
        enabled = true,
    },

    -- Ghostty and tmux already do this, and the menu bar shows the workspace.
    quakeTerminal = { enabled = false },
    workspaceBar = { enabled = true },
    statusBar = { showWorkspaceName = true },

    -- A global action missing from this list has no shortcut.
    -- Plain Option stays with the shell and editor: word jumps, Alt-. and Alt-T
    -- in zsh, Alt-Enter in Source First. So does Ctrl-Alt-T.
    hotkeys = {
        -- Focus
        { id = "focus.left", binding = "Control+Option+Left Arrow" },
        { id = "focus.right", binding = "Control+Option+Right Arrow" },
        { id = "focus.up", binding = "Control+Option+Up Arrow" },
        { id = "focus.down", binding = "Control+Option+Down Arrow" },
        { id = "focusPrevious", binding = "Option+Tab" },
        { id = "focusColumnFirst", binding = "Control+Option+Home" },
        { id = "focusColumnLast", binding = "Control+Option+End" },

        -- Move windows, then whole columns
        { id = "move.left", binding = "Control+Option+Shift+Left Arrow" },
        { id = "move.right", binding = "Control+Option+Shift+Right Arrow" },
        { id = "move.up", binding = "Control+Option+Shift+Up Arrow" },
        { id = "move.down", binding = "Control+Option+Shift+Down Arrow" },
        { id = "moveColumn.left", binding = "Control+Option+Command+Left Arrow" },
        { id = "moveColumn.right", binding = "Control+Option+Command+Right Arrow" },

        -- Workspaces. These IDs count from zero.
        { id = "switchWorkspace.0", binding = "Option+1" },
        { id = "switchWorkspace.1", binding = "Option+2" },
        { id = "switchWorkspace.2", binding = "Option+3" },
        { id = "switchWorkspace.3", binding = "Option+4" },
        { id = "switchWorkspace.4", binding = "Option+5" },
        { id = "switchWorkspace.5", binding = "Option+6" },
        { id = "switchWorkspace.6", binding = "Option+7" },
        { id = "switchWorkspace.7", binding = "Option+8" },
        { id = "switchWorkspace.8", binding = "Option+9" },
        { id = "moveToWorkspace.0", binding = "Option+Shift+1" },
        { id = "moveToWorkspace.1", binding = "Option+Shift+2" },
        { id = "moveToWorkspace.2", binding = "Option+Shift+3" },
        { id = "moveToWorkspace.3", binding = "Option+Shift+4" },
        { id = "moveToWorkspace.4", binding = "Option+Shift+5" },
        { id = "moveToWorkspace.5", binding = "Option+Shift+6" },
        { id = "moveToWorkspace.6", binding = "Option+Shift+7" },
        { id = "moveToWorkspace.7", binding = "Option+Shift+8" },
        { id = "moveToWorkspace.8", binding = "Option+Shift+9" },
        { id = "workspaceBackAndForth", binding = "Control+Option+Tab" },

        -- Size and layout
        { id = "toggleFullscreen", binding = "Control+Option+Return" },
        { id = "cycleSizeForward", binding = "Control+Option+Period" },
        { id = "cycleSizeBackward", binding = "Control+Option+Comma" },
        { id = "resizeContainerPrimarySpan.shrink", binding = "Control+Option+Minus" },
        { id = "resizeContainerPrimarySpan.grow", binding = "Control+Option+Equal" },
        { id = "resizeWindowSecondarySpan.shrink", binding = "Control+Option+Shift+Minus" },
        { id = "resizeWindowSecondarySpan.grow", binding = "Control+Option+Shift+Equal" },
        { id = "expandContainerToAvailablePrimarySpan", binding = "Control+Option+F" },
        { id = "balanceSizes", binding = "Control+Option+B" },
        { id = "toggleColumnTabbed", binding = "Control+Option+G" },
        { id = "toggleFocusedWindowFloating", binding = "Control+Option+V" },
        { id = "toggleWorkspaceLayout", binding = "Control+Option+Shift+L" },

        -- Find things
        { id = "openCommandPalette", binding = "Control+Option+Space" },
        { id = "toggleOverview", binding = "Control+Option+O" },

        -- Displays
        { id = "focusMonitorNext", binding = "Control+Command+Tab" },
        { id = "focusMonitorLast", binding = "Control+Command+`" },
    },
    focus = {
        crossesMonitorAtEdge = false,
    },
    workspaces = {
        {
            id = "AD36F001-C57E-41A5-AC1D-DF5249D007F0",
            layoutType = "default",
            monitorAssignment = {
                type = "main",
            },
            name = "1",
        },
        {
            id = "454CECD4-5E9D-4ED1-95D7-979D48817F5F",
            layoutType = "default",
            monitorAssignment = {
                type = "main",
            },
            name = "2",
        },
        {
            id = "BEB842B5-E894-4791-9FD1-397C3CDD3538",
            layoutType = "default",
            monitorAssignment = {
                type = "main",
            },
            name = "3",
        },
        {
            id = "248AA883-2261-4D45-943C-79C0E46A232B",
            layoutType = "default",
            monitorAssignment = {
                type = "main",
            },
            name = "4",
        },
        {
            id = "8B8C45D6-CE9E-41D9-BD50-BE4989D5E3DE",
            layoutType = "default",
            monitorAssignment = {
                type = "main",
            },
            name = "5",
        },
        {
            displayName = "❤️",
            id = "5953F2BF-A378-4266-91B2-287174C4FA4D",
            layoutType = "default",
            monitorAssignment = {
                type = "secondary",
            },
            name = "6",
        },
        {
            displayName = "🚀",
            id = "A7D5E104-6985-4516-8ED5-07F144F2A33D",
            layoutType = "default",
            monitorAssignment = {
                type = "secondary",
            },
            name = "7",
        },
        {
            id = "0E18F6B0-345A-4078-8B21-33641F07A861",
            layoutType = "default",
            monitorAssignment = {
                type = "main",
            },
            name = "8",
        },
        {
            id = "8D4D711C-2B2F-4FEC-86BF-FA952037738A",
            layoutType = "default",
            monitorAssignment = {
                type = "main",
            },
            name = "9",
        },
    },
    appRules = {
        {
            bundleId = "com.openai.codex",
            id = "6A31F08A-4051-4354-B439-42F4C71894A3",
            minHeight = 600,
            minWidth = 800,
        },
        {
            bundleId = "com.eltima.cmd1.pro.mas",
            id = "4BA546DA-2875-4BEF-B13F-1539E833B1A0",
            minHeight = 550,
            minWidth = 950,
        },
        {
            bundleId = "com.google.Chrome",
            id = "486CEFA6-69AA-4A3C-AF27-BCD38F4F138B",
            minHeight = 375,
            minWidth = 500,
        },
        {
            bundleId = "dev.zed.Zed",
            id = "979F05F4-FFA2-4EDD-B23F-08A9944C759F",
            minHeight = 240,
            minWidth = 360,
        },
        {
            bundleId = "com.apple.Safari",
            id = "81426D13-C1A5-475E-AFBC-00BBA05042D0",
            minHeight = 220,
            minWidth = 574,
        },
        {
            bundleId = "app.zen-browser.zen",
            id = "1CF39647-F30D-4E76-9686-79B551F1B094",
            minHeight = 495,
            minWidth = 500,
        },
        {
            bundleId = "org.mozilla.firefox",
            id = "005C00D3-F665-47F8-BDAE-D80790E9E46B",
            minHeight = 120,
            minWidth = 500,
        },
        {
            bundleId = "company.thebrowser.dia",
            id = "C21156B1-0224-4998-97E3-8F4FA65B9F3B",
            minHeight = 420,
            minWidth = 500,
        },
        {
            bundleId = "com.spotify.client",
            id = "2DE9390B-0DB4-4D0C-9ABA-06F76F1D4EA9",
            minHeight = 600,
            minWidth = 800,
        },
        {
            bundleId = "com.hnc.Discord",
            id = "AF752D95-8497-4844-BE20-4C93E73BAEF2",
            minHeight = 500,
            minWidth = 800,
        },
        {
            bundleId = "com.mitchellh.ghostty",
            id = "7876C9EF-437E-4D4F-9C27-B1B02F4AABCE",
            minHeight = 48,
            minWidth = 90,
        },
        {
            bundleId = "com.microsoft.Outlook",
            id = "8ECAB78B-BCDD-4245-BC25-1609A49B1C86",
            minHeight = 650,
            minWidth = 930,
        },
        {
            bundleId = "com.apple.MobileSMS",
            id = "552FB77D-BF0E-4737-90A6-B5BC6986C579",
            minHeight = 320,
            minWidth = 660,
        },
        {
            assignToWorkspace = "1",
            bundleId = "com.mitchellh.ghostty",
            id = "2D40BD40-735F-4010-8007-541C12F75899",
            layout = "tile",
        },
        {
            bundleId = "com.apple.finder",
            id = "F9A342EE-420D-4AD7-A46D-55415FA447AD",
            layout = "float",
        },
    },
}

return settings
