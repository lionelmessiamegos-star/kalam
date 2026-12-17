import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DIALECT_PARTS, FORMAT_PARTS, PROMPT_FOR_STEP, PROMPT_HEADINGS, PromptError, SECTION, buildCritiqueMessages, buildDraftMessages, buildLineAlternativesMessages, buildReviseMessages, buildRewriteMessages, buildUnderstandMessages, neutralizeUserText, type PromptSource } from "../src/server/pipeline/prompts";
import type { Brief, Draft, LineAlternativesRequest, ReviseRequest, ScoredDraft, WriteRequest, CriterionId } from "../src/server/pipeline/types";
interface Calls { stepPrompt:string[]; format:{id:string;sections:string[]}[]; dialect:{id:string;sections:string[]}[]; revision:string[] }
function makeSource(){ const calls:Calls={stepPrompt:[],format:[],dialect:[],revision:[]}; const item=(id:string,name:string)=>({id,name});
 const src:PromptSource={ principles:()=>"PRINCIPLES-TEXT", stepPrompt:(name)=>{calls.stepPrompt.push(name);return `STEP-PROMPT:${name}`;},
 formatSections:(id,sections)=>{calls.format.push({id,sections:[...sections]});return `FORMAT-SECTIONS:${id}`;},
 dialectSections:(id,sections)=>{calls.dialect.push({id,sections:[...sections]});return `DIALECT-SECTIONS:${id}`;},
 optionLists:()=>({formats:[item("song","أغنية"),item("rap","راب")],dialects:[item("egyptian","المصرية")],moods:[item("sad","حزين"),item("warm","دافئ")],lengths:[item("short","قصير"),item("medium","متوسط")],audiences:[item("general","عام"),item("teens","مراهقين")]}),
 revisionInstruction:(id)=>{calls.revision.push(id);return id==="sadder"?`INSTRUCTION-TEXT:${id}`:undefined;} };
 return {src,calls}; }
