#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { exampleConnector, manifest } from './connectors/example.mjs';
import { validateManifest } from './connectors/sdk.mjs';
import { serveMcp } from './connectors/mcp.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here,'package.json'),'utf8'));
const [cmd,sub,arg] = process.argv.slice(2);
const json = x => console.log(JSON.stringify(x,null,2));
const help = () => console.log(`ASDF Portable ${pkg.version}
  asdf-portable init <folder>       Create independent project configuration
  asdf-portable doctor              Check runtime prerequisites
  asdf-portable demo                Run offline example
  asdf-portable connector example    Print reference connector manifest
  asdf-portable connector check <manifest.json>
  asdf-portable mcp config           Print stdio client configuration
  asdf-portable mcp serve            Start local MCP reference server
  asdf-portable --version
No model calls or network listeners are started by these commands.`);
try {
  if (!cmd || ['help','--help','-h'].includes(cmd)) help();
  else if (['--version','-v'].includes(cmd)) console.log(pkg.version);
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
  } else if (cmd === 'mcp' && sub==='config') json({mcpServers:{'asdf-portable':{command:process.execPath,args:[path.join(here,'cli.mjs'),'mcp','serve']}}});
  else if (cmd === 'mcp' && sub==='serve') await serveMcp([exampleConnector],pkg.version);
  else {help();process.exitCode=1;}
} catch (e) {console.error('ASDF: '+e.message);process.exitCode=1;}

