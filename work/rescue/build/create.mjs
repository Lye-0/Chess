import fs from 'node:fs/promises';
import path from 'node:path';
import {Presentation,PresentationFile} from 'file:///C:/Users/ohshi/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/@oai/artifact-tool/dist/artifact_tool.mjs';
import {finalizePresentation} from 'file:///C:/Users/ohshi/.codex/plugins/cache/openai-primary-runtime/presentations/26.1020.11127/skills/presentations/container_tools/artifact_tool_utils.mjs';
const root='C:/Users/ohshi/dev/chess/work/rescue';
const skill='C:/Users/ohshi/.codex/plugins/cache/openai-primary-runtime/presentations/26.1020.11127/skills/presentations';
const data=JSON.parse(await fs.readFile(root+'/slides.json','utf8'));
const p=Presentation.create({slideSize:{width:1280,height:720}});
p.theme.defaultFont='Arial';
for(let i=0;i<data.length;i++){
 const slide=p.slides.add();const dark=i===0||i===9;slide.background.fill=dark?'#102C3B':'#F6F4EF';
 const ink=dark?'#FFFFFF':'#102C3B';const accent=dark?'#81D4C2':'#39786E';
 const t=(text,x,y,w,h,size,color,bold=false)=>{const s=slide.shapes.add({geometry:'textbox',position:{left:x,top:y,width:w,height:h},fill:'none',line:{fill:'none',width:0}});s.text=text;s.text.style={fontFamily:'Arial',fontSize:size,color,bold};};
 t(data[i].texts[0],64,35,70,34,20,accent,true);
 t(data[i].texts[1],64,i===0?135:88,1140,i===0?180:130,i===0?62:44,ink,true);
 t(data[i].texts[2],68,i===0?355:245,1120,100,i===0?31:30,accent);
 t(data[i].texts[3],68,i===0?535:365,1110,i===0?65:290,i===0?25:29,ink);
 slide.speakerNotes.text=data[i].notes;
 await fs.writeFile(root+'/build/slide-'+(i+1)+'.png',new Uint8Array(await (await p.export({slide,format:'png',scale:0.75})).arrayBuffer()));
}
await (await PresentationFile.exportPptx(p)).save(root+'/build/draft.pptx');
const result=await finalizePresentation({workspaceDir:root,candidatePath:root+'/build/draft.pptx',finalPath:root+'/output/Rescue_Robots_English.pptx',pythonExecutable:'C:/Users/ohshi/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe',integrityValidatorPath:skill+'/container_tools/inspect_presentation_package_integrity.py',layoutValidatorPath:skill+'/container_tools/inspect_presentation_layout_geometry.py',layoutArgs:['--expected-slide-size-emu','12192000,6858000','--validate-heading-fit'],explicitTotalSlideCount:10,fontPolicy:{basis:'design',families:['Arial']},verifyArtifactToolImport:true,receiptPath:root+'/build/validation.json'});
console.log(JSON.stringify(result));
