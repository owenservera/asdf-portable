# Visibility, configuration and transport

ASDF's observation plane is separate from its execution plane. It never acquires tool authority, starts an agent, changes network settings, installs an adapter, or calls a model. Existing runtime producers do not need to change.

## Quick start

```sh
asdf-portable config init asdf.config.json
asdf-portable config show asdf.config.json
asdf-portable config validate asdf.config.json
asdf-portable visibility snapshot asdf.config.json
asdf-portable visibility report asdf.config.json visibility.html
asdf-portable mcp config asdf.config.json
```

Open the local HTML report in a browser. It includes last-observed actor/task/status, freshness, source coverage, bytes read and configured transport (not a live connection status). Reports are exclusive-create, scriptless and offline. Create a new report for each observation. Nothing polls automatically. Configuration is separate from the existing project manifest and can be edited with any text editor; validation is strict and versioned.

## Attach a producer

The default configuration has no sources. Edit the file to identify existing newline-delimited JSON journals and map only the fields needed for visibility:

```json
{
  "schema": "asdf.config/1",
  "transport": {"mode": "pipe"},
  "visibility": {
    "maxBytesPerSource": 65536,
    "staleAfterSeconds": 300,
    "sources": [{
      "id": "agent-events",
      "root": ".",
      "allowExternal": false,
      "file": "activity/events.jsonl",
      "format": "jsonl",
      "fields": {
        "actor": "agent",
        "kind": "event",
        "task": "taskId",
        "status": "status",
        "at": "timestamp"
      }
    }]
  }
}
```

For example, a producer could append a record:
```json
{"agent":"worker-1","event":"task.started","taskId":"T-42","status":"running","timestamp":"2026-12-04T12:00:00Z"}
```

Only kind and timestamp are mandatory. The actor may be a configured source-level identifier if all records belong to that actor. Never map free-form prompts, credentials, command lines or private identifiers into these fields. A snapshot includes short identifier-shaped values only, not raw lines or arbitrary payloads; this is not a general secret detector. Keep configuration and exports private when observing sensitive environments.

External directories require an explicit absolute root and `allowExternal: true`. File names must be relative and may not traverse outside the root; symbolic links within it, directories and special files are blocked. Use only trusted local roots (not attacker-controlled, concurrently renamed paths). The reader opens files read-only and reads at most 256 KiB per source, with a maximum of 16 sources. It skips malformed records, incomplete lines and, for truncated tails, the first possibly incomplete record. Freshness uses event time rather than file modification time. A recent event is not proof that an agent is currently running; missing observations do not imply inactivity. No locks or new instrumentation are imposed on producers.

## Choose a transport

| Route | How it works | Requirements |
|---|---|---|
| `pipe` (default) | Local MCP stdio, unchanged from earlier versions | Node and ASDF |
| `tailscale` (optional) | MCP stdio through an SSH subprocess across an existing tailnet | Tailscale connectivity, reachable SSH service, ASDF installed on remote host, separately configured authorization |

For Tailscale, change only the transport block:

```json
"transport": {
  "mode": "tailscale",
  "host": "runner.example.ts.net",
  "user": "asdf-user",
  "port": 22
}
```

Use the real MagicDNS FQDN or Tailscale IPv4. Generate the MCP client config with `asdf-portable mcp config asdf.config.json`, then configure your MCP client. It invokes standard OpenSSH over the tailnet; the fixed remote command is `asdf-portable mcp serve`. The service must be available in the remote user's PATH, stdout reserved for MCP, with no interactive login or startup banners on stdout. Configure a dedicated least-privilege remote user, tailnet access policy and host key verification separately. The generated client disables interactive prompts, custom SSH config, agent forwarding and configured forwarding; it requires an already trusted host key, so establish trust out-of-band before use. No credentials are stored in ASDF config.

Tailscale provides connectivity, not an ASDF service. An ordinary OpenSSH server reachable through Tailscale works, including on Windows; Tailscale's managed SSH server feature has platform-specific requirements. See [connect to devices](https://tailscale.com/docs/how-to/connect-to-devices), [MagicDNS](https://tailscale.com/docs/features/magicdns) and [SSH over Tailscale](https://tailscale.com/docs/reference/ssh-over-tailscale). ASDF does not install, log in, enable SSH, expose a public listener, modify ACLs, or silently fall back between routes. Switching back to `{"mode":"pipe"}` requires no Tailscale. The configuration and argv are tested; an authenticated live tailnet round trip is an environment-specific acceptance step.

Visibility currently reads local files (including explicitly scoped mounted roots); choosing Tailscale does not automatically fetch remote journals or grant access to them. The normalized snapshot is exported as `asdf.visibility/1` for a later live console. Its transport status is deliberately "not-probed."

## For integrators

```js
import { loadConfig, mcpTransport } from 'asdf-portable/config';
import { snapshot, renderReport } from 'asdf-portable/visibility';
const config = loadConfig('asdf.config.json');
const model = snapshot(config, {configFile:'asdf.config.json'});
console.log(model.actors);
```

Qualify changes using `npm run test:visibility` and `npm run qualify:free`. A source adapter or transport upgrade must preserve the passive default and the existing local pipe.
