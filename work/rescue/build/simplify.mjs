import fs from 'node:fs/promises';
import {Presentation,PresentationFile} from 'file:///C:/Users/ohshi/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/@oai/artifact-tool/dist/artifact_tool.mjs';
import {finalizePresentation} from 'file:///C:/Users/ohshi/.codex/plugins/cache/openai-primary-runtime/presentations/26.1020.11127/skills/presentations/container_tools/artifact_tool_utils.mjs';
const root='C:/Users/ohshi/dev/chess/work/rescue';
const skill='C:/Users/ohshi/.codex/plugins/cache/openai-primary-runtime/presentations/26.1020.11127/skills/presentations';
const old=JSON.parse(await fs.readFile(root+'/slides.json','utf8'));
const data=[
['Rescue Robots','When communication fails\nRG Group B',[0]],
['What do rescue robots do?','Explore dangerous places\nSearch for people\nHelp rescue teams',[1]],
['Main problems','Lost communication\nLimited battery life\nDifficult terrain and weather',[2,3]],
['Idea 1: Connect air and ground','Satellites support communication\nAircraft pass on information\nGround robots work at the site',[4,5]],
['Idea 2: Robots help each other','One robot provides a connection\nAnother robot searches\nThey send information back',[6,7]],
['What needs testing?','Does the connection work?\nHow long do batteries last?\nWhat happens if a link fails?',[8]],
['Working together','Connect the rescue team\nHelp robots reach more places\nTest the ideas in real conditions',[9]]
];
const p=Presentation.create({slideSize:{width:1280,height:720}});p.theme.defaultFont='Arial';
for(let i=0;i<data.length;i++){
 const s=p.slides.add();s.background.fill='#FFFFFF';
 function txt(text,y,h,size,bold,color){const t=s.shapes.add({geometry:'textbox',position:{left:90,top:y,width:1100,height:h},fill:'none',line:{fill:'none',width:0}});t.text=text;t.text.style={fontSize:size,bold,color};}
 txt(data[i][0],i===0?180:100,150,i===0?72:52,true,'#163341');
 txt(data[i][1],i===0?365:310,310,38,false,'#303D43');
 const extract=(j,part)=>{const n=old[j].notes;return part==='core'?n.split('\n\n')[1]:n.split('Add about 30 seconds.\n\n')[1].split('\n\nSource:')[0];};
 s.speakerNotes.text='5-MINUTE VERSION\n\n'+data[i][2].map(j=>extract(j,'core')).join('\n\n')+'\n\nOPTIONAL EXPLANATION FOR A 10-MINUTE TALK\n\n'+data[i][2].map(j=>extract(j,'extra')).join('\n\n')+'\n\nSource: User-supplied B班発表パワーポイント.pptx. Ideas describe a proposal, not proven results.';
 await fs.writeFile(root+'/build/simple-'+(i+1)+'.png',new Uint8Array(await (await p.export({slide:s,format:'png',scale:0.75})).arrayBuffer()));
}
await (await PresentationFile.exportPptx(p)).save(root+'/build/simple-draft.pptx');
console.log(await finalizePresentation({workspaceDir:root,candidatePath:root+'/build/simple-draft.pptx',finalPath:root+'/output/Rescue_Robots_Simple.pptx',pythonExecutable:'C:/Users/ohshi/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe',integrityValidatorPath:skill+'/container_tools/inspect_presentation_package_integrity.py',layoutValidatorPath:skill+'/container_tools/inspect_presentation_layout_geometry.py',layoutArgs:['--expected-slide-size-emu','12192000,6858000','--validate-heading-fit'],explicitTotalSlideCount:7,fontPolicy:{basis:'design',families:['Arial']},verifyArtifactToolImport:true,receiptPath:root+'/build/simple-validation.json'}));
