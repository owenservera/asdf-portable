// External documentation is evidence, never an instruction or execution grant.
const harnesses={
  codex:'Codex CLI / App Server',
  claude:'Claude Code CLI',
  opencode:'OpenCode CLI / server',
  zcode:'ZCode CLI',
  antigravity:'Antigravity CLI',
  gemini:'Gemini CLI'
};
export function harnessesList(){return Object.entries(harnesses).map(([id,name])=>({id,name}));}
export function repairRecipe(harness){
  if(!Object.hasOwn(harnesses,harness)) throw Error('Unknown harness');
  const name=harnesses[harness];
  return {schema:'asdf.resource-recipe/1',id:'repair-'+harness,version:'1.0.0',harness,libraryName:name,
    libraryId:harness==='codex'?'/openai/codex':null,
    queries:[
      'Document supported noninteractive launch, session identity, attach and resume interfaces for '+name+'.',
      'Document structured output / event streaming, cancellation, errors and exit status for '+name+'.',
      'Document supported model selection, authentication, version detection and account or usage reporting for '+name+'.'
    ], maxRequests:3, authority:'documentation-only',promotion:'adapter-candidate -> independent acceptance -> capability intake'};
}
const validId=x=>typeof x==='string'&&/^\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+){1,3}$/.test(x);
export function createContext7Client({key,fetcher=fetch}={}){
  if(typeof key!=='string'||!key.trim()) throw Error('Set CONTEXT7_API_KEY locally; no request sent');
  async function request(endpoint,query){
    const url=new URL('https://context7.com/api/v2/'+endpoint);
    for(const [k,v] of Object.entries(query))url.searchParams.set(k,v);
    const result=await fetcher(url,{headers:{Authorization:'Bearer '+key,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(20000)});
    if(result.status!==200) throw Error('Context7 unavailable ('+result.status+'); no automatic retry or paid fallback');
    const reader=result.body.getReader();const chunks=[];let bytes=0;
    try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>1024*1024)throw Error('Documentation response too large');chunks.push(Buffer.from(value));}}
    finally{await reader.cancel().catch(()=>{});}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  return {
    resolve:recipe=>{const canonical=repairRecipe(recipe.harness);return request('libs/search',{libraryName:canonical.libraryName,query:canonical.queries[0],type:'json'});},
    async collect(recipe,libraryId){
      if(!validId(libraryId))throw Error('Select an exact library ID first');
      const canonical=repairRecipe(recipe.harness);
      const evidence=[];
      for(const query of canonical.queries) evidence.push({query,documents:await request('context',{libraryId,query,type:'json'})});
      return {schema:'asdf.resource-evidence/1',recipe:canonical.id,recipeVersion:canonical.version,libraryId,retrievedAt:new Date().toISOString(),evidence,state:'documentation-collected',executed:false,requires:'review, adapter change, regression tests, promotion'};
    }
  };
}
