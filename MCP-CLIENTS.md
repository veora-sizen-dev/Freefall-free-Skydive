# Connect a local agent to Freefall

Freefall offers [nine MCP tools](README.md#use-it-from-other-agents-mcp). Each client controls which ones its model can call directly. Commands go through Freefall's safety gate. Drive requires consent in the app. A dry run can still capture the screen, so only connect clients you trust. Use the checks below to verify discovery without calling a tool.

These examples were tested on Apple silicon with the client and Freefall on the same Mac. In a cloud agent, `127.0.0.1` points to its cloud computer. Keep the server on loopback.

Choose **one** setup per client and merge it into your existing settings. From a source checkout, run `make venv` and `source .venv/bin/activate` to put `freefall` on your path.

* **Stdio** is the first example for each client. The client starts Freefall. Replace `/absolute/path/to/freefall` with the output of `command -v freefall`.
* **Streamable HTTP** is the second example. Start Freefall in the shell you will use to launch the client. Keep the token out of project files and logs.

```bash
export FREEFALL_MCP_TOKEN="$(openssl rand -hex 32)"
freefall mcp --http 127.0.0.1:8766 &
freefall_mcp_pid=$!
```

If authentication fails, check that the client and server have the same token. After testing, run `kill "$freefall_mcp_pid"` and `unset FREEFALL_MCP_TOKEN freefall_mcp_pid` in that shell.

## ZCode Preview 4.2.0

The bundled CLI 0.18.4 reads `~/.zcode/cli/config.json`. Check [Settings → MCP Servers](https://zcode.z.ai/en/docs/mcp-services). The CLI's `app-server` reported nine tools via `mcp/list` on both transports.

```json
{
  "features": { "mcp": true },
  "mcp": {
    "servers": {
      "freefall": {
        "type": "stdio",
        "command": "/absolute/path/to/freefall",
        "args": ["mcp"],
        "enabled": true,
        "timeoutMs": 15000
      }
    }
  }
}
```

Prefer stdio to avoid storing a token. For HTTP, replace `<token>` in a private user config with the value of `FREEFALL_MCP_TOKEN` and remove it after testing. A wrong token and the literal placeholder `${FREEFALL_MCP_TOKEN}` both returned HTTP 401 in this version.

```json
{
  "features": { "mcp": true },
  "mcp": {
    "servers": {
      "freefall": {
        "type": "http",
        "url": "http://127.0.0.1:8766/mcp",
        "headers": { "Authorization": "Bearer <token>" },
        "enabled": true,
        "timeoutMs": 15000
      }
    }
  }
}
```

## Pi Coding Agent 1.10.0

Edit [`~/.pi/agent/mcp.json`](https://docs.pi.dev/latest/mcp) and run `pi mcp list --json`. Both transports listed nine tools. A wrong token produced an authentication error.

Pi uses [`codemode` by default](https://github.com/earendil-works/pi/blob/23b38e60d3506a7fefc2b31db65e680f4d7a8350/packages/coding-agent/docs/mcp.md#L218-L259). A tool can appear in this list without being declared directly to the model. Use Pi's `toolExposure` setting if you need direct access to a specific tool.

```json
{
  "mcpServers": {
    "freefall": { "command": "/absolute/path/to/freefall", "args": ["mcp"] }
  }
}
```

```json
{
  "mcpServers": {
    "freefall": {
      "url": "http://127.0.0.1:8766/mcp",
      "headers": { "Authorization": "Bearer ${FREEFALL_MCP_TOKEN}" }
    }
  }
}
```

## OpenClaw 2026.12.13

Edit [`~/.openclaw/openclaw.json`](https://docs.openclaw.ai/tools/mcp) and run `openclaw mcp probe freefall --json`. Both transports listed nine tools. A wrong token returned HTTP 401.

```json
{
  "mcp": {
    "servers": {
      "freefall": { "command": "/absolute/path/to/freefall", "args": ["mcp"] }
    }
  }
}
```

```json
{
  "mcp": {
    "servers": {
      "freefall": {
        "transport": "streamable-http",
        "url": "http://127.0.0.1:8766/mcp",
        "headers": { "Authorization": "Bearer ${FREEFALL_MCP_TOKEN}" }
      }
    }
  }
}
```

## OpenCode 1.19.6

Edit [`~/.config/opencode/opencode.json`](https://opencode.ai/docs/mcp-servers/) and run `opencode mcp list`. Look for `freefall connected` on either transport. With a wrong token, the server showed HTTP 401 even though the command exited successfully.

```json
{
  "mcp": {
    "freefall": {
      "type": "local",
      "command": ["/absolute/path/to/freefall", "mcp"],
      "enabled": true,
      "timeout": 15000
    }
  }
}
```

```json
{
  "mcp": {
    "freefall": {
      "type": "remote",
      "url": "http://127.0.0.1:8766/mcp",
      "headers": { "Authorization": "Bearer {env:FREEFALL_MCP_TOKEN}" },
      "oauth": false,
      "enabled": true,
      "timeout": 15000
    }
  }
}
```