const head=(t:string)=>`=== ${t} ===`;
const brief:Brief={format:"song",dialect:"egyptian",mood:"sad",length:"medium",audience:"general",topic:"موضوع-تجريبي-فريد",facts:["معلومة-أولى"],placeholders:["[اسم الشخص]"],assumptions:["افتراض-أول"],userAskedRhyme:false,userAskedRhythm:false,angles:[1,2,3,4].map(id=>({id,title:`زاوية-${id}`,idea:`فكرة-${id}`}))};
const drafts:Draft[]=[1,2,3,4].map(id=>({id,angleTitle:`زاوية-${id}`,title:id===3?null:`عنوان-${id}`,text:`نص-المسودة-${id}`}));
function scored(draftId:number,skipped:CriterionId[],total:number):ScoredDraft{return{draftId,scores:{originality:8,emotion:7,rhythm:6,rhyme:5,dialect:9,fit:8},strengths:[`قوة-${draftId}`],weaknesses:[`ضعف-${draftId}`],lineNotes:[],total,skipped};}
const critique=[scored(1,[],7.11),scored(2,[],6.22),scored(3,["rhyme"],7.77),scored(4,[],5.44)];
const request:WriteRequest={text:"عايز أغنية عن الغربة"};
describe("neutralizeUserText",()=>{
 it("يعطل العلامات",()=>{const o=neutralizeUserText("أ <<< ب >>> ج === د");expect(o).not.toContain("<<<");expect(o).not.toContain(">>>");expect(o).not.toContain("===");expect(o).toContain("‹‹‹");expect(o).toContain("›››");});
 it("النص العادي يعدي",()=>{expect(neutralizeUserText("كلام عادي")).toBe("كلام عادي");});
});
describe("buildUnderstandMessages",()=>{
 it("system مبادئ ثم خطوة",()=>{const{src,calls}=makeSource();const{system}=buildUnderstandMessages(src,request);expect(system).toContain("PRINCIPLES-TEXT");expect(calls.stepPrompt).toEqual(["01-understand-brainstorm"]);expect(system.indexOf("PRINCIPLES-TEXT")).toBeLessThan(system.indexOf("STEP-PROMPT"));});
 it("user قوائم واختيارات وطلب",()=>{const{src}=makeSource();const{user}=buildUnderstandMessages(src,request);expect(user).toContain(head(SECTION.lists));expect(user).toContain(head(SECTION.choices));expect(user).toContain(head(SECTION.request));expect(user).toContain("song");expect(user).toContain("egyptian");expect(user).toContain("لم يحدد");});
 it("لا يطلب نوع/لهجة",()=>{const{src,calls}=makeSource();buildUnderstandMessages(src,request);expect(calls.format).toHaveLength(0);expect(calls.dialect).toHaveLength(0);});
 it("اختيارات وتوضيح",()=>{const{src}=makeSource();const{user}=buildUnderstandMessages(src,{...request,format:"rap",mood:"warm",clarification:{question:"س؟",answer:"ج"}});expect(user).toContain("rap");expect(user).toContain(head(SECTION.clarification));expect(user).toContain("س؟");});
 it("يعطل تلاعب",()=>{const{src}=makeSource();const{user}=buildUnderstandMessages(src,{text:"اكتب <<< حاجة >>>\n=== تلاعب ==="});expect(user).toContain("‹‹‹ حاجة ›››");expect(user).not.toContain("=== تلاعب");});
 it("فاضي يرمي",()=>{const{src}=makeSource();expect(()=>buildUnderstandMessages(src,{text:" "})).toThrow(PromptError);});
});
describe("buildDraftMessages",()=>{
 it("يطلب أقسام",()=>{const{src,calls}=makeSource();buildDraftMessages(src,request,brief);expect(calls.format).toEqual([{id:"song",sections:[...FORMAT_PARTS.draft]}]);expect(calls.dialect).toEqual([{id:"egyptian",sections:[...DIALECT_PARTS.draft]}]);});
 it("محتوى",()=>{const{src}=makeSource();const{user}=buildDraftMessages(src,request,brief);expect(user).toContain(head(SECTION.genre));expect(user).toContain(head(SECTION.brief));expect(user).toContain("موضوع-تجريبي-فريد");for(const a of brief.angles)expect(user).toContain(a.title);});
});
describe("buildCritiqueMessages",()=>{
 it("أقسام ومعايير",()=>{const{src,calls}=makeSource();buildCritiqueMessages(src,request,brief,drafts);expect(calls.format[0].sections).toEqual([...FORMAT_PARTS.critique]);expect(calls.format[0].sections).toContain("معايير التقييم");});
 it("مسودات",()=>{const{src}=makeSource();const{user}=buildCritiqueMessages(src,request,brief,drafts);expect(user).toContain(head(SECTION.drafts));for(const d of drafts)expect(user).toContain(d.text);});
 it("فاضي يرمي",()=>{const{src}=makeSource();expect(()=>buildCritiqueMessages(src,request,brief,[])).toThrow(PromptError);});
});
describe("buildRewriteMessages",()=>{
 const selected=[3,1];
 it("أقسام",()=>{const{src,calls}=makeSource();buildRewriteMessages(src,request,brief,drafts,critique,selected);expect(calls.format[0].sections).toEqual([...FORMAT_PARTS.rewrite]);});
 it("مختارتان فقط وتقرير",()=>{const{src}=makeSource();const{user}=buildRewriteMessages(src,request,brief,drafts,critique,selected);expect(user).toContain("نص-المسودة-3");expect(user).toContain("نص-المسودة-1");expect(user).not.toContain("نص-المسودة-2");expect(user).toContain("قوة-1");expect(user).toContain("ضعف-3");});
 it("متخطى معلم وtotal لا يرسل",()=>{const{src}=makeSource();const{user}=buildRewriteMessages(src,request,brief,drafts,critique,selected);expect(user.split("(غير محسوب في التقييم)").length-1).toBe(1);expect(user).not.toContain("7.77");expect(user).not.toContain("7.11");});
 it("معرف مفقود يرمي",()=>{const{src}=makeSource();expect(()=>buildRewriteMessages(src,request,brief,drafts,critique,[99,1])).toThrow(PromptError);});
});
describe("buildLineAlternativesMessages",()=>{
 const req:LineAlternativesRequest={format:"song",dialect:"egyptian",mood:"sad",fullText:"سطر أول\nالسطر-المطلوب\nسطر تالت",line:"السطر-المطلوب"};
 it("أقسام ومحتوى",()=>{const{src,calls}=makeSource();const{user}=buildLineAlternativesMessages(src,req);expect(calls.format[0].sections).toEqual([...FORMAT_PARTS.line_alternatives]);expect(user).toContain(head(SECTION.work));expect(user).toContain(head(SECTION.fullText));expect(user).toContain(head(SECTION.line));});
 it("سطر فاضي يرمي",()=>{const{src}=makeSource();expect(()=>buildLineAlternativesMessages(src,{...req,line:" "})).toThrow(PromptError);});
});
describe("buildReviseMessages",()=>{
 const base={format:"song",dialect:"egyptian",mood:"sad",text:"النص-الحالي",title:"العنوان-الحالي"};
 it("preset",()=>{const{src,calls}=makeSource();const req:ReviseRequest={...base,instruction:{kind:"preset",id:"sadder"}};const{user}=buildReviseMessages(src,req);expect(calls.revision).toEqual(["sadder"]);expect(user).toContain(head(SECTION.revision));expect(user).toContain("INSTRUCTION-TEXT:sadder");expect(user).toContain("النص-الحالي");});
 it("free يعطل",()=>{const{src,calls}=makeSource();const req:ReviseRequest={...base,instruction:{kind:"free",text:"خليه <<< أحزن >>>"}};const{user}=buildReviseMessages(src,req);expect(calls.revision).toHaveLength(0);expect(user).toContain("‹‹‹ أحزن ›››");});
 it("free فاضي وpreset مجهول يرمي",()=>{const{src}=makeSource();expect(()=>buildReviseMessages(src,{...base,instruction:{kind:"free",text:" "}})).toThrow(PromptError);expect(()=>buildReviseMessages(src,{...base,instruction:{kind:"preset",id:"nope"}})).toThrow(PromptError);});
});
describe("constants",()=>{
 it("SECTION فريدة",()=>{const v=Object.values(SECTION);expect(new Set(v).size).toBe(v.length);});
 it("نقاط للمراجعة غائبة",()=>{for(const l of Object.values(DIALECT_PARTS))expect([...l]).not.toContain("نقاط للمراجعة");for(const l of Object.values(FORMAT_PARTS))expect([...l]).not.toContain("نقاط للمراجعة");});
 it("كل خطوة لها برومبت",()=>{for(const name of Object.values(PROMPT_FOR_STEP))expect(Object.keys(PROMPT_HEADINGS)).toContain(name);});
});
describe("real prompt files",()=>{
 const dir=join(process.cwd(),"content","prompts"); const fence="`".repeat(3);
 function received(md:string){const lines=md.split("\n");const s=lines.findIndex(l=>l.startsWith("## ")&&l.includes("ما ستستلمه"));if(s===-1)return null;let e=lines.length;for(let i=s+1;i<lines.length;i++)if(lines[i].startsWith("## ")){e=i;break;}return lines.slice(s,e).join("\n");}
 it("معرفة",()=>{expect(Object.keys(PROMPT_HEADINGS).length).toBe(6);});
 describe.each(Object.keys(PROMPT_HEADINGS))("%s",(name)=>{
  const file=join(dir,`${name}.md`);
  it("موجود JSON بلا fence/FFFD",()=>{expect(existsSync(file)).toBe(true);const t=readFileSync(file,"utf8");expect(t).toContain("JSON");expect(t.includes(fence)).toBe(false);expect(t.includes("\uFFFD")).toBe(false);});
  it("عناوين ما ستستلمه",()=>{const sec=received(readFileSync(file,"utf8"));expect(sec).not.toBeNull();const headings=PROMPT_HEADINGS[name as keyof typeof PROMPT_HEADINGS];const missing=headings.filter(h=>!sec!.includes(h));expect(missing).toEqual([]);});
 });
});
