import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));
const npm=process.env.npm_execpath;
if(!npm) throw Error('Run npm run package:local');
const name='asdf-portable-'+pkg.version+'.tgz';
const output=path.resolve('dist',name), receipt=output+'.receipt.json';
if(fs.existsSync(output)||fs.existsSync(receipt))throw Error('Version archive already exists. Use a new version or separate clean checkout.');
const run=args=>{const r=spawnSync(process.execPath,[npm,...args],{stdio:'inherit'});if(r.status!==0)throw Error('Qualification or packaging failed');};
run(['run','qualify:free']);
if(process.platform==='win32')run(['run','test:exec']);
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'asdf-local-package-'));
try{
 run(['pack','--pack-destination',temp]);
 const source=path.join(temp,name),sha256=createHash('sha256').update(fs.readFileSync(source)).digest('hex');
 fs.mkdirSync(path.dirname(output),{recursive:true});
 fs.copyFileSync(source,output,fs.constants.COPYFILE_EXCL);
 const git=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'});
 const status=spawnSync('git',['status','--porcelain'],{encoding:'utf8'});
 fs.writeFileSync(receipt,JSON.stringify({schema:'asdf.local-package/1',version:pkg.version,sha256,sourceRevision:git.status===0?git.stdout.trim():null,dirty:status.status===0?Boolean(status.stdout.trim()):null,platform:process.platform,qualification:'passed',executionQualification:process.platform==='win32'?'passed':'not-run',published:false},null,2)+'\n',{flag:'wx'});
 console.log('Qualified local archive: '+output+'\nSHA-256: '+sha256);
}finally{fs.rmSync(temp,{recursive:true,force:true});}
