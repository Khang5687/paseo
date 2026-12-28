# Custom provider configuration

Field reference for `agents.providers` in `$PASEO_HOME/config.json`. Start with the [custom providers guide](../public-docs/providers/custom.md). This page holds what that guide does not.

## Provider options

`agents.providers.<id>.options` sets defaults. An agent's own options deep-merge over them at each launch or resume. Objects merge. Arrays, scalars and `null` replace. Only the agent's own options are persisted. A derived provider inherits its base's options unless it sets its own.

Claude, Codex and OpenCode reject unknown keys. Keys and examples are in the [SDK guide](../public-docs/reference/sdk.md#provider-options).

## OpenCode with an existing v2 server

Paseo uses an explicitly configured server first, then a healthy registered local v2 service, then its own helper. It never stops a reused service.

Set `PASEO_OPENCODE_SERVER_URL` (absolute `http` or `https`) in the provider `env`. Add `PASEO_OPENCODE_SERVER_PASSWORD` if the server has authentication. A configured URL wins even when unreachable.

A configured server needs the Paseo bridge installed by hand. Start a session, then copy the directory named in the setup error into the server's global `plugins` directory. For a server on another machine, set `PASEO_OPENCODE_BRIDGE_PORT`, and set `PASEO_OPENCODE_BRIDGE_URL` to an address that reaches that port.

Agent MCP servers on a reused server need OpenCode 2.0.29 or newer.

Provider `env` variables other than these connection variables, `XDG_CONFIG_HOME`, `XDG_STATE_HOME` and `OPENCODE_CONFIG_DIR` make Paseo skip a registered service. With an explicit URL, they are an error.

## OMP profiles and Pi-compatible forks

OMP is built in and off by default. A second OMP profile extends `omp`. A fork that keeps Pi's `--mode rpc` extends `pi`. These are entries under `agents.providers`:

```json
{
  "omp-work": {
    "extends": "omp",
    "label": "Oh My Pi (Work)",
    "env": {
      "XDG_CONFIG_HOME": "~/.config/omp-work",
      "XDG_STATE_HOME": "~/.local/state/omp-work"
    },
    "options": { "sessionDir": "~/.local/state/omp-work/omp/agent/sessions" }
  },
  "my-pi-fork": {
    "extends": "pi",
    "label": "My Pi Fork",
    "command": ["my-pi-fork"],
    "options": { "sessionDir": "~/.my-pi-fork/sessions" }
  }
}
```

`options.sessionDir` is only for importing sessions started outside Paseo. `options.rpcTimeoutMs` overrides the RPC deadline, and for OMP also the startup deadline.

## Multiple instances of one provider

Each entry that extends a provider is an instance. In the app, choose **Duplicate** on a provider's page. Secret settings live in `$PASEO_HOME/paseo.db`, never in `config.json`.

## Adding a generic ACP provider

In the app, choose **Add provider**, then **Custom command**. The host runs the command without a shell, so `$VAR`, pipes and globs arrive as typed.

The command field splits on spaces. Single quotes keep text as written. Inside double quotes, backslashes pair up only in front of a double quote. Outside quotes, a backslash keeps a following space or quote.

Two `options` keys apply to ACP providers:

- `"supportsMcpServers": false` for an adapter that cannot create a session with MCP servers.
- `"clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false }` to choose what Paseo runs on the host. Disable `terminal` for an agent in a container.

## Codex custom endpoints

A provider that extends `codex` with `OPENAI_BASE_URL` in `env` routes to that endpoint as `paseo:<provider-id>`. Paseo appends `/v1` if missing. The endpoint must speak the OpenAI Responses API. Set `models`, because Paseo does not discover them.

## Provider override reference

| Field              | Notes                                                                 |
| ------------------ | --------------------------------------------------------------------- |
| `extends`          | A registered provider ID, or `"acp"`. Required for a custom provider. |
| `label`            | Required for a custom provider.                                       |
| `description`      | Agents read it when they list providers.                              |
| `command`          | String array. Required for ACP.                                       |
| `env`              | String map.                                                           |
| `options`          | See [Provider options](#provider-options).                            |
| `models`           | Replaces the discovered model list.                                   |
| `additionalModels` | Adds models, or updates the fields you set on one with the same `id`. |
| `disallowedTools`  | Tool names, such as `WebSearch` for a third-party Claude endpoint.    |
| `paseoTools`       | See [Limit Paseo tools](../public-docs/mcp.md).                       |
| `enabled`          | `false` hides the provider.                                           |
| `order`            | Lowest first in provider lists. Entries without it follow.            |
| `instanceSettings` | Values for the settings the provider declares. No secrets.            |

A model has `id`, `label`, and optional `description`, `isDefault` and `thinkingOptions`. A thinking option has `id`, `label`, and optional `description` and `isDefault`.

- A static ACP model has no effort picker unless you set `thinkingOptions`. Use the values of the agent's `thought_level` setting as IDs.
- For a Claude model ID Paseo does not know, set `thinkingOptions` from `off`, `low`, `medium`, `high`, `xhigh` and `max`.
- The built-in `claude` provider also lists model IDs found in `~/.claude/settings.json`. Setting `models` replaces them too.

## In the fork

### MCP servers for one instance

`mcpServers` gives every agent launched with a provider instance its own MCP servers. Use it for a large or specialized tool set that you want only when you pick that instance, so agents on the base provider never load those tool descriptions into context:

```json
{
  "agents": {
    "providers": {
      "omp-rea": {
        "extends": "omp",
        "label": "OMP (REA)",
        "mcpServers": {
          "rea": { "type": "stdio", "command": "npx", "args": ["-y", "rea-agents@latest", "mcp"] }
        }
      }
    }
  }
}
```

- An instance inherits its base provider's `mcpServers`. On a name clash the instance's server wins, and a server the agent itself was launched with wins over both. `paseo` is reserved.
- The servers are added at launch and never saved into the agent's stored config. An edit applies to new and resumed agents after `paseo daemon reload`; running agents keep the servers they started with.
- The provider must support MCP servers. Launching on one that does not fails instead of silently dropping them.

### Disabling models

`disabledModels` hides models a provider reports without replacing its list, so runtime discovery keeps working. The Provider settings sheet writes it: each discovered model has a toggle, and the header search filters long lists. You can also set it by hand:

```json
{
  "agents": {
    "providers": {
      "omp": { "disabledModels": ["openai/gpt-4.1", "zai/glm-4.5"] }
    }
  }
}
```

Entries are exact model IDs as listed in Provider settings or by `list_models`, not aliases. Absent or empty means nothing is disabled. A config patch replaces the whole array.

- **Lists.** Disabled models are removed from the provider snapshot's `models`, so every model picker, the `list_models` MCP tool, and `paseo provider models` omit them. The snapshot carries them separately in `disabledModels` for the settings sheet. Toggling republishes the snapshot without re-running provider discovery.
- **New selections.** Creating an agent, changing an agent's model, or validating a Hub agent with a disabled model fails with `Model '<id>' is disabled for provider '<provider>' in Provider settings`.
- **Running agents.** An agent already on a model when it becomes disabled keeps running on it; re-selecting its current model is not refused.
- **Defaults.** If the provider's default model is disabled, it is not advertised as the default. An agent created without a model gets the first enabled model in the provider's order, the same model pickers preselect. If every model is disabled, creating an agent without a model fails.

The settings toggles require a daemon that advertises `server_info.features.providerDisabledModels`; older daemons drop the key when they rewrite the config.

### Feature defaults and output styles

`featureDefaults` fills in agent features (`fast_mode`, `output_style`, and so on) that a create request leaves out. It exists at two levels: `agents.featureDefaults` for every provider, and `agents.providers.<id>.featureDefaults` for one. For each feature the request wins, then the provider's map, then the daemon-wide map. Daemon-internal agents such as branch naming ignore defaults. Both maps are replaced whole on every patch, so a key left out is cleared.

```json
{
  "agents": {
    "featureDefaults": { "output_style": "Concise" },
    "providers": { "omp": { "featureDefaults": { "output_style": "ELI5" } } }
  }
}
```

Settings → Agents → Default style edits the daemon-wide `output_style`; its list is every style any ready provider offers. Settings → Providers → a provider → "Defaults for new agents" edits the provider's map. A provider that has no Style feature ignores the key.

`output_style` takes a style name: `default`, `Proactive`, `Concise`, `Explanatory`, `Learning`, or a custom style file. Paseo reads custom styles in Claude Code's format from `$CLAUDE_CONFIG_DIR/output-styles` (default `~/.claude/output-styles`) and from every `.claude/output-styles` between the agent's cwd and its git root; the closest file wins a name clash, and a custom style named like a built-in replaces it. Plugin styles are not read.

- **Claude** passes the name as `settings.outputStyle`, so Claude Code resolves the style, built-ins included. Changing it mid-session applies from the next message on Claude Code 2.1.251 and later.
- **OMP** has no output-style setting, so Paseo adds the style's text to the system prompt its OMP integration extension appends. Claude Code's built-in text ships inside its CLI and is not copied, so OMP's `Proactive`, `Concise`, `Explanatory`, and `Learning` use Paseo's own instructions with the same intent (`packages/server/src/server/agent/output-styles.ts`). Changing the style relaunches OMP on the same session file, so wait for the current turn to end.
