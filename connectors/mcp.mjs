// Local stdio reference transport. No network listener, no machine effect tools.
import { createInterface } from 'node:readline';
import { createRegistry } from './sdk.mjs';
export const MODERN = '2026-07-28';
export const LEGACY = '2025-11-25';
const versionKey = 'io.modelcontextprotocol/protocolVersion';
export function createMcpHandler(connectors, version) {
  const registry = createRegistry(connectors);
  const serverInfo = { name: 'asdf-portable', version };
  let initialized = false, offered = false;
  return async function handle(req) {
    const id = req?.id;
    const error = (code, message, data) => ({jsonrpc:'2.0',id:id??null,error:{code,message,...(data?{data}:{})}});
    if (!req || req.jsonrpc !== '2.0' || typeof req.method !== 'string') return error(-32600,'Invalid Request');
    if (!Object.hasOwn(req,'id')) {
      if (req.method === 'notifications/initialized' && offered) initialized = true;
      return null;
    }
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(-32600,'Invalid ID');
    const params = req.params ?? {};
    if (!params || typeof params !== 'object' || Array.isArray(params)) return error(-32602,'Invalid params');
    const requested = params._meta?.[versionKey];
    const modern = requested === MODERN;
    const ok = result => ({jsonrpc:'2.0',id,result:modern?{resultType:'complete',...result}:result});
    if (requested !== undefined && !modern) return error(-32022,'Unsupported protocol version',{supported:[MODERN,LEGACY],requested});
    if (req.method === 'server/discover') {
      if (!modern) return error(-32022,'Unsupported protocol version',{supported:[MODERN,LEGACY],requested:requested??null});
      return ok({supportedVersions:[MODERN,LEGACY],capabilities:{tools:{}},_meta:{'io.modelcontextprotocol/serverInfo':serverInfo}});
    }
    if (req.method === 'initialize' && !modern) {
      if (offered || typeof params.protocolVersion !== 'string' || !params.clientInfo || !params.capabilities)
        return error(-32602,'Invalid or repeated initialization');
      offered = true;
      return ok({protocolVersion:LEGACY,capabilities:{tools:{}},serverInfo});
    }
    if (req.method === 'ping') return ok({});
    if (!modern && !initialized) return error(-32600,'Initialize first or send modern protocol metadata');
    if (req.method === 'tools/list') return ok({tools:registry.list()});
    if (req.method === 'tools/call') {
      if (typeof params.name !== 'string') return error(-32602,'Tool name required');
      try {
        const result = await registry.call(params.name,params.arguments);
        return ok({content:[{type:'text',text:JSON.stringify(result)}]});
      } catch (e) { return ok({isError:true,content:[{type:'text',text:'Tool request rejected'}]}); }
    }
    return error(-32601,'Method not found');
  };
}
export async function serveMcp(connectors, version, input=process.stdin, output=process.stdout) {
  const handle = createMcpHandler(connectors,version);
  const lines = createInterface({input,crlfDelay:Infinity,terminal:false});
  for await (const line of lines) {
    let reply;
    try {
      if (Buffer.byteLength(line)>65536) reply={jsonrpc:'2.0',id:null,error:{code:-32600,message:'Request too large'}};
      else { let request; try { request=JSON.parse(line); } catch { request=null; }
        reply=request===null?{jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}}:await handle(request);
      }
    } catch { reply={jsonrpc:'2.0',id:null,error:{code:-32603,message:'Internal error'}}; }
    if (reply) output.write(JSON.stringify(reply)+'\n');
  }
}

