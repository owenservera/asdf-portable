// ASDF connector contract v1: trusted, explicitly loaded, pure tools only.
export const CONNECTOR_VERSION = '1';
const namePattern = /^[a-z][a-z0-9-]{0,39}$/;
const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = message => { throw new Error(message); };
export function validateManifest(m) {
  if (!isObject(m) || m.schema !== 'asdf.connector/1' || !namePattern.test(m.id ?? '') ||
      typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version) ||
      typeof m.description !== 'string' || !Array.isArray(m.tools) || !m.tools.length || m.tools.length > 32)
    fail('Invalid connector manifest');
  const names = new Set();
  for (const t of m.tools) {
    if (!isObject(t) || !namePattern.test(t.name ?? '') || names.has(t.name) ||
        typeof t.description !== 'string' || t.effect !== 'pure' ||
        !isObject(t.inputSchema) || t.inputSchema.type !== 'object' ||
        t.inputSchema.additionalProperties !== false || !isObject(t.inputSchema.properties) ||
        !Array.isArray(t.inputSchema.required)) fail('Invalid or non-pure tool declaration');
    for (const [key, field] of Object.entries(t.inputSchema.properties)) {
      if (!namePattern.test(key) || !isObject(field) || !['string','boolean','number','integer'].includes(field.type))
        fail('Unsupported input field');
      if (field.type === 'string' && (!Number.isInteger(field.maxLength) || field.maxLength < 0 || field.maxLength > 4096))
        fail('String fields require maxLength 0..4096');
    }
    for (const key of t.inputSchema.required)
      if (!Object.hasOwn(t.inputSchema.properties,key)) fail('Required field not declared');
    names.add(t.name);
  }
  return structuredClone(m);
}
export function defineConnector(manifest, handlers) {
  const m = validateManifest(manifest);
  const tools = m.tools.map(t => {
    if (!Object.hasOwn(handlers,t.name) || typeof handlers[t.name] !== 'function') fail('Missing handler: ' + t.name);
    return { ...t, name: m.id + '__' + t.name, handler: handlers[t.name] };
  });
  return { manifest: m, tools };
}
export function createRegistry(connectors) {
  const tools = new Map();
  for (const c of connectors) for (const t of c.tools) {
    if (tools.has(t.name)) fail('Duplicate tool: ' + t.name);
    tools.set(t.name,t);
  }
  return {
    list: () => [...tools.values()].map(({ handler, effect, ...t }) => structuredClone(t)),
    async call(name, args = {}) {
      const t = tools.get(name);
      if (!t) fail('Unknown tool');
      if (!isObject(args)) fail('Arguments must be an object');
      const { properties, required } = t.inputSchema;
      for (const key of required) if (!Object.hasOwn(args,key)) fail('Missing argument: ' + key);
      for (const [key,value] of Object.entries(args)) {
        if (!Object.hasOwn(properties,key)) fail('Unexpected argument: ' + key);
        const p = properties[key];
        if (p.type === 'integer' ? !Number.isSafeInteger(value) : typeof value !== p.type) fail('Invalid argument: ' + key);
        if (p.type === 'number' && !Number.isFinite(value)) fail('Invalid number');
        if (p.type === 'string' && value.length > p.maxLength) fail('Argument too long: ' + key);
      }
      const result = await t.handler(structuredClone(args));
      const encoded = JSON.stringify(result);
      if (typeof encoded !== 'string' || Buffer.byteLength(encoded) > 65536) fail('Invalid or oversized result');
      return JSON.parse(encoded);
    }
  };
}

