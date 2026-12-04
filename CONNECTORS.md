# Connector developer guide — contract 1

A connector is a versioned manifest plus explicitly loaded trusted functions. Exposed names are namespaced as connector-id__tool-name. One registry can expose multiple connectors via the same MCP transport without installing a new server for every tool.

## Build a connector
Install the preview package from its release archive. Create a module:

```js
import { defineConnector } from 'asdf-portable/connector';
import { serveMcp } from 'asdf-portable/mcp';

const connector = defineConnector({
  schema: 'asdf.connector/1', id: 'math', version: '1.0.0',
  description: 'A deterministic math example',
  tools: [{
    name: 'double', description: 'Double a number', effect: 'pure',
    inputSchema: {
      type: 'object', properties: { value: { type: 'number' } },
      required: ['value'], additionalProperties: false
    }
  }]
}, {
  double: ({ value }) => ({ value: 2 * value })
});

await serveMcp([connector], '1.0.0');
```

Run the module with Node.js using your MCP client's stdio configuration. For a ready-made example, run asdf-portable mcp config and copy the generated command and arguments into the client's MCP configuration (the format varies by client). The built-in server exposes only the deterministic hash example. To validate a manifest without executing it, use asdf-portable connector check manifest.json. To obtain the example manifest, use asdf-portable connector example.

The reference implements newline-delimited JSON-RPC stdio with 2025-11-25 handshake and 2026-07-28 per-request discovery; see [MCP versioning](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning). Protocol round trips are tested with a local harness; independent third-party client compatibility and the complete MCP feature set are not yet certified. HTTP, OAuth, remote enrollment, inbound MCP client routing and live provider adapters are future work.

## Trust and portability
Version 1 exposes pure tools only. Manifests are data, not authorization. Registration requires explicit trusted code. JavaScript functions run in the server process; this is not a sandbox, and declaring a tool pure does not prevent a malicious implementation from taking effects. Never import untrusted connectors. No automatic plugin download, shell execution, ambient workspace grants, token sharing or open listener. Future effectful tools must route through the local Host's durable authorization and receipts. Connector contracts have their own version independent of app releases.

