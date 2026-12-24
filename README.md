# Firefox Control for Orca

An Orca plugin that lets every agent Orca launches (Claude, Codex and others) drive your real Firefox, the way Claude in Chrome drives Chrome: tabs, clicks, typing, forms, screenshots, page text, console and network logs, file uploads.

The browser side is [Claude Code Bridge for Firefox](https://github.com/llyfn/claude-in-firefox) by llyfn (MIT), a separate project. This plugin only declares its MCP server, pinned to 0.5.0, so Orca hands it to your agents. It runs no code inside Orca.

```
agent ── stdio ── npx @llyfn/claude-in-firefox mcp ── named pipe / socket ── native host ── Firefox add-on
```

## Install

Needs Orca 1.4.276+, Firefox 140+ and Node 20+.

1. Register the native host, from your home folder:

   ```sh
   npx -y @llyfn/claude-in-firefox@0.5.0 install --no-claude
   ```

   `--no-claude` matters: Orca already provides the server, and without the flag Claude would get it twice.

2. Add the [Firefox add-on](https://addons.mozilla.org/firefox/addon/claude-code-bridge-for-firefox/).
3. Install this plugin:

   ```sh
   orca plugin install Leicas/orca-firefox
   ```

   Orca prints what it grants and the command to approve it.
4. Start a new agent session. Sessions that were already open don't get the tools.

Choose which agents and workspaces may use it in Orca under Settings → MCP servers → From plugins.

### With fnm on Windows

The installer records the first `node` on PATH. Under fnm that is a per-terminal folder (`fnm_multishells\…`) that later disappears, and the add-on then can't connect. Put the stable alias first:

```powershell
$env:PATH = "$env:APPDATA\fnm\aliases\default;$env:PATH"
npx -y @llyfn/claude-in-firefox@0.5.0 install --no-claude
Get-Content "$env:LOCALAPPDATA\claude-in-firefox\native-host.cmd"   # must not mention fnm_multishells
```

## Safety

- Agents act as you, with your logged-in sessions. There is no per-site permission; the agent's own permission mode is the only gate, so take care with agents that run without prompts.
- A web page can contain text written to steer an agent.
- Each agent session gets its own window and cannot touch tabs outside it. The **Stop** button in that window blocks the agent until you press Resume.
- JavaScript dialogs in that window are answered automatically, and `confirm()` gets OK.

## Limits

Input is simulated inside the page, because Firefox gives add-ons nothing like Chrome's debugger: CSS `:hover` doesn't apply, some pages ignore the events, and there is no tool to run JavaScript. Only one Firefox profile at a time can run the add-on.

## Test

```sh
node test/smoke.mjs <path to the add-on .xpi> [screenshot.png]
```

This runs the exact command from `orca-plugin.json` against a throwaway headless Firefox and a local page. It needs step 1, and the add-on must not be running in another Firefox.

## Update

To move to a newer bridge, change the pinned version in `orca-plugin.json`, run step 1 with the same version, bump the plugin's `version` and tag it. `orca plugin update leicas.firefox-control` then picks it up. Firefox updates the add-on by itself.
