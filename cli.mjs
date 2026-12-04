#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { exampleConnector, manifest } from './connectors/example.mjs';
import { validateManifest } from './connectors/sdk.mjs';
import { serveMcp } from './connectors/mcp.mjs';
import { capabilities } from './capabilities.mjs';
import { classifyRequirement } from './intake/harness-ingress-filter.mjs';
import { validateSubmission, inspectSubmission, stageSubmission } from './promotion/intake.mjs';
import { repairRecipe, harnessesList, createContext7Client } from './resources/context7.mjs';
import {defaultConfig,initConfig,loadConfig,mcpTransport} from './visibility/config.mjs';
import {snapshot,renderReport} from './visibility/snapshot.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here,'package.json'),'utf8'));
const [cmd,sub,arg,extra,output] = process.argv.slice(2);
const json = x => console.log(JSON.stringify(x,null,2));
const help = () => console.log(`ASDF Portable ${pkg.version}
  asdf-portable start               Show getting-started guide
  asdf-portable capabilities        Explore current and planned capabilities
  asdf-portable classify "<request>"  Preview requirement routing (no execution)
  asdf-portable intake validate <manifest>
  asdf-portable intake inspect <manifest> <donor>
  asdf-portable intake stage <manifest> <donor> <new-directory>
  asdf-portable resource list
  asdf-portable resource plan <harness>
  asdf-portable resource resolve <harness>
  asdf-portable resource fetch <harness> <exact-library-id>
  asdf-portable init <folder>       Create independent project configuration
  asdf-portable config init <file>  Create safe default controls
  asdf-portable config show <file>
  asdf-portable config validate <file>
  asdf-portable visibility snapshot <file>
  asdf-portable visibility report <file> <new-html>
  asdf-portable doctor              Check runtime prerequisites
  asdf-portable demo                Run offline example
  asdf-portable connector example    Print reference connector manifest
  asdf-portable connector check <manifest.json>
  asdf-portable mcp config [file]    Print pipe or Tailscale SSH client configuration
  asdf-portable mcp serve            Start local MCP reference server
  asdf-portable --version
No model calls or network listeners. Only explicit resource resolve/fetch sends documentation queries. Generated remote client wiring does not connect.`);
try {
  if (!cmd || ['help','--help','-h'].includes(cmd)) help();
  else if (['--version','-v'].includes(cmd)) console.log(pkg.version);
  else if (cmd === 'start') {
    console.log('ASDF Portable — Welcome\n1. Check: asdf-portable doctor\n2. Create a project: asdf-portable init my-project\n3. Try the offline workflow: asdf-portable demo\n4. Explore: asdf-portable capabilities\n5. Connect your MCP client: asdf-portable mcp config\nNo AI account is needed for steps 1–4.');
  } else if(cmd==='capabilities') json(capabilities);
  else if(cmd==='classify' && sub && !arg) json(classifyRequirement(sub));
  else if(cmd==='intake' && ['validate','inspect','stage'].includes(sub) && arg) {
    if(fs.statSync(arg).size>262144) throw Error('Manifest too large');
    const m=validateSubmission(JSON.parse(fs.readFileSync(arg,'utf8')));
    if(sub==='validate') json({valid:true,id:m.id,source:m.source,files:m.files.length});
    else if(sub==='inspect' && extra) {
      const r=inspectSubmission(m,extra);
      json({id:m.id,source:m.source,files:r.files.map(({data,...f})=>f),state:'digest-verified-awaiting-acceptance',executed:false});
    } else if(sub==='stage' && extra && output) json(stageSubmission(m,extra,output));
    else throw Error('Donor and new staging directory required');
  } else if(cmd==='resource' && sub==='list') json(harnessesList());
  else if(cmd==='resource' && sub==='plan' && arg) json(repairRecipe(arg));
  else if(cmd==='resource' && sub==='resolve' && arg) json(await createContext7Client({key:process.env.CONTEXT7_API_KEY}).resolve(repairRecipe(arg)));
  else if(cmd==='resource' && sub==='fetch' && arg && extra) json(await createContext7Client({key:process.env.CONTEXT7_API_KEY}).collect(repairRecipe(arg),extra));
  else if(cmd==='config' && sub==='init' && arg && !extra) json(initConfig(arg));
  else if(cmd==='config' && sub==='show' && arg && !extra) json(loadConfig(arg));
  else if(cmd==='config' && sub==='validate' && arg && !extra) {const c=loadConfig(arg);json({valid:true,schema:c.schema,transport:c.transport.mode,sources:c.visibility.sources.length});}
  else if(cmd==='visibility' && sub==='snapshot' && arg && !extra) json(snapshot(loadConfig(arg),{configFile:arg}));
  else if(cmd==='visibility' && sub==='report' && arg && extra && !output) {
    const s=snapshot(loadConfig(arg),{configFile:arg});
    fs.writeFileSync(extra,renderReport(s),{flag:'wx',mode:0o600});json({written:true,report:path.resolve(extra),totalBytes:s.totalBytes,actors:s.actors.length});
  }
  else if (cmd === 'doctor') {
    const ps=spawnSync('pwsh',['-NoProfile','-Command','$PSVersionTable.PSVersion.ToString()'],{encoding:'utf8',timeout:5000,windowsHide:true});
    json({version:pkg.version,node:process.version,nodeSupported:Number(process.versions.node.split('.')[0])>=24,
      powershell:ps.status===0?ps.stdout.trim():null,platform:process.platform,networkRequired:false});
    if (Number(process.versions.node.split('.')[0])<24) process.exitCode=1;
  } else if (cmd === 'init' && sub && !arg) {
    const root=path.resolve(sub);
    fs.mkdirSync(root,{recursive:true});
    fs.writeFileSync(path.join(root,'asdf.project.json'),JSON.stringify({schema:'asdf.project/1',dataRoot:'.asdf',mode:'local-preview',connectors:[]},null,2)+'\n',{flag:'wx'});
    console.log('Created '+path.join(root,'asdf.project.json'));
  } else if (cmd === 'demo') {
    const r=spawnSync(process.execPath,[path.join(here,'demo.mjs')],{stdio:'inherit'});
    process.exitCode=r.status??1;
  } else if (cmd === 'connector' && sub==='example') json(manifest);
  else if (cmd === 'connector' && sub==='check' && arg) {
    if (fs.statSync(arg).size>65536) throw new Error('Manifest too large');
    const m=validateManifest(JSON.parse(fs.readFileSync(arg,'utf8')));
    json({valid:true,id:m.id,version:m.version,tools:m.tools.map(t=>t.name)});
  } else if (cmd === 'mcp' && sub==='config' && !extra) json({mcpServers:{'asdf-portable':mcpTransport(arg?loadConfig(arg):defaultConfig(),process.execPath,[path.join(here,'cli.mjs'),'mcp','serve'])}});
  else if (cmd === 'mcp' && sub==='serve') await serveMcp([exampleConnector],pkg.version);
  else {help();process.exitCode=1;}
} catch (e) {console.error('ASDF: '+e.message);process.exitCode=1;}

