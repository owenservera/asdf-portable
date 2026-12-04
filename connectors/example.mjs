import { createHash } from 'node:crypto';
import { defineConnector } from './sdk.mjs';
export const manifest = {
  schema: 'asdf.connector/1', id: 'example', version: '1.0.0',
  description: 'Deterministic connector example, no account or network required.',
  tools: [{
    name: 'hash', description: 'Compute SHA-256 of supplied text.', effect: 'pure',
    inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 4096 } },
      required: ['text'], additionalProperties: false }
  }]
};
export const exampleConnector = defineConnector(manifest, {
  hash: ({text}) => ({ sha256: createHash('sha256').update(text).digest('hex') })
});

